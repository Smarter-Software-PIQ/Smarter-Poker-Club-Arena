#!/usr/bin/env python3
"""Run the REAL engine-owner-restart.sh against a stubbed host.

The stubbed Docker keeps one container in a state file and writes every
mutation it is asked for to a log, so each case can say exactly what the
script did to the engine: nothing, or one stop then one start of the same
container. Every other host fact (seal, systemd units, /health, the database
leader, the forced restore) is scripted. The clock is the real clock moved to
a chosen America/Chicago minute, so a case never depends on when it runs.
"""
from __future__ import annotations

import base64
from datetime import datetime
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / 'server/scripts'
SHA = 'a' * 40
OTHER = 'b' * 40
IMAGE = 'sha256:' + 'c' * 64
CONTAINER_ID = 'd' * 64
BEFORE_INSTANCE = '1-aaaaaaaa'
AFTER_INSTANCE = '1-bbbbbbbb'
CHICAGO = ZoneInfo('America/Chicago')
# 14:30 is clear of every cycle's own drain and break.
CLEAR = datetime(2026, 7, 15, 14, 30, tzinfo=CHICAGO)
SEAL_LINE = json.dumps({'at': 1798689676, 'event': 'commit', 'generation': 518,
                        'desired': {'sha': SHA, 'imageId': IMAGE}}, separators=(',', ':'), sort_keys=True)
ORDER = {
    'order': 'emergency hard reset now',
    'orderedBy': 'Dan, chat, 21:25 CST December 30',
    'reason': 'Nightly 35K stuck in a successor restart loop',
    'actor': 'Smarter-Poker',
    'runUrl': 'https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena/actions/runs/123',
}

DOCKER = r'''#!/usr/bin/env python3
import json, os, sys, time
path = os.environ['RESTART_TEST_STATE']
state = json.load(open(path))
def save(): json.dump(state, open(path, 'w'))
def mutated(text):
    with open(os.environ['RESTART_TEST_MUTATIONS'], 'a') as fh: fh.write(text + '\n')
args = sys.argv[1:]
if args[:3] == ['container', 'inspect', '-f']:
    facts = {
        '{{.State.Status}}': state['status'],
        '{{index .Config.Labels "sp.release.sha"}}': state['label'],
        '{{index .Config.Labels "sp.role"}}': 'engine',
        '{{.Image}}': state['image'],
        '{{.Id}}': state['id'],
        '{{.State.StartedAt}}': '2026-12-31T05:00:00Z' if state['restarted'] else '2026-12-31T04:00:32Z',
        '{{.State.ExitCode}}': str(state['exit_code']),
    }
    print(facts[args[3]]); raise SystemExit(0)
if args[0] == 'stop' and args[1] == '-t':
    mutated('stop ' + args[2] + ' ' + args[3])
    if state['stop_fails']: raise SystemExit(1)
    state['status'] = 'exited'; state['exit_code'] = state['stop_exit']; save(); raise SystemExit(0)
if args[0] == 'start':
    mutated('start ' + args[1])
    if state['start_fails']: raise SystemExit(1)
    state['status'] = 'running'; state['restarted'] = True; save(); raise SystemExit(0)
mutated('UNEXPECTED ' + ' '.join(args))
raise SystemExit(2)
'''

CURL = r'''#!/usr/bin/env python3
import json, os, sys
state = json.load(open(os.environ['RESTART_TEST_STATE']))
if state['status'] != 'running': raise SystemExit(7)
restarted = state['restarted']
if not restarted and not state['responsive']: raise SystemExit(7)
if restarted and state['health_after'] == 'never': raise SystemExit(7)
instance = '1-aaaaaaaa'
if restarted and state['health_after'] != 'same_instance': instance = state['after_instance']
body = {
    'running': True, 'liveness': 'ok', 'releaseSha': state['serving_sha'], 'instanceId': instance,
    'uptime': 120, 'wholeFleetStalled': False, 'stalledTableCount': 0, 'activeTables': 40, 'activeTournaments': 7,
    'dealRate': {'handsInWindow': state['hands_after'] if restarted else 207,
                 'tablesExpectedDealing': state['tables_expected']},
    'maintenance': {'active': state['break_active'], 'phase': 'counting_down' if state['break_active'] else 'idle',
                    'schedule': {'frequency': 'three-hourly', 'startHours': [1, 4, 7, 10, 13, 16, 19, 22]}},
}
sys.stdout.write(json.dumps(body) + '\n200')
'''

