#!/usr/bin/env python3
"""Encrypted, incremental backup of Supabase Storage objects, and its restore.

WHY (docs/audits/2026-12-10-restore-readiness.md, gap 1). Database backups and
PITR hold no Storage object bytes. 31 buckets (about 8.5 GB on 2026-12-10:
avatars, club logos, messenger media, bankroll receipts, operator exports)
had no copy anywhere but Supabase itself, so a deleted object or bucket was
gone for good.

WHAT IT DOES.
  backup   Lists every object (the listing comes from storage.objects, read by
           the caller), compares it with the target's plaintext INDEX, and
           fetches only objects whose version changed (new, replaced or never
           copied). Each object is streamed from the Storage API straight into
           `gpg --encrypt` to the backup public key, so no plaintext byte is
           written to disk anywhere, and shipped in bounded batches to the
           target. A full ENCRYPTED manifest (bucket, name, content type, size,
           plaintext sha256) is written per run.
  restore  Decrypts a manifest with the backup PRIVATE key (never held by the
           target host or by GitHub), then puts objects back through the
           Storage API: missing objects only by default, refusing any byte
           whose sha256 differs from the manifest.

WHAT THE TARGET HOLDS, AND WHY IT KEEPS PRIVATE FILES PRIVATE.
  objects/<id[:2]>/<id>/<version>.gpg   ciphertext only, mode 600, dir 700
  manifests/<stamp>.json.gpg            ciphertext only (names live here)
  index.json                            object UUID -> version, byte counts;
                                        no bucket, no name, no content
  last-success                          UTC stamp of the last complete run
The host never holds the private key, so a copy of its disk reveals neither a
file nor a file NAME. Nothing is ever deleted from the target: an object
deleted (or overwritten) in Supabase keeps every version it had here, which is
the point of a backup. Pruning old versions is a deliberate, separate act.

SAFETY. The backup reads production (one SELECT the caller runs, and GETs on
the Storage API with the service role) and writes only to the target. It never
writes to Supabase. The restore writes to Supabase only when run by an
operator with --apply; without it, it prints what it would do.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import json
import os
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Callable, Iterable

INDEX_FORMAT = 1
MANIFEST_FORMAT = 1
DEFAULT_BATCH_BYTES = 512 * 1024 * 1024
# The workflow job ends at 300 minutes; one last group and the manifest fit after this.
DEFAULT_MAX_SECONDS = 4 * 3600.0
DEFAULT_FLOOR_BYTES = 40 * 1024 ** 3  # the Backup host's certification refuses under 12 GiB
HTTP_TIMEOUT_S = 120

_ACTIVE_PROCS_LOCK = threading.Lock()
_ACTIVE_PROCS: set[subprocess.Popen] = set()


def _stop_proc(proc: subprocess.Popen) -> None:
    if proc.poll() is not None:
        return
    try:
        proc.terminate()
    except OSError:
        return
    try:
        proc.wait(timeout=3)
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
        except OSError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass


def _terminate_active_procs() -> None:
    with _ACTIVE_PROCS_LOCK:
        procs = list(_ACTIVE_PROCS)
    for proc in procs:
        _stop_proc(proc)


def _handle_sigterm(_signum, _frame) -> None:
    _terminate_active_procs()
    raise SystemExit(143)


def _run_managed(cmd: list[str], *, input_bytes: bytes | None = None, timeout: int | None = None,
                 env: dict | None = None) -> tuple[int, bytes, bytes]:
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE if input_bytes is not None else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
    )
    with _ACTIVE_PROCS_LOCK:
        _ACTIVE_PROCS.add(proc)
    try:
        stdout, stderr = proc.communicate(input=input_bytes, timeout=timeout)
        return proc.returncode, stdout, stderr
    except BaseException:
        _stop_proc(proc)
        raise
    finally:
        with _ACTIVE_PROCS_LOCK:
            _ACTIVE_PROCS.discard(proc)
        _stop_proc(proc)

# The SELECT the workflow runs (psql -At) to produce the listing, one JSON
# object per line. Kept here so the test and the workflow read one text.
LISTING_SQL = (
    "select json_build_object("
    "'id', o.id, 'bucket', o.bucket_id, 'name', o.name, "
    "'etag', o.metadata->>'eTag', 'size', (o.metadata->>'size')::bigint, "
    "'mimetype', o.metadata->>'mimetype', 'cache_control', o.metadata->>'cacheControl', "
    "'updated_at', o.updated_at) "
    "from storage.objects o where o.name is not null order by o.bucket_id, o.name"
)
BUCKETS_SQL = (
    "select json_build_object('id', b.id, 'public', b.public, "
    "'file_size_limit', b.file_size_limit, 'allowed_mime_types', b.allowed_mime_types) "
    "from storage.buckets b order by b.id"
)


def utc_stamp() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')


def object_version(obj: dict) -> str:
    """A version changes whenever the stored bytes can have changed."""
    key = '\0'.join(
        str(obj.get(k) if obj.get(k) is not None else '')
        for k in ('bucket', 'name', 'etag', 'size', 'updated_at')
    )
    return hashlib.sha256(key.encode()).hexdigest()[:32]


def blob_relpath(object_id: str, version: str) -> str:
    safe = ''.join(c for c in object_id if c.isalnum() or c == '-')
    if not safe or safe != object_id:
        raise ValueError(f'refusing an object id that is not a plain uuid: {object_id!r}')
    return f'objects/{safe[:2]}/{safe}/{version}.gpg'


def read_jsonl(path: Path) -> list[dict]:
    rows = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if line:
            rows.append(json.loads(line))
    return rows


def plan(listing: Iterable[dict], index: dict, only_buckets: set[str] | None = None) -> list[dict]:
    """Objects whose current version the target does not hold with its fingerprint.

    A copy with no sha256 is not a backup: a restore refuses it. A run cut off on
    2026-12-12 left 5,103 Academy recordings like that, and "held" skipped them on
    every later run (found by the 2026-12-28 restore test). They are read again;
    the ciphertext already there stays and gains its fingerprint.
    """
    held = (index or {}).get('objects', {})
    todo = []
    for obj in listing:
        if only_buckets and obj['bucket'] not in only_buckets:
            continue
        version = object_version(obj)
        entry = held.get(obj['id'])
        if entry and (entry.get('versions', {}).get(version) or {}).get('sha256'):
            continue
        todo.append({**obj, 'version': version})
    return todo


# --------------------------------------------------------------------------- targets


class LocalTarget:
    """A directory on this machine (tests, and a restore's local copy)."""

    def __init__(self, root: Path):
        self.root = Path(root)

    def read_index(self) -> dict:
        p = self.root / 'index.json'
        if not p.exists():
            return {'format': INDEX_FORMAT, 'objects': {}}
        return json.loads(p.read_text())

    def free_bytes(self) -> int:
        self.root.mkdir(parents=True, exist_ok=True)
        return shutil.disk_usage(self.root).free

    def ship(self, stage: Path) -> None:
        for src in sorted(stage.rglob('*')):
            if src.is_file():
                dst = self.root / src.relative_to(stage)
                dst.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                if not dst.exists():
                    shutil.copyfile(src, dst)
                    os.chmod(dst, 0o600)

    def write_text(self, rel: str, text: str) -> None:
        p = self.root / rel
        p.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        tmp = p.with_suffix(p.suffix + '.tmp')
        tmp.write_text(text)
        os.chmod(tmp, 0o600)
        os.replace(tmp, p)


class SshTarget:
    """The Backup host, reached the fail-closed way (CLAUDE.md 1.2.5): one
    pinned key, BatchMode, IdentitiesOnly and a ConnectTimeout on every call,
    and a pinned host key. One refused login stops the run; nothing retries."""

    def __init__(self, host: str, key_file: str, known_hosts: str, root: str):
        if not root.startswith('/var/lib/club-arena-storage-backup'):
            raise ValueError('the storage backup lives under /var/lib/club-arena-storage-backup')
        self.host = host
        self.root = root

        self.ssh_opts = ['-i', key_file, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=15', '-o', 'StrictHostKeyChecking=yes', '-o', f'UserKnownHostsFile={known_hosts}', '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'ServerAliveInterval=30']
        self.ssh_base = ['ssh', *self.ssh_opts, f'root@{host}']

    def run(self, remote: str, data: bytes | None = None) -> bytes:
        rc, stdout, stderr = _run_managed([*self.ssh_base, remote], input_bytes=data, timeout=600)
        if rc != 0:
            raise RuntimeError(f'backup host refused ({rc}): {stderr.decode(errors="replace")[-400:]}')
        return stdout

    def read_index(self) -> dict:
        q = shlex.quote(self.root)
        out = self.run(f'install -d -m 700 {q} && if [ -f {q}/index.json ]; then cat {q}/index.json; else echo MISSING; fi')
        text = out.decode().strip()
        if text == 'MISSING':
            return {'format': INDEX_FORMAT, 'objects': {}}
        return json.loads(text)

    def free_bytes(self) -> int:
        out = self.run(f'df -B1 --output=avail {shlex.quote(self.root)} | tail -1')
        return int(out.decode().strip())

    def ship(self, stage: Path) -> None:
        rsh = ' '.join(shlex.quote(a) for a in ['ssh', *self.ssh_opts])
        rc, _stdout, stderr = _run_managed(
            ['rsync', '-a', '--ignore-existing', '--chmod=D700,F600', '--rsync-path=ionice -c3 nice -n 19 rsync', '-e', rsh, f'{stage}/', f'root@{self.host}:{self.root}/'],
            timeout=3600,
        )  # -i key, BatchMode=yes, IdentitiesOnly=yes, ConnectTimeout=15 via rsh
        if rc != 0:
            raise RuntimeError(f'rsync to the backup host failed ({rc}): {stderr.decode(errors="replace")[-400:]}')

    def write_text(self, rel: str, text: str) -> None:
        dst = shlex.quote(f'{self.root}/{rel}')
        self.run(f'umask 077 && cat > {dst}.tmp && mv -f {dst}.tmp {dst}', data=text.encode())


# --------------------------------------------------------------------------- storage api


class StorageApi:
    def __init__(self, url: str, key: str):
        self.url = url.rstrip('/')
        self.key = key

    def _req(self, method: str, path: str, data=None, headers=None):
        h = {'Authorization': f'Bearer {self.key}', 'apikey': self.key}
        h.update(headers or {})
        return urllib.request.Request(f'{self.url}{path}', data=data, method=method, headers=h)

    @staticmethod
    def _quote(name: str) -> str:
        return urllib.parse.quote(name, safe='/')

    def open_object(self, bucket: str, name: str):
        return urllib.request.urlopen(
            self._req('GET', f'/storage/v1/object/authenticated/{self._quote(bucket)}/{self._quote(name)}'),
            timeout=HTTP_TIMEOUT_S,
        )

    def exists(self, bucket: str, name: str) -> bool:
        try:
            with urllib.request.urlopen(
                self._req('HEAD', f'/storage/v1/object/authenticated/{self._quote(bucket)}/{self._quote(name)}'),
                timeout=HTTP_TIMEOUT_S,
            ):
                return True
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):
                return False
            raise

    def bucket_exists(self, bucket: str) -> bool:
        try:
            with urllib.request.urlopen(self._req('GET', f'/storage/v1/bucket/{self._quote(bucket)}'), timeout=HTTP_TIMEOUT_S):
                return True
        except urllib.error.HTTPError as e:
            if e.code in (400, 404):
                return False
            raise

    def create_bucket(self, spec: dict) -> None:
        body = {'id': spec['id'], 'name': spec['id'], 'public': bool(spec.get('public'))}
        if spec.get('file_size_limit'):
            body['file_size_limit'] = spec['file_size_limit']
        if spec.get('allowed_mime_types'):
            body['allowed_mime_types'] = spec['allowed_mime_types']
        with urllib.request.urlopen(
            self._req('POST', '/storage/v1/bucket', json.dumps(body).encode(), {'Content-Type': 'application/json'}),
            timeout=HTTP_TIMEOUT_S,
        ):
            pass

    def put_object(self, bucket: str, name: str, data: bytes, mimetype: str | None, cache_control: str | None, upsert: bool) -> None:
        headers = {'Content-Type': mimetype or 'application/octet-stream', 'x-upsert': 'true' if upsert else 'false'}
        if cache_control:
            headers['Cache-Control'] = cache_control
        with urllib.request.urlopen(
            self._req('POST', f'/storage/v1/object/{self._quote(bucket)}/{self._quote(name)}', data, headers),
            timeout=HTTP_TIMEOUT_S,
        ):
            pass


