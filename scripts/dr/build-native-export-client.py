#!/usr/bin/env python3
"""Build and qualify the PG17 read-only export client in explicit owned scratch.

No engine image, production installation, release dispatch or credentials are
involved. The maintained native transformation retains upstream object selection
and archive serialization and batches only function and sequence metadata reads.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
ARCHIVE_SHA = 'dd27f2b3c59e73ed14aa3324901242bf69a032a6347805f274e6260322d42979'
URL = 'https://ftp.postgresql.org/pub/source/v17.11/postgresql-17.11.tar.bz2'


def _has_mounted_external_ancestor(directory, floor):
    current = directory
    while True:
        if current.is_mount():
            return True
        if current == floor or current.parent == current:
            return False
        current = current.parent


def _handle_sigterm(_signum, _frame):
    raise SystemExit(143)


def _stop_process(proc):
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


def _atomic_write_text(path, content):
    tmp = path.with_name(path.name + '.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            tmp.unlink()
        except FileNotFoundError:
            pass
        raise


def owned_parent(path):
    path = Path(path).absolute()
    external_root = Path('/Volumes/SmarterWork/agent-work')
    in_external = path.is_relative_to(external_root)
    runner = os.environ.get('RUNNER_TEMP')
    in_runner = bool(
        os.environ.get('GITHUB_ACTIONS') == 'true'
        and runner
        and path.is_relative_to(Path(runner).absolute())
    )
    if not (in_external or in_runner) or not path.is_dir() or path.resolve() != path:
        raise RuntimeError('Explicit owned external or provider scratch is required')
    if in_external and not in_runner and not _has_mounted_external_ancestor(path, external_root.parent):
        raise RuntimeError('Authorized external scratch volume is not mounted')
    return path


def download_verified_archive(work, url=URL, expected_sha=ARCHIVE_SHA, max_bytes=64 * 1024 * 1024):
    archive = work / 'postgresql-17.11.tar.bz2'
    partial = work / 'postgresql-17.11.tar.bz2.partial'
    hasher = hashlib.sha256()
    try:
        with urllib.request.urlopen(url, timeout=30) as response:
            fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'wb') as target:
                size = 0
                while block := response.read(1024 * 1024):
                    size += len(block)
                    if size > max_bytes:
                        raise RuntimeError('Pinned source exceeds its bounded download size')
                    hasher.update(block)
                    target.write(block)
                target.flush()
                os.fsync(target.fileno())
        if hasher.hexdigest() != expected_sha:
            raise RuntimeError('Pinned PostgreSQL source checksum differs')
        os.replace(partial, archive)
    except BaseException:
        try:
            partial.unlink()
        except FileNotFoundError:
            pass
        raise
    return archive


def resolve_pkg_config_flags(environment):
    """Query pkg-config for libzstd/openssl build flags.

    On Ubuntu Linux, headers in /usr/include and libs in default system paths
    legitimately exit 0 with empty stdout for --cflags and --libs-only-L.
    Rely on pkg-config's exit code to detect missing packages rather than
    rejecting empty flag output.
    """
    for variable, flag in [('CPPFLAGS', '--cflags'), ('LDFLAGS', '--libs-only-L')]:
        try:
            value = subprocess.run(
                ['pkg-config', flag, 'libzstd', 'openssl'],
                check=True, capture_output=True, text=True, timeout=15,
            )
        except subprocess.CalledProcessError as err:
            raise RuntimeError(
                'pkg-config failed for libzstd/openssl (' + variable + ')'
            ) from err
        environment[variable] = value.stdout.strip()


def build(args):
    parent = owned_parent(args.scratch)
    if not Path(args.pg_bin).is_dir():
        raise RuntimeError('PostgreSQL binary directory does not exist: ' + str(args.pg_bin))
    # Socket fixtures must also stay in owned storage and fit native limits.
    if len(str(parent).encode()) > 74:
        raise RuntimeError('Use a shorter owned scratch path for native socket qualification')
    work = Path(tempfile.mkdtemp(prefix='dr-client-', dir=parent))
    archive = download_verified_archive(work)
    with tarfile.open(archive, 'r:bz2') as source:
        source.extractall(work, filter='data')
    tree = work / 'postgresql-17.11'
    prefix = work / 'client'
    environment = dict(os.environ)

    def run(command, name, cwd=tree, env=environment, timeout=180):
        with (work / (name + '.log')).open('xb') as log:
            proc = subprocess.Popen([str(arg) for arg in command], cwd=cwd, env=env,
                                    stdout=log, stderr=subprocess.STDOUT)
            try:
                returncode = proc.wait(timeout=timeout)
            except BaseException:
                _stop_process(proc)
                raise
            finally:
                _stop_process(proc)
        if returncode:
            raise RuntimeError('Native client stage failed: ' + name)

    transformation = ROOT / 'scripts/verification-harness/leaderboard-native-function-batch.mjs'
    native_source = tree / 'src/bin/pg_dump/pg_dump.c'
    patched = work / 'pg_dump-batched.c'
    run(['node', transformation, native_source, patched], 'transform')
    os.replace(patched, native_source)
    # Scoped pkg-config directories avoid shadowing the native source's own
    # pg_config headers with an unrelated Homebrew/PostgreSQL installation.
    resolve_pkg_config_flags(environment)
    run(['./configure', '--prefix=' + str(prefix), '--without-icu', '--without-readline',
         '--with-zstd', '--with-ssl=openssl'], 'configure')
    run(['make', '-C', 'src/backend', 'generated-headers'], 'headers')
    # The targeted upstream recursive make can race its shared libpgport
    # archives under -j. Build this small client sequentially, not a whole server.
    run(['make', '-C', 'src/bin/pg_dump', 'pg_dump'], 'compile')
    run(['make', '-C', 'src/interfaces/libpq', 'install'], 'private-libpq')
    client = tree / 'src/bin/pg_dump/pg_dump'
    test_env = dict(environment, PG_BIN=args.pg_bin, TMPDIR=str(work),
                    NATIVE_PG_SOCKET_ROOT=str(parent), NATIVE_DR_PG_DUMP=str(client))
    run(['python3', '-B', '-m', 'unittest', 'discover', '-s', 'scripts/ci',
         '-p', 'test_native_supabase_export.py'], 'actual-restore-qualification',
        cwd=ROOT, env=test_env)
    receipt = {
        'client_qualified': True, 'production_restore_qualified': False,
        'client': str(client), 'client_sha256': hashlib.sha256(client.read_bytes()).hexdigest(),
        'upstream_archive_sha256': ARCHIVE_SHA,
        'transformation_sha256': hashlib.sha256(transformation.read_bytes()).hexdigest(),
        'test_sha256': hashlib.sha256((ROOT / 'scripts/ci/test_native_supabase_export.py').read_bytes()).hexdigest(),
        'qualification_log': str(work / 'actual-restore-qualification.log'),
    }
    _atomic_write_text(work / 'qualification.json', json.dumps(receipt, indent=2) + '\n')
    return receipt


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, _handle_sigterm)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scratch', required=True)
    parser.add_argument('--pg-bin', default='/opt/homebrew/bin')
    options = parser.parse_args()
    os.umask(0o077)
    print(json.dumps(build(options)))
