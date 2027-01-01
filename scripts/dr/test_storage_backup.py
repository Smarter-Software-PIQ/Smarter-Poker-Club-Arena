"""Fixture proof for scripts/dr/storage_backup.py (no network, no production).

A fake Supabase Storage API serves a public and a private bucket; the backup
writes to a local target directory with a throwaway gpg key. Run with:
    python3 -B -m unittest discover -s scripts/dr -p test_storage_backup.py
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import storage_backup as sb  # noqa: E402

KEY = 'service-role-fixture'
PRIVATE_SECRET = b'PRIVATE-RECEIPT-BYTES-' + b'x' * 3000
PUBLIC_LOGO = b'\x89PNG logo bytes ' * 50


class FakeStorage:
    def __init__(self):
        self.objects: dict[tuple[str, str], dict] = {}
        self.buckets: dict[str, dict] = {}
        self.gets: list[tuple[str, str]] = []
        self.posts: list[tuple[str, str]] = []
        self.fail_with: dict[tuple[str, str], int] = {}
        self.stream_delays: dict[tuple[str, str], tuple[int, float]] = {}
        self.lock = threading.Lock()

    def put(self, bucket, name, data, mimetype='application/octet-stream', oid=None, updated='2026-12-11T00:00:00Z'):
        prev = self.objects.get((bucket, name))
        self.objects[(bucket, name)] = {
            'id': oid or (prev['id'] if prev else f'{len(self.objects):08d}-0000-4000-8000-000000000000'),
            'data': data, 'mimetype': mimetype, 'etag': hashlib.md5(data).hexdigest(), 'updated_at': updated,
        }

    def listing(self):
        return [
            {'id': o['id'], 'bucket': b, 'name': n, 'etag': o['etag'], 'size': len(o['data']),
             'mimetype': o['mimetype'], 'cache_control': 'max-age=3600', 'updated_at': o['updated_at']}
            for (b, n), o in sorted(self.objects.items())
        ]


def make_handler(store: FakeStorage):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _auth(self):
            ok = self.headers.get('Authorization') == f'Bearer {KEY}' and self.headers.get('apikey') == KEY
            if not ok:
                self.send_response(403)
                self.end_headers()
            return ok

        def _split(self, prefix):
            rest = urllib.parse.unquote(self.path[len(prefix):])
            bucket, _, name = rest.partition('/')
            return bucket, name

        def do_HEAD(self):
            if not self._auth():
                return
            b, n = self._split('/storage/v1/object/authenticated/')
            self.send_response(200 if (b, n) in store.objects else 400)
            self.end_headers()

        def do_GET(self):
            if not self._auth():
                return
            if self.path.startswith('/storage/v1/bucket/'):
                bid = urllib.parse.unquote(self.path[len('/storage/v1/bucket/'):])
                self.send_response(200 if bid in store.buckets else 400)
                self.end_headers()
                return
            b, n = self._split('/storage/v1/object/authenticated/')
            with store.lock:
                store.gets.append((b, n))
            if (b, n) in store.fail_with:
                self.send_response(store.fail_with[(b, n)])
                self.end_headers()
                return
            o = store.objects.get((b, n))
            if not o:
                self.send_response(400)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header('Content-Length', str(len(o['data'])))
            self.end_headers()
            delay = store.stream_delays.get((b, n))
            if delay:
                chunk_size, pause_s = delay
                data = o['data']
                for off in range(0, len(data), chunk_size):
                    self.wfile.write(data[off:off + chunk_size])
                    self.wfile.flush()
                    if pause_s > 0:
                        time.sleep(pause_s)
            else:
                self.wfile.write(o['data'])

        def do_POST(self):
            if not self._auth():
                return
            body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
            if self.path == '/storage/v1/bucket':
                spec = json.loads(body)
                store.buckets[spec['id']] = spec
                self.send_response(200)
                self.end_headers()
                return
            b, n = self._split('/storage/v1/object/')
            if (b, n) in store.objects and self.headers.get('x-upsert') != 'true':
                self.send_response(409)
                self.end_headers()
                return
            store.put(b, n, body, self.headers.get('Content-Type'))
            store.posts.append((b, n))
            self.send_response(200)
            self.end_headers()

    return H


class StorageBackupTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ['no_proxy'] = os.environ['NO_PROXY'] = '127.0.0.1,localhost'
        cls.tmp = Path(tempfile.mkdtemp(prefix='sbtest-'))
        # gpg-agent creates Unix sockets under GNUPGHOME; macOS sun_path is capped at 104 bytes.
        # Keep all backup/restore test data in TMPDIR (cls.tmp) and only shorten GNUPGHOME if needed.
        candidate_gnupg = cls.tmp / 'gnupg'
        if len(str(candidate_gnupg)) > 65:
            cls.gnupg = Path(tempfile.mkdtemp(prefix='sbgpg-', dir='/tmp'))
            os.chmod(cls.gnupg, 0o700)
            cls._gnupg_external = True
        else:
            cls.gnupg = candidate_gnupg
            cls.gnupg.mkdir(mode=0o700)
            cls._gnupg_external = False
        env = {**os.environ, 'GNUPGHOME': str(cls.gnupg)}
        subprocess.run(['gpg', '--batch', '--passphrase', '', '--quick-gen-key', 'Fixture <fixture@example.invalid>',
                        'ed25519', 'sign', 'never'], check=True, env=env, capture_output=True)
        fpr = subprocess.run(['gpg', '--list-keys', '--with-colons'], env=env, capture_output=True, text=True).stdout
        fpr = [l.split(':')[9] for l in fpr.splitlines() if l.startswith('fpr')][0]
        subprocess.run(['gpg', '--batch', '--passphrase', '', '--quick-add-key', fpr, 'cv25519', 'encr', 'never'],
                       check=True, env=env, capture_output=True)
        cls.pub = cls.tmp / 'pub.asc'
        cls.pub.write_bytes(subprocess.run(['gpg', '--armor', '--export', fpr], env=env, capture_output=True, check=True).stdout)

    @classmethod
    def tearDownClass(cls):
        subprocess.run(['gpgconf', '--kill', 'all'], env={**os.environ, 'GNUPGHOME': str(cls.gnupg)}, capture_output=True)
        if getattr(cls, '_gnupg_external', False):
            shutil.rmtree(cls.gnupg, ignore_errors=True)
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self):
        self.store = FakeStorage()
        self.store.buckets = {'club-logos': {'id': 'club-logos', 'public': True},
                              'bankroll-private': {'id': 'bankroll-private', 'public': False}}
        self.store.put('club-logos', 'clubs/abc/logo.png', PUBLIC_LOGO, 'image/png')
        self.store.put('bankroll-private', 'user-1/receipts/r1.jpg', PRIVATE_SECRET, 'image/jpeg')
        self.store.put('bankroll-private', 'user-2/receipts/with space & plus+.jpg', b'second private file', 'image/jpeg')
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.store))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.api = sb.StorageApi(f'http://127.0.0.1:{self.server.server_address[1]}', KEY)
        self.target_dir = Path(tempfile.mkdtemp(prefix='sbtarget-', dir=self.tmp))
        self.target = sb.LocalTarget(self.target_dir)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def backup(self, **kw):
        kw.setdefault('floor_bytes', 0)
        return sb.run_backup(listing=self.store.listing(), buckets=list(self.store.buckets.values()),
                             target=self.target, api=self.api, recipient_file=str(self.pub), log=lambda *_: None,
                             workers=2, **kw)

    def restore(self, **kw):
        return sb.run_restore(source=self.target_dir, api=self.api, gnupghome=str(self.gnupg), passphrase_file=None,
                              log=lambda *_: None, **kw)

    def all_target_bytes(self):
        return b''.join(p.read_bytes() for p in self.target_dir.rglob('*') if p.is_file())

    def test_first_run_copies_everything_and_the_target_holds_no_plaintext_and_no_names(self):
        s = self.backup()
        self.assertEqual((s['listed'], s['copied'], s['failed']), (3, 3, 0))
        blobs = list(self.target_dir.rglob('*.gpg'))
        self.assertEqual(len(blobs), 3 + 1)  # three objects and one manifest
        raw = self.all_target_bytes()
        for needle in (PRIVATE_SECRET[:22], b'second private file', b'PNG logo', b'receipts', b'bankroll-private',
                       b'user-1', b'club-logos'):
            self.assertNotIn(needle, raw, needle)
        for p in self.target_dir.rglob('*'):
            if p.is_file():
                self.assertEqual(p.stat().st_mode & 0o777, 0o600, p)
        self.assertTrue((self.target_dir / 'last-success').exists())

    def test_second_run_copies_only_new_and_changed_objects(self):
        self.backup()
        self.store.gets.clear()
        self.backup()
        self.assertEqual(self.store.gets, [], 'an unchanged object was fetched again')
        self.store.put('bankroll-private', 'user-1/receipts/r1.jpg', b'replaced receipt', 'image/jpeg',
                       updated='2026-12-12T00:00:00Z')
        self.store.put('club-logos', 'clubs/new/logo.png', b'new logo', 'image/png')
        s = self.backup()
        self.assertEqual(s['copied'], 2)
        self.assertEqual(sorted(self.store.gets),
                         [('bankroll-private', 'user-1/receipts/r1.jpg'), ('club-logos', 'clubs/new/logo.png')])
        # the old version of the replaced object is kept, not overwritten
        oid = self.store.objects[('bankroll-private', 'user-1/receipts/r1.jpg')]['id']
        self.assertEqual(len(list((self.target_dir / 'objects' / oid[:2] / oid).glob('*.gpg'))), 2)

    def test_restore_puts_back_deleted_objects_and_a_deleted_bucket_byte_for_byte(self):
        self.backup()
        originals = {k: dict(v) for k, v in self.store.objects.items()}
        del self.store.objects[('bankroll-private', 'user-1/receipts/r1.jpg')]
        del self.store.objects[('bankroll-private', 'user-2/receipts/with space & plus+.jpg')]
        del self.store.buckets['bankroll-private']

        dry = self.restore(create_buckets=True)
        self.assertEqual(dry['would_restore'], 2)
        self.assertEqual(self.store.posts, [], 'a dry run wrote to Storage')
        self.assertNotIn('bankroll-private', self.store.buckets)

        done = self.restore(create_buckets=True, apply=True)
        self.assertEqual((done['restored'], done['present'], done['refused']), (2, 1, 0))
        self.assertFalse(self.store.buckets['bankroll-private']['public'])
        for key, o in originals.items():
            self.assertEqual(self.store.objects[key]['data'], o['data'], key)
            self.assertEqual(self.store.objects[key]['mimetype'], o['mimetype'], key)

    def test_restore_as_of_an_earlier_manifest_brings_back_the_earlier_bytes(self):
        self.backup()
        first = sorted((self.target_dir / 'manifests').glob('*.json.gpg'))[0].name.split('.')[0]
        self.store.put('bankroll-private', 'user-1/receipts/r1.jpg', b'overwritten by mistake', 'image/jpeg',
                       updated='2026-12-12T00:00:00Z')
        import time
        time.sleep(1.1)  # manifests are stamped to the second
        self.backup()
        r = self.restore(manifest=first, buckets={'bankroll-private'}, prefix='user-1/', overwrite=True, apply=True)
        self.assertEqual(r['restored'], 1)
        self.assertEqual(self.store.objects[('bankroll-private', 'user-1/receipts/r1.jpg')]['data'], PRIVATE_SECRET)

    def test_restore_refuses_bytes_that_do_not_match_the_manifest(self):
        self.backup()
        a = self.store.objects[('bankroll-private', 'user-1/receipts/r1.jpg')]
        b = self.store.objects[('bankroll-private', 'user-2/receipts/with space & plus+.jpg')]
        pa = self.target_dir / sb.blob_relpath(a['id'], sb.object_version({**a, 'bucket': 'bankroll-private', 'name': 'user-1/receipts/r1.jpg', 'size': len(a['data'])}))
        pb = self.target_dir / sb.blob_relpath(b['id'], sb.object_version({**b, 'bucket': 'bankroll-private', 'name': 'user-2/receipts/with space & plus+.jpg', 'size': len(b['data'])}))
        shutil.copyfile(pb, pa)  # a swapped blob decrypts fine but is the wrong file
        del self.store.objects[('bankroll-private', 'user-1/receipts/r1.jpg')]
        r = self.restore(apply=True)
        self.assertEqual(r['refused'], 1)
        self.assertNotIn(('bankroll-private', 'user-1/receipts/r1.jpg'), self.store.objects)

    def test_a_failed_fetch_turns_the_run_red_and_a_vanished_object_does_not(self):
        self.store.fail_with[('club-logos', 'clubs/abc/logo.png')] = 500
        listing = self.store.listing()
        listing.append({**listing[0], 'id': '99999999-0000-4000-8000-000000000000', 'name': 'gone.jpg'})
        s = sb.run_backup(listing=listing, buckets=[], target=self.target, api=self.api,
                          recipient_file=str(self.pub), log=lambda *_: None, floor_bytes=0)
        self.assertEqual((s['failed'], s['vanished'], s['copied']), (1, 1, 2))
        self.assertFalse((self.target_dir / 'last-success').exists())
        # the failed object is retried by the next run, the copied ones are not
        self.store.fail_with.clear()
        self.store.gets.clear()
        s2 = self.backup()
        self.assertEqual(self.store.gets, [('club-logos', 'clubs/abc/logo.png')])
        self.assertEqual(s2['failed'], 0)

    def test_the_target_floor_refuses_before_anything_is_written(self):
        with self.assertRaises(RuntimeError):
            self.backup(floor_bytes=10 ** 18)
        self.assertFalse((self.target_dir / 'index.json').exists())
        self.assertEqual(list(self.target_dir.rglob('*.gpg')), [])

    def grow(self, films=6):
        """One bucket far larger than all the others together (academy-films, 2026-12-27)."""
        for i in range(films):
            self.store.put('academy-films', f'film-{i}.mp4', bytes([i]) * 4000, 'video/mp4')
        self.store.put('social-media', 'clip.mp4', b'a player clip' * 400, 'video/mp4')

    def restorable(self):
        manifest, _ = sb.load_manifests(self.target_dir, str(self.gnupg), None, None)
        return {(o['bucket'], o['name']) for o in manifest['objects']}

    def test_nothing_is_fetched_while_an_earlier_group_still_fills_the_disk(self):
        self.grow()
        held = []
        gets = self.store.gets

        class Slow(sb.LocalTarget):
            def ship(self, stage):
                before = len(gets)
                time.sleep(0.15)  # the 2026-12-27 transfer took an hour and the downloads went on
                held.append(sum(p.stat().st_size for p in stage.rglob('*.gpg')))
                if len(gets) != before:
                    raise AssertionError('objects were fetched during a transfer')
                super().ship(stage)

        self.target = Slow(self.target_dir)
        s = self.backup(batch_bytes=8000)
        self.assertEqual((s['copied'], s['left'], s['failed']), (10, 0, 0))
        self.assertGreaterEqual(len(held), 4)
        self.assertLess(max(held), 12000)

    def test_a_bucket_that_grew_overnight_waits_behind_the_others(self):
        self.grow()
        order = [o['bucket'] for g in sb.in_groups(self.store.listing(), 8000) for o in g]
        self.assertEqual(order[-6:], ['academy-films'] * 6)
        self.assertEqual(sum(len(g) for g in sb.in_groups(self.store.listing(), 1)), 10, 'one too large goes alone')

    def test_a_run_out_of_time_or_room_still_names_what_it_copied(self):
        self.grow()

        class Slow(sb.LocalTarget):
            def ship(self, stage):
                time.sleep(0.6)
                super().ship(stage)

        self.target = Slow(self.target_dir)
        s = self.backup(batch_bytes=6000, max_seconds=0.5)
        self.assertGreater(s['left'], 0)
        self.assertEqual(s['copied'] + s['left'], 10)
        self.assertEqual(len(self.restorable()), s['copied'])
        self.assertFalse((self.target_dir / 'last-success').exists(), 'an unfinished copy is not a success')

        time.sleep(1.1)  # a manifest is named by its second

        class Full(sb.LocalTarget):
            room = 2

            def free_bytes(self):
                self.room -= 1
                return 10 ** 9 if self.room >= 0 else 0

        self.target = Full(self.target_dir)
        with self.assertRaisesRegex(RuntimeError, 'floor'):
            self.backup(batch_bytes=6000, floor_bytes=1)
        self.assertGreater(len(self.restorable()), s['copied'])
        self.assertIn(('bankroll-private', 'user-1/receipts/r1.jpg'), self.restorable())
        self.target = sb.LocalTarget(self.target_dir)
        self.assertEqual(self.backup()['in_manifest'], 10)

    def test_the_room_left_is_judged_by_what_was_added(self):
        now = sb.dt.datetime(2026, 12, 28, 14, tzinfo=sb.dt.timezone.utc)
        gib = 1024 ** 3
        row = lambda days, size, bucket='images': {  # noqa: E731
            'bucket': bucket, 'size': size, 'updated_at': (now - sb.dt.timedelta(days=days)).isoformat()}
        read = lambda listing, free: sb.space_reading(listing, free * gib, now=now)  # noqa: E731
        films = row(1, 170_540_000_000, 'academy-films')
        usual = [row(d, gib) for d in range(1, 90)]
        # December 28 as read: 90 GiB free after the films arrived.
        got = read([films, *usual], 90)
        self.assertEqual((got['level'], got['room_bytes'], got['biggest_bucket']),
                         ('critical', 50 * gib, 'academy-films'))
        # December 26: about 1 GiB a day, 248 GiB free.
        self.assertEqual(read(usual, 248)['level'], 'ok')
        # At the usual pace the warning comes about a month before the floor.
        self.assertEqual([read(usual, 40 + n)['level'] for n in (31, 29, 8, 6)],
                         ['ok', 'warning', 'warning', 'critical'])
        # January 1, 2027 as read: the films came three to five days ago and 71 GiB has not moved since.
        late = [row(4, 128 * gib, 'academy-films'), row(5, 50 * gib, 'academy-films')]
        quiet = [row(d, gib // 20) for d in range(1, 90)]
        self.assertEqual(read([*late, *quiet], 72)['level'], 'ok')
        # An upload every week is a pace, also on the days between two of them: 150 GiB in 23 days.
        weekly = [row(d, 50 * gib, 'academy-films') for d in (4, 11, 18, 25)]
        self.assertEqual([read([*weekly, *quiet], 40 + n)['level'] for n in (200, 100, 32)],
                         ['ok', 'warning', 'critical'])
        # Uploads that stop do not hide a host that fills for another reason.
        self.assertEqual([read(quiet, 40 + n)['level'] for n in (29, 6)], ['warning', 'critical'])
        # Under the floor there is no room, never a negative one.
        self.assertEqual((read(usual, 12)['room_bytes'], read(usual, 12)['level']), (0, 'critical'))
        with self.assertRaises(RuntimeError):
            read([], 248)

    def test_the_ssh_target_is_pinned_to_its_directory_and_fails_closed(self):
        with self.assertRaises(ValueError):
            sb.SshTarget('192.0.2.1', '/k', '/kh', '/var/lib/club-arena-standby')
        t = sb.SshTarget('192.0.2.1', '/k', '/kh', '/var/lib/club-arena-storage-backup/current')
        for opt in ('BatchMode=yes', 'IdentitiesOnly=yes', 'ConnectTimeout=15', 'StrictHostKeyChecking=yes'):
            self.assertIn(opt, t.ssh_opts)
        self.assertEqual(t.ssh_opts[:2], ['-i', '/k'])

    def test_object_ids_cannot_escape_the_target(self):
        with self.assertRaises(ValueError):
            sb.blob_relpath('../../etc/passwd', 'v')

    def test_multi_batch_concurrent_backup_never_ships_partial_or_missing_blobs(self):
        self.store.objects.clear()
        expected: dict[tuple[str, str], bytes] = {}
        for i in range(28):
            bucket = 'bankroll-private' if i % 2 == 0 else 'club-logos'
            name = f'concurrent/batch-{i:02d}/item-{i:02d}.bin'
            # Distinct payloads between 190 and 460 bytes so batch_bytes=512 triggers many flushes.
            payload = (f'obj-{i:02d}:'.encode() + bytes((i * 17 + j) % 251 for j in range(180 + (i % 7) * 40)))
            oid = f'{i + 100:08d}-0000-4000-8000-000000000000'
            self.store.put(bucket, name, payload, 'application/octet-stream', oid=oid)
            # Staggered multi-chunk streaming forces worker encryption to overlap with flush().
            self.store.stream_delays[(bucket, name)] = (48, 0.004 * ((i % 5) + 1))
            expected[(bucket, name)] = payload

        gnupghome = str(self.gnupg)
        parent_test = self

        class ObservingTarget(sb.LocalTarget):
            def __init__(self, root: Path):
                super().__init__(root)
                self.object_ship_batches = 0
                self.shipped_blobs = 0
                self.problems: list[str] = []

            def ship(self, stage: Path) -> None:
                before = sorted(p.relative_to(stage) for p in stage.rglob('*') if p.is_file())
                is_object_batch = any(str(rel).startswith('objects/') for rel in before)
                if is_object_batch:
                    self.object_ship_batches += 1
                    # Pause briefly while other workers remain active to expose any shared-stage race.
                    time.sleep(0.015)
                for rel in before:
                    src = stage / rel
                    if not src.exists():
                        self.problems.append(f'disappeared during ship: {rel}')
                        continue
                    try:
                        sb.decrypt_bytes(src, gnupghome, None)
                    except Exception as exc:  # noqa: BLE001
                        self.problems.append(f'partial/corrupt blob during ship {rel}: {exc}')
                after = sorted(p.relative_to(stage) for p in stage.rglob('*') if p.is_file())
                if before != after:
                    self.problems.append(f'stage mutated during ship: before={len(before)} after={len(after)}')
                super().ship(stage)
                if is_object_batch:
                    self.shipped_blobs += len(before)

            def write_text(self, rel: str, text: str) -> None:
                super().write_text(rel, text)
                if rel == 'index.json':
                    idx = json.loads(text)
                    for oid, entry in idx.get('objects', {}).items():
                        for ver in entry.get('versions', {}):
                            blob = self.root / sb.blob_relpath(oid, ver)
                            if not blob.is_file():
                                self.problems.append(f'index.json recorded unshipped blob {oid}/{ver}')

        obs = ObservingTarget(self.target_dir)
        s = sb.run_backup(
            listing=self.store.listing(),
            buckets=list(self.store.buckets.values()),
            target=obs,
            api=self.api,
            recipient_file=str(self.pub),
            batch_bytes=512,
            floor_bytes=0,
            workers=6,
            log=lambda *_: None,
        )
        parent_test.assertEqual(obs.problems, [])
        parent_test.assertGreaterEqual(obs.object_ship_batches, 3, 'expected multiple concurrent batch flushes')
        parent_test.assertEqual(obs.shipped_blobs, len(expected))
        parent_test.assertEqual((s['listed'], s['copied'], s['failed'], s['in_manifest']),
                                (len(expected), len(expected), 0, len(expected)))

        # Wipe Storage and prove every single object restores byte-for-byte with sha256 verification.
        self.store.objects.clear()
        self.store.stream_delays.clear()
        r = self.restore(apply=True)
        self.assertEqual((r['restored'], r['present'], r['refused'], r['missing_blob']),
                         (len(expected), 0, 0, 0))
        self.assertEqual(len(self.store.objects), len(expected))
        for key, want_bytes in expected.items():
            got = self.store.objects[key]['data']
            self.assertEqual(hashlib.sha256(got).hexdigest(), hashlib.sha256(want_bytes).hexdigest(), key)
            self.assertEqual(got, want_bytes, key)

    def test_flush_persists_sha256_in_index_and_restore_refuses_missing_sha256_by_default(self):
        # D1-1 regression proof: flush() persists sha256 into index.json so a
        # resumed run carries sha256 into the new manifest even when blobs were
        # copied in an earlier interrupted run, and run_restore() fails closed
        # when no sha256 digest exists unless allow_legacy_missing_sha256=True.
        payload = b'voice-clip-payload-with-digest-proof'
        want_sha = hashlib.sha256(payload).hexdigest()
        self.store.buckets['academy-voice'] = {'id': 'academy-voice', 'public': False}
        self.store.put('academy-voice', 'lesson/clip-1.mp3', payload, 'audio/mpeg')
        oid = self.store.objects[('academy-voice', 'lesson/clip-1.mp3')]['id']
        self.backup(only_buckets={'academy-voice'}, batch_bytes=1)

        idx = json.loads((self.target_dir / 'index.json').read_text(encoding='utf-8'))
        versions = idx['objects'][oid]['versions']
        self.assertEqual(len(versions), 1)
        ver, ver_meta = next(iter(versions.items()))
        self.assertEqual(ver_meta.get('sha256'), want_sha)

        # Simulate an interrupted first run: delete all manifests while keeping
        # blobs and index.json, then run a resumed backup. The resumed run skips
        # re-copying the object (already in index.json) yet STILL emits sha256
        # into its manifest.
        for mf in (self.target_dir / 'manifests').glob('*.json.gpg'):
            mf.unlink()
        s2 = self.backup(only_buckets={'academy-voice'})
        self.assertEqual(s2['copied'], 0)
        self.assertEqual(s2['in_manifest'], 1)
        m, shas = sb.load_manifests(self.target_dir, str(self.gnupg), None, 'latest')
        self.assertEqual(m['objects'][0]['id'], oid)
        self.assertEqual(m['objects'][0].get('sha256'), want_sha)
        self.assertEqual(shas.get((oid, ver)), want_sha)

        # Now strip sha256 from both manifest and index.json to model a legacy
        # pre-fix backup; restore MUST refuse by default, and allow only with
        # allow_legacy_missing_sha256=True.
        del idx['objects'][oid]['versions'][ver]['sha256']
        (self.target_dir / 'index.json').write_text(json.dumps(idx, sort_keys=True), encoding='utf-8')
        m['objects'][0].pop('sha256', None)
        for mf in (self.target_dir / 'manifests').glob('*.json.gpg'):
            mf.unlink()
        sb.encrypt_bytes(
            json.dumps(m, sort_keys=True).encode(),
            self.target_dir / 'manifests' / f'{m["taken_at"]}.json.gpg',
            str(self.pub),
            str(self.gnupg),
        )
        del self.store.objects[('academy-voice', 'lesson/clip-1.mp3')]
        refused = self.restore(buckets={'academy-voice'}, apply=True)
        self.assertEqual((refused['restored'], refused['refused']), (0, 1))
        self.assertNotIn(('academy-voice', 'lesson/clip-1.mp3'), self.store.objects)

        allowed = self.restore(buckets={'academy-voice'}, apply=True, allow_legacy_missing_sha256=True)
        self.assertEqual((allowed['restored'], allowed['refused']), (1, 0))
        self.assertEqual(self.store.objects[('academy-voice', 'lesson/clip-1.mp3')]['data'], payload)

    def test_a_copy_with_no_fingerprint_is_read_again_until_a_restore_accepts_it(self):
        # 2026-12-28: 5,103 recordings were held without one and skipped for sixteen days.
        self.backup()
        index = self.target_dir / 'index.json'
        idx = json.loads(index.read_text(encoding='utf-8'))
        oid = self.store.objects[('club-logos', 'clubs/abc/logo.png')]['id']
        for meta in idx['objects'][oid]['versions'].values():
            del meta['sha256']
        index.write_text(json.dumps(idx), encoding='utf-8')
        for mf in (self.target_dir / 'manifests').glob('*.gpg'):
            mf.unlink()
        self.assertEqual(self.backup()['copied'], 1)
        self.assertEqual(self.backup()['copied'], 0)
        del self.store.objects[('club-logos', 'clubs/abc/logo.png')]
        back = self.restore(buckets={'club-logos'}, apply=True)
        self.assertEqual((back['restored'], back['refused']), (1, 0))
        self.assertEqual(self.store.objects[('club-logos', 'clubs/abc/logo.png')]['data'], PUBLIC_LOGO)

    def test_cli_refuses_without_credentials_in_the_environment(self):
        env = {k: v for k, v in os.environ.items() if k not in ('SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY')}
        r = subprocess.run([sys.executable, '-B', str(Path(sb.__file__)), 'restore', '--source', str(self.target_dir)],
                           env=env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)
        self.assertIn('refusing', r.stderr)


if __name__ == '__main__':
    unittest.main()