# --------------------------------------------------------------------------- gpg


def gpg_env(gnupghome: str | None) -> dict:
    env = dict(os.environ)
    if gnupghome:
        env['GNUPGHOME'] = gnupghome
    return env


def encrypt_stream(chunks: Iterable[bytes], out_path: Path, recipient_file: str, gnupghome: str) -> tuple[int, str]:
    """Pipe plaintext chunks into gpg; return (plaintext bytes, plaintext sha256).
    Plaintext only ever exists in this process's memory, one chunk at a time."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryFile() as errf:
        proc = subprocess.Popen(
            ['gpg', '--batch', '--yes', '--quiet', '--trust-model', 'always', '--compress-algo', 'none',
             '--recipient-file', recipient_file, '--encrypt', '--output', str(out_path)],
            stdin=subprocess.PIPE, stderr=errf, env=gpg_env(gnupghome),
        )
        with _ACTIVE_PROCS_LOCK:
            _ACTIVE_PROCS.add(proc)
        digest = hashlib.sha256()
        total = 0
        try:
            for chunk in chunks:
                digest.update(chunk)
                total += len(chunk)
                proc.stdin.write(chunk)
            proc.stdin.close()
            rc = proc.wait()
        except BaseException:
            _stop_proc(proc)
            out_path.unlink(missing_ok=True)
            raise
        finally:
            with _ACTIVE_PROCS_LOCK:
                _ACTIVE_PROCS.discard(proc)
            _stop_proc(proc)
        if rc != 0:
            out_path.unlink(missing_ok=True)
            errf.seek(0)
            raise RuntimeError(f'gpg encrypt failed: {errf.read().decode(errors="replace")[-300:]}')
    return total, digest.hexdigest()


def decrypt_bytes(path: Path, gnupghome: str | None, passphrase_file: str | None) -> bytes:
    cmd = ['gpg', '--batch', '--quiet', '--decrypt']
    if passphrase_file:
        cmd[1:1] = ['--pinentry-mode', 'loopback', '--passphrase-file', passphrase_file]
    rc, stdout, stderr = _run_managed([*cmd, str(path)], env=gpg_env(gnupghome))
    if rc != 0:
        raise RuntimeError(f'gpg could not decrypt {path.name}: {stderr.decode(errors="replace")[-300:]}')
    return stdout


def encrypt_bytes(data: bytes, out_path: Path, recipient_file: str, gnupghome: str) -> None:
    encrypt_stream([data], out_path, recipient_file, gnupghome)


# --------------------------------------------------------------------------- backup


def _chunks(resp, size=1024 * 1024):
    while True:
        b = resp.read(size)
        if not b:
            return
        yield b


def in_groups(todo: list[dict], batch_bytes: int) -> list[list[dict]]:
    """The copy order, in groups of at most `batch_bytes` (one larger object goes alone).

    The bucket with the least to copy goes first, so a bucket that grew by 170 GB
    overnight (academy-films, 2026-12-27) never holds back a player's upload."""
    size = lambda o: int(o.get('size') or 0)  # noqa: E731
    waiting: dict[str, int] = {}
    for o in todo:
        waiting[o['bucket']] = waiting.get(o['bucket'], 0) + size(o)
    groups: list[list[dict]] = []
    held = 0
    for o in sorted(todo, key=lambda o: (waiting[o['bucket']], o['bucket'], size(o))):
        if not groups or held + size(o) > batch_bytes:
            groups.append([])
            held = 0
        groups[-1].append(o)
        held += size(o)
    return groups


