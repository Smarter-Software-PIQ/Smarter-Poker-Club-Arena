#!/usr/bin/env python3
"""Real Git, filesystem, atomic seal journal and flock tests; no production IO."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from datetime import datetime, timezone, timedelta

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('seal', ROOT / 'server/scripts/engine-release-seal.py')
seal = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(seal)


# Immutable qualified SQL source of the reviewed reserved exact-seven operation.
PROMO_HISTORICAL_SOURCE = 'ef1d921b635318263b66445c33fce425a415bae1'


def historical_promo_source(path):
    return subprocess.check_output(['git', '-C', str(ROOT), 'show',
        PROMO_HISTORICAL_SOURCE + ':' + path])


class DatabaseReservation(unittest.TestCase):
    def setUp(self):
        # Git hooks export GIT_DIR/INDEX/WORK_TREE. A native fixture must never
        # inherit them or address its caller's checkout/index.
        self.original_git_environment = os.environ.copy()
        self.addCleanup(DatabaseReservation.restore_environment, self)
        for key in list(os.environ):
            if key.startswith('GIT_'):
                del os.environ[key]
        os.environ.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT='0')
        self.temp = tempfile.TemporaryDirectory(prefix='database-reservation-')
        self.root = Path(self.temp.name)
        self.repo = self.root / 'repo'; self.repo.mkdir()
        self.git('init', '-q', '--initial-branch=main')
        # These disposable repositories must have no writer after a Git command
        # returns: modern fetch detaches automatic maintenance, racing cleanup.
        # Disable only automatic fixture work (including older Git's auto-GC).
        self.git('config', 'maintenance.auto', 'false')
        self.git('config', 'gc.auto', '0')
        self.git('config', 'user.name', 'Native Fixture')
        self.git('config', 'user.email', 'fixture@example.invalid')
        self.git('config', 'core.hooksPath', str(self.root / 'no-hooks'))
        # Explicitly opted-in maintenance must finish before fixture cleanup.
        self.git('config', 'maintenance.autoDetach', 'false')
        self.git('config', 'gc.autoDetach', 'false')
        (self.repo / 'served.txt').write_text('served\n')
        self.git('add', '.'); self.git('commit', '-qm', 'serving boundary')
        self.serving = self.git('rev-parse', 'HEAD').strip()
        now = datetime.now(timezone.utc)
        iso = lambda d: d.isoformat().replace('+00:00', 'Z')
        self.window = {'id': 'native-db', 'ownerOrder': 'Explicit finite owner order for this native test',
            'contains': self.serving, 'notBefore': iso(now - timedelta(minutes=1)),
            'notAfter': iso(now + timedelta(minutes=30)), 'migrations': ['20990101000000_native.sql']}
        self.sql = '-- @install-window: daily-maintenance\nBEGIN;\nSELECT 1;\nCOMMIT;\n'
        (self.repo / 'supabase/migrations').mkdir(parents=True)
        (self.repo / 'supabase/migrations/20990101000000_native.sql').write_text(self.sql)
        self.publish_window()
        seal.STATE_DIR = self.root / 'state'; seal.STATE_FILE = seal.STATE_DIR / 'seal.json'
        seal.RESULT_DIR = seal.STATE_DIR / 'results'; seal.AUDIT_FILE = seal.STATE_DIR / 'audit.jsonl'
        seal.LOCK_FILE = self.root / 'seal.lock'; seal.ensure_dirs()
        self.state = {'schema': 1, 'generation': 1, 'desired': {'sha': self.serving,
            'imageId': 'sha256:' + '1' * 64}, 'highWaterSha': self.serving,
            'pending': None, 'finalization': None, 'committedRuns': {}}
        seal.write_state(self.state)
        self.before = seal.STATE_FILE.read_bytes()
        # Docker is a transport boundary; Git, locks, journal and admission run for real.
        seal.database_container_identity = lambda: {'running': True, **self.state['desired']}

    def restore_environment(self):
        os.environ.clear(); os.environ.update(self.original_git_environment)

    def tearDown(self):
        self.temp.cleanup()
        DatabaseReservation.restore_environment(self)

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], stderr=subprocess.PIPE).decode()

    def publish_window(self):
        p = self.repo / 'server/release/owner-maintenance-windows.json'; p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps({'version': 1, 'windows': [], 'databaseWindows': [self.window]}))
        self.git('add', '.'); self.git('commit', '--allow-empty', '-qm', 'reviewed database boundary')
        self.control = self.git('rev-parse', 'HEAD').strip()
        self.git('update-ref', 'refs/remotes/origin/main', self.control)

    def test_fetch_maintenance_finishes_before_fixture_cleanup(self):
        # The controller really fetches. Git 2.55 no longer runs maintenance
        # from commit, while fetch still does; exercise that actual trigger.
        trace = self.root / 'fetch-trace.jsonl'
        env = {**os.environ, 'GIT_TRACE2_EVENT': str(trace)}
        subprocess.check_output(['git', '-C', str(self.repo), '-c', 'maintenance.auto=true',
                                 'fetch', '--no-tags',
                                 str(self.repo), 'main'], env=env, stderr=subprocess.PIPE)
        events = [json.loads(line) for line in trace.read_text().splitlines()]
        maintenance = [event for event in events if event.get('event') == 'child_start'
                       and event.get('argv', [])[:3] == ['git', 'maintenance', 'run']]
        self.assertTrue(maintenance, 'real fetch must exercise automatic Git maintenance')
        for child in maintenance:
            self.assertNotIn('--detach', child['argv'])
            self.assertTrue(any(event.get('event') == 'child_exit'
                                and event.get('sid') == child['sid']
                                and event.get('child_id') == child['child_id']
                                and event.get('code') == 0 for event in events),
                            'fetch must reap its maintenance child before returning')

    def request(self, run='100-1'):
        return {'runId': run, 'controlSha': self.control, 'servingSha': self.serving, 'windowId': 'native-db'}

    def reserve(self, request=None):
        return seal.reserve_database_window(request or self.request(), str(self.repo))

    def test_real_protected_git_and_byte_exact_sql_journal(self):
        r = self.reserve()
        self.assertEqual(r['migrationSHA256'], hashlib.sha256(self.sql.encode()).hexdigest())
        self.assertEqual(r['endsAt'] - r['announcedAt'], 420000)
        self.assertEqual(r['type'], 'database-maintenance/v1')
        self.assertEqual(seal.STATE_FILE.read_bytes(), self.before)
        self.assertEqual(len(seal.AUDIT_FILE.read_text().splitlines()), 1)

    def test_exact_replay_keeps_original_fixed_stamp(self):
        first = self.reserve(); second = self.reserve()
        self.assertEqual(first, second)
        self.assertEqual(len(seal.AUDIT_FILE.read_text().splitlines()), 1)

    def test_rolling_hour_is_shared_with_engine_reservations(self):
        first = self.reserve()
        self.assertEqual(seal.recent_recovery_window('200-1', first['announcedAt']), '100-1')
        with self.assertRaises(SystemExit): self.reserve(self.request('200-1'))

    def test_engine_reservation_refuses_database_same_hour(self):
        import time
        seal.write_json_atomic(seal.STATE_DIR / 'engine-recovery-window-200-1.json', {'announcedAt': int(time.time()*1000)})
        with self.assertRaises(SystemExit): self.reserve()

    def test_ambiguous_reviewed_window_refused(self):
        p = self.repo / 'server/release/owner-maintenance-windows.json'
        p.write_text(json.dumps({'version': 1, 'databaseWindows': [self.window, self.window]}))
        self.git('add', '.'); self.git('commit', '-qm', 'ambiguous fixture')
        self.control = self.git('rev-parse', 'HEAD').strip(); self.git('update-ref', 'refs/remotes/origin/main', self.control)
        with self.assertRaises(SystemExit): self.reserve()

    def test_owner_order_missing_refused(self):
        self.window['ownerOrder'] = ''; self.publish_window()
        with self.assertRaises(SystemExit): self.reserve()

    def test_expiry_must_fit_whole_notice_and_break(self):
        self.window['notAfter'] = (datetime.now(timezone.utc)+timedelta(seconds=419)).isoformat()
        self.publish_window()
        with self.assertRaises(SystemExit): self.reserve()

    def test_unprotected_control_refused(self):
        self.git('update-ref', 'refs/remotes/origin/main', self.serving)
        with self.assertRaises(SystemExit): self.reserve()

    def test_wrong_serving_identity_refused(self):
        request = self.request(); request['servingSha'] = self.control
        with self.assertRaises(SystemExit): self.reserve(request)

    def test_replay_mutation_is_refused(self):
        self.reserve(); request = self.request(); request['windowId'] = 'other'
        with self.assertRaises(SystemExit): self.reserve(request)

    def test_unknown_or_multiple_files_refused(self):
        for files in [[], ['../../bad.sql'], ['20990101000000_native.sql'] * 2]:
            with self.subTest(files=files):
                self.window['migrations'] = files; self.publish_window()
                with self.assertRaises(SystemExit): self.reserve()

    def test_pending_engine_owner_refused(self):
        self.state['pending'] = {**self.state['desired'], 'mode':'deploy','expiresAt':9999999999,
            'used':False,'tokenHash':'a'*64,'runId':'200-1'}
        seal.write_state(self.state)
        with self.assertRaises(SystemExit): self.reserve()

    def test_wrong_immutable_image_is_refused(self):
        seal.database_container_identity = lambda: {'running': True, 'sha': self.serving, 'imageId': 'sha256:'+'2'*64}
        with self.assertRaises(SystemExit): self.reserve()

    def test_control_must_include_high_water_after_rollback(self):
        (self.repo/'later.txt').write_text('later')
        self.git('add','.'); self.git('commit','-qm','later protected high water')
        self.state['highWaterSha'] = self.git('rev-parse','HEAD').strip()
        self.git('update-ref','refs/remotes/origin/main',self.state['highWaterSha'])
        seal.write_state(self.state)
        with self.assertRaises(SystemExit): self.reserve()

    def test_ordinary_engine_list_does_not_admit_database(self):
        p=self.repo/'server/release/owner-maintenance-windows.json'
        p.write_text(json.dumps({'version':1,'windows':[self.window],'databaseWindows':[]}))
        self.git('add','.');self.git('commit','-qm','engine only fixture')
        self.control=self.git('rev-parse','HEAD').strip();self.git('update-ref','refs/remotes/origin/main',self.control)
        with self.assertRaises(SystemExit):self.reserve()


class DatabasePairReservation(unittest.TestCase):
    setUp = DatabaseReservation.setUp
    tearDown = DatabaseReservation.tearDown
    restore_environment = DatabaseReservation.restore_environment
    git = DatabaseReservation.git
    publish_window = DatabaseReservation.publish_window

    def prepare_pair(self):
        # Import only the actual protected anchor commit object, not its tree.
        # The disposable serving/control commits genuinely descend from it.
        anchor = seal.ATTENTION14_DATABASE_PAIR_ANCHOR
        raw = subprocess.check_output(['git', '-C', str(ROOT), 'cat-file', 'commit', anchor])
        imported = subprocess.check_output(['git', '-C', str(self.repo), 'hash-object', '-w', '-t',
            'commit', '--stdin'], input=raw).decode().strip()
        self.assertEqual(imported, anchor)
        # Older ancestors are irrelevant; this disposable graph ends at the real anchor.
        (self.repo/'.git/shallow').write_text(anchor+'\n')
        tree = self.git('rev-parse', 'HEAD^{tree}').strip()
        self.serving = subprocess.check_output(['git', '-C', str(self.repo), 'commit-tree', tree,
            '-p', anchor], input=b'disposable serving descendant\n').decode().strip()
        self.git('update-ref', 'refs/heads/main', self.serving)
        self.state['desired']['sha'] = self.serving
        self.state['highWaterSha'] = self.serving
        seal.write_state(self.state); self.before = seal.STATE_FILE.read_bytes()
        self.window.update(id=seal.ATTENTION14_DATABASE_PAIR_ID, contains=anchor,
            notBefore='2026-11-01T23:25:00Z', notAfter='2026-11-02T02:25:00Z',
            migrations=[f for f, _ in seal.ATTENTION14_DATABASE_PAIR])
        for file, expected in seal.ATTENTION14_DATABASE_PAIR:
            data = (ROOT/'supabase/migrations'/file).read_bytes()
            self.assertEqual(hashlib.sha256(data).hexdigest(), expected)
            (self.repo/'supabase/migrations'/file).write_bytes(data)
        self.publish_window()

    def reserve_pair(self, at='2026-11-01T23:30:00+00:00'):
        from unittest.mock import patch
        stamp = datetime.fromisoformat(at).timestamp()
        request = {'runId':'100-1', 'controlSha':self.control, 'servingSha':self.serving,
            'windowId':self.window['id']}
        with patch.object(seal.time, 'time', return_value=stamp):
            return seal.reserve_database_window(request, str(self.repo))

    def assert_no_pair_reservation(self):
        self.assertFalse((seal.STATE_DIR/'engine-recovery-window-100-1.json').exists())
        self.assertEqual(seal.STATE_FILE.read_bytes(), self.before)
        self.assertFalse(seal.AUDIT_FILE.exists())

    def test_exact_pair_has_ordered_typed_replay_binding(self):
        self.prepare_pair(); first = self.reserve_pair(); second = self.reserve_pair()
        self.assertEqual(first, second)
        self.assertEqual(first['type'], 'database-maintenance-pair/v1')
        self.assertEqual(first['migrations'], [{'migration':f, 'migrationSHA256':h}
            for f, h in seal.ATTENTION14_DATABASE_PAIR])
        self.assertNotIn('migration', first)
        self.assertEqual(first['endsAt']-first['announcedAt'], 420000)
        self.assertEqual(seal.STATE_FILE.read_bytes(), self.before)
        self.assertEqual(len(seal.AUDIT_FILE.read_text().splitlines()), 1)

    def test_wrong_pair_authority_refuses_before_journal(self):
        self.prepare_pair(); original = copy.deepcopy(self.window)
        for key, value in [('id','unknown-pair'), ('contains',self.serving),
                ('notAfter','2026-11-02T02:26:00Z'),
                ('migrations',list(reversed(original['migrations']))),
                ('migrations',original['migrations']+[original['migrations'][0]]),
                ('migrations',[original['migrations'][0]]),
                ('migrations',[original['migrations'][0]]*2)]:
            with self.subTest(key=key,value=value):
                self.window=copy.deepcopy(original);self.window[key]=value;self.publish_window()
                with self.assertRaises(SystemExit):self.reserve_pair()
                self.assert_no_pair_reservation()

    def test_pair_hash_change_refuses_before_journal(self):
        self.prepare_pair()
        for file, _ in seal.ATTENTION14_DATABASE_PAIR:
            p=self.repo/'supabase/migrations'/file; data=p.read_bytes();p.write_bytes(data+b'-- altered\n')
            self.publish_window()
            with self.assertRaises(SystemExit):self.reserve_pair()
            self.assert_no_pair_reservation();p.write_bytes(data)

    def test_pair_must_fit_fixed_expiry_and_keeps_original_unknown(self):
        self.prepare_pair()
        for at in ['2026-11-01T23:24:59+00:00','2026-11-02T02:18:01+00:00',
                '2026-11-02T02:25:00+00:00']:
            with self.subTest(at=at):
                with self.assertRaises(SystemExit):self.reserve_pair(at)
                self.assert_no_pair_reservation()
        first=self.reserve_pair()
        path=seal.STATE_DIR/'engine-recovery-window-100-1.json'
        altered=copy.deepcopy(first);altered['migrations'].reverse();seal.write_json_atomic(path,altered)
        with self.assertRaises(SystemExit):self.reserve_pair()
        self.assertEqual(json.loads(path.read_text()),altered)


class PromoDatabaseReservation(unittest.TestCase):
    setUp = DatabaseReservation.setUp
    tearDown = DatabaseReservation.tearDown
    restore_environment = DatabaseReservation.restore_environment
    git = DatabaseReservation.git
    publish_window = DatabaseReservation.publish_window
    assert_no_pair_reservation = DatabasePairReservation.assert_no_pair_reservation

    def prepare_promo(self):
        anchor = seal.PROMO_DATABASE_WINDOW_ANCHOR
        raw = subprocess.check_output(['git', '-C', str(ROOT), 'cat-file', 'commit', anchor])
        imported = subprocess.check_output(['git', '-C', str(self.repo), 'hash-object', '-w', '-t',
            'commit', '--stdin'], input=raw).decode().strip()
        self.assertEqual(imported, anchor)
        (self.repo/'.git/shallow').write_text(anchor+'\n')
        tree = self.git('rev-parse', 'HEAD^{tree}').strip()
        self.serving = subprocess.check_output(['git', '-C', str(self.repo), 'commit-tree', tree,
            '-p', anchor], input=b'disposable serving descendant\n').decode().strip()
        self.git('update-ref', 'refs/heads/main', self.serving)
        self.state['desired']['sha'] = self.serving
        self.state['highWaterSha'] = self.serving
        seal.write_state(self.state); self.before = seal.STATE_FILE.read_bytes()
        self.window.update(id=seal.PROMO_DATABASE_WINDOW_ID, contains=anchor,
            notBefore=seal.PROMO_DATABASE_WINDOW_BOUNDS[0], notAfter=seal.PROMO_DATABASE_WINDOW_BOUNDS[1],
            migrations=[f for f, _ in seal.PROMO_DATABASE_MIGRATIONS])
        # The reviewed exact-seven operation retains its qualified SQL forever.
        # Later qualified corrections to uninstalled files must not change its
        # replay/tamper fixture or the immutable production authority hashes.
        for file, expected in seal.PROMO_DATABASE_MIGRATIONS:
            data = historical_promo_source('supabase/migrations/' + file)
            self.assertEqual(hashlib.sha256(data).hexdigest(), expected)
            (self.repo/'supabase/migrations'/file).write_bytes(data)
        self.publish_window()

    def reserve_promo(self, at='2026-11-17T12:50:00+00:00', run='100-1'):
        from unittest.mock import patch
        with patch.object(seal.time, 'time', return_value=datetime.fromisoformat(at).timestamp()):
            return seal.reserve_database_window({'runId':run, 'controlSha':self.control,
                'servingSha':self.serving, 'windowId':self.window['id']}, str(self.repo))

    def test_exact_seven_protected_bytes_replay_and_shared_custody(self):
        self.prepare_promo(); first=self.reserve_promo()
        self.assertEqual(self.reserve_promo(), first)
        self.assertEqual(first['type'], 'database-maintenance-promo/v1')
        self.assertEqual(first['migrations'], [{'migration':f, 'migrationSHA256':h}
            for f,h in seal.PROMO_DATABASE_MIGRATIONS])
        self.assertEqual(first['endsAt']-first['announcedAt'], 420000)
        self.assertNotIn('migration', first)
        self.assertEqual(seal.STATE_FILE.read_bytes(), self.before)
        self.assertEqual(len(seal.AUDIT_FILE.read_text().splitlines()), 1)
        with self.assertRaises(SystemExit): self.reserve_promo(run='200-1')
        with self.assertRaises(SystemExit):
            self.reserve_promo(at='2026-11-17T12:51:00+00:00',run='200-1')
        self.assertEqual(self.reserve_promo(), first)

    def test_exact_authority_and_order_fail_closed_before_journal(self):
        self.prepare_promo(); original=copy.deepcopy(self.window)
        for key,value in [('id','unreviewed-promo'),('contains',self.serving),
                ('notBefore','2026-11-17T12:49:00Z'),('notAfter','2026-11-17T13:01:00Z'),
                ('migrations',list(reversed(original['migrations']))),
                ('migrations',original['migrations'][:-1]),
                ('migrations',original['migrations']+[original['migrations'][0]]),
                ('migrations',original['migrations'][:-1]+[original['migrations'][0]])]:
            with self.subTest(key=key,value=value):
                self.window=copy.deepcopy(original);self.window[key]=value;self.publish_window()
                with self.assertRaises(SystemExit):self.reserve_promo()
                self.assert_no_pair_reservation()

    def test_each_qualified_file_hash_is_enforced_before_journal(self):
        self.prepare_promo()
        for file,_ in seal.PROMO_DATABASE_MIGRATIONS:
            with self.subTest(file=file):
                p=self.repo/'supabase/migrations'/file; data=p.read_bytes()
                p.write_bytes(data+b'-- unqualified change\n'); self.publish_window()
                with self.assertRaises(SystemExit):self.reserve_promo()
                self.assert_no_pair_reservation();p.write_bytes(data)

    def test_expiry_and_unknown_receipt_are_not_extended_or_replaced(self):
        self.prepare_promo()
        for at in ['2026-11-17T12:49:59+00:00','2026-11-17T12:53:01+00:00','2026-11-17T13:00:00+00:00']:
            with self.subTest(at=at):
                with self.assertRaises(SystemExit):self.reserve_promo(at)
                self.assert_no_pair_reservation()
        first=self.reserve_promo();path=seal.STATE_DIR/'engine-recovery-window-100-1.json'
        altered=copy.deepcopy(first);altered['migrations'].reverse();seal.write_json_atomic(path,altered)
        with self.assertRaises(SystemExit):self.reserve_promo()
        self.assertEqual(json.loads(path.read_text()),altered)


CONTROLLER_SPEC = importlib.util.spec_from_file_location('db_controller', ROOT/'scripts/ci/database-maintenance-window.py')
controller = importlib.util.module_from_spec(CONTROLLER_SPEC)
CONTROLLER_SPEC.loader.exec_module(controller)

class ControllerCertificates(unittest.TestCase):
    def setUp(self):
        self.request={'servingSha':'a'*40}
        self.reservation={'announcedAt':100000,'endsAt':520000}
        self.h={'running':True,'releaseSha':'a'*40,'instanceId':'1-12345678','maintenance':{
            'active':True,'phase':'counting_down','durableConfirmed':True,'readyForRestart':True,
            'unparkedTables':0,'reason':'Deployment Recovery','breakEndsAt':520000,'remainingMs':285000,
            'presentation':{'break_id':100000}}}

    def test_exact_drained_freeze_admits(self):
        self.assertTrue(controller.freeze_certificate(self.h,self.request,'1-12345678',self.reservation))

    def test_every_freeze_boundary_fails_closed(self):
        for key,value in [('active',False),('phase','last_hand'),('durableConfirmed',False),
                ('readyForRestart',False),('unparkedTables',1),('reason','Other'),('breakEndsAt',520001),('remainingMs',284999)]:
            with self.subTest(key=key):
                h=copy.deepcopy(self.h);h['maintenance'][key]=value
                self.assertFalse(controller.freeze_certificate(h,self.request,'1-12345678',self.reservation))
        self.h['maintenance']['presentation']['break_id']=1
        self.assertFalse(controller.freeze_certificate(self.h,self.request,'1-12345678',self.reservation))

    def thawed(self):
        h=copy.deepcopy(self.h);h['maintenance'].update(active=False,phase='idle',resumeWaves={
            'total':8,'done':8,'startedAt':520000,'finishedAt':531000})
        return h

    def test_own_v3_thaw_and_complete_resume_admits(self):
        self.assertTrue(controller.thaw_certificate(self.thawed(),self.request,'1-12345678',self.reservation,531000))

    def test_historical_thaw_or_incomplete_waves_refused(self):
        for key,value in [('startedAt',1),('finishedAt',1),('done',7),('total',0)]:
            h=self.thawed();h['maintenance']['resumeWaves'][key]=value
            self.assertFalse(controller.thaw_certificate(h,self.request,'1-12345678',self.reservation,531000))
        h=self.thawed();h['maintenance']['presentation']['break_id']=1
        self.assertFalse(controller.thaw_certificate(h,self.request,'1-12345678',self.reservation,531000))

    def test_replaced_engine_refused(self):
        self.h['instanceId']='2-12345678'
        with self.assertRaises(ValueError):controller.freeze_certificate(self.h,self.request,'1-12345678',self.reservation)

    def test_unknown_ack_is_observed_not_replayed(self):
        calls=[]
        def lost(args,timeout):
            calls.append(args);raise subprocess.TimeoutExpired(args,timeout)
        self.assertEqual(controller.request_fixed_window('code',100000,lost),'unknown')
        self.assertEqual(len(calls),1)
        self.assertEqual(calls[0][-1],'100000')

    def test_known_refusal_is_not_unknown_or_retried(self):
        calls=[]
        def refusal(args,timeout):calls.append(args);return '{"status":"busy"}'
        with self.assertRaises(ValueError):controller.request_fixed_window('code',100000,refusal)
        self.assertEqual(len(calls),1)


class ControllerLifecycle(unittest.TestCase):
    # Real Git, source binding, OS locks and durable seal/terminal files.
    # Docker, health, clock and the already-qualified SQL install are explicit
    # fixture boundaries; no production process or database is contacted.
    git = DatabaseReservation.git
    publish_window = DatabaseReservation.publish_window
    request = DatabaseReservation.request

    def setUp(self):
        DatabaseReservation.setUp(self)
        self.environment = os.environ.copy()
        os.environ.update(ENGINE_RELEASE_STATE_DIR=str(seal.STATE_DIR), ENGINE_RELEASE_STATE_FILE=str(seal.STATE_FILE),
            ENGINE_RELEASE_RESULT_DIR=str(seal.RESULT_DIR), ENGINE_RELEASE_AUDIT_FILE=str(seal.AUDIT_FILE),
            ENGINE_RELEASE_LOCK_FILE=str(seal.LOCK_FILE))
        self.source=(ROOT/'scripts/ci/database-maintenance-window.py').read_text()
        (self.repo/'scripts/ci').mkdir(parents=True)
        (self.repo/'scripts/ci/database-maintenance-window.py').write_text(self.source)
        (self.repo/'server/scripts').mkdir(parents=True)
        (self.repo/'server/scripts/engine-release-seal.py').write_text((ROOT/'server/scripts/engine-release-seal.py').read_text())
        self.git('add','.');self.git('commit','-qm','qualified host source')
        self.control=self.git('rev-parse','HEAD').strip();self.git('update-ref','refs/remotes/origin/main',self.control)
        self.git('remote','add','origin',str(self.repo))
        # Docker is the fixture boundary. A newly written executable can stall
        # in OS launch checks past the actual 30s inspect deadline. Run the
        # installed printf with data only, retaining the seal's subprocess
        # options and the real Git operations in the same process.
        from unittest.mock import patch
        real_run = subprocess.run
        self.inspect_answer = {'running': True, **self.state['desired']}
        self.inspect_command = ['docker', 'container', 'inspect', '--format',
            '{"imageId":{{json .Image}},"sha":{{json (index .Config.Labels "sp.release.sha")}},"running":{{json .State.Running}}}',
            'club-arena-engine']
        def fixture_run(args, *rest, **kwargs):
            if isinstance(args, (list, tuple)) and args and args[0] == 'docker':
                self.assertEqual(list(args), self.inspect_command)
                args = ['/usr/bin/printf', '%s\\n', json.dumps(self.inspect_answer)]
            return real_run(args, *rest, **kwargs)
        inspect_transport = patch.object(subprocess, 'run', fixture_run)
        inspect_transport.start()
        self.addCleanup(inspect_transport.stop)
        self.saved={k:getattr(controller,k,None) for k in ['ROOT','REPO','ENGINE_LOCK','SOURCE_LOCK','REMOTE_SOURCE','health','command','emit','time','select','signal']}
        controller.ROOT=seal.STATE_DIR;controller.REPO=str(self.repo);controller.ENGINE_LOCK=str(self.root/'engine.lock')
        controller.SOURCE_LOCK=str(self.root/'source.lock')
        controller.REMOTE_SOURCE=self.source
        import io,time,types
        self.clock=types.SimpleNamespace(now=time.time())
        self.clock.time=lambda:self.clock.now
        self.clock.sleep=lambda n:setattr(self.clock,'now',self.clock.now+n)
        controller.time=self.clock
        controller.signal=types.SimpleNamespace(SIGHUP=1,SIGTERM=15,SIGINT=2,SIG_IGN=1,signal=lambda *a:None)
        controller.select=types.SimpleNamespace(select=lambda readers,*a:(readers,[],[]))
        self.saved_stdin=controller.sys.stdin
        controller.sys.stdin=io.StringIO(json.dumps(self.request())+'\n'+json.dumps({'runId':'100-1','installer':'passed'})+'\n')
        self.messages=[];controller.emit=self.messages.append
        self.sent=[];self.unknown=False;self.stale=False
        def transport(args,timeout=30):
            self.sent.append(args)
            if args[0]=='docker':
                if self.unknown:raise subprocess.TimeoutExpired(args,timeout)
                return '{"status":"accepted"}'
            return command_real(args,timeout)
        def command_real(args,timeout):
            return subprocess.check_output(args,timeout=timeout,stderr=subprocess.PIPE).decode()
        controller.command=transport
        self.reads=0
        def snapshot():
            self.reads+=1
            h={'running':True,'status':'ok','liveness':'ok','releaseSha':self.serving,'instanceId':'1-12345678',
               'maintenance':{'active':False,'phase':'idle'}}
            path=seal.STATE_DIR/'engine-recovery-window-100-1.json'
            if not path.exists():return h
            r=json.loads(path.read_text());end=r['endsAt'];stamp=r['announcedAt']
            if not any(m.get('phase')=='install' for m in self.messages):
                self.clock.now=max(self.clock.now,(stamp+120000)/1000)
                h['maintenance']={'active':True,'phase':'counting_down','durableConfirmed':True,'readyForRestart':True,
                    'unparkedTables':0,'reason':'Deployment Recovery','breakEndsAt':end,'remainingMs':300000,
                    'presentation':{'break_id':stamp}}
            else:
                self.clock.now=(end+(90001 if self.stale else 1000))/1000
                h['maintenance'].update(presentation={'break_id':1 if self.stale else stamp},
                    resumeWaves={'total':8,'done':8,'startedAt':end,'finishedAt':end+1000})
            return h
        controller.health=snapshot

    def tearDown(self):
        controller.sys.stdin=self.saved_stdin
        for k,v in self.saved.items():setattr(controller,k,v)
        os.environ.clear();os.environ.update(self.environment)
        DatabaseReservation.tearDown(self)

    def test_fixture_fetch_does_not_launch_automatic_maintenance(self):
        # Fetch is real in the controller. A detached Git child can outlive
        # check_output and recreate .git entries during TemporaryDirectory cleanup.
        environment = os.environ.copy()
        environment['GIT_TRACE'] = '1'
        result = subprocess.run(['git', '-C', str(self.repo), 'fetch', '--no-tags', 'origin', 'main'],
            env=environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
        self.assertNotRegex(result.stderr.decode(), r'(?:maintenance run|gc --auto)')

    def test_docker_stand_in_starts_no_interpreter(self):
        answer = subprocess.run(self.inspect_command, env={'PATH': str(self.root/'empty')},
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=30)
        self.assertEqual(json.loads(answer.stdout), {'running': True, **self.state['desired']})

    def test_inspect_refuses_other_commands_and_treats_the_answer_as_data(self):
        with self.assertRaises(AssertionError):
            subprocess.run(['docker', 'inspect', 'another-container'])
        self.inspect_answer = {'value': '$(echo expanded) %s'}
        reply = subprocess.run(self.inspect_command, check=True, capture_output=True, timeout=30)
        self.assertEqual(json.loads(reply.stdout), self.inspect_answer)

    def test_complete_same_instance_and_terminal_receipt(self):
        controller.remote()
        self.assertEqual([m['phase'] for m in self.messages],['reserved','install','terminal'])
        receipt=self.messages[-1]['receipt']
        self.assertEqual(receipt['result'],'completed')
        self.assertEqual(receipt['controlSHA256'],hashlib.sha256(self.source.encode()).hexdigest())
        self.assertEqual(seal.STATE_FILE.read_bytes(),self.before)
        self.assertEqual(sum(a[0]=='docker' for a in self.sent),1)
        self.assertTrue((seal.STATE_DIR/'database-maintenance-result-100-1.json').exists())

    def test_lost_ack_reattaches_same_window_without_resending(self):
        self.unknown=True;controller.remote()
        self.assertEqual(self.messages[-1]['receipt']['result'],'completed')
        self.assertEqual(sum(a[0]=='docker' for a in self.sent),1)

    def test_stale_thaw_cannot_certify(self):
        self.stale=True
        with self.assertRaises(ValueError):controller.remote()
        self.assertEqual(self.messages[-1]['receipt']['result'],'unproven')

    def test_active_older_consumer_lock_refuses_before_reservation(self):
        import fcntl
        with open(controller.ENGINE_LOCK,'a+') as holder:
            fcntl.flock(holder,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):controller.remote()
        self.assertFalse((seal.STATE_DIR/'engine-recovery-window-100-1.json').exists())

    def test_awaiting_engine_owner_refuses_before_reservation(self):
        p=seal.STATE_DIR/'engine-release-requests';p.mkdir();(p/'200-1.awaiting-certificate').write_text('owned')
        with self.assertRaises(ValueError):controller.remote()
        self.assertFalse((seal.STATE_DIR/'engine-recovery-window-100-1.json').exists())


class PairControllerLifecycle(unittest.TestCase):
    setUp = ControllerLifecycle.setUp
    tearDown = ControllerLifecycle.tearDown
    git = DatabaseReservation.git
    publish_window = DatabaseReservation.publish_window
    request = DatabaseReservation.request
    prepare_pair = DatabasePairReservation.prepare_pair

    def test_pair_reservation_through_same_instance_own_thaw(self):
        from unittest.mock import patch
        import io, time
        self.prepare_pair()
        # The Docker transport fixture must describe the new disposable serving descendant.
        self.inspect_answer = {'running': True, **self.state['desired']}
        fixed = datetime.fromisoformat('2026-11-01T23:30:00+00:00').timestamp()
        self.clock.now = fixed
        request = {'runId':'100-1','controlSha':self.control,'servingSha':self.serving,
            'windowId':seal.ATTENTION14_DATABASE_PAIR_ID}
        controller.sys.stdin = io.StringIO(json.dumps(request)+'\n'+
            json.dumps({'runId':'100-1','installer':'passed'})+'\n')
        with patch.object(time,'time',return_value=fixed):
            controller.remote()
        self.assertEqual([m['phase'] for m in self.messages],['reserved','install','terminal'])
        receipt=self.messages[-1]['receipt']
        self.assertEqual(receipt['result'],'completed')
        self.assertTrue(receipt['thawed'])
        self.assertEqual(receipt['type'],'database-maintenance-pair/v1')
        self.assertEqual(receipt['migrations'],[{'migration':f,'migrationSHA256':h}
            for f,h in seal.ATTENTION14_DATABASE_PAIR])
        self.assertEqual(receipt['servingSha'],self.serving)
        self.assertEqual(sum(a[0]=='docker' for a in self.sent),1)
        self.assertEqual(seal.STATE_FILE.read_bytes(),self.before)


class PairTerminalBinding(unittest.TestCase):
    def test_protected_local_pair_and_exact_terminal(self):
        old=os.getcwd()
        try:
            os.chdir(ROOT)
            expected=controller.expected_pair_binding('2026-11-01-attention14-two-sql-database-operation')
            controller.validate_pair_terminal(copy.deepcopy(expected),expected)
            for mutate in [lambda r:r['migrations'].reverse(),
                    lambda r:r['migrations'].pop(),
                    lambda r:r['migrations'][1].update(migrationSHA256='0'*64),
                    lambda r:r.update(type='database-maintenance/v1'),
                    lambda r:r.update(migration='ambiguous')]:
                receipt=copy.deepcopy(expected);mutate(receipt)
                with self.assertRaises(ValueError):controller.validate_pair_terminal(receipt,expected)
            self.assertIsNone(controller.expected_pair_binding('native-db'))
            controller.validate_pair_terminal({},None)
        finally:os.chdir(old)


class PromoTerminalBinding(unittest.TestCase):
    def test_protected_source_binding_queue_order_and_unchanged_budgets(self):
        self.assertEqual(controller.PROMO_DATABASE_MIGRATIONS,seal.PROMO_DATABASE_MIGRATIONS)
        self.assertEqual(controller.PROMO_DATABASE_WINDOW_ID,seal.PROMO_DATABASE_WINDOW_ID)
        self.assertEqual(controller.PROMO_DATABASE_WINDOW_ANCHOR,seal.PROMO_DATABASE_WINDOW_ANCHOR)
        self.assertEqual(controller.PROMO_DATABASE_WINDOW_BOUNDS,seal.PROMO_DATABASE_WINDOW_BOUNDS)
        # Use the installer's actual relation-group ordering, not a second sorting rule.
        js = """import fs from 'node:fs';
