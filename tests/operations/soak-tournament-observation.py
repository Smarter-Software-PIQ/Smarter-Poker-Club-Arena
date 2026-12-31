#!/usr/bin/env python3
"""The observe-only soak tournament can record anything and refuse nothing.

Runs the REAL bash of server/standby/standby-engine.sh and standby-trials.sh
with the database and Docker replaced by fixtures:

  * soak_tournament_start and soak_tournament_observe always return 0 and
    print exactly one JSON object, whatever the database or Docker does;
  * while the soak tournament plays, the hand-gap judge and the latency judge
    report tournament hands as observed only, and a tournament number that
    would have refused the build does not;
  * with no soak tournament both judges answer exactly as they did before,
    and a cash breach still refuses either way.

The database half (the doors, the entries, the cleanup and the reading) is
proved on production's schema by
scripts/ci/test-soak-tournament-on-production-schema.py.
"""
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / 'server/standby/standby-engine.sh'
TRIALS = ROOT / 'server/standby/standby-trials.sh'
TID = '1b5f7e68-5b5b-4f50-be66-876881a88dff'
STARTED = {'status': 'started', 'tournamentId': TID, 'entered': 60, 'wanted': 60, 'tables': 10, 'tableSize': 6}
READ = {
    'tournamentId': TID, 'window': {'fromEpoch': 1000, 'untilEpoch': 1900},
    'event': {'status': 'RUNNING', 'startedAt': '2026-12-31T12:02:30+00:00', 'endedAt': None, 'level': 2,
              'finishedInsideWindow': False},
    'players': {'entered': 60, 'eliminated': 41, 'dealtAHand': 60, 'playedAtMoreThanOneTable': 22},
    'tables': {'created': 10, 'dealt': 10, 'stillSeatedNow': 3},
    'hands': {'dealt': 212, 'firstAt': 'x', 'lastEndedAt': 'y', 'otherTournamentHandsInWindow': 0},
    'longestUndealtGap': {'outsideBreakMs': 31000, 'wholeGapMs': 31000, 'userId': 'u', 'tableId': 't'},
    'knockouts': {'candidates': 41, 'recorded': 41, 'unrecordedAtEnd': 0, 'longestUnrecordedMs': 2100,
                  'longestLastHandToRosterMs': 1800},
}


def bash(body: str, *, env=None):
    """`body` after sourcing both files; `timeout` passes its command through (macOS has none)."""
    script = f'''
set -Eeuo pipefail
source {json.dumps(str(ENGINE))}
source {json.dumps(str(TRIALS))}
timeout() {{ shift; "$@"; }}
CONTAINER=club-arena-engine-standby
{body}
'''
    return subprocess.run(['bash', '-c', script], capture_output=True, text=True, timeout=120, env=env)


def one_object(test, done):
    test.assertEqual(done.returncode, 0, done.stderr[-2000:])
    lines = [line for line in done.stdout.splitlines() if line.strip()]
    test.assertEqual(len(lines), 1, done.stdout)
    return json.loads(lines[0])