def run_backup(*, listing: list[dict], buckets: list[dict], target, api: StorageApi, recipient_file: str,
               only_buckets: set[str] | None = None, batch_bytes: int = DEFAULT_BATCH_BYTES,
               floor_bytes: int = DEFAULT_FLOOR_BYTES, workers: int = 6,
               max_seconds: float = DEFAULT_MAX_SECONDS, log: Callable[[str], None] = print) -> dict:
    index = target.read_index()
    if index.get('format') != INDEX_FORMAT:
        raise RuntimeError(f'unknown index format {index.get("format")!r}; refusing to guess')
    todo = plan(listing, index, only_buckets)
    log(f'listing {len(listing)} object(s); {len(todo)} new or changed to copy')
    groups = in_groups(todo, batch_bytes)
    deadline = time.monotonic() + max_seconds
    left = 0

    work = Path(tempfile.mkdtemp(prefix='storage-backup-'))
    gnupghome = str(work / 'gnupg')
    os.makedirs(gnupghome, mode=0o700)
    inflight = work / 'inflight'
    inflight.mkdir()
    ready_stage = work / 'stage'
    ready_stage.mkdir()
    ready_batch: list[tuple[str, dict]] = []
    fetched: dict[str, dict] = {}
    vanished: list[str] = []
    failed: list[str] = []
    lock = threading.Lock()
    batch_seq = 0

    def fetch(obj: dict):
        rel = blob_relpath(obj['id'], obj['version'])
        tmp_path = inflight / f"{obj['id']}-{obj['version']}-{uuid.uuid4().hex}.gpg"
        try:
            with api.open_object(obj['bucket'], obj['name']) as resp:
                size, sha = encrypt_stream(_chunks(resp), tmp_path, recipient_file, gnupghome)
        except urllib.error.HTTPError as e:
            tmp_path.unlink(missing_ok=True)
            # Deleted between the listing and the fetch: the next run's listing
            # no longer carries it. Anything else is a failure.
            if e.code in (400, 404):
                return obj, None, 'vanished'
            return obj, None, f'http {e.code}'
        except Exception as e:  # noqa: BLE001 - recorded by id, the run turns red
            tmp_path.unlink(missing_ok=True)
            return obj, None, type(e).__name__
        if obj.get('size') is not None and int(obj['size']) != size:
            tmp_path.unlink(missing_ok=True)
            return obj, None, f'size {size} != listed {obj["size"]}'
        meta = {'sha256': sha, 'bytes': size, 'enc_bytes': tmp_path.stat().st_size, 'version': obj['version']}
        with lock:
            dst = ready_stage / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            os.replace(tmp_path, dst)
            ready_batch.append((obj['id'], meta))
        return obj, meta, None

    def flush():
        nonlocal ready_batch, batch_seq
        with lock:
            if not ready_batch:
                return
            batch_seq += 1
            flushing_dir = work / f'flushing-{batch_seq}'
            os.replace(ready_stage, flushing_dir)
            flushing_batch = ready_batch
            ready_batch = []
            ready_stage.mkdir()
        try:
            free = target.free_bytes()
            pending = sum(p.stat().st_size for p in flushing_dir.rglob('*') if p.is_file())
            if free - pending < floor_bytes:
                raise RuntimeError(
                    f'target would fall under its {floor_bytes} byte floor ({free} free, {pending} pending); refusing'
                )
            target.ship(flushing_dir)
            for oid, meta in flushing_batch:
                entry = index['objects'].setdefault(oid, {'versions': {}})
                entry['versions'][meta['version']] = {
                    'bytes': meta['bytes'],
                    'enc_bytes': meta['enc_bytes'],
                    'sha256': meta['sha256'],
                }
            index['updated_at'] = utc_stamp()
            target.write_text('index.json', json.dumps(index, sort_keys=True))
        finally:
            shutil.rmtree(flushing_dir, ignore_errors=True)

    try:
        stopped: Exception | None = None
        try:
            with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
                for at, group in enumerate(groups):
                    # A run the clock kills writes no manifest: stop between groups instead.
                    if time.monotonic() >= deadline:
                        left = sum(len(g) for g in groups[at:])
                        log(f'out of time: {left} object(s) wait for the next run')
                        break
                    # The next group is fetched only after this one has left the disk.
                    futures = [pool.submit(fetch, o) for o in group]
                    for fut in concurrent.futures.as_completed(futures):
                        obj, meta, problem = fut.result()
                        if problem == 'vanished':
                            vanished.append(obj['id'])
                        elif problem:
                            failed.append(obj['id'])
                            log(f'FAILED object {obj["id"]}: {problem}')
                        else:
                            fetched[obj['id']] = meta
                    flush()
        except Exception as e:  # noqa: BLE001 - raised again below, after the manifest
            # What earlier groups copied is kept, so it is named too: a restore reads manifests.
            if not index['objects']:
                raise
            stopped = e

        def _manifest_sha(obj: dict) -> str | None:
            if obj['id'] in fetched and fetched[obj['id']].get('sha256'):
                return fetched[obj['id']]['sha256']
            ver_meta = index['objects'].get(obj['id'], {}).get('versions', {}).get(object_version(obj), {})
            return ver_meta.get('sha256')

        # The manifest names every object the listing holds at this moment, with
        # the version the target now has. sha256 is persisted into index.json on
        # every flush() and carried into the manifest for both newly copied and
        # previously indexed objects so interrupted/resumed runs never lose digests.
        manifest = {
            'format': MANIFEST_FORMAT,
            'taken_at': utc_stamp(),
            'buckets': buckets,
            'objects': [
                {
                    'id': o['id'], 'bucket': o['bucket'], 'name': o['name'], 'version': object_version(o),
                    'size': o.get('size'), 'mimetype': o.get('mimetype'), 'cache_control': o.get('cache_control'),
                    **({'sha256': sha} if (sha := _manifest_sha(o)) else {}),
                }
                for o in listing
                if (not only_buckets or o['bucket'] in only_buckets)
                and object_version(o) in index['objects'].get(o['id'], {}).get('versions', {})
            ],
        }
        mstage = work / 'mstage'
        encrypt_bytes(json.dumps(manifest, sort_keys=True).encode(), mstage / 'manifests' / f'{manifest["taken_at"]}.json.gpg',
                      recipient_file, gnupghome)
        try:
            target.ship(mstage)
        except Exception as e:  # noqa: BLE001
            raise (stopped or e)
        if stopped:
            raise stopped
        summary = {
            'listed': len(listing), 'planned': len(todo), 'copied': len(fetched), 'vanished': len(vanished),
            'failed': len(failed), 'failed_ids': failed[:50], 'manifest': manifest['taken_at'],
            'in_manifest': len(manifest['objects']), 'left': left,
        }
        if not failed and not left:
            target.write_text('last-success', manifest['taken_at'] + '\n')
        return summary
    finally:
        shutil.rmtree(work, ignore_errors=True)