SYSTEMCTL = r'''#!/usr/bin/env bash
if [ "$1" = list-units ]; then
  if [ -n "${RESTART_TEST_BUSY_UNIT:-}" ]; then echo "$RESTART_TEST_BUSY_UNIT loaded activating running x"; fi
  exit 0
fi
exit 0
'''

SEAL = r'''#!/usr/bin/env bash
case "$1 $2" in
  'get desired-sha') echo "$RESTART_TEST_DESIRED_SHA" ;;
  'get desired-image-id') echo 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' ;;
  'pending-owner ') echo "${RESTART_TEST_PENDING:-none}" ;;
  *) echo "seal $*" >> "$RESTART_TEST_MUTATIONS"; exit 9 ;;
esac
'''

DB_PROOF = r'''#!/usr/bin/env bash
echo "db-proof $*" >> "$RESTART_TEST_EVENTS"
exit "${RESTART_TEST_LEADER_RC:-0}"
'''

SUPERVISOR = r'''#!/usr/bin/env bash
echo "supervisor force=$ENGINE_SUPERVISOR_FORCE_DESIRED exact=$ENGINE_SUPERVISOR_REQUIRE_EXACT_HEALTH held=$ENGINE_SUPERVISOR_LOCK_HELD" >> "$RESTART_TEST_EVENTS"
exit 0
'''

# The script reads the clock only through `date`; this one is the real clock
# moved by a fixed number of seconds.
DATE = r'''#!/usr/bin/env python3
import os, sys, time
shift = int(os.environ['RESTART_TEST_CLOCK_SHIFT'])
if sys.argv[1:] == ['+%s']: print(int(time.time()) + shift)
elif sys.argv[1:] == ['+%s%3N']: print(int(time.time() * 1000) + shift * 1000)
elif sys.argv[1:] == ['+%s%N']: print(time.time_ns() + shift * 1_000_000_000)
else: raise SystemExit(2)
'''


def write(path: Path, text: str) -> None:
    path.write_text(text)
    path.chmod(0o755)