class Start(unittest.TestCase):
    def start(self, psql_body: str):
        return one_object(self, bash(f'psql_db() {{ cat >/dev/null; {psql_body}; }}\nsoak_tournament_start'))

    def test_the_answer_is_the_last_line_the_database_printed(self):
        doc = self.start(f"echo noise; echo {json.dumps(json.dumps(STARTED))}")
        self.assertEqual(doc, STARTED)

    def test_a_refusal_is_carried_with_its_reason(self):
        refused = {'status': 'not_started', 'reason': 'create_refused',
                   'answer': {'error': 'tournament_start_outside_daily_hours', 'success': False}}
        self.assertEqual(self.start(f"echo {json.dumps(json.dumps(refused))}"), refused)

    def test_anything_else_is_unreadable_and_still_returns_zero(self):
        cases = {
            'the database failed': 'return 3',
            'nothing was printed': 'true',
            'not an object': 'echo "[1,2]"',
            'not json': 'echo "ERROR:  deadlock detected"',
            'a status this step never answers': f"echo {json.dumps(json.dumps({'status': 'created', 'tournamentId': TID}))}",
            'an object with no status': 'echo "{}"',
        }
        for name, body in cases.items():
            with self.subTest(name):
                self.assertEqual(self.start(body), {'status': 'unreadable'})

    def test_it_asks_for_ten_six_handed_tables_two_and_a_half_minutes_ahead(self):
        with tempfile.TemporaryDirectory(prefix='soak-start-') as temp:
            asked = Path(temp) / 'asked'
            done = bash(f'psql_db() {{ cat >/dev/null; printf "%s\\n" "$*" > {json.dumps(str(asked))}; echo "{{}}"; }}\nsoak_tournament_start')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('-v name=Backup Soak Observation -v tables=10 -v table_size=6 -v lead=150', asked.read_text())

    def test_only_a_created_and_entered_event_counts_as_started(self):
        cases = [
            (STARTED, True),
            ({'status': 'not_started', 'reason': 'create_refused'}, False),
            ({'status': 'started'}, False),
            ({'status': 'started', 'tournamentId': 'not-a-uuid'}, False),
            ({'status': 'unreadable'}, False),
        ]
        for doc, expected in cases:
            with self.subTest(str(doc)):
                done = bash(f'soak_tournament_started {json.dumps(json.dumps(doc))} && echo yes || echo no')
                self.assertEqual(done.stdout.strip(), 'yes' if expected else 'no', done.stderr)
        for text in ('', 'not json', '[]'):
            with self.subTest(repr(text)):
                done = bash(f'soak_tournament_started {json.dumps(text)} && echo yes || echo no')
                self.assertEqual(done.stdout.strip(), 'no')


class Observe(unittest.TestCase):
    def observe(self, read, *, log_lines=(), docker_rc=0, cleanup='cancelled', psql_rc=0, args=None):
        with tempfile.TemporaryDirectory(prefix='soak-observe-') as temp:
            temp = Path(temp)
            (temp / 'read.json').write_text(read if isinstance(read, str) else json.dumps(read))
            (temp / 'engine.log').write_text(''.join(line + '\n' for line in log_lines))
            calls = temp / 'calls'
            calls.write_text('')
            body = f'''
psql_db() {{
  cat >/dev/null
  printf '%s\\n' "$*" >> {json.dumps(str(calls))}
  case "$*" in
    *"from="*) cat {json.dumps(str(temp / 'read.json'))}; return {psql_rc} ;;
    *) echo {json.dumps(cleanup)} ;;
  esac
}}
docker() {{ [ "$1" = logs ] || return 9; cat {json.dumps(str(temp / 'engine.log'))}; return {docker_rc}; }}
soak_tournament_observe {args if args is not None else json.dumps(json.dumps(STARTED)) + ' 1000 1900'}
'''
            doc = one_object(self, bash(body))
            return doc, [line for line in calls.read_text().splitlines() if line]

    def test_it_records_what_the_event_did_and_what_the_engine_said(self):
        doc, calls = self.observe(READ, log_lines=[
            f'[EventDbBulkhead] tournament {TID} is congested (slow); bound lowered: bound=8',
            f'[GameServer.stuck_tournament_successor_drain_requested] Error: Tournament {TID} table x had no running dealer',
            f'[GameServer.stalled_elimination_successor_drain_requested] Error: Tournament {TID} bust stage stalled',
            '[EventDbBulkhead] tournament 00000000-0000-0000-0000-000000000000 is congested (slow); bound lowered',
            f'[TournamentManager] {TID} dealt hand 12',
        ])
        self.assertEqual(doc['schema'], 'club-arena-soak-tournament-observation/v1')
        self.assertIs(doc['observeOnly'], True)
        self.assertEqual(doc['status'], 'observed')
        self.assertEqual(doc['fixture'], STARTED)
        self.assertEqual(doc['engineLog'], {'boundLoweredLines': 1, 'watchdogHandoffLines': 2})
        self.assertEqual(doc['neverStartedCleanup'], 'not_needed')
        for key in ('window', 'event', 'players', 'tables', 'hands', 'longestUndealtGap', 'knockouts'):
            self.assertEqual(doc[key], READ[key], key)
        # One read, in the window it was given; a playing event is not touched.
        self.assertEqual(len(calls), 1)
        self.assertIn(f'-v tid={TID} -v from=1000 -v until=1900', calls[0])

    def test_an_event_the_engine_never_started_is_cancelled(self):
        never = {**READ, 'event': {**READ['event'], 'status': 'REGISTERING', 'startedAt': None}}
        doc, calls = self.observe(never)
        self.assertEqual(doc['neverStartedCleanup'], 'cancelled')
        self.assertEqual(doc['engineLog'], {'boundLoweredLines': 0, 'watchdogHandoffLines': 0})
        self.assertEqual(len(calls), 2)
        self.assertIn(f'-v tid={TID}', calls[1])
        self.assertNotIn('from=', calls[1])
        doc, _ = self.observe(never, cleanup='ERROR: something long and unexpected happened here, with spaces')
        self.assertEqual(doc['neverStartedCleanup'], 'unreadable')

    def test_an_unreadable_database_or_log_is_said_and_never_fails(self):
        doc, calls = self.observe('ERROR:  canceling statement due to statement timeout', psql_rc=3)
        self.assertEqual(doc['status'], 'unreadable')
        self.assertEqual(doc['fixture'], STARTED)
        self.assertNotIn('event', doc)
        self.assertEqual(len(calls), 1, 'an unreadable event is never cancelled on a guess')
        doc, _ = self.observe(READ, docker_rc=1)
        self.assertEqual(doc['status'], 'observed')
        self.assertEqual(doc['engineLog'], {'boundLoweredLines': None, 'watchdogHandoffLines': None})

    def test_without_an_event_or_a_window_it_reads_nothing(self):
        for args in (f"{json.dumps(json.dumps({'status': 'not_started'}))} 1000 1900",
                     f"{json.dumps(json.dumps(STARTED))} 1900 1000",
                     f"{json.dumps(json.dumps(STARTED))} soon later",
                     "'' 1000 1900"):
            with self.subTest(args):
                doc, calls = self.observe(READ, args=args)
                self.assertEqual(doc, {'status': 'unreadable', 'reason': 'no_fixture_or_window'})
                self.assertEqual(calls, [])


