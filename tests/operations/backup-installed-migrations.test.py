"""A Backup copy is certified by the migrations it holds, never by a clock.

The incident (2026-11-08): Backup 42519319251 restored its copy at 20:38:05Z.
Migration 20261108193515 merged at 20:36:58Z and installed in production at
20:38:11Z, six seconds after the restore, so the copy lacked it. The old rules
compared the commit time with the restore time and called the copy fresh.
Run 42521781581 exported 21:37:58Z-21:42:51Z while 20261108210509 installed
at 21:38:56Z, and lacked it too: its smarter_private.weekly_payout_next_round()
hashed 86c572334023dd7a9231704cfc14868a against production's
332b762a004a779e32dc3fd2d1aef60d.

The contents are the Backup export's own schema evidence (#10113,
server/standby/schema-evidence.py), consumed by
server/scripts/engine-release-installed-migrations.py.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
for _git_hook_var in (
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_COMMON_DIR',
    'GIT_PREFIX',
):
    os.environ.pop(_git_hook_var, None)


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


im = load('installed', 'server/scripts/engine-release-installed-migrations.py')
se = load('schema_evidence', 'server/standby/schema-evidence.py')
sel = load('selector', 'scripts/ci/select-daily-engine.py')
sel.installed = lambda: im
_required, _windows, _superseded = {}, {}, {}
_real_required_by, _real_window_versions = im.required_by, im.window_versions
_real_superseded_versions, _real_git = im.superseded_versions, im.git
_HEX40_RE = re.compile(r'^[0-9a-f]{40}$')
_SINCE_HOURS_RE = re.compile(r'^--since=(\d+)\s+hours\s+ago$')
_local_commits = {}
_prefetched_migration_trees = set()


def _is_root_repo(repo):
    try:
        return Path(repo).resolve() == ROOT
    except OSError:
        return False


def _commit_present_locally(sha):
    if sha in _local_commits:
        return _local_commits[sha]
    check = subprocess.run(
        ['git', '-C', str(ROOT), 'cat-file', '-e', f'{sha}^{{commit}}'],
        capture_output=True,
        timeout=15,
        env={**os.environ, 'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_NO_LAZY_FETCH': '1'},
    )
    ok = check.returncode == 0
    if ok:
        _local_commits[sha] = True
    return ok


def _ensure_root_commit(sha, cmd_name):
    # Synthetic non-existent SHAs (e.g. 'a' * 40 in negative tests) must fail
    # closed locally in milliseconds rather than stalling 30s on a doomed
    # partial-clone promisor fetch to origin.
    if len(set(sha)) == 1:
        raise RuntimeError('git ' + cmd_name + ' failed')
    if _commit_present_locally(sha):
        return
    # --depth cuts a complete clone, and every worktree that shares it, at this commit.
    shallow = subprocess.run(
        ['git', '-C', str(ROOT), 'rev-parse', '--is-shallow-repository'],
        capture_output=True, text=True, timeout=15,
    ).stdout.strip() == 'true'
    fetch = subprocess.run(
        ['git', '-C', str(ROOT), 'fetch', '--quiet', *(['--depth=8'] if shallow else []), 'origin', sha],
        capture_output=True,
        timeout=60,
        env={**os.environ, 'GIT_NO_REPLACE_OBJECTS': '1'},
    )
    if fetch.returncode == 0 and _commit_present_locally(sha):
        return
    raise unittest.SkipTest(
        f'historical commit {sha[:12]} is unavailable in this shallow/offline checkout'
    )


def _prefetch_root_migration_blobs(sha):
    """On --filter=blob:none CI runners under 8-thread Vitest concurrency,
    `git grep <sha> -- supabase/migrations/` faults missing historical blobs
    one HTTPS connection at a time and can exceed a 30s subprocess timeout.
    Prefetch any missing blobs for `<sha>:supabase/migrations/` in one single
    batched `git cat-file --batch` pack request before running `git grep`."""
    if sha in _prefetched_migration_trees:
        return
    ls_res = subprocess.run(
        ['git', '-C', str(ROOT), 'ls-tree', '-r', sha, '--', im.MIGRATIONS],
        capture_output=True,
        text=True,
        timeout=90,
        env={**os.environ, 'GIT_NO_REPLACE_OBJECTS': '1'},
    )
    if ls_res.returncode != 0:
        return
    blob_oids = []
    seen = set()
    for line in ls_res.stdout.splitlines():
        meta, _, _path = line.partition('\t')
        parts = meta.split()
        if len(parts) == 3 and parts[1] == 'blob' and parts[2] not in seen:
            seen.add(parts[2])
            blob_oids.append(parts[2])
    if not blob_oids:
        _prefetched_migration_trees.add(sha)
        return
    chk = subprocess.run(
        ['git', '-C', str(ROOT), 'cat-file', '--batch-check=%(objectname) %(objecttype)'],
        input=('\n'.join(blob_oids) + '\n').encode('ascii'),
        capture_output=True,
        timeout=30,
        env={**os.environ, 'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_NO_LAZY_FETCH': '1'},
    )
    missing = []
    if chk.returncode == 0:
        for raw_line in chk.stdout.decode('ascii', errors='replace').splitlines():
            oid, _, obj_type = raw_line.partition(' ')
            if obj_type.strip() == 'missing' and _HEX40_RE.fullmatch(oid):
                missing.append(oid)
    if missing:
        fetch_blobs = subprocess.run(
            ['git', '-C', str(ROOT), 'cat-file', '--batch'],
            input=('\n'.join(missing) + '\n').encode('ascii'),
            capture_output=True,
            timeout=90,
            env={**os.environ, 'GIT_NO_REPLACE_OBJECTS': '1'},
        )
        if fetch_blobs.returncode != 0:
            raise unittest.SkipTest(
                f'promisor blobs for {sha[:12]}:{im.MIGRATIONS} unavailable in offline partial clone'
            )
    _prefetched_migration_trees.add(sha)


def _bounded_git(repo, *args, ok=(0,)):
    cmd_args = list(args)
    if cmd_args and _is_root_repo(repo):
        cmd_name = cmd_args[0]
        referenced_shas = []
        for token in cmd_args[1:]:
            candidate = token.split(':', 1)[0] if ':' in token else token
            if _HEX40_RE.fullmatch(candidate):
                referenced_shas.append(candidate)
        for sha in dict.fromkeys(referenced_shas):
            _ensure_root_commit(sha, cmd_name)
        if cmd_name == 'grep' and im.MIGRATIONS in cmd_args:
            for sha in dict.fromkeys(referenced_shas):
                _prefetch_root_migration_blobs(sha)
        elif (
            cmd_name == 'log'
            and '--first-parent' in cmd_args
            and not any(a.startswith('--max-count') or a == '-n' for a in cmd_args)
        ):
            # Historical pinned-SHA tests pass a multi-year `--since=` horizon
            # so fixed 2026-11-12 commits never age out by wall-clock date.
            # Bound the first-parent migration-addition walk so `git log` does
            # not diff all ~13,500 commits back to repository inception under
            # 8-thread CI load while still covering the real BEFORE..MARKED
            # supersession window (6 commits) with generous margin.
            for token in cmd_args[1:]:
                m = _SINCE_HOURS_RE.fullmatch(token)
                if m and int(m.group(1)) > 1000:
                    cmd_args.insert(1, '--max-count=32')
                    break
    result = subprocess.run(
        ['git', '-C', repo, *cmd_args],
        capture_output=True,
        timeout=90,
        env={**os.environ, 'GIT_NO_REPLACE_OBJECTS': '1'},
    )
    if result.returncode not in ok:
        raise RuntimeError('git ' + cmd_args[0] + ' failed')
    return result.stdout.decode()


def _cached_required_by(repo, serving, target, skip=frozenset()):
    key = (repo, serving, target, frozenset(skip))
    if key not in _required:
        _required[key] = _real_required_by(repo, serving, target, skip)
    return _required[key]


def _cached_window_versions(repo, sha):
    if (repo, sha) not in _windows:
        _windows[(repo, sha)] = _real_window_versions(repo, sha)
    return _windows[(repo, sha)]


def _cached_superseded_versions(repo, sha):
    if (repo, sha) not in _superseded:
        _superseded[(repo, sha)] = _real_superseded_versions(repo, sha)
    return _superseded[(repo, sha)]


im.git = _bounded_git
im.required_by = _cached_required_by
im.window_versions = _cached_window_versions
im.superseded_versions = _cached_superseded_versions
HELPER = str(ROOT / 'server/scripts/engine-release-installed-migrations.py')

FEEDER = '20261108193515'
WEEKLY = '20261108210509'
COMMITTED = '2026-11-08T20:36:58Z'      # merge commit of PR #10078
RESTORED = '2026-11-08T20:38:05Z'       # Backup 42519319251 restoredAt
INSTALLED = '2026-11-08T20:38:11Z'      # Apply Merged Migration 42521078335
PAYOUT = 'smarter_private.weekly_payout_next_round()'
DUMP = hashlib.sha256(b'dump bytes').hexdigest()

BASE = {f'202611{d:02d}000000': f'base_{d}' for d in range(1, 8)}
BEFORE = dict(BASE)                                                   # production at 20:38:05Z
AFTER = {**BASE, FEEDER: 'a_full_ring_feeder_starts_with_the_last_two_to_sit'}  # at 20:38:11Z
FUNCTIONS = {s: hashlib.sha256(s.encode()).hexdigest() for s in se.SIGNATURES}


def evidence(rows, functions=None, dump=DUMP):
    doc = {'schema': se.SCHEMA, 'capturedAt': RESTORED,
           'migrations': sorted([v, n] for v, n in rows.items()),
           'functions': dict(functions or FUNCTIONS), 'dumpSha256': dump}
    se.validate(doc)
    return json.dumps(doc, sort_keys=True, indent=2).encode() + b'\n'


def production(rows, functions=None):
    return {'migrations': dict(rows), 'functions': dict(functions or FUNCTIONS)}


def database(evidence_bytes, dump=DUMP):
    return {'restoredAt': RESTORED, 'dumpSha256': dump, 'schemaEvidenceValidated': True,
            'schemaEvidenceSha256': hashlib.sha256(evidence_bytes).hexdigest()}


def certificate_names(rows, repo, target, control):
    """The digest certified-digest names for a copy holding `rows`."""
    data = evidence(rows)
    return im.certified_digest(data, {'sha': target, 'database': database(data)}, repo, target, control)[0]


class Contents(unittest.TestCase):
    def test_the_exact_incident_copy_lacks_the_migration_its_clock_called_fresh(self):
        # The superseded rule: newest migration COMMIT <= restoredAt.
        self.assertLess(sel.epoch(COMMITTED), sel.epoch(RESTORED))
        self.assertEqual(sel.epoch(INSTALLED) - sel.epoch(RESTORED), 6)
        difference = im.compare(BEFORE, AFTER)
        self.assertEqual(difference, {'missing': [FEEDER], 'extra': [], 'differs': []})
        self.assertIn('lacks installed migration ' + FEEDER, im.describe(difference))

    def test_the_set_digest_is_canonical_and_null_names_are_kept(self):
        rows = {**AFTER, 'manual': None}
        self.assertEqual(im.digest(rows), im.digest(dict(reversed(list(rows.items())))))
        self.assertNotEqual(im.digest(rows), im.digest(AFTER))
        with self.assertRaises(ValueError):
            im.rows_of([['x', 'a'], ['x', 'b']])
        with self.assertRaises(ValueError):
            im.rows_of([])


class RefreshDue(unittest.TestCase):
    def test_the_stale_copy_forces_a_refresh_and_a_matching_copy_does_not(self):
        stale = evidence(BEFORE)
        due, why = im.refresh_due(stale, hashlib.sha256(stale).hexdigest(), production(AFTER))
        self.assertTrue(due)
        self.assertIn('lacks installed migration ' + FEEDER, why)
        fresh = evidence(AFTER)
        self.assertFalse(im.refresh_due(fresh, hashlib.sha256(fresh).hexdigest(), production(AFTER))[0])

    def test_absent_or_unbound_evidence_is_due(self):
        fresh = evidence(AFTER)
        self.assertTrue(im.refresh_due(b'', '', production(AFTER))[0])
        self.assertTrue(im.refresh_due(fresh, 'f' * 64, production(AFTER))[0])

    def test_a_changed_definition_is_due_even_with_an_equal_set(self):
        fresh = evidence(AFTER, {**FUNCTIONS, PAYOUT: '0' * 64})
        due, why = im.refresh_due(fresh, hashlib.sha256(fresh).hexdigest(), production(AFTER))
        self.assertTrue(due)
        self.assertIn(PAYOUT, why)

    def test_the_command_reads_contents_and_an_unreadable_production_is_due(self):
        with tempfile.TemporaryDirectory() as tmp:
            copy, prod = Path(tmp, 'copy.json'), Path(tmp, 'production.json')
            copy.write_bytes(evidence(BEFORE))
            prod.write_text(json.dumps({'migrations': sorted([v, n] for v, n in AFTER.items()),
                                        'functions': {s: s for s in se.SIGNATURES}}))
            run = lambda sha, p=prod: subprocess.run(
                ['python3', '-B', HELPER, 'refresh-due', '--copy-evidence', str(copy), '--copy-evidence-sha', sha,
                 '--production', str(p)], capture_output=True, text=True)
            self.assertIn('due=true', run(hashlib.sha256(copy.read_bytes()).hexdigest()).stdout)
            same = {s: hashlib.sha256(s.encode()).hexdigest() for s in se.SIGNATURES}
            copy.write_bytes(evidence(AFTER, same))
            self.assertIn('due=false', run(hashlib.sha256(copy.read_bytes()).hexdigest()).stdout)
            self.assertIn('due=true', run(hashlib.sha256(copy.read_bytes()).hexdigest(), Path(tmp, 'none')).stdout)

    def test_a_refresh_waits_for_a_merged_migration_production_has_not_installed(self):
        reads = iter([production(BEFORE), production(BEFORE), production(AFTER)])
        now = [0]
        rows, pending = im.await_installed({FEEDER}, lambda: next(reads), wait=60, pause=6,
                                           clock=lambda: now[0], sleep=lambda s: now.__setitem__(0, now[0] + s))
        self.assertEqual((rows['migrations'], pending), (AFTER, []))
        self.assertEqual(now[0], 12)
        _, pending = im.await_installed({FEEDER}, lambda: production(BEFORE), wait=10, pause=6,
                                        clock=lambda: now[0], sleep=lambda s: now.__setitem__(0, now[0] + s))
        self.assertEqual(pending, [FEEDER])

    def test_refresh_due_emits_pending_versions_and_omits_when_unreadable(self):
        with tempfile.TemporaryDirectory(prefix='refresh-due-pending-') as tmp:
            repo = Path(tmp, 'repo')
            repo.mkdir()
            run_git = lambda *a: subprocess.check_output(['git', '-C', str(repo), *a], text=True).strip()
            run_git('init', '-q')
            run_git('config', 'user.email', 'fixture@example.invalid')
            run_git('config', 'user.name', 'Migration fixture')
            mig_dir = repo / 'supabase' / 'migrations'
            mig_dir.mkdir(parents=True)
            (mig_dir / '20261122025656_share_previews.sql').write_text('SELECT 1;\n')
            (mig_dir / '20261122025900_hu_wait_mode.sql').write_text('SELECT 1;\n')
            (mig_dir / '20261122030000_window_only.sql').write_text(
                '-- @install-window: daily-maintenance\nSELECT 1;\n')
            run_git('add', '.')
            run_git('commit', '-qm', 'add frozen migrations')
            control = run_git('rev-parse', 'HEAD')
            copy, prod = Path(tmp, 'copy.json'), Path(tmp, 'production.json')
            same = {s: hashlib.sha256(s.encode()).hexdigest() for s in se.SIGNATURES}
            copy.write_bytes(evidence(AFTER, same))
            prod.write_text(json.dumps({'migrations': sorted([v, n] for v, n in AFTER.items()),
                                        'functions': {s: s for s in se.SIGNATURES}}))
            sha = hashlib.sha256(copy.read_bytes()).hexdigest()
            # Two ordinary recently-added migrations absent from production; window migration excluded.
            res = subprocess.run(
                ['python3', '-B', HELPER, 'refresh-due', '--repo', str(repo),
                 '--copy-evidence', str(copy), '--copy-evidence-sha', sha,
                 '--production', str(prod), '--control', control, '--wait', '1'],
                capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertIn('due=false\n', res.stdout)
            self.assertIn('pending=20261122025656,20261122025900\n', res.stdout)
            self.assertNotIn('20261122030000', res.stdout)
            # Once both ordinary migrations are installed, pending= is empty.
            installed = {**AFTER, '20261122025656': 'share_previews', '20261122025900': 'hu_wait_mode'}
            prod.write_text(json.dumps({'migrations': sorted([v, n] for v, n in installed.items()),
                                        'functions': {s: s for s in se.SIGNATURES}}))
            res_ok = subprocess.run(
                ['python3', '-B', HELPER, 'refresh-due', '--repo', str(repo),
                 '--copy-evidence', str(copy), '--copy-evidence-sha', sha,
                 '--production', str(prod), '--control', control, '--wait', '1'],
                capture_output=True, text=True)
            self.assertEqual(res_ok.returncode, 0, res_ok.stderr)
            self.assertIn('pending=\n', res_ok.stdout)
            # Unreadable production omits pending= (fail-open, never falsely defers).
            res_err = subprocess.run(
                ['python3', '-B', HELPER, 'refresh-due', '--repo', str(repo),
                 '--copy-evidence', str(copy), '--copy-evidence-sha', sha,
                 '--production', str(Path(tmp, 'missing.json')), '--control', control, '--wait', '1'],
                capture_output=True, text=True)
            self.assertEqual(res_err.returncode, 0, res_err.stderr)
            self.assertIn('due=true\n', res_err.stdout)
            self.assertNotIn('pending=', res_err.stdout)
            self.assertNotIn('comparable=', res_err.stdout)

    def test_refresh_due_emits_comparable_digest_excluding_window_versions(self):
        with tempfile.TemporaryDirectory(prefix='refresh-due-comparable-') as tmp:
            repo = Path(tmp, 'repo')
            repo.mkdir()
            run_git = lambda *a: subprocess.check_output(['git', '-C', str(repo), *a], text=True).strip()
            run_git('init', '-q')
            run_git('config', 'user.email', 'fixture@example.invalid')
            run_git('config', 'user.name', 'Migration fixture')
            mig_dir = repo / 'supabase' / 'migrations'
            mig_dir.mkdir(parents=True)
            (mig_dir / '20261122030000_window_only.sql').write_text(
                '-- @install-window: daily-maintenance\nSELECT 1;\n')
            run_git('add', '.')
            run_git('commit', '-qm', 'add window migration')
            cand = run_git('rev-parse', 'HEAD')
            # Production includes the window version; comparable digest must exclude it.
            with_window = {**AFTER, '20261122030000': 'window_only'}
            copy, prod = Path(tmp, 'copy.json'), Path(tmp, 'production.json')
            same = {s: hashlib.sha256(s.encode()).hexdigest() for s in se.SIGNATURES}
            copy.write_bytes(evidence(with_window, same))
            prod.write_text(json.dumps({'migrations': sorted([v, n] for v, n in with_window.items()),
                                        'functions': {s: s for s in se.SIGNATURES}}))
            sha = hashlib.sha256(copy.read_bytes()).hexdigest()
            expected_comparable = im.digest(AFTER)
            res = subprocess.run(
                ['python3', '-B', HELPER, 'refresh-due', '--repo', str(repo),
                 '--copy-evidence', str(copy), '--copy-evidence-sha', sha,
                 '--production', str(prod), '--sha', cand],
                capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertIn(f'production={im.digest(with_window)}\n', res.stdout)
            self.assertIn(f'comparable={expected_comparable}\n', res.stdout)
            # Fallback to --control when --sha is omitted.
            res_ctrl = subprocess.run(
                ['python3', '-B', HELPER, 'refresh-due', '--repo', str(repo),
                 '--copy-evidence', str(copy), '--copy-evidence-sha', sha,
                 '--production', str(prod), '--control', cand],
                capture_output=True, text=True)
            self.assertEqual(res_ctrl.returncode, 0, res_ctrl.stderr)
            self.assertIn(f'comparable={expected_comparable}\n', res_ctrl.stdout)
            # Omit comparable= when neither --sha nor --control is supplied (fail-open).
            res_none = subprocess.run(
                ['python3', '-B', HELPER, 'refresh-due', '--repo', str(repo),
                 '--copy-evidence', str(copy), '--copy-evidence-sha', sha,
                 '--production', str(prod)],
                capture_output=True, text=True)
            self.assertEqual(res_none.returncode, 0, res_none.stderr)
            self.assertNotIn('comparable=', res_none.stdout)


class InstalledDuringExport(unittest.TestCase):
    """Run 42521781581: 20261108210509 installed inside the export."""
    def test_the_export_bracket_refuses_a_dump_taken_while_a_migration_installed(self):
        before = json.loads(evidence(AFTER))
        after = json.loads(evidence({**AFTER, WEEKLY: 'weekly_rounds_respect_maintenance_admission'},
                                    {**FUNCTIONS, PAYOUT: '3' * 64}))
        with self.assertRaisesRegex(ValueError, 'changed'):
            se.compare(before, after)

    def test_a_copy_exported_under_the_older_set_is_never_selected(self):
        later = {**AFTER, WEEKLY: 'weekly_rounds_respect_maintenance_admission'}
        stale = evidence(AFTER, {**FUNCTIONS, PAYOUT: '8' * 64})
        ok, why = im.judge(stale, database(stale), production(later, {**FUNCTIONS, PAYOUT: '3' * 64}))
        self.assertFalse(ok)
        self.assertIn('lacks installed migration ' + WEEKLY, why)
        # Even with an equal set, the payout definition alone refuses.
        same_set = evidence(later, {**FUNCTIONS, PAYOUT: '8' * 64})
        ok, why = im.judge(same_set, database(same_set), production(later, {**FUNCTIONS, PAYOUT: '3' * 64}))
        self.assertFalse(ok)
        self.assertIn(PAYOUT, why)


class RecordedCandidateNames(unittest.TestCase):
    VERSION = '20261116044125'
    FILE = 'supabase/migrations/20261116044125_whole_chip_split.sql'
    NAME = 'a_shared_mystery_chest_settles_in_the_whole_chips_it_was_split_in'
    MANIFEST = 'scripts/ci/recorded-migrations.manifest.json'
    SQL = b'SELECT 1;\r\n'

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='recorded-candidate-')
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        self.run_git('init', '-q')
        self.run_git('config', 'user.email', 'fixture@example.invalid')
        self.run_git('config', 'user.name', 'Migration fixture')
        self.run_git('commit', '-qm', 'before', '--allow-empty')
        self.before = self.run_git('rev-parse', 'HEAD')
        self.row = {'version': self.VERSION, 'name': self.NAME, 'file': self.FILE,
                    'md5': hashlib.md5(self.SQL).hexdigest()}

    def run_git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], text=True).strip()

    def commit(self, rows=None, raw=None, extra=None):
        path = self.repo / self.FILE
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(self.SQL)
        if extra:
            (self.repo / extra).write_bytes(self.SQL)
        manifest = self.repo / self.MANIFEST
        manifest.parent.mkdir(parents=True, exist_ok=True)
        manifest.write_text(raw if raw is not None else json.dumps(
            {'recordings': [self.row] if rows is None else rows}))
        self.run_git('add', '.')
        self.run_git('commit', '-qm', 'candidate')
        return self.run_git('rev-parse', 'HEAD')

    def required(self, target):
        return _real_required_by(str(self.repo), self.before, target)

    def test_recorded_name_is_taken_from_exact_target_and_exact_bytes(self):
        target = self.commit()
        # Neither mutable checkout bytes nor a newer checkout manifest owns target.
        (self.repo / self.FILE).write_bytes(b'changed after commit')
        (self.repo / self.MANIFEST).write_text('{broken checkout')
        required = self.required(target)
        self.assertEqual(required, {self.VERSION: self.NAME})
        live = {self.VERSION: self.NAME}
        data = evidence(live)
        self.assertTrue(im.judge(data, database(data), production(live), required)[0])
        wrong = {self.VERSION: 'whole_chip_split'}
        data = evidence(wrong)
        self.assertFalse(im.judge(data, database(data), production(wrong), required)[0])

    def test_unrecorded_and_matching_normal_files_keep_filename_names(self):
        self.assertEqual(self.required(self.commit(rows=[])), {self.VERSION: 'whole_chip_split'})

    def test_matching_filename_recording_is_still_byte_bound(self):
        self.row['name'] = 'whole_chip_split'
        self.assertEqual(self.required(self.commit()), {self.VERSION: 'whole_chip_split'})

    def test_changed_recorded_bytes_refuse(self):
        self.row['md5'] = hashlib.md5(b'other SQL').hexdigest()
        with self.assertRaises(ValueError):
            self.required(self.commit())

    def test_malformed_manifest_refuses(self):
        with self.assertRaises(ValueError):
            self.required(self.commit(raw='{broken'))

    def test_repeated_json_fields_refuse(self):
        with self.assertRaises(ValueError):
            self.required(self.commit(raw='{"recordings":[],"recordings":' + json.dumps([self.row]) + '}'))

    def test_original_44_target_uses_its_recorded_installed_name(self):
        required = _real_required_by(str(ROOT), '3529e86663daa427b380a8ab9bd09347270c670e',
                                     '44c1bde95b30adf12cd11bc46c4bbfc4a6fc4e19')
        self.assertEqual(required[self.VERSION], self.NAME)

    def test_malformed_claims_refuse(self):
        for field, value in [('version', 'not-a-version'), ('name', ''), ('md5', 'bad'),
                             ('file', 'supabase/migrations/../outside.sql')]:
            with self.subTest(field=field):
                row = {**self.row, field: value}
                with self.assertRaises(ValueError):
                    self.required(self.commit(rows=[row]))

    def test_duplicate_manifest_versions_refuse(self):
        with self.assertRaises(ValueError):
            self.required(self.commit(rows=[self.row, self.row]))

    def test_manifest_path_version_and_candidate_path_must_match(self):
        self.row['file'] = 'supabase/migrations/20261116044126_other.sql'
        with self.assertRaises(ValueError):
            self.required(self.commit())

    def test_same_version_other_path_is_not_an_alias(self):
        self.row['file'] = 'supabase/migrations/20261116044125_other.sql'
        with self.assertRaises(ValueError):
            self.required(self.commit())

    def test_candidate_version_collision_refuses(self):
        with self.assertRaises(ValueError):
            self.required(self.commit(extra='supabase/migrations/20261116044125_other.sql'))

    def test_operator_preflight_uses_the_same_all_ordinary_candidate_requirements(self):
        target = self.commit()
        saved = self.repo / 'production.json'
        def run(rows):
            saved.write_text(json.dumps({'migrations': rows}))
            return subprocess.run(['python3', '-B', HELPER, 'candidate-ready', '--repo', str(self.repo),
                                   '--serving', self.before, '--sha', target,
                                   '--production', str(saved)], capture_output=True, text=True)
        self.assertEqual(run([[self.VERSION, self.NAME]]).returncode, im.READY)
        self.assertEqual(run([[self.VERSION, self.NAME[:55]]]).returncode, im.READY)
        for rows in ([[self.VERSION, 'whole_chip_split']], [['20261116044126', 'other']]):
            refused = run(rows)
            self.assertEqual(refused.returncode, im.REFUSED, refused.stdout + refused.stderr)
            self.assertIn(self.VERSION, refused.stdout)
        self.assertEqual(run('unreadable').returncode, im.UNKNOWN)


class Selector(unittest.TestCase):
    SERVING, TARGET, CONTROL = ('391f7bc0d57c71637bd4af5181f70520661e3593',
                                '20c0ab1c93178c102a5b7353905fa1bee7b5ccb9',
                                '20c0ab1c93178c102a5b7353905fa1bee7b5ccb9')

    _owners_sha256 = None

    def certified(self, rows, functions=None, dump=DUMP, **db):
        if Selector._owners_sha256 is None:
            owners = _bounded_git(str(ROOT), 'show', self.CONTROL + ':server/standby/standby-owners.sql').encode()
            Selector._owners_sha256 = hashlib.sha256(owners).hexdigest()
        data = evidence(rows, functions, dump)
        named = certificate_names(rows, str(ROOT), self.TARGET, self.CONTROL)
        return {'database': {**database(data), 'ownersSha256': Selector._owners_sha256, **db},
                'schemaEvidence': data, 'certifiedInstalled': named}

    def judge(self, certified, prod):
        cwd = os.getcwd()
        os.chdir(ROOT)
        try:
            return sel.current_schema(self.CONTROL, certified, self.SERVING, self.TARGET, prod)
        finally:
            os.chdir(cwd)

    def candidate_set(self):
        return {**BASE, **im.required_by(str(ROOT), self.SERVING, self.TARGET)}

    def test_the_gate_rejects_the_exact_stale_copy(self):
        live = self.candidate_set()
        self.assertIn(FEEDER, live)
        stale = {v: n for v, n in live.items() if v != FEEDER}
        ok, why, diagnostics = self.judge(self.certified(stale), production(live))
        self.assertFalse(ok)
        self.assertIn('lacks installed migration ' + FEEDER, why)
        # The clock still says fresh; it is reported, never decisive.
        self.assertEqual(diagnostics['restoredAt'], RESTORED)
        self.assertIn('diagnosis only', diagnostics['note'])

    def test_a_matching_copy_is_accepted(self):
        live = self.candidate_set()
        ok, why, diagnostics = self.judge(self.certified(live), production(live))
        self.assertTrue(ok, why)
        self.assertGreaterEqual(diagnostics['requiredMigrations'], 1)

    def test_extra_or_renamed_copies_are_rejected(self):
        live = self.candidate_set()
        # O23: the extra version must be one Club Arena ships (a version no tree
        # ships is foreign and not compared; see ForeignMigration).
        shipped = im.tree_versions(str(ROOT), self.TARGET, self.CONTROL)
        extra = max(v for v in shipped if len(v) == 14 and v not in live)
        for copy, words in [({**live, extra: 'later'}, 'production does not have ' + extra),
                            ({**live, FEEDER: 'other'}, 'different name for ' + FEEDER)]:
            ok, why, _ = self.judge(self.certified(copy), production(live))
            self.assertFalse(ok)
            self.assertIn(words, why)

    def test_a_copy_equal_to_production_but_lacking_the_candidate_migration_is_rejected(self):
        live = {v: n for v, n in self.candidate_set().items() if v != FEEDER}
        ok, why, _ = self.judge(self.certified(live), production(live))
        self.assertFalse(ok)
        self.assertIn('lacks the exact candidate migration(s) ' + FEEDER, why)

    def test_a_definition_that_differs_from_production_is_rejected(self):
        live = self.candidate_set()
        ok, why, _ = self.judge(self.certified(live, {**FUNCTIONS, PAYOUT: '0' * 64}), production(live))
        self.assertFalse(ok)
        self.assertIn(PAYOUT, why)

    def test_unbound_tampered_or_absent_evidence_is_rejected(self):
        live = self.candidate_set()
        tampered = self.certified(live)
        tampered['schemaEvidence'] += b' '
        other_dump = self.certified(live, dump='e' * 64)
        unvalidated = self.certified(live, schemaEvidenceValidated=False)
        absent = self.certified(live)
        absent['schemaEvidence'] = None
        for case, words in [(tampered, 'not the evidence its copy recorded'), (other_dump, 'different dump'),
                            (unvalidated, 'did not validate'), (absent, 'records no installed schema evidence')]:
            ok, why, _ = self.judge(case, production(live))
            self.assertFalse(ok)
            self.assertIn(words, why)

    def test_the_selector_defers_the_stale_candidate_and_reads_production_once(self):
        live = self.candidate_set()
        stale = {v: n for v, n in live.items() if v != FEEDER}
        args = types.SimpleNamespace(repo='o/r', control=self.CONTROL, serving=self.SERVING)
        report = {'cutoffEpoch': 1, 'deferredCandidates': []}
        certified = {**self.certified(stale), 'rehearsedServingSha': self.SERVING,
                     'playerReconnectedBothDirections': True, 'rollbackAdoptionSeconds': 7, 'forwardAdoptionSeconds': 7}
        reads = []
        fake = types.SimpleNamespace(**{k: getattr(im, k) for k in dir(im) if not k.startswith('__')})
        fake.read_production_psql = lambda: reads.append(1) or production(live)
        cwd = os.getcwd()
        os.chdir(ROOT)
        try:
            with (patch.object(sel, 'git', side_effect=lambda *a: {('rev-list',): self.TARGET}.get(a[:1], '')
                               if a[0] != 'rev-parse' else self.SERVING),
                  patch.object(sel, 'statuses', return_value=[(self.TARGET, {}), ('a' * 40, {})]),
                  patch.object(sel, 'backup', side_effect=lambda *a: dict(certified)),
                  patch.object(sel, 'installed', new=lambda: fake)):
                sel.select(args, report)
        finally:
            os.chdir(cwd)
        self.assertEqual(report.get('outcome'), None)
        self.assertEqual(len(report['deferredCandidates']), 2)
        self.assertIn('lacks installed migration ' + FEEDER, report['deferredCandidates'][0]['reason'])
        self.assertEqual(len(reads), 1)


class SupersededFile(unittest.TestCase):
    """2026-11-12: #10558 added 20261112013714; #10561 marked it "SUPERSEDED BY
    20261112022726" and the applier refused it ("must never run") while the
    successor installed. Every later candidate was deferred as lacking
    20261112013714, a file production can never record."""
    BEFORE = '08cdcf0adb48859c6683a3f5a6786cc3680602db'
    ADDED = '4850f85345272627c1b07af38e938e84095ab195'
    MARKED = '27f24451615207a80d7dbff0520f33c609ef47e9'

    def test_a_superseded_file_is_not_required_and_its_successor_is(self):
        required = _real_required_by(str(ROOT), self.BEFORE, self.MARKED)
        self.assertNotIn('20261112013714', required)
        self.assertEqual(required.get('20261112022726'), 'the_nightly_20k_rebuy_pays_the_starting_stack')
        self.assertEqual(im.superseded_versions(str(ROOT), self.MARKED) & {'20261112013714'}, {'20261112013714'})

    def test_an_unmarked_file_is_still_required(self):
        required = _real_required_by(str(ROOT), self.BEFORE, self.ADDED)
        self.assertEqual(required.get('20261112013714'), 'unfinished_rebuys_pay_the_starting_stack')

    def test_supersession_resolves_fail_closed(self):
        resolve = im.resolve_superseded
        present = {'A', 'B', 'C', 'D', 'E'}
        # Two files naming each other: neither is removed.
        self.assertEqual(resolve({'A': 'B', 'B': 'A'}, present), set())
        # A tail into a cycle removes nothing either.
        self.assertEqual(resolve({'A': 'B', 'B': 'C', 'C': 'B'}, present), set())
        # A chain to an unmarked present file removes every link before it.
        self.assertEqual(resolve({'A': 'B', 'B': 'C'}, present), {'A', 'B'})
        # A successor missing from the tree keeps its predecessor required.
        self.assertEqual(resolve({'A': 'B', 'B': 'Z'}, present), {'A'})
        self.assertEqual(resolve({'A': 'Z'}, present), set())

    def test_a_refresh_does_not_wait_for_a_superseded_file(self):
        recent = im.recently_added(str(ROOT), self.MARKED, hours=24 * 365 * 10)
        self.assertNotIn('20261112013714', recent)
        self.assertIn('20261112022726', recent)


class Cutover(unittest.TestCase):
    TARGET = '20c0ab1c93178c102a5b7353905fa1bee7b5ccb9'

    def status(self, prod, certified):
        with tempfile.NamedTemporaryFile('w', delete=False) as handle:
            handle.write(prod if isinstance(prod, str) else json.dumps(sorted([v, n] for v, n in prod.items())))
        try:
            env = {**os.environ, 'ENGINE_INSTALLED_MIGRATIONS_PRODUCTION_FIXTURE': handle.name}
            return subprocess.run(['python3', '-B', HELPER, 'status', '--env-file', '/nonexistent',
                                   '--repo', str(ROOT), '--sha', self.TARGET, '--certified', certified],
                                  capture_output=True, text=True, env=env)
        finally:
            os.unlink(handle.name)

    def certified_digest(self, rows, sha=None):
        with tempfile.TemporaryDirectory() as tmp:
            data = evidence(rows)
            Path(tmp, 'e.json').write_bytes(data)
            Path(tmp, 'c.json').write_text(json.dumps({'sha': sha or self.TARGET, 'database': database(data)}))
            return subprocess.run(['python3', '-B', HELPER, 'certified-digest', '--evidence', str(Path(tmp, 'e.json')),
                                   '--certificate', str(Path(tmp, 'c.json')), '--repo', str(ROOT),
                                   '--sha', self.TARGET], capture_output=True, text=True)

    def test_cutover_passes_when_production_is_unchanged_since_certification(self):
        named = self.certified_digest(AFTER)
        self.assertEqual(named.returncode, 0, named.stderr)
        result = self.status(AFTER, named.stdout.strip())
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn('READY', result.stdout)

    def test_cutover_refuses_when_production_installs_a_migration_after_certification(self):
        named = self.certified_digest(AFTER).stdout.strip()
        result = self.status({**AFTER, WEEKLY: 'weekly_rounds_respect_maintenance_admission'}, named)
        self.assertEqual(result.returncode, 1)
        self.assertIn('installed or changed after certification', result.stdout)

    def test_cutover_reads_unknown_and_absent_certificates_as_refusals_to_proceed(self):
        self.assertEqual(self.status('unreadable', im.digest(AFTER)).returncode, 3)
        self.assertEqual(self.status(AFTER, '').returncode, 1)
        self.assertEqual(self.certified_digest(AFTER, sha='b' * 40).returncode, 1)

    def test_the_certificate_names_the_set_and_an_older_certificate_names_none(self):
        rows = [{'context': 'backup-engine/certified', 'state': 'success',
                 'description': 'Certified on the Backup Engine; installed migrations ' + 'f' * 64}]
        with tempfile.NamedTemporaryFile('w', delete=False) as handle:
            json.dump(rows, handle)
        try:
            env = {**os.environ, 'ENGINE_INSTALLED_MIGRATIONS_STATUS_FIXTURE': handle.name}
            run = lambda: subprocess.run(['python3', '-B', HELPER, 'certified', '--sha', self.TARGET],
                                         capture_output=True, text=True, env=env)
            self.assertEqual(run().stdout.strip(), 'f' * 64)
            rows[0]['description'] = 'Certified on the Backup Engine: built, booted, crash-recovered and soaked'
            Path(handle.name).write_text(json.dumps(rows))
            self.assertEqual(run().returncode, 1)
            rows[0]['state'] = 'failure'
            Path(handle.name).write_text(json.dumps(rows))
            self.assertEqual(run().returncode, 1)
        finally:
            os.unlink(handle.name)


class ForeignMigration(unittest.TestCase):
    """2026-11-24 (O23): World Hub, which shares production's history table,
    installed 20261124052600, 20261124060500 and 20261124061800 during the
    nightly freeze. Candidate d749a61e4c94 was certified at 06:29:38Z on a copy
    taken ~05:30Z and the selector refused it: "Backup copy lacks installed
    migration 20261124060500, 20261124061800" (Stage run 45330329311). None is
    a Club Arena file; the serving engine already runs against them."""
    T1, T2, T3 = '20261124052600', '20261124060500', '20261124061800'
    TRIVIA = {T1: 'trivia_tournament_health_activation_window', T2: 'trivia_p3_v3_solo_hardening',
              T3: 'trivia_finalize_question_lock_order'}
    CA = {'20261123000000': 'ca_ordinary', '20261123010000': 'ca_second'}
    WINDOW, OLD, NEW, MAIN = '20261123020000', '20261123030000', '20261123040000', '20261124010000'
    MANUAL = {'manual': 'training_api_indexes.sql'}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='foreign-migration-')
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name, 'repo')
        mig = self.repo / 'supabase' / 'migrations'
        mig.mkdir(parents=True)
        self.git('init', '-q')
        self.git('config', 'user.email', 'fixture@example.invalid')
        self.git('config', 'user.name', 'Migration fixture')
        (self.repo / 'README').write_text('empty tree\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'no migrations yet')
        self.empty = self.git('rev-parse', 'HEAD')
        owners = self.repo / 'server' / 'standby' / 'standby-owners.sql'
        owners.parent.mkdir(parents=True)
        owners.write_text('-- owners fixture\n')
        for v, n in self.CA.items():
            (mig / f'{v}_{n}.sql').write_text('SELECT 1;\n')
        (mig / f'{self.WINDOW}_window_only.sql').write_text('-- @install-window: daily-maintenance\nSELECT 1;\n')
        (mig / f'{self.OLD}_superseded.sql').write_text(f'-- SUPERSEDED BY {self.NEW}\nSELECT 1;\n')
        (mig / f'{self.NEW}_successor.sql').write_text('SELECT 2;\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'target')
        self.target = self.git('rev-parse', 'HEAD')
        (mig / f'{self.MAIN}_ca_main_only.sql').write_text('SELECT 3;\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'main after target')
        self.control = self.git('rev-parse', 'HEAD')
        # Production tonight: ours (successor installed, window not yet), the
        # manual row, and all three trivia versions; the copy lacks two of them.
        self.ours = {**self.CA, self.NEW: 'successor', self.MAIN: 'ca_main_only'}
        self.production = {**self.ours, **self.MANUAL, **self.TRIVIA}
        self.copy = {**self.ours, **self.MANUAL, self.T1: self.TRIVIA[self.T1]}

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], text=True).strip()

    def tree(self):
        return im.tree_versions(str(self.repo), self.target, self.control)

    def judge(self, copy, prod, tree, required=None, functions=None):
        data = evidence(copy, functions)
        return im.judge(data, database(data), production(prod), required, tree)

    def test_tonight_replay_the_selector_accepts_the_copy_lacking_only_world_hub_versions(self):
        tree = self.tree()
        self.assertEqual(tree & set(self.TRIVIA), set())
        self.assertIn(self.MAIN, tree)
        ok, why = self.judge(self.copy, self.production, tree)
        self.assertTrue(ok, why)
        self.assertIn('never shipped left out', why)
        # The same copy through the selector itself, run in the tree.
        owners = (self.repo / 'server/standby/standby-owners.sql').read_bytes()
        data = evidence(self.copy)
        named = certificate_names(self.copy, str(self.repo), self.target, self.control)
        certified = {'database': {**database(data), 'ownersSha256': hashlib.sha256(owners).hexdigest()},
                     'schemaEvidence': data, 'certifiedInstalled': named}
        cwd = os.getcwd()
        os.chdir(self.repo)
        try:
            ok, why, _ = sel.current_schema(self.control, certified, self.empty, self.target,
                                            production(self.production))
        finally:
            os.chdir(cwd)
        self.assertTrue(ok, why)
        # Without a readable tree the refusal is exactly tonight's.
        ok, why = self.judge(self.copy, self.production, None)
        self.assertFalse(ok)
        self.assertIn('lacks installed migration 20261124060500, 20261124061800', why)

    def test_a_foreign_version_in_the_copy_but_not_production_is_not_compared(self):
        prod = {**self.ours, **self.MANUAL}
        ok, why = self.judge(self.copy, prod, self.tree())
        self.assertTrue(ok, why)
        self.assertFalse(self.judge(self.copy, prod, None)[0])

    def test_a_club_arena_version_missing_from_the_copy_is_still_refused(self):
        for version in ('20261123010000', self.MAIN):  # the target's, and main's after the target
            with self.subTest(version=version):
                copy = {v: n for v, n in self.copy.items() if v != version}
                for tree in (self.tree(), None):
                    ok, why = self.judge(copy, self.production, tree)
                    self.assertFalse(ok)
                    self.assertEqual(why, 'Backup copy lacks installed migration ' + version
                                     + ('' if tree else ', 20261124060500, 20261124061800'))

    def test_a_club_arena_version_under_another_name_still_differs(self):
        copy = {**self.copy, '20261123000000': 'ca_renamed'}
        ok, why = self.judge(copy, self.production, self.tree())
        self.assertFalse(ok)
        self.assertIn('holds a different name for 20261123000000', why)

    def test_required_definitions_are_still_compared_over_all_evidence(self):
        changed = {**FUNCTIONS, PAYOUT: '0' * 64}
        ok, why = self.judge(self.copy, self.production, self.tree(), functions=changed)
        self.assertFalse(ok)
        self.assertIn(PAYOUT, why)

    def test_window_and_superseded_files_are_handled_as_before(self):
        required = _real_required_by(str(self.repo), self.empty, self.target,
                                     im.window_versions(str(self.repo), self.target))
        self.assertEqual(set(required), {*self.CA, self.NEW})
        self.assertTrue(self.judge(self.copy, self.production, self.tree(), required)[0])
        lacking = {v: n for v, n in self.copy.items() if v != self.NEW}
        ok, why = self.judge(lacking, {v: n for v, n in self.production.items() if v != self.NEW},
                             self.tree(), required)
        self.assertFalse(ok)
        self.assertIn('lacks the exact candidate migration(s) ' + self.NEW, why)

    def test_an_unreadable_tree_leaves_nothing_out(self):
        repo = str(self.repo)
        for tree in (im.tree_versions(repo), im.tree_versions(repo, self.target, ''),
                     im.tree_versions(repo, self.target, 'f' * 40), im.tree_versions(repo, 'not-a-sha'),
                     im.tree_versions(repo, self.empty), im.tree_versions(str(Path(self.tmp.name, 'none')), self.target)):
            self.assertIsNone(tree)
        self.assertEqual(im.ours(self.production, None), self.production)
        self.assertFalse(self.judge(self.copy, self.production, None)[0])

    def helper(self, *args, env=None):
        return subprocess.run(['python3', '-B', HELPER, *args], capture_output=True, text=True,
                              env={**os.environ, **(env or {})})

    def files(self, copy, prod):
        same = {s: hashlib.sha256(s.encode()).hexdigest() for s in se.SIGNATURES}
        tmp = Path(self.tmp.name)
        data = evidence(copy, same)
        (tmp / 'copy.json').write_bytes(data)
        (tmp / 'production.json').write_text(json.dumps({'migrations': sorted([v, n] for v, n in prod.items()),
                                                         'functions': {s: s for s in se.SIGNATURES}}))
        (tmp / 'certificate.json').write_text(json.dumps({'sha': self.target, 'database': database(data)}))
        (tmp / 'listing.json').write_text(json.dumps(sorted([v, n] for v, n in prod.items())))
        return tmp, hashlib.sha256(data).hexdigest()

    def test_refresh_due_is_not_due_when_only_world_hub_moved(self):
        tmp, sha = self.files(self.copy, self.production)
        base = ['refresh-due', '--copy-evidence', str(tmp / 'copy.json'), '--copy-evidence-sha', sha,
                '--production', str(tmp / 'production.json')]
        # The O16 mid-soak call: --control only, in the workflow checkout.
        res = self.helper(*base, '--repo', str(self.repo), '--control', self.control)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn('due=false\n', res.stdout)
        # The refresh job's call: --control and --sha.
        res = self.helper(*base, '--repo', str(self.repo), '--control', self.control, '--sha', self.target)
        self.assertIn('due=false\n', res.stdout)
        # No tree given, or an unreadable one: due exactly as today.
        self.assertIn('due=true\n', self.helper(*base, '--repo', str(self.repo)).stdout)
        self.assertIn('due=true\n', self.helper(*base, '--repo', str(tmp / 'none'), '--control', self.control).stdout)
        # A Club Arena version (main's) the copy lacks is still due.
        tmp, sha = self.files({v: n for v, n in self.copy.items() if v != self.MAIN}, self.production)
        res = self.helper('refresh-due', '--copy-evidence', str(tmp / 'copy.json'), '--copy-evidence-sha', sha,
                          '--production', str(tmp / 'production.json'), '--repo', str(self.repo),
                          '--control', self.control)
        self.assertIn('due=true\n', res.stdout)
        self.assertIn('lacks installed migration ' + self.MAIN, res.stderr)

    def test_status_agrees_with_the_certified_digest_when_only_world_hub_moved(self):
        # Certified on the ~05:30Z copy (trivia T1 only); production then gained T2, T3.
        tmp, _ = self.files(self.copy, self.production)
        named = self.helper('certified-digest', '--evidence', str(tmp / 'copy.json'), '--certificate',
                            str(tmp / 'certificate.json'), '--repo', str(self.repo), '--sha', self.target,
                            '--control', self.control)
        self.assertEqual(named.returncode, 0, named.stderr)
        digest = named.stdout.strip()
        self.assertEqual(digest, im.digest(self.ours))
        due = self.helper('refresh-due', '--copy-evidence', str(tmp / 'copy.json'), '--copy-evidence-sha',
                          hashlib.sha256((tmp / 'copy.json').read_bytes()).hexdigest(), '--production',
                          str(tmp / 'production.json'), '--repo', str(self.repo), '--control', self.control,
                          '--sha', self.target)
        self.assertIn(f'comparable={digest}\n', due.stdout)
        def status(prod, *extra):
            listing = tmp / 'listing.json'
            listing.write_text(json.dumps(sorted([v, n] for v, n in prod.items())))
            return self.helper('status', '--env-file', '/nonexistent', '--repo', str(self.repo), '--sha', self.target,
                               '--certified', digest, *extra,
                               env={'ENGINE_INSTALLED_MIGRATIONS_PRODUCTION_FIXTURE': str(listing)})
        ready = status(self.production, '--control', self.control)
        self.assertEqual(ready.returncode, im.READY, ready.stdout)
        # The window file installing in the break is left to the door check, as before.
        self.assertEqual(status({**self.production, self.WINDOW: 'window_only'}, '--control', self.control).returncode,
                         im.READY)
        # A Club Arena migration merged and installed after certification (in the
        # release host's newer control tree) still refuses; not yet installed, READY.
        (self.repo / 'supabase/migrations/20261124020000_ca_later.sql').write_text('ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS badge text;\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'merged after certification')
        newer = self.git('rev-parse', 'HEAD')
        self.assertEqual(status(self.production, '--control', newer).returncode, im.READY)
        later = status({**self.production, '20261124020000': 'ca_later'}, '--control', newer)
        self.assertEqual(later.returncode, im.REFUSED, later.stdout)
        self.assertIn('installed or changed after certification', later.stdout)
        renamed = status({**self.production, self.MAIN: 'other'}, '--control', self.control)
        self.assertEqual(renamed.returncode, im.REFUSED, renamed.stdout)
        # No control, or an unreadable one, leaves nothing out: refused, never READY.
        self.assertEqual(status(self.production).returncode, im.REFUSED)
        self.assertEqual(status(self.production, '--control', 'e' * 40).returncode, im.REFUSED)
        # On the release host the transaction passes no --control: the helper
        # reads its own immutable generation's control-sha manifest.
        generation = tmp / 'generation'
        generation.mkdir()
        helper = generation / 'engine-release-installed-migrations.py'
        helper.write_bytes(Path(HELPER).read_bytes())
        listing = tmp / 'listing.json'
        def host(manifest):
            (generation / 'control-sha').write_text(manifest)
            listing.write_text(json.dumps(sorted([v, n] for v, n in self.production.items())))
            return subprocess.run(['python3', '-B', str(helper), 'status', '--env-file', '/nonexistent', '--repo',
                                   str(self.repo), '--sha', self.target, '--certified', digest],
                                  capture_output=True, text=True,
                                  env={**os.environ, 'ENGINE_INSTALLED_MIGRATIONS_PRODUCTION_FIXTURE': str(listing)})
        self.assertEqual(host(self.control + '\n').returncode, im.READY)
        for manifest in ('', 'not-a-sha\n', 'e' * 40 + '\n'):
            with self.subTest(manifest=manifest):
                self.assertEqual(host(manifest).returncode, im.REFUSED)
        self.assertEqual(im.generation_control(generation / 'absent'), '')


class EngineInertMigration(unittest.TestCase):
    """2026-11-26 (O33): candidate 13bce958d4c3 was refused at the 13:00 Chicago
    selection: "Backup copy lacks installed migration 20261126011318,
    20261126014018, 20261126014434, 20261126064723" (issue #11599). Each is
    only fn_ca_horse_option_register calls with literal arguments; they merged
    and installed at about 07:15 Chicago, after the certified copy was taken.
    The fixture carries the four real files byte for byte."""
    INCIDENT = ('20261126011318', '20261126014018', '20261126014434', '20261126064723')
    CA = {'20261125000000': 'ca_ordinary'}
    LATER = '20261126100000'  # an ordinary (not inert) migration merged with them

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='engine-inert-migration-')
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name, 'repo')
        mig = self.repo / 'supabase' / 'migrations'
        mig.mkdir(parents=True)
        self.git('init', '-q')
        self.git('config', 'user.email', 'fixture@example.invalid')
        self.git('config', 'user.name', 'Migration fixture')
        (self.repo / 'README').write_text('empty tree\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'no migrations yet')
        self.empty = self.git('rev-parse', 'HEAD')
        owners = self.repo / 'server' / 'standby' / 'standby-owners.sql'
        owners.parent.mkdir(parents=True)
        owners.write_text('-- owners fixture\n')
        for v, n in self.CA.items():
            (mig / f'{v}_{n}.sql').write_text('SELECT 1;\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'target')
        self.target = self.git('rev-parse', 'HEAD')
        self.names = {}
        real = ROOT / 'supabase' / 'migrations'
        for version in self.INCIDENT:
            source = next(real.glob(version + '_*.sql'))
            (mig / source.name).write_bytes(source.read_bytes())
            self.names[version] = source.stem.split('_', 1)[1]
        (mig / f'{self.LATER}_ca_ordinary_later.sql').write_text('BEGIN;\nALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS note text;\nCOMMIT;\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'main: four register files and one ordinary file')
        self.control = self.git('rev-parse', 'HEAD')
        self.production = {**self.CA, **self.names, self.LATER: 'ca_ordinary_later'}
        self.copy = {**self.CA, self.LATER: 'ca_ordinary_later'}  # taken before the four installed

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], text=True).strip()

    def judge(self, copy, prod, inert, tree='default'):
        tree = im.tree_versions(str(self.repo), self.target, self.control) if tree == 'default' else tree
        data = evidence(copy)
        return im.judge(data, database(data), production(prod), None, tree, inert)

    def inert(self):
        return im.inert_versions(str(self.repo), self.control, self.target)

    def test_the_inert_set_is_exactly_the_four_register_files(self):
        self.assertEqual(self.inert(), frozenset(self.INCIDENT))
        repo = str(self.repo)
        for args in ((repo, ''), (repo, 'not-a-sha'), (repo, 'e' * 40), (repo, self.control, 'f' * 40),
                     (str(Path(self.tmp.name, 'none')), self.control)):
            with self.subTest(args=args[1:]):
                self.assertEqual(im.inert_versions(*args), frozenset())

    def test_a_version_the_target_ships_is_never_left_out(self):
        # The candidate's own files are required by version and name, never inert.
        self.assertEqual(im.inert_versions(str(self.repo), self.control, self.control), frozenset())
        self.assertEqual(im.inert_versions(str(self.repo), self.control), frozenset(self.INCIDENT))

    def test_more_inert_versions_than_the_cutover_can_try_leaves_nothing_out(self):
        # 15 post-certification inert migrations (> INERT_SUBSET_LIMIT=10, <= INERT_FULL_DROP_LIMIT=100)
        # are recognised in O(1) full-drop without exponential subset search.
        fifteen = frozenset(f'2026112620{i:04d}' for i in range(15))
        prod_15 = {**self.production, **{v: 'register' for v in fifteen}}
        ok15, why15 = self.judge(self.copy, prod_15, self.inert() | fifteen)
        self.assertTrue(ok15, why15)
        self.assertIsNotNone(im.inert_left_out(prod_15, self.inert() | fifteen, im.digest(self.copy)))

        # Exceeding INERT_FULL_DROP_LIMIT still fails closed and leaves nothing out.
        many = frozenset(f'2026112621{i:04d}' for i in range(im.INERT_FULL_DROP_LIMIT + 1))
        prod = {**self.production, **{v: 'register' for v in many}}
        ok, why = self.judge(self.copy, prod, self.inert() | many)
        self.assertFalse(ok)
        self.assertIn('lacks installed migration ' + self.INCIDENT[0], why)
        self.assertNotIn('engine-inert', why)
        self.assertEqual(im.bounded_inert(self.inert(), self.production), self.inert())

    def test_the_selection_replay_accepts_the_copy_lacking_only_the_four(self):
        inert = self.inert()
        ok, why = self.judge(self.copy, self.production, inert)
        self.assertTrue(ok, why)
        self.assertIn('left out as engine-inert: ' + ', '.join(self.INCIDENT), why)
        # Without the carve-out the refusal is exactly the 13:00 one.
        ok, why = self.judge(self.copy, self.production, frozenset())
        self.assertFalse(ok)
        self.assertEqual(why, 'Backup copy lacks installed migration ' + ', '.join(self.INCIDENT))
        # The selector itself, run in the tree.
        owners = (self.repo / 'server/standby/standby-owners.sql').read_bytes()
        data = evidence(self.copy)
        named = certificate_names(self.copy, str(self.repo), self.target, self.control)
        certified = {'database': {**database(data), 'ownersSha256': hashlib.sha256(owners).hexdigest()},
                     'schemaEvidence': data, 'certifiedInstalled': named}
        cwd = os.getcwd()
        os.chdir(self.repo)
        try:
            ok, why, _ = sel.current_schema(self.control, certified, self.empty, self.target,
                                            production(self.production))
        finally:
            os.chdir(cwd)
        self.assertTrue(ok, why)

    def test_a_missing_ordinary_migration_is_still_refused(self):
        copy = {v: n for v, n in self.copy.items() if v != self.LATER}
        ok, why = self.judge(copy, self.production, self.inert())
        self.assertFalse(ok)
        self.assertTrue(why.startswith('Backup copy lacks installed migration ' + self.LATER + ';'), why)
        self.assertIn('left out as engine-inert: ', why)

    def helper(self, *args, env=None):
        return subprocess.run(['python3', '-B', HELPER, *args], capture_output=True, text=True,
                              env={**os.environ, **(env or {})})

    def test_refresh_due_certified_digest_and_status_agree(self):
        tmp = Path(self.tmp.name)
        same = {s: hashlib.sha256(s.encode()).hexdigest() for s in se.SIGNATURES}
        data = evidence(self.copy, same)
        sha = hashlib.sha256(data).hexdigest()
        (tmp / 'copy.json').write_bytes(data)
        (tmp / 'production.json').write_text(json.dumps({'migrations': sorted([v, n] for v, n in self.production.items()),
                                                         'functions': {s: s for s in se.SIGNATURES}}))
        (tmp / 'certificate.json').write_text(json.dumps({'sha': self.target, 'database': database(data)}))
        due = self.helper('refresh-due', '--copy-evidence', str(tmp / 'copy.json'), '--copy-evidence-sha', sha,
                          '--production', str(tmp / 'production.json'), '--repo', str(self.repo),
                          '--control', self.control, '--sha', self.target)
        self.assertIn('due=false\n', due.stdout, due.stderr)
        self.assertIn('left out as engine-inert: ' + ', '.join(self.INCIDENT), due.stderr)
        only_control = self.helper('refresh-due', '--copy-evidence', str(tmp / 'copy.json'), '--copy-evidence-sha', sha,
                                   '--production', str(tmp / 'production.json'), '--repo', str(self.repo),
                                   '--control', self.control)
        self.assertIn('due=false\n', only_control.stdout, only_control.stderr)
        self.assertIn('due=true\n', self.helper('refresh-due', '--copy-evidence', str(tmp / 'copy.json'),
                                                '--copy-evidence-sha', sha, '--production',
                                                str(tmp / 'production.json'), '--repo', str(self.repo)).stdout)
        named = self.helper('certified-digest', '--evidence', str(tmp / 'copy.json'), '--certificate',
                            str(tmp / 'certificate.json'), '--repo', str(self.repo), '--sha', self.target,
                            '--control', self.control)
        self.assertEqual(named.returncode, 0, named.stderr)
        digest = named.stdout.strip()
        # The certificate still names the copy's own set: unchanged by O33.
        self.assertEqual(digest, im.digest(self.copy))
        listing = tmp / 'listing.json'

        def status(prod, certified, *extra):
            listing.write_text(json.dumps(sorted([v, n] for v, n in prod.items())))
            return self.helper('status', '--env-file', '/nonexistent', '--repo', str(self.repo), '--sha', self.target,
                               '--certified', certified, *extra,
                               env={'ENGINE_INSTALLED_MIGRATIONS_PRODUCTION_FIXTURE': str(listing)})
        ready = status(self.production, digest, '--control', self.control)
        self.assertEqual(ready.returncode, im.READY, ready.stdout)
        self.assertIn('left out as engine-inert: ' + ', '.join(self.INCIDENT), ready.stdout)
        # Only some of the four installed after certification: still READY, naming those.
        some = {v: n for v, n in self.production.items() if v not in self.INCIDENT[2:]}
        part = status(some, digest, '--control', self.control)
        self.assertEqual(part.returncode, im.READY, part.stdout)
        self.assertIn('left out as engine-inert: ' + ', '.join(self.INCIDENT[:2]), part.stdout)
        # Unchanged production: READY exactly as before.
        self.assertEqual(status(self.copy, digest, '--control', self.control).returncode, im.READY)
        # An inert version plus a renamed ordinary one: refused.
        renamed = status({**self.production, self.LATER: 'other'}, digest, '--control', self.control)
        self.assertEqual(renamed.returncode, im.REFUSED, renamed.stdout)
        # An ordinary migration installed after certification still refuses.
        mig = self.repo / 'supabase' / 'migrations'
        (mig / '20261126110000_ca_after.sql').write_text('ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS badge text;\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'ordinary migration after certification')
        newer = self.git('rev-parse', 'HEAD')
        later = status({**self.production, '20261126110000': 'ca_after'}, digest, '--control', newer)
        self.assertEqual(later.returncode, im.REFUSED, later.stdout)
        # No control, or an unreadable one, leaves nothing out: refused, never READY.
        self.assertEqual(status(self.production, digest).returncode, im.REFUSED)
        self.assertEqual(status(self.production, digest, '--control', 'e' * 40).returncode, im.REFUSED)

    def test_strictly_non_engine_training_and_social_migrations_are_inert_end_to_end(self):
        mig = self.repo / 'supabase' / 'migrations'
        training_v = '20261128010000'
        social_v = '20261128020000'
        engine_v = '20261128030000'
        (mig / f'{training_v}_training_bookmarks.sql').write_text(
            'BEGIN;\n'
            "SET LOCAL lock_timeout = '3s';\n"
            'CREATE TABLE IF NOT EXISTS public.training_bookmarks (\n'
            '  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,\n'
            '  spot_id TEXT NOT NULL,\n'
            '  PRIMARY KEY (user_id, spot_id)\n'
            ');\n'
            'CREATE INDEX IF NOT EXISTS idx_training_bookmarks_u ON public.training_bookmarks (user_id);\n'
            'ALTER TABLE public.training_bookmarks ENABLE ROW LEVEL SECURITY;\n'
            'COMMIT;\n'
        )
        (mig / f'{social_v}_social_prefs.sql').write_text(
            'ALTER TABLE public.social_feed_prefs ADD COLUMN IF NOT EXISTS compact BOOLEAN NOT NULL DEFAULT false;\n'
        )
        (mig / f'{engine_v}_engine_table_change.sql').write_text(
            'ALTER TABLE public.hand_history ADD COLUMN IF NOT EXISTS note TEXT;\n'
        )
        self.git('add', '.')
        self.git('commit', '-qm', 'add non-engine training/social and one engine migration')
        newer = self.git('rev-parse', 'HEAD')

        inert = im.inert_versions(str(self.repo), newer, self.target)
        self.assertIn(training_v, inert)
        self.assertIn(social_v, inert)
        self.assertNotIn(engine_v, inert)

        # Copy lacking ONLY the inert training + social migrations (plus O33) is accepted.
        prod_non_engine = {
            **self.production,
            training_v: 'training_bookmarks',
            social_v: 'social_prefs',
        }
        tree = im.tree_versions(str(self.repo), self.target, newer)
        ok, why = self.judge(self.copy, prod_non_engine, inert, tree=tree)
        self.assertTrue(ok, why)
        self.assertIn(training_v, why)
        self.assertIn(social_v, why)

        # Adding the engine table migration to production MUST refuse the same copy.
        prod_with_engine = {**prod_non_engine, engine_v: 'engine_table_change'}
        ok_eng, why_eng = self.judge(self.copy, prod_with_engine, inert, tree=tree)
        self.assertFalse(ok_eng)
        self.assertIn(engine_v, why_eng)

    def test_inert_classifier_fails_closed_on_all_five_audit_attack_classes(self):
        attacks = {
            # Class 1: E'...' / e'...' / U&'...' / backslash escape-string lexer desync
            'escape string E-quote injection':
                "INSERT INTO public.ui_notes VALUES (E'a\\''); DROP TABLE public.hands; -- ');",
            'escape string lowercase e-quote injection':
                "INSERT INTO public.ui_notes VALUES (e'a\\''); DROP TABLE public.hands; -- ');",
            'backslash inside single-quoted string':
                "INSERT INTO public.ui_notes VALUES ('a\\''); DROP TABLE public.hands; -- ');",
            'unicode escape string':
                "INSERT INTO public.ui_notes VALUES (U&'a\\0027');",
            # Class 2: Double-quoted identifiers evading schema/table checks
            'double-quoted schema and table in ALTER':
                'ALTER TABLE "public"."tables" ADD COLUMN x TEXT;',
            'double-quoted unqualified table in VIEW':
                'CREATE VIEW public.ui_v AS SELECT * FROM "hands";',
            'double-quoted REFERENCES target':
                'CREATE TABLE public.ui_notes (id INT REFERENCES "public"."hands"(id));',
            'double-quoted policy identifier':
                'CREATE POLICY "p_ui" ON public.ui_notes FOR SELECT USING (true);',
            # Class 3: Comma-separated FROM, USING outside policy/index, parenthesized FROM/JOIN
            'comma-join unqualified table':
                'CREATE VIEW public.ui_v AS SELECT * FROM public.ui_a, hands;',
            'comma-join with AS alias':
                'CREATE VIEW public.ui_v AS SELECT * FROM public.ui_a AS x, hands;',
            'comma-join in UPDATE FROM':
                "UPDATE public.ui_notes SET note = 'x' FROM public.ui_other, hands;",
            'parenthesized FROM table':
                'CREATE VIEW public.ui_v AS SELECT * FROM (hands);',
            'parenthesized FROM subquery':
                'CREATE VIEW public.ui_v AS SELECT * FROM (SELECT id FROM public.ui_a) AS sub;',
            'parenthesized JOIN':
                'CREATE VIEW public.ui_v AS SELECT * FROM public.ui_a JOIN (hands) ON true;',
            'DELETE USING engine table':
                'DELETE FROM public.ui_notes USING hands;',
            'ALTER COLUMN USING expression':
                'ALTER TABLE public.ui_notes ALTER COLUMN note TYPE INT USING 1;',
            'CREATE INDEX USING unknown access method':
                'CREATE INDEX idx_ui_bad ON public.ui_notes USING custom_am (id);',
            # Class 4: Table-linking / renaming / schema-moving / partitioning DDL
            'ALTER TABLE RENAME TO':
                'ALTER TABLE public.ui_notes RENAME TO hands;',
            'ALTER TABLE SET SCHEMA':
                'ALTER TABLE public.ui_notes SET SCHEMA smarter_private;',
            'ALTER TABLE INHERIT':
                'ALTER TABLE public.ui_notes INHERIT public.hands;',
            'CREATE TABLE INHERITS':
                'CREATE TABLE public.ui_notes (id INT) INHERITS (public.hands);',
            'CREATE TABLE LIKE':
                'CREATE TABLE public.ui_notes (LIKE public.hands);',
            'ALTER TABLE ATTACH PARTITION':
                'ALTER TABLE public.ui_notes ATTACH PARTITION public.ui_child FOR VALUES FROM (1) TO (2);',
            'ALTER TABLE DETACH PARTITION':
                'ALTER TABLE public.ui_notes DETACH PARTITION public.ui_child;',
            'CREATE TABLE PARTITION BY':
                'CREATE TABLE public.ui_notes (id INT) PARTITION BY RANGE (id);',
            # Class 5: Non-prefixed / arbitrary / dangerous Postgres function calls
            'credit_chips call in INSERT':
                'INSERT INTO public.ui_notes (note) VALUES (credit_chips(1));',
            'pg_terminate_backend call in VIEW':
                'CREATE VIEW public.ui_v AS SELECT pg_terminate_backend(1);',
            'settle_hand call in UPDATE':
                'UPDATE public.ui_notes SET note = settle_hand(id);',
            'settle_tournament call in INSERT':
                'INSERT INTO public.ui_notes (note) VALUES (settle_tournament());',
            'pg_sleep call in POLICY':
                'CREATE POLICY p_ui ON public.ui_notes FOR SELECT USING (pg_sleep(10) IS NULL);',
            'set_config call in DEFAULT':
                "CREATE TABLE public.ui_notes (id INT DEFAULT set_config('search_path', 'pg_catalog', false));",
            'table-named function call':
                'INSERT INTO public.ui_notes (note) VALUES (public.ui_notes(1));',
        }
        # They change nothing the engine uses, so they stopped waiting on 2026-12-27
        # (owner order): the copy holds no rows, and a reader changes no table.
        outside = {
            'double-quoted unqualified table in VIEW', 'double-quoted policy identifier',
            'comma-join unqualified table', 'comma-join with AS alias', 'comma-join in UPDATE FROM',
            'parenthesized FROM table', 'parenthesized FROM subquery', 'parenthesized JOIN',
            'DELETE USING engine table', 'ALTER COLUMN USING expression', 'CREATE INDEX USING unknown access method',
            'CREATE TABLE LIKE', 'CREATE TABLE PARTITION BY', 'set_config call in DEFAULT', 'table-named function call',
        }
        self.assertLessEqual(outside, set(attacks))
        for label in outside:
            with self.subTest(outside=label):
                self.assertTrue(im.engine_inert(attacks.pop(label)), label)
        for label, sql in attacks.items():
            with self.subTest(attack=label):
                self.assertFalse(im.engine_inert(sql), f'MUST fail closed for attack: {label}')

        legitimate = {
            'CREATE INDEX USING gin and btree': (
                'CREATE INDEX IF NOT EXISTS idx_ui_tags ON public.ui_notes USING gin (tags);\n'
                'CREATE INDEX IF NOT EXISTS idx_ui_id ON public.ui_notes USING btree (id);\n'
            ),
            'CREATE POLICY USING auth.uid and auth.role': (
                'CREATE POLICY p_ui_own ON public.ui_notes FOR SELECT '
                "USING (auth.uid() = user_id AND auth.role() = 'authenticated');\n"
            ),
            'parameterized types and pure built-ins': (
                'CREATE TABLE IF NOT EXISTS public.training_drills (\n'
                '  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),\n'
                '  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,\n'
                '  slug VARCHAR(64) NOT NULL,\n'
                '  score NUMERIC(10, 2) NOT NULL DEFAULT 0,\n'
                '  label TEXT NOT NULL DEFAULT COALESCE(lower(\'A\'), \'a\'),\n'
                '  created_at TIMESTAMPTZ NOT NULL DEFAULT now()\n'
                ');\n'
            ),
        }
        for label, sql in legitimate.items():
            with self.subTest(legitimate=label):
                self.assertTrue(im.engine_inert(sql), f'MUST remain inert for: {label}')


class OneQuestion(unittest.TestCase):
    """2027-01-01: the selector accepted 95aa79098cf0 and the 10:00 cutover refused it (run
    53159134100): "production's installed migrations (8ce74ae2d7ee, 6804 rows) are not the set the
    Backup copy was certified with (aa49d0934c56)", with no number. Recomputed from production's
    rows and git: the certificate lacked exactly the four files below. They merged after the
    target, and the certificate had been written from the target's own tree. The fixture carries
    the four real files byte for byte; only 20270101090559 is not engine-inert."""
    FOUR = ('20270101081506', '20270101085800', '20270101090559', '20270101113055')
    DECIDES = '20270101090559'
    INERT = ('20270101081506', '20270101085800', '20270101113055')
    CA = {'20261231000000': 'ca_ordinary'}
    WORLD_HUB = {'20270101101625': 'public_games_found_by_a_person'}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='one-question-')
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name, 'repo')
        self.mig = self.repo / 'supabase' / 'migrations'
        self.mig.mkdir(parents=True)
        self.git('init', '-q')
        self.git('config', 'user.email', 'fixture@example.invalid')
        self.git('config', 'user.name', 'Migration fixture')
        owners = self.repo / 'server' / 'standby' / 'standby-owners.sql'
        owners.parent.mkdir(parents=True)
        owners.write_text('-- owners fixture\n')
        self.owners = hashlib.sha256(owners.read_bytes()).hexdigest()
        self.empty = self.commit('no migrations yet')
        for v, n in self.CA.items():
            (self.mig / f'{v}_{n}.sql').write_text('SELECT 1;\n')
        self.target = self.commit('target')
        self.names = {}
        for version in self.FOUR:
            source = next((ROOT / 'supabase' / 'migrations').glob(version + '_*.sql'))
            (self.mig / source.name).write_bytes(source.read_bytes())
            self.names[version] = source.stem.split('_', 1)[1][:55]
        self.main = self.commit('main: the four files')
        self.production = {**self.CA, **self.names, **self.WORLD_HUB}

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], text=True).strip()

    def commit(self, message):
        self.git('add', '.')
        self.git('commit', '-qm', message)
        return self.git('rev-parse', 'HEAD')

    def less(self, *versions):
        return {v: n for v, n in self.production.items() if v not in versions}

    def certificate(self, copy, *, main=None, engine=False):
        """The digest a certificate of the target names, from the real command: with main as
        backup-step-helpers.py digest-control gives it, or, unread, with the run's own control
        commit, which for a push run is the target."""
        tmp, data = Path(self.tmp.name), evidence(copy)
        (tmp / 'copy.json').write_bytes(data)
        (tmp / 'certificate.json').write_text(json.dumps({'sha': self.target, 'database': database(data)}))
        done = subprocess.run(['python3', '-B', HELPER, 'certified-digest', '--evidence', str(tmp / 'copy.json'),
                               '--certificate', str(tmp / 'certificate.json'), '--repo', str(self.repo),
                               '--sha', self.target, '--control', main or self.target,
                               *(['--with-engine'] if engine else [])], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout.strip()

    def cutover(self, named, prod=None, control=None):
        listing = Path(self.tmp.name, 'listing.json')
        listing.write_text(json.dumps(sorted([v, n] for v, n in (prod or self.production).items())))
        return subprocess.run(['python3', '-B', HELPER, 'status', '--env-file', '/nonexistent', '--repo',
                               str(self.repo), '--sha', self.target, '--certified', named, '--control',
                               control or self.main], capture_output=True, text=True,
                              env={**os.environ, 'ENGINE_INSTALLED_MIGRATIONS_PRODUCTION_FIXTURE': str(listing)})

    def selector(self, copy, named, prod=None, control=None):
        data = evidence(copy)
        certified = {'database': {**database(data), 'ownersSha256': self.owners}, 'schemaEvidence': data,
                     'certifiedInstalled': named}
        cwd = os.getcwd()
        os.chdir(self.repo)
        try:
            return sel.current_schema(control or self.main, certified, self.empty, self.target,
                                      production(prod or self.production))[:2]
        finally:
            os.chdir(cwd)

    def test_a_copy_that_holds_the_files_is_certified_as_holding_them(self):
        named = self.certificate(self.production, main=self.main)
        ok, why = self.selector(self.production, named)
        self.assertTrue(ok, why)
        done = self.cutover(named)
        self.assertEqual(done.returncode, im.READY, done.stdout)

    def test_the_ten_am_certificate_is_refused_by_both_and_the_version_is_named(self):
        named = self.certificate(self.production)  # main not read: the certificate of that morning
        self.assertEqual(named, im.digest(self.CA))
        done = self.cutover(named)
        self.assertEqual(done.returncode, im.REFUSED, done.stdout)
        self.assertIn('installed or changed after certification', done.stdout)
        self.assertIn('production holds and the certificate does not name ' + self.DECIDES + ';', done.stdout)
        self.assertIn('engine-inert, not counted: ' + ', '.join(self.INERT), done.stdout)
        ok, why = self.selector(self.production, named)
        self.assertFalse(ok)
        self.assertIn('the cutover would refuse this certificate: production holds and the certificate does not '
                      'name ' + self.DECIDES, why)
        self.assertIn('the Backup copy does hold ' + self.DECIDES, why)

    def test_a_copy_that_lacks_the_engine_file_is_refused_by_both(self):
        copy = self.less(self.DECIDES)
        for main in (None, self.main):
            with self.subTest(main=main):
                named = self.certificate(copy, main=main)
                self.assertIn('lacks installed migration ' + self.DECIDES, self.selector(copy, named)[1])
                done = self.cutover(named)
                self.assertEqual(done.returncode, im.REFUSED, done.stdout)
                self.assertIn('does not name ' + self.DECIDES, done.stdout)

    def test_a_set_the_cutover_cannot_recognise_is_passed_over_by_the_selector(self):
        # Versions are given when a file is written, not when it installs. With more than
        # INERT_SUBSET_LIMIT inert files, a copy lacking one from the middle is not recognised from
        # a digest. Nothing is wrong with the build; the selector must not spend a cutover on it.
        source = next((ROOT / 'supabase' / 'migrations').glob(self.INERT[1] + '_*.sql')).read_text()
        more = {f'202701010{i:02d}000': 'later_inert' for i in range(20, 20 + im.INERT_SUBSET_LIMIT + 2)}
        for v, n in more.items():
            (self.mig / f'{v}_{n}.sql').write_text(source)
        main = self.commit('main: more inert files')
        prod = {**self.production, **more}
        copy = {v: n for v, n in prod.items() if v not in (sorted(more)[5], self.INERT[0])}
        named = self.certificate(copy, main=main)
        done = self.cutover(named, prod, main)
        self.assertEqual(done.returncode, im.REFUSED, done.stdout)
        ok, why = self.selector(copy, named, prod, main)
        self.assertFalse(ok)
        self.assertIn('the cutover would refuse this certificate', why)
        self.assertIn('could not be worked out from the digest', why)

    def test_a_version_only_the_certificate_has_and_one_that_cannot_be_found_are_said_so(self):
        named = self.certificate(self.production, main=self.main)
        gone = self.cutover(named, self.less(self.DECIDES))
        self.assertEqual(gone.returncode, im.REFUSED, gone.stdout)
        self.assertIn('the certificate names and production does not hold ' + self.DECIDES, gone.stdout)
        lost = self.cutover('f' * 64)
        self.assertEqual(lost.returncode, im.REFUSED, lost.stdout)
        self.assertIn('could not be worked out from the digest', lost.stdout)

    def test_naming_never_changes_the_verdict(self):
        named = self.certificate(self.production)
        listing = Path(self.tmp.name, 'listing.json')
        listing.write_text(json.dumps(sorted([v, n] for v, n in self.production.items())))
        with (patch.dict(os.environ, {'ENGINE_INSTALLED_MIGRATIONS_PRODUCTION_FIXTURE': str(listing)}),
              patch.object(im, 'difference_note', side_effect=RuntimeError('boom')), patch('builtins.print') as said):
            self.assertEqual(im.status('/nonexistent', str(self.repo), self.target, named, control=self.main),
                             im.REFUSED)
        self.assertIn('could not be read (boom)', said.call_args[0][0])

    def test_whatever_the_selector_accepts_the_cutover_accepts(self):
        accepted = 0
        for mask in range(16):
            lacks = [v for i, v in enumerate(self.FOUR) if mask >> i & 1]
            copy = self.less(*lacks)
            for main in (None, self.main):
                named = self.certificate(copy, main=main)
                ok, why = self.selector(copy, named)
                done = self.cutover(named)
                with self.subTest(lacks=lacks, main=bool(main)):
                    self.assertEqual(ok, done.returncode == im.READY, why + ' | ' + done.stdout)
                    # Right answer too: accepted exactly when the copy holds the engine's file and
                    # the certificate says so.
                    self.assertEqual(ok, self.DECIDES in copy and main is not None, why)
                accepted += ok
        self.assertEqual(accepted, 8)

    def test_a_certificate_that_names_no_set_is_never_selected(self):
        ok, why = self.selector(self.production, None)
        self.assertFalse(ok)
        self.assertIn('names no installed migration set', why)

    # 2027-01-01, 4:00 PM: a0e7f6d730 was certified at 3:06 PM on a copy that held HELD; LATER
    # installed by 3:08 PM, two of them numbered below five the copy held. The digest alone cannot
    # say which to leave out. The versions are the real ones; one inert file stands in for their text.
    HELD = ('20261227062647', '20270101042503', '20270101073551', '20270101091458', '20270101115632',
            '20270101165802', '20270101170500', '20270101170739', '20270101180202', '20270101185000')
    LATER = ('20270101163402', '20270101163513', '20270101190234', '20270101192732', '20270101192734',
             '20270101193211', '20270101200011', '20270101200012', '20270101200013')

    @staticmethod
    def text(version):
        return next((ROOT / 'supabase' / 'migrations').glob(version + '_*.sql')).read_text()

    def add(self, *versions, text=None):
        for v in versions:
            (self.mig / f'{v}_later.sql').write_text(text or self.text(self.INERT[1]))
        return self.commit('main: ' + versions[0])

    def both(self, copy, named, prod, main):
        ok, why = self.selector(copy, named, prod, main)
        done = self.cutover(named, prod, main)
        self.assertEqual(ok, done.returncode == im.READY, why + ' | ' + done.stdout)
        return ok

    def test_the_four_pm_build_is_recognised(self):
        main = self.add(*self.HELD, *self.LATER)
        copy = {**self.production, **dict.fromkeys(self.HELD, 'later')}
        prod = {**copy, **dict.fromkeys(self.LATER, 'later')}
        self.assertFalse(self.both(copy, self.certificate(copy, main=main), prod, main))
        named = self.certificate(copy, main=main, engine=True)
        self.assertTrue(self.both(copy, named, prod, main))
        # Nothing else is let through with them: an engine file gone, renamed or new.
        gone = {v: n for v, n in prod.items() if v != self.DECIDES}
        self.assertFalse(self.both(copy, named, gone, main))
        self.assertFalse(self.both(copy, named, {**prod, self.DECIDES: 'another_name'}, main))
        newer = self.add('20270101210000', text=self.text(self.DECIDES))
        self.assertFalse(self.both(copy, named, {**prod, '20270101210000': 'later'}, newer))
        # The same file merged and not installed changes nothing.
        self.assertTrue(self.both(copy, named, prod, newer))

    def test_it_is_accepted_exactly_when_the_engine_file_agrees(self):
        for mask in range(16):
            copy = self.less(*(v for i, v in enumerate(self.FOUR) if mask >> i & 1))
            for main in (None, self.main):
                with self.subTest(mask=mask, main=bool(main)):
                    named = self.certificate(copy, main=main, engine=True)
                    self.assertEqual(self.both(copy, named, self.production, self.main),
                                     self.DECIDES in copy and main is not None)

    def test_a_file_whose_class_changed_refuses(self):
        v = '20270101200000'
        inert, engine = self.text(self.INERT[1]), self.text(self.DECIDES)
        for was, now in ((inert, engine), (engine, inert)):
            with self.subTest(was='inert' if was is inert else 'engine'):
                before = self.add(v, text=was)
                copy = {**self.production, v: 'later'}
                named = self.certificate(copy, main=before, engine=True)
                after = self.add(v, text=now)
                later = self.add('20270101220000')
                prod = {**copy, '20270101220000': 'later'}
                self.assertTrue(self.both(copy, named, copy, after))  # the same set, whatever its class
                self.assertFalse(self.both(copy, named, prod, later))
                (self.mig / '20270101220000_later.sql').unlink()

    def test_what_a_status_names_is_read_back_exactly(self):
        full, engine = 'a' * 64, 'b' * 32
        words = f'Certified; engine {engine}; installed migrations {full}'
        self.assertLessEqual(len(words), 140)  # GitHub's limit for a status description
        self.assertEqual(im.named_set(words), f'{full}+{engine}')
        self.assertEqual(im.named_set('Certified on the Backup Engine; installed migrations ' + full), full)
        self.assertIsNone(im.named_set(f'Certified; engine {engine}'))
        for bad in (full + '+', f'{full}+{"b" * 31}', f'{full} {engine}', f'+{engine}'):
            self.assertEqual(self.cutover(bad).returncode, im.REFUSED, bad)


if __name__ == '__main__':
    unittest.main()