def run_restart(*, at=CLEAR, desired=SHA, serving=SHA, label=SHA, image=IMAGE, status='running',
                responsive=True, break_active=False, busy_unit='', pending='', leader_rc=0,
                stop_exit=0, stop_fails=False, start_fails=False, health_after='ok',
                after_instance=AFTER_INSTANCE, hands_after=40, tables_expected=34,
                order=None, expires_in=600, hold_engine_lock=False):
    with tempfile.TemporaryDirectory(prefix='owner-restart-') as temp:
        temp = Path(temp)
        stage, control, bin_dir, state_dir = temp / 'stage', temp / 'control', temp / 'bin', temp / 'state'
        for d in (stage, control, bin_dir):
            d.mkdir()
        shutil.copy2(SCRIPTS / 'engine-owner-restart.sh', stage / 'engine-owner-restart.sh')
        write(control / 'engine-release-seal.py', SEAL)
        write(control / 'engine-release-database-proof.py', DB_PROOF)
        write(control / 'engine-supervisor.sh', SUPERVISOR)
        write(bin_dir / 'docker', DOCKER)
        write(bin_dir / 'curl', CURL)
        write(bin_dir / 'systemctl', SYSTEMCTL)
        write(bin_dir / 'id', '#!/usr/bin/env bash\necho 0\n')
        write(bin_dir / 'date', DATE)
        # The production host has GNU tools. These fixture-local substitutes
        # let the same real script run on macOS without changing its decisions.
        if not shutil.which('timeout'):
            write(bin_dir / 'timeout', '''#!/usr/bin/env python3
import os, subprocess, sys
args = sys.argv[1:]
while args and args[0].startswith('--'): args.pop(0)
seconds = float(args.pop(0).removesuffix('s'))
try: raise SystemExit(subprocess.run(args, timeout=seconds, pass_fds=tuple(fd for fd in range(3, 10) if os.path.exists('/dev/fd/' + str(fd)))).returncode)
except subprocess.TimeoutExpired: raise SystemExit(124)
''')
        if not shutil.which('flock'):
            write(bin_dir / 'flock', '''#!/usr/bin/env python3
import fcntl, sys, time
args = sys.argv[1:]
mode = args.pop(0)
wait = float(args.pop(0)) if mode == '-w' else 0
fd = int(args.pop(0))
if mode == '-u': fcntl.flock(fd, fcntl.LOCK_UN); raise SystemExit(0)
deadline = time.monotonic() + wait
while True:
    try: fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB); break
    except BlockingIOError:
        if time.monotonic() >= deadline: raise SystemExit(1)
        time.sleep(0.01)
''')
        env_file = temp / 'engine.env'
        env_file.write_text('SUPABASE_URL=https://example.invalid\n')
        events, mutations = temp / 'events', temp / 'mutations'
        events.write_text('')
        mutations.write_text('')
        audit = temp / 'engine-release-audit.jsonl'
        audit.write_text(SEAL_LINE + '\n')
        seal_state = temp / 'engine-release-seal.json'
        seal_state.write_text(json.dumps({'generation': 518, 'desired': {'sha': SHA, 'imageId': IMAGE}}))
        state = temp / 'state.json'
        state.write_text(json.dumps({
            'id': CONTAINER_ID, 'status': status, 'label': label, 'image': image, 'exit_code': 0,
            'restarted': False, 'responsive': responsive, 'break_active': break_active,
            'serving_sha': serving, 'after_instance': after_instance, 'health_after': health_after,
            'hands_after': hands_after, 'tables_expected': tables_expected,
            'stop_exit': stop_exit, 'stop_fails': stop_fails, 'start_fails': start_fails,
        }))
        shift = int(at.timestamp()) - int(time.time())
        engine_lock = temp / 'engine.lock'
        env = {
            **os.environ,
            'PATH': f'{bin_dir}:{os.environ["PATH"]}',
            'ENGINE_CONTROL_DIR': str(control), 'ENV_FILE': str(env_file),
            'ENGINE_LOCK_FILE': str(engine_lock),
            'ENGINE_OWNER_RESTART_LOCK_FILE': str(temp / 'restart.lock'),
            'ENGINE_OWNER_RESTART_STATE_DIR': str(state_dir),
            'ENGINE_RELEASE_AUDIT_FILE': str(audit), 'ENGINE_RELEASE_STATE_FILE': str(seal_state),
            # Shortened waits only; the script refuses to lengthen them.
            'ENGINE_OWNER_RESTART_POLL_SECONDS': '1', 'ENGINE_OWNER_RESTART_HEALTH_SECONDS': '12',
            'ENGINE_OWNER_RESTART_DEALING_SECONDS': '6',
            'RESTART_TEST_STATE': str(state), 'RESTART_TEST_EVENTS': str(events),
            'RESTART_TEST_MUTATIONS': str(mutations), 'RESTART_TEST_CLOCK_SHIFT': str(shift),
            'RESTART_TEST_DESIRED_SHA': desired, 'RESTART_TEST_BUSY_UNIT': busy_unit,
            'RESTART_TEST_PENDING': pending, 'RESTART_TEST_LEADER_RC': str(leader_rc),
        }
        payload = base64.b64encode(json.dumps(ORDER if order is None else order).encode()).decode()
        not_after = int(at.timestamp()) + expires_in
        holder = None
        if hold_engine_lock:
            holder = open(engine_lock, 'w')
            fcntl.flock(holder, fcntl.LOCK_EX)
        try:
            result = subprocess.run(
                ['bash', str(stage / 'engine-owner-restart.sh'), '--run-id', '123-1', '--expected-sha', SHA,
                 '--not-after-epoch', str(not_after), '--order-b64', payload],
                env=env, capture_output=True, text=True, timeout=120,
            )
        finally:
            if holder is not None:
                holder.close()
        receipt_path = state_dir / '123-1.json'
        receipt = json.loads(receipt_path.read_text()) if receipt_path.exists() else None
        raw_audit = audit.read_text()
        return {
            'result': result, 'receipt': receipt, 'events': events.read_text(),
            'mutations': [line for line in mutations.read_text().splitlines() if line],
            'audit_raw': raw_audit, 'audit': [json.loads(line) for line in raw_audit.splitlines()],
        }