def shape(kind, name, hands, over, top):
    return {'kind': kind, 'shape': name, 'graded': True, 'hands': hands, 'gap_p50_ms': 900, 'owed_p50_ms': 800,
            'unintended_p50_ms': 40, 'unintended_p95_ms': 200, 'unintended_p99_ms': min(top, 4000), 'over_budget': over,
            'budget_ms': 250, 'unintended_max_ms': top,
            'worst_hands': [{'hand_id': f'{name}-worst', 'table_id': 't', 'unintended_ms': top}]}


class HandGapJudge(unittest.TestCase):
    def judge(self, shapes, observed: bool):
        payload = {'status': 'graded', 'windowMinutes': 15, 'handsInSoak': 500, 'extremesAvailable': True,
                   'harnessCrashPairs': [], 'pgContention': {}, 'shapes': shapes}
        kind = 'SOAK_OBSERVED_TOURNAMENT_KIND=tournament\n' if observed else ''
        done = bash(f"psql_db() {{ cat >/dev/null; echo {json.dumps(json.dumps(payload))}; }}\n{kind}check_soak_hand_gap_delay 1763600000 15")
        return done.returncode, json.loads(done.stdout)

    CASH_OK = shape('cash', 'fold', 300, 3, 900)
    # Each of these alone refuses a build: one stall over the ceiling, and an over-budget share.
    TOURNAMENT_STALL = shape('tournament', 'showdown', 120, 2, 41000)
    TOURNAMENT_SLOW = shape('tournament', 'fold', 80, 30, 2000)
    TOURNAMENT_SMALL = shape('tournament', 'chop', 4, 4, 1200)

    def test_with_no_soak_tournament_tournament_hands_are_judged_as_before(self):
        for bad in (self.TOURNAMENT_STALL, self.TOURNAMENT_SLOW):
            with self.subTest(bad['shape']):
                rc, check = self.judge([self.CASH_OK, bad], observed=False)
                self.assertEqual(rc, 1)
                self.assertEqual(check['status'], 'fail')
                self.assertEqual({b['kind'] for b in check['breaches']}, {'tournament'})
                self.assertNotIn('observedOnly', check)

    def test_while_the_soak_tournament_plays_its_hands_are_reported_and_cannot_refuse(self):
        rc, check = self.judge([self.CASH_OK, self.TOURNAMENT_STALL, self.TOURNAMENT_SLOW, self.TOURNAMENT_SMALL], observed=True)
        self.assertEqual(rc, 0)
        self.assertEqual(check['status'], 'pass')
        self.assertEqual(check['breaches'], [])
        self.assertEqual([c['kind'] for c in check['cells']], ['cash'])
        self.assertEqual(check['pools'], [], 'an observed cell is not pooled either')
        seen = check['observedOnly']
        self.assertEqual(seen['kind'], 'tournament')
        self.assertEqual(seen['hands'], 204)
        self.assertEqual({c['shape']: c['maxMs'] for c in seen['cells']}, {'showdown': 41000, 'fold': 2000, 'chop': 1200})

    def test_a_cash_breach_refuses_whether_or_not_the_soak_tournament_plays(self):
        cash_stall = shape('cash', 'showdown', 150, 1, 9000)
        for observed in (False, True):
            with self.subTest(observed=observed):
                rc, check = self.judge([cash_stall, self.TOURNAMENT_SLOW], observed=observed)
                self.assertEqual(rc, 1)
                self.assertIn('cash', {b['kind'] for b in check['breaches']})

    def test_the_cash_cells_are_judged_identically_either_way(self):
        _, without = self.judge([self.CASH_OK], observed=False)
        _, with_it = self.judge([self.CASH_OK, self.TOURNAMENT_SLOW], observed=True)
        self.assertEqual(without['cells'], with_it['cells'])
        self.assertEqual(without['breaches'], with_it['breaches'])
        self.assertEqual(without['status'], with_it['status'])