import {orderWindowQueue,windowLocks,TRANSACTION_BUDGET_SECONDS,WINDOW_LOCK_TIMEOUT_MS,
WINDOW_STATEMENT_TIMEOUT_MS,START_RESERVE_SECONDS,COMMIT_RESERVE_SECONDS} from './scripts/ci/maintenance-window-migrations.mjs';
const files=JSON.parse(process.argv[1]);console.log(JSON.stringify({files:orderWindowQueue(files.map(file=>({file,
locks:windowLocks(fs.readFileSync('supabase/migrations/'+file,'utf8'))}))).map(x=>x.file),
budgets:[TRANSACTION_BUDGET_SECONDS,WINDOW_LOCK_TIMEOUT_MS,WINDOW_STATEMENT_TIMEOUT_MS,START_RESERVE_SECONDS,COMMIT_RESERVE_SECONDS]}));"""
        result=json.loads(subprocess.check_output(['node','--input-type=module','-e',js,
            json.dumps([f for f,_ in seal.PROMO_DATABASE_MIGRATIONS])],cwd=ROOT))
        self.assertEqual(result['files'],[f for f,_ in seal.PROMO_DATABASE_MIGRATIONS])
        self.assertEqual(result['budgets'],[8,1000,5000,150,100])
        self.assertEqual(len(result['files'])*result['budgets'][0],56)
        historical=tempfile.TemporaryDirectory(prefix='promo-consumed-binding-')
        self.addCleanup(historical.cleanup)
        source=Path(historical.name)
        for path in ['server/release/owner-maintenance-windows.json'] + [
                'supabase/migrations/'+file for file,_ in seal.PROMO_DATABASE_MIGRATIONS]:
            target=source/path; target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes((ROOT/path).read_bytes() if path.endswith('owner-maintenance-windows.json') else historical_promo_source(path))
        for file,expected_hash in seal.PROMO_DATABASE_MIGRATIONS:
            self.assertEqual(hashlib.sha256((source/'supabase/migrations'/file).read_bytes()).hexdigest(),expected_hash)
        old=os.getcwd()
        try:
            os.chdir(source)
            expected=controller.expected_pair_binding(seal.PROMO_DATABASE_WINDOW_ID)
            controller.validate_pair_terminal(copy.deepcopy(expected),expected)
            for mutate in [lambda r:r['migrations'].reverse(),lambda r:r['migrations'].pop(),
                    lambda r:r['migrations'][0].update(migrationSHA256='0'*64),
                    lambda r:r.update(type='database-maintenance/v1'),lambda r:r.update(migration='ambiguous')]:
                receipt=copy.deepcopy(expected);mutate(receipt)
                with self.assertRaises(ValueError):controller.validate_pair_terminal(receipt,expected)
        finally:os.chdir(old)


class RunnerPreflight(unittest.TestCase):
    def test_already_installed_never_contacts_host_or_requests_break(self):
        from unittest.mock import patch
        import types
        with tempfile.TemporaryDirectory(prefix='database-noop-') as directory:
            old=os.getcwd()
            try:
                os.chdir(directory)
                with patch.dict(os.environ, {'GITHUB_EVENT_NAME':'workflow_dispatch','GITHUB_REF':'refs/heads/main',
                        'OWNER_WINDOW_ID':'reviewed-db','GITHUB_SHA':'a'*40}), \
                        patch.object(controller.subprocess,'run',return_value=types.SimpleNamespace(returncode=0,stdout='NOTHING QUEUED')) as preflight, \
                        patch.object(controller.urllib.request,'urlopen',side_effect=AssertionError('network forbidden')):
                    controller.runner()
                self.assertIn('--preflight-only',preflight.call_args.args[0])
                receipt=json.loads(Path('artifacts/database-maintenance/receipt.json').read_text())
                self.assertEqual(receipt['result'],'already-installed')
                self.assertTrue(receipt['noMaintenanceRequested'])
            finally:os.chdir(old)

    def test_unreadable_history_refuses_before_host(self):
        from unittest.mock import patch
        import types
        with patch.dict(os.environ, {'GITHUB_EVENT_NAME':'workflow_dispatch','GITHUB_REF':'refs/heads/main','OWNER_WINDOW_ID':'reviewed-db'}), \
                patch.object(controller.subprocess,'run',return_value=types.SimpleNamespace(returncode=3,stdout='UNKNOWN')), \
                patch.object(controller.urllib.request,'urlopen',side_effect=AssertionError('network forbidden')):
            with self.assertRaises(ValueError):controller.runner()


class HookEnvironmentIsolation(unittest.TestCase):
    def test_valid_caller_repository_config_head_and_index_are_unchanged(self):
        from unittest.mock import patch
        safe = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        safe.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        with tempfile.TemporaryDirectory(prefix='caller-git-sentinel-') as directory:
            caller = Path(directory)
            def git(*args):
                return subprocess.check_output(['git', '-C', directory, *args], env=safe, stderr=subprocess.PIPE)
            git('init', '-q', '--initial-branch=main')
            git('config', 'user.name', 'Caller Sentinel')
            git('config', 'user.email', 'sentinel@example.invalid')
            (caller/'sentinel').write_text('unchanged caller source\n')
            git('add', '.'); git('commit', '-qm', 'caller sentinel')
            paths = [caller/'.git'/name for name in ('HEAD', 'config', 'index', 'refs/heads/main')]
            before = {str(p): p.read_bytes() for p in paths}
            poison = {'GIT_DIR':str(caller/'.git'), 'GIT_WORK_TREE':directory,
                      'GIT_INDEX_FILE':str(caller/'.git/index'), 'GIT_CONFIG_COUNT':'1',
                      'GIT_CONFIG_KEY_0':'core.bare', 'GIT_CONFIG_VALUE_0':'true'}
            with patch.dict(os.environ, poison):
                fixture = DatabaseReservation('test_real_protected_git_and_byte_exact_sql_journal')
                try:
                    fixture.setUp()
                    fixture.test_real_protected_git_and_byte_exact_sql_journal()
                finally:
                    fixture.tearDown()
                    fixture.doCleanups()
                self.assertEqual(os.environ['GIT_DIR'], poison['GIT_DIR'])
            self.assertEqual({str(p): p.read_bytes() for p in paths}, before)


if __name__ == '__main__':
    unittest.main()