# --------------------------------------------------------------------------- room left


USUAL_HOST_BYTES_A_DAY = 1024 ** 3


def space_reading(listing: Iterable[dict], free: int, floor_bytes: int = DEFAULT_FLOOR_BYTES,
                  now: dt.datetime | None = None) -> dict:
    """How many days the target has before the copy must refuse, at the pace files arrive now.

    WHY (2026-12-28). A 170 GB bucket took the host from 247 to 90 GiB free in two
    days and nothing said so: the first sign would have been the copy refusing at the
    floor. Under a month of room is a warning, under a week is critical.

    PACE, NOT A TOTAL (2027-01-01). Room used to be compared with everything added in
    the last 7 and 30 days. One upload of films on December 27 to 29 then read as
    "less than a week of room left" for a week, and would have read as less than a
    month until January 28, while free space had not moved for four days. The pace is
    the largest of four: the last three days (a bulk upload in progress is seen the
    same night), the middle day of the last thirty (the usual pace, which one upload
    cannot move), the thirty days without their fullest seven (uploads that come back,
    such as one a week: the middle day of those is empty, and between two of them the
    last three days are too), and USUAL_HOST_BYTES_A_DAY (what everything on this host
    took in December, uploads or not)."""
    now = now or dt.datetime.now(dt.timezone.utc)
    rows = [(dt.datetime.fromisoformat(o['updated_at']), int(o.get('size') or 0), o['bucket']) for o in listing]
    if not rows:
        raise RuntimeError('the listing is empty: growth unknown, not zero')

    def added(days: int) -> int:
        return sum(size for at, size, _ in rows if at >= now - dt.timedelta(days=days))

    room, week, month = max(0, free - floor_bytes), added(7), added(30)
    each_day = [added(d + 1) - added(d) for d in range(30)]
    middle = sorted(each_day)
    fullest_week = max(sum(each_day[d:d + 7]) for d in range(24))
    pace = max(added(3) // 3, (middle[14] + middle[15]) // 2, (sum(each_day) - fullest_week) // 23,
               USUAL_HOST_BYTES_A_DAY)
    by_bucket: dict[str, int] = {}
    for at, size, bucket in rows:
        if at >= now - dt.timedelta(days=30):
            by_bucket[bucket] = by_bucket.get(bucket, 0) + size
    biggest = max(by_bucket, key=by_bucket.__getitem__) if by_bucket else None
    return {
        'level': 'critical' if room < 7 * pace else 'warning' if room < 30 * pace else 'ok',
        'free_bytes': free, 'floor_bytes': floor_bytes, 'room_bytes': room,
        'pace_bytes_a_day': pace, 'added_7d_bytes': week, 'added_30d_bytes': month,
        'biggest_bucket': biggest, 'biggest_bucket_30d_bytes': by_bucket.get(biggest, 0),
    }