class LatencyJudge(unittest.TestCase):
    def judge(self, *, cash_p95=1450, tournament_p95=1700, observed: bool):
        lines = [json.dumps({
            't': 1764130000 + second,
            'cash': {'samples': 40, 'p95Ms': cash_p95}, 'tournament': {'samples': 25, 'p95Ms': tournament_p95},
            'slowest': None, 'eventLoop': {'p99Ms': 24, 'maxMs': 55, 'recentP99Ms': 18, 'recentMaxMs': 40},
            'eventDbBulkhead': {'refusedFull': 0, 'parkTimeouts': 0},
            'backgroundDbBulkhead': {'parkTimeoutsTotal': 0, 'refusedFullTotal': 0},
        }) for second in range(0, 901, 15)]
        with tempfile.TemporaryDirectory(prefix='soak-latency-') as temp:
            samples = Path(temp) / 'samples.jsonl'
            samples.write_text('\n'.join(lines) + '\n')
            kind = 'SOAK_OBSERVED_TOURNAMENT_KIND=tournament\n' if observed else ''
            done = bash(f'{kind}judge_soak_latency_regression 900 {json.dumps(str(samples))} enforce')
        return done.returncode, json.loads(done.stdout)

    def test_with_no_soak_tournament_a_slow_tournament_refuses_as_before(self):
        rc, check = self.judge(tournament_p95=4000, observed=False)
        self.assertEqual(rc, 1)
        self.assertEqual(check['failures'], ['tournament_p95_exceeded:4000.0ms>3000ms'])
        self.assertIs(check['tournamentObservedOnly'], False)
        self.assertEqual(check['observedOnly'], [])
        rc, check = self.judge(tournament_p95=2500, observed=False)
        self.assertEqual(rc, 0)
        self.assertEqual(check['warnings'], ['tournament_p95_elevated:2500.0ms>2200ms'])

    def test_while_the_soak_tournament_plays_its_p95_is_reported_and_cannot_refuse_or_warn(self):
        rc, check = self.judge(tournament_p95=4000, observed=True)
        self.assertEqual(rc, 0)
        self.assertEqual((check['status'], check['verdict'], check['wouldFail']), ('pass', 'pass', False))
        self.assertEqual(check['failures'], [])
        self.assertEqual(check['warnings'], [])
        self.assertEqual(check['observedOnly'], ['tournament_p95_observed:4000.0ms'])
        self.assertIs(check['tournamentObservedOnly'], True)
        self.assertEqual(check['metrics']['tournamentP95MedianMs'], 4000.0)
        self.assertGreater(check['metrics']['tournamentJudgedSamples'], 40)

    def test_a_cash_regression_refuses_whether_or_not_the_soak_tournament_plays(self):
        for observed in (False, True):
            with self.subTest(observed=observed):
                rc, check = self.judge(cash_p95=2900, observed=observed)
                self.assertEqual(rc, 1)
                self.assertEqual(check['failures'], ['cash_p95_exceeded:2900.0ms>2500ms'])


if __name__ == '__main__':
    unittest.main(verbosity=1)