def outcome(run) -> str:
    for line in run['result'].stdout.splitlines():
        if line.startswith('ENGINE_OWNER_RESTART_RESULT='):
            return line.split('=', 1)[1]
    return ''


def names(run):
    return [event['event'] for event in run['receipt']['events']]


class OwnerRestart(unittest.TestCase):
    def test_restarts_the_same_sealed_container_and_writes_the_release_audit(self):
        run = run_restart()
        self.assertEqual(run['result'].returncode, 0, run['result'].stderr)
        self.assertEqual(outcome(run), 'completed')
        # One stop with the engine-up grace, one start, the same container.
        self.assertEqual(run['mutations'], [f'stop 45 {CONTAINER_ID}', f'start {CONTAINER_ID}'])
        self.assertEqual(names(run), ['requested', 'preflight', 'before', 'stopped', 'recovered', 'completed'])
        self.assertEqual(run['receipt']['order'], ORDER)
        self.assertEqual(run['receipt']['result'], 'completed')
        self.assertIn(f'--instance-id {AFTER_INSTANCE}', run['events'])
        self.assertNotIn('supervisor', run['events'], 'a restart that proves itself never needs the forced restore')
        # The release audit keeps its earlier line byte for byte and gains two
        # whole lines: who, when and why before the touch, and the outcome.
        self.assertTrue(run['audit_raw'].startswith(SEAL_LINE + '\n'))
        self.assertTrue(run['audit_raw'].endswith('\n'))
        self.assertEqual([line['event'] for line in run['audit']],
                         ['commit', 'owner_restart_requested', 'owner_restart_completed'])
        for line in run['audit'][1:]:
            self.assertEqual(line['ownerOrder'], ORDER['order'])
            self.assertEqual(line['orderedBy'], ORDER['orderedBy'])
            self.assertEqual(line['reason'], ORDER['reason'])
            self.assertEqual(line['actor'], ORDER['actor'])
            self.assertEqual(line['runUrl'], ORDER['runUrl'])
            self.assertEqual(line['runId'], '123-1')
            self.assertEqual(line['generation'], 518)
            self.assertIsInstance(line['at'], int)
            # Nothing a seal reader matches on: not a commit, no event key.
            self.assertNotIn('eventKey', line)
            self.assertNotIn('desired', line)
        done = run['audit'][2]
        self.assertEqual(done['sealed'], {'sha': SHA, 'imageId': IMAGE})
        self.assertEqual(done['detail']['drain'], 'clean')
        self.assertEqual(done['detail']['instanceId'], AFTER_INSTANCE)
        self.assertEqual(done['detail']['previousInstanceId'], BEFORE_INSTANCE)
        self.assertEqual(done['detail']['dealing']['handsInWindow'], 40)

    def test_refuses_with_nothing_touched(self):
        cases = {
            'the seal names another release': dict(desired=OTHER),
            'the container is another release': dict(label=OTHER),
            'the container is another image': dict(image='sha256:' + 'e' * 64),
            'the container is paused': dict(status='paused'),
            'a release unit owns the engine': dict(busy_unit='club-arena-engine-release-v1@9-1.service'),
            'an intake unit owns the engine': dict(busy_unit='club-arena-engine-intake-v1@9-1.service'),
            'the seal has a pending cutover': dict(pending='active 9-1 false 2000000000'),
            'a maintenance break is active': dict(break_active=True),
            'health answers as another release': dict(serving=OTHER),
            'the order expired': dict(expires_in=-5),
            # The engine's own drain and break, with or without a release.
            'the restart could not finish before the last-hand drain': dict(at=datetime(2026, 7, 15, 15, 53, tzinfo=CHICAGO)),
            'the last-hand drain is open': dict(at=datetime(2026, 7, 15, 15, 59, tzinfo=CHICAGO)),
            'the cycle is breaking': dict(at=datetime(2026, 7, 15, 16, 2, tzinfo=CHICAGO)),
            'the 04:00 anchor is draining': dict(at=datetime(2026, 7, 15, 3, 58, 30, tzinfo=CHICAGO)),
            'the second 01:00 of the fall-back day': dict(at=datetime(2026, 11, 1, 1, 2, tzinfo=CHICAGO, fold=1)),
            # A release inside the cycle window is refused on the fact, as anywhere.
            'a release unit is live inside the cycle window': dict(
                at=datetime(2026, 7, 15, 15, 40, tzinfo=CHICAGO), busy_unit='club-arena-engine-release-v1@9-1.service'),
            'a cutover is pending inside the cycle window': dict(
                at=datetime(2026, 7, 15, 15, 40, tzinfo=CHICAGO), pending='active 9-1 false 2000000000'),
            'the release is still sealing after the break': dict(
                at=datetime(2026, 7, 15, 16, 7, tzinfo=CHICAGO), busy_unit='club-arena-engine-release-v1@9-1.service'),
        }
        for name, kwargs in cases.items():
            with self.subTest(name):
                run = run_restart(**kwargs)
                self.assertEqual(run['result'].returncode, 1, run['result'].stdout + run['result'].stderr)
                self.assertEqual(outcome(run), 'refused')
                self.assertEqual(run['mutations'], [], f'{name}: the engine must not be touched')
                self.assertNotIn('supervisor', run['events'])
                self.assertEqual(run['receipt']['result'], 'refused')
                self.assertNotIn('stopped', names(run))
                # A refused order is still on the release audit, with its reason.
                self.assertEqual([line['event'] for line in run['audit']],
                                 ['commit', 'owner_restart_requested', 'owner_restart_refused'])
                self.assertTrue(run['audit'][2]['detail']['reason'])

    def test_a_drain_hold_names_the_cycle_and_when_its_break_ends(self):
        run = run_restart(at=datetime(2026, 7, 15, 15, 55, tzinfo=CHICAGO))
        reason = run['audit'][2]['detail']['reason']
        self.assertIn("the engine's own last-hand drain and break", reason)
        self.assertIn('2026-07-15 16:00 CDT cycle', reason)
        self.assertIn('clear at 16:05 CDT', reason)

    def test_the_clock_alone_never_refuses_an_order(self):
        # The first version refused all of 15:30 to 16:10. With no release on
        # the host, every one of these minutes now has a route.
        cases = {
            'cycle preparation has opened': datetime(2026, 7, 15, 15, 30, tzinfo=CHICAGO),
            'fifteen minutes before the cycle': datetime(2026, 7, 15, 15, 45, tzinfo=CHICAGO),
            'the last half minute with room before the drain': datetime(2026, 7, 15, 15, 52, tzinfo=CHICAGO),
            'the break has just ended': datetime(2026, 7, 15, 16, 5, 10, tzinfo=CHICAGO),
            'the cycle has not posted its result': datetime(2026, 7, 15, 16, 9, 30, tzinfo=CHICAGO),
            'the 04:00 anchor is preparing': datetime(2026, 7, 15, 3, 45, tzinfo=CHICAGO),
        }
        for name, at in cases.items():
            with self.subTest(name):
                run = run_restart(at=at)
                self.assertEqual(outcome(run), 'completed', run['result'].stderr)
                self.assertEqual(run['mutations'], [f'stop 45 {CONTAINER_ID}', f'start {CONTAINER_ID}'])

    def test_an_engine_that_does_not_answer_is_never_held_by_the_clock(self):
        # It runs no drain and no break, and a release that owned it would
        # show as a unit or a pending cutover.
        for at in (datetime(2026, 7, 15, 15, 57, tzinfo=CHICAGO), datetime(2026, 7, 15, 16, 2, tzinfo=CHICAGO)):
            with self.subTest(at.isoformat()):
                run = run_restart(at=at, responsive=False)
                self.assertEqual(outcome(run), 'completed', run['result'].stderr)
                self.assertEqual(run['mutations'], [f'stop 10 {CONTAINER_ID}', f'start {CONTAINER_ID}'])
        run = run_restart(at=datetime(2026, 7, 15, 15, 57, tzinfo=CHICAGO), responsive=False,
                          busy_unit='club-arena-engine-release-v1@9-1.service')
        self.assertEqual(outcome(run), 'refused')
        self.assertEqual(run['mutations'], [])

    def test_an_order_without_who_when_and_why_never_reaches_the_host(self):
        cases = {
            'no reason': {k: v for k, v in ORDER.items() if k != 'reason'},
            'a bare word for the order': {**ORDER, 'order': 'restart'},
            'nobody named': {**ORDER, 'orderedBy': 'Dan'},
            'a reason of one word': {**ORDER, 'reason': 'stuck'},
            'an extra field': {**ORDER, 'image': 'sha256:' + 'f' * 64},
            'a control character': {**ORDER, 'order': 'emergency hard\nreset now'},
            'a run that is not a GitHub run': {**ORDER, 'runUrl': 'https://example.invalid/actions/runs/1'},
        }
        for name, order in cases.items():
            with self.subTest(name):
                run = run_restart(order=order)
                self.assertEqual(run['result'].returncode, 1)
                self.assertEqual(run['mutations'], [])
                self.assertIsNone(run['receipt'])
                self.assertEqual([line['event'] for line in run['audit']], ['commit'])

    def test_a_release_holding_the_engine_lock_is_never_raced(self):
        run = run_restart(hold_engine_lock=True)
        self.assertEqual(outcome(run), 'refused')
        self.assertEqual(run['mutations'], [])
        self.assertIn('engine mutation lock', run['audit'][2]['detail']['reason'])

    def test_an_engine_that_does_not_answer_gets_the_short_bounded_stop(self):
        run = run_restart(responsive=False, stop_exit=137)
        self.assertEqual(outcome(run), 'completed', run['result'].stderr)
        self.assertEqual(run['mutations'], [f'stop 10 {CONTAINER_ID}', f'start {CONTAINER_ID}'])
        self.assertEqual(run['audit'][2]['detail']['drain'], 'forced')
        self.assertEqual(run['audit'][2]['detail']['previousInstanceId'], 'unknown')

    def test_a_drain_cut_off_by_its_own_deadline_is_said(self):
        run = run_restart(stop_exit=1)
        self.assertEqual(outcome(run), 'completed', run['result'].stderr)
        self.assertEqual(run['audit'][2]['detail']['drain'], 'deadline')

    def test_a_container_already_down_is_only_started(self):
        run = run_restart(status='exited')
        self.assertEqual(outcome(run), 'completed', run['result'].stderr)
        self.assertEqual(run['mutations'], [f'start {CONTAINER_ID}'])
        self.assertEqual(run['audit'][2]['detail']['drain'], 'already_down')

    def test_a_restart_that_does_not_prove_itself_forces_the_sealed_runtime_back(self):
        cases = {
            'the stop did not finish': dict(stop_fails=True),
            'the container did not start': dict(start_fails=True),
            'the engine never answered': dict(health_after='never'),
            'the same instance answered': dict(health_after='same_instance'),
            'the instance is not the database leader': dict(leader_rc=1),
        }
        for name, kwargs in cases.items():
            with self.subTest(name):
                run = run_restart(**kwargs)
                self.assertEqual(run['result'].returncode, 1)
                self.assertEqual(outcome(run), 'failed')
                self.assertIn('supervisor force=1 exact=1 held=1', run['events'])
                self.assertEqual(run['events'].count('supervisor'), 1)
                self.assertEqual(run['audit'][-1]['event'], 'owner_restart_failed')
                self.assertEqual(run['audit'][-1]['detail']['forcedRestore'], 'true')
                # Never anything but stop and start of the one container.
                for mutation in run['mutations']:
                    self.assertIn(mutation, (f'stop 45 {CONTAINER_ID}', f'start {CONTAINER_ID}'))

    def test_an_engine_that_is_up_but_not_dealing_is_a_failure_without_a_second_restart(self):
        run = run_restart(hands_after=0)
        self.assertEqual(outcome(run), 'failed')
        self.assertNotIn('supervisor', run['events'], 'a healthy sealed engine is not restored again')
        self.assertEqual(run['audit'][-1]['detail']['forcedRestore'], 'not_attempted')
        self.assertEqual(run['audit'][-1]['detail']['phase'], 'dealing')

    def test_a_floor_with_nothing_to_deal_is_not_a_failure(self):
        run = run_restart(hands_after=0, tables_expected=0)
        self.assertEqual(outcome(run), 'completed', run['result'].stderr)


if __name__ == '__main__':
    unittest.main()