# --------------------------------------------------------------------------- restore


def load_manifests(source: Path, gnupghome: str | None, passphrase_file: str | None, upto: str | None):
    files = sorted((source / 'manifests').glob('*.json.gpg'))
    if upto and upto != 'latest':
        files = [f for f in files if f.name.split('.')[0] <= upto]
    if not files:
        raise RuntimeError('no manifest at or before the requested point')
    sha_by_version: dict[tuple[str, str], str] = {}
    chosen = None
    for f in files:
        m = json.loads(decrypt_bytes(f, gnupghome, passphrase_file))
        if m.get('format') != MANIFEST_FORMAT:
            raise RuntimeError(f'unknown manifest format in {f.name}')
        for o in m['objects']:
            if o.get('sha256'):
                sha_by_version[(o['id'], o['version'])] = o['sha256']
        chosen = m
    # Also recover digests persisted in index.json (e.g. from flushed batches
    # of a prior run) without overriding a manifest-recorded digest.
    index_path = source / 'index.json'
    if index_path.is_file():
        try:
            idx = json.loads(index_path.read_text(encoding='utf-8'))
            for oid, entry in idx.get('objects', {}).items():
                for ver, meta in (entry.get('versions') or {}).items():
                    if isinstance(meta, dict) and meta.get('sha256'):
                        sha_by_version.setdefault((oid, ver), meta['sha256'])
        except Exception:  # noqa: BLE001
            pass
    return chosen, sha_by_version


