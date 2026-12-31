#!/usr/bin/env python3
"""The lead watcher's faults reach the alert store, read from lines its own real programs write."""
from datetime import datetime, timedelta, timezone
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
WATCHER = REPO / 'scripts/ops/lead-watcher'


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


watch = load('lead_watcher_watch', HERE / 'lead_watcher_watch.py')
NOW = datetime.now(timezone.utc)
LEAD = 'pat@example.com'


class LeadWatcherWatch(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        shutil.copy(WATCHER / 'lead_watcher.py', self.home)
        shutil.copy(WATCHER / 'watchdog.py', self.home)

    def program(self, module, code):
        """Runs the real installed program, so its real line format is what is read."""
        env = {**os.environ, 'LEAD_WATCHER_HOME': str(self.home), 'CHANNELS': 'none', 'TWILIO_ENV_FILE': 'off'}
        subprocess.run([sys.executable, '-B', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); import ' + module + ' as m; ' + code,
                        str(self.home)], env=env, check=True, capture_output=True, timeout=30)

    def checked(self, text='ok | forms 3 | leads found 0 | new 0 | alerted 0'):
        self.program('lead_watcher', 'm.log_check(' + repr(text) + ')')

    def seen(self, after=timedelta(0)):
        return watch.observe(self.home, datetime.now(timezone.utc) + after)

    def test_a_working_watcher_closes_the_row(self):
        self.checked()
        self.assertEqual(self.seen()['state'], 'working')
        event, = watch.alerts(self.seen())
        self.assertEqual((event['status'], event['event_key']), ('resolved', 'lead-watcher:ops-mac-studio:open'))

    def test_a_watcher_that_stopped_is_a_fault_after_fifteen_minutes(self):
        self.checked()
        self.assertEqual(self.seen(timedelta(minutes=14))['state'], 'working')
        self.assertEqual(self.seen(timedelta(minutes=16))['state'], 'stopped')

    def test_a_skipped_check_or_a_watchdog_line_is_not_a_completed_check(self):
        self.checked()
        old = (NOW - timedelta(hours=1)).astimezone(watch.CHICAGO).strftime('%Y-%m-%d %H:%M:%S %Z')
        (self.home / 'checks.log').write_text(old + ' | ok | forms 3\n')
        self.checked('skipped: the previous check is still running')
        self.program('watchdog', "m.tell('LEAD WATCHER PROGRAM ERRORS', 'x')")
        self.assertEqual(self.seen()['state'], 'stopped')

    def test_a_missing_or_broken_program_is_a_fault(self):
        self.checked()
        (self.home / 'lead_watcher.py').write_text('def broken(:\n')
        self.assertEqual(self.seen()['state'], 'damaged')
        (self.home / 'lead_watcher.py').unlink()
        self.assertEqual(self.seen()['state'], 'damaged')

    def test_a_rollback_by_the_real_watchdog_is_recorded_though_checks_go_on(self):
        shutil.copy(self.home / 'lead_watcher.py', self.home / 'lead_watcher.good.py')
        (self.home / 'lead_watcher.py').write_text('def broken(:\n')
        self.program('watchdog', 'm.main()')
        self.checked()
        found = self.seen()
        self.assertEqual((found['state'], found['fault']), ('faulted', 'LEAD WATCHER REPAIRED ITSELF'))
        later = datetime.now(timezone.utc) + timedelta(hours=8)
        line = later.astimezone(watch.CHICAGO).strftime('%Y-%m-%d %H:%M:%S %Z') + ' | ok | forms 3\n'
        with open(self.home / 'checks.log', 'a') as log:
            log.write(line)
        self.assertEqual(self.seen(timedelta(hours=8))['state'], 'working')

    def test_every_title_the_watchdog_can_tell_is_known_here(self):
        import ast
        told = {node.args[0].value for node in ast.walk(ast.parse((WATCHER / 'watchdog.py').read_text()))
                if isinstance(node, ast.Call) and getattr(node.func, 'id', '') == 'tell'}
        self.assertEqual(told, set(watch.FAULTS))

    def test_the_limits_match_the_watcher(self):
        self.assertIn('STALE_MINUTES = 15\n', (WATCHER / 'lead_watcher.py').read_text())
        self.assertIn('def quiet(key, hours=6)', (WATCHER / 'watchdog.py').read_text())

    def test_one_failed_check_is_not_blind_but_the_watchers_own_verdict_is(self):
        source = (WATCHER / 'lead_watcher.py').read_text()
        for text in ('" | blind alert sent"', '" | blind alert already sent today"'):
            self.assertIn(text, source)
        self.checked('BLOCKED: timeout | failed checks in a row 1')
        self.assertEqual(self.seen()['state'], 'working')
        self.checked('BLOCKED: token refused | failed checks in a row 4 | blind alert already sent today')
        self.assertEqual(self.seen()['state'], 'blind')

    def test_what_cannot_be_read_opens_and_closes_nothing(self):
        self.assertEqual(watch.alerts(watch.observe(self.home / 'absent')), [])
        self.assertEqual(watch.alerts(self.seen()), [])  # no log yet
        (self.home / 'checks.log').write_text('no time here\n')
        self.assertEqual(watch.alerts(self.seen()), [])

    def test_the_alert_is_addressed_and_carries_no_log_text(self):
        self.checked('BLOCKED: ' + LEAD + ' | failed checks in a row 9 | blind alert sent')
        self.program('watchdog', "m.tell('LEAD WATCHER PROGRAM ERRORS', " + repr(LEAD) + ')')
        calls = []

        def run(args, **kwargs):
            calls.append((args, kwargs))
            return subprocess.CompletedProcess(args, 0)
        self.assertTrue(watch.record(watch.alerts(self.seen()), run=run, source=watch.SOURCE, timeout=20))
        (args, kwargs), = calls
        self.assertIn('src=local.lead-watcher-runtime', args)
        self.assertEqual(kwargs['timeout'], 20)
        event, = json.loads(next(a for a in args if a.startswith('events='))[7:])
        self.assertEqual((event['status'], event['alertname']), ('firing', 'LocalScraperRuntimeFailure'))
        self.assertEqual(event['payload']['target_task_id'], '01a09b86-5ba8-7290-8657-1041f13dd3ca')
        self.assertEqual(event['payload']['problem_key'], 'lead-watcher:ops-mac-studio')
        self.assertNotIn(LEAD, ' '.join(args))

    def test_the_repeated_hour_of_november_is_read_once(self):
        first, second = (watch.line_time('2026-11-01 01:30:00 ' + z + ' | ok') for z in ('CDT', 'CST'))
        self.assertEqual(second.astimezone(timezone.utc) - first.astimezone(timezone.utc), timedelta(hours=1))

    def test_the_heartbeat_runs_it_and_the_installer_carries_it(self):
        self.assertIn('lead_watcher_watch.py" --record >> $L 2>&1 || true', (HERE / 'heartbeat.sh').read_text())
        self.assertIn('cp $SRC/lead_watcher_watch.py $O/', (HERE / 'setup.sh').read_text())


if __name__ == '__main__':
    unittest.main()