def run_restore(*, source: Path, api: StorageApi, gnupghome: str | None, passphrase_file: str | None,
                manifest: str = 'latest', buckets: set[str] | None = None, prefix: str | None = None,
                overwrite: bool = False, create_buckets: bool = False, apply: bool = False,
                allow_legacy_missing_sha256: bool = False,
                log: Callable[[str], None] = print) -> dict:
    m, shas = load_manifests(source, gnupghome, passphrase_file, manifest)
    selected = [
        o for o in m['objects']
        if (not buckets or o['bucket'] in buckets) and (not prefix or o['name'].startswith(prefix))
    ]
    log(f'manifest {m["taken_at"]}: {len(selected)} object(s) selected')
    counts = {'restored': 0, 'present': 0, 'would_restore': 0, 'refused': 0, 'missing_blob': 0}
    if create_buckets:
        for b in m['buckets']:
            if (not buckets or b['id'] in buckets) and not api.bucket_exists(b['id']):
                log(f'bucket {b["id"]} is missing' + ('; creating it' if apply else ' (would create)'))
                if apply:
                    api.create_bucket(b)
    for o in selected:
        blob = source / blob_relpath(o['id'], o['version'])
        if not blob.exists():
            counts['missing_blob'] += 1
            log(f'no blob for object {o["id"]} version {o["version"]}')
            continue
        if not overwrite and api.exists(o['bucket'], o['name']):
            counts['present'] += 1
            continue
        data = decrypt_bytes(blob, gnupghome, passphrase_file)
        want = shas.get((o['id'], o['version']))
        if not want and not allow_legacy_missing_sha256:
            counts['refused'] += 1
            log(
                f'REFUSED object {o["id"]}: missing sha256 digest in manifest/index '
                '(pass --allow-legacy-missing-sha256 to permit legacy size-only check)'
            )
            continue
        if (want and hashlib.sha256(data).hexdigest() != want) or (o.get('size') is not None and len(data) != int(o['size'])):
            counts['refused'] += 1
            log(f'REFUSED object {o["id"]}: bytes do not match the manifest')
            continue
        if not apply:
            counts['would_restore'] += 1
            continue
        api.put_object(o['bucket'], o['name'], data, o.get('mimetype'), o.get('cache_control'), upsert=overwrite)
        counts['restored'] += 1
    return counts


# --------------------------------------------------------------------------- cli


def main(argv: list[str] | None = None) -> int:
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, _handle_sigterm)
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('listing-sql', help='print the storage.objects listing SELECT')
    sub.add_parser('buckets-sql', help='print the storage.buckets listing SELECT')

    b = sub.add_parser('backup')
    b.add_argument('--listing', required=True, type=Path)
    b.add_argument('--buckets', required=True, type=Path)
    b.add_argument('--recipient-file', required=True)
    b.add_argument('--only-bucket', action='append', default=[])
    b.add_argument('--local-target', type=Path)
    b.add_argument('--host')
    b.add_argument('--ssh-key-file')
    b.add_argument('--known-hosts')
    b.add_argument('--remote-root', default='/var/lib/club-arena-storage-backup/current')
    b.add_argument('--batch-bytes', type=int, default=DEFAULT_BATCH_BYTES)
    b.add_argument('--floor-bytes', type=int, default=DEFAULT_FLOOR_BYTES)
    b.add_argument('--workers', type=int, default=6)
    b.add_argument('--max-seconds', type=float, default=DEFAULT_MAX_SECONDS,
                   help='start no further group after this long; the rest waits for the next run')
    b.add_argument('--summary', type=Path)

    sp = sub.add_parser('space', help='print the room left on the target as one JSON line; copies nothing')
    sp.add_argument('--listing', required=True, type=Path)
    sp.add_argument('--host', required=True)
    sp.add_argument('--ssh-key-file', required=True)
    sp.add_argument('--known-hosts', required=True)
    sp.add_argument('--remote-root', default='/var/lib/club-arena-storage-backup/current')

    r = sub.add_parser('restore')
    r.add_argument('--source', required=True, type=Path, help='local copy of the backup directory')
    r.add_argument('--manifest', default='latest', help='latest, or a stamp YYYYMMDDTHHMMSSZ (restore as of then)')
    r.add_argument('--bucket', action='append', default=[])
    r.add_argument('--prefix')
    r.add_argument('--overwrite', action='store_true', help='replace objects that exist (default: missing only)')
    r.add_argument('--create-buckets', action='store_true')
    r.add_argument('--passphrase-file')
    r.add_argument('--apply', action='store_true', help='write to Storage; without it nothing is written')
    r.add_argument(
        '--allow-legacy-missing-sha256',
        action='store_true',
        help='permit size-only restore for legacy manifests lacking a sha256 digest (fail-closed by default)',
    )

    a = ap.parse_args(argv)
    if a.cmd == 'listing-sql':
        print(LISTING_SQL)
        return 0
    if a.cmd == 'buckets-sql':
        print(BUCKETS_SQL)
        return 0
    if a.cmd == 'space':
        free = SshTarget(a.host, a.ssh_key_file, a.known_hosts, a.remote_root).free_bytes()
        print(json.dumps(space_reading(read_jsonl(a.listing), free), sort_keys=True))
        return 0

    url = os.environ.get('SUPABASE_URL', '')
    key = os.environ.get('SUPABASE_SERVICE_ROLE_KEY', '')
    if not url or not key:
        print('refusing: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in the environment '
              '(never read from an env file)', file=sys.stderr)
        return 2
    api = StorageApi(url, key)

    if a.cmd == 'backup':
        if a.local_target:
            target = LocalTarget(a.local_target)
        elif a.host and a.ssh_key_file and a.known_hosts:
            target = SshTarget(a.host, a.ssh_key_file, a.known_hosts, a.remote_root)
        else:
            print('refusing: give --local-target, or --host with --ssh-key-file and --known-hosts', file=sys.stderr)
            return 2
        summary = run_backup(
            listing=read_jsonl(a.listing), buckets=read_jsonl(a.buckets), target=target, api=api,
            recipient_file=a.recipient_file, only_buckets=set(a.only_bucket) or None,
            batch_bytes=a.batch_bytes, floor_bytes=a.floor_bytes, workers=a.workers,
            max_seconds=a.max_seconds,
        )
        print(json.dumps(summary, sort_keys=True))
        if a.summary:
            a.summary.write_text(json.dumps(summary, sort_keys=True))
        return 1 if summary['failed'] or summary['left'] else 0

    counts = run_restore(
        source=a.source, api=api, gnupghome=os.environ.get('GNUPGHOME'), passphrase_file=a.passphrase_file,
        manifest=a.manifest, buckets=set(a.bucket) or None, prefix=a.prefix, overwrite=a.overwrite,
        create_buckets=a.create_buckets, apply=a.apply,
        allow_legacy_missing_sha256=a.allow_legacy_missing_sha256,
    )
    print(json.dumps(counts, sort_keys=True))
    return 1 if counts['refused'] or counts['missing_blob'] else 0


if __name__ == '__main__':
    sys.exit(main())
