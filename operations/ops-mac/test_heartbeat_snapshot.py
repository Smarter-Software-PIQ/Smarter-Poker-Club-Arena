import importlib.util
import json
import os
from pathlib import Path
import subprocess
import signal
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('heartbeat_snapshot', HERE / 'heartbeat_snapshot.py')
snapshot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(snapshot)


class MemoryAttributionTests(unittest.TestCase):
    """2026-12-10: 121 node processes held ~135 GiB and could not be named."""

    def test_a_family_is_program_and_script_name_only(self):
        family = snapshot.process_family
        self.assertEqual(family('/opt/homebrew/bin/node --max-old-space-size=12000 --import tsx '
                                'scripts/horse-memory-replay.ts --job /Volumes/x/job.json'),
                         'node horse-memory-replay.ts')
        self.assertEqual(family('node /repo/node_modules/.bin/vitest run tests/a.test.ts'), 'node vitest')
        self.assertEqual(family('/Applications/Google Chrome.app/Contents/Frameworks/Helper.app/Contents/MacOS/Helper --type=renderer'),
                         'Google Chrome')
        self.assertEqual(family('npm exec @playwright/mcp@latest'), 'npm exec @playwright/mcp')
        self.assertEqual(family('npm exec @modelcontextprotocol/server-github'), 'npm exec @modelcontextprotocol/server-github')
        self.assertEqual(family('/usr/bin/git maintenance run'), 'git')
        self.assertEqual(family('/opt/homebrew/bin/python3.13 runner.py run --root /x'), 'python3 runner.py')
        self.assertEqual(family(''), '?')

    def test_spaces_in_volume_paths_flag_values_and_inline_eval_are_attributed(self):
        family = snapshot.process_family
        self.assertEqual(
            family('/opt/homebrew/bin/node /Volumes/SmarterWork 1/agent-work/w/node_modules/.bin/vitest run tests/a.test.ts'),
            'node vitest',
        )
        self.assertEqual(
            family('/opt/homebrew/bin/node --import tsx /Volumes/SmarterWork 1/agent-work/w/scripts/check.ts --flag'),
            'node check.ts',
        )
        self.assertEqual(
            family('/opt/homebrew/bin/node -r /repo/register.cjs /repo/dist/worker.mjs'),
            'node worker.mjs',
        )
        self.assertEqual(
            family('/opt/homebrew/bin/node -e console.log("super-secret-value")'),
            'node -e',
        )

    def test_no_argument_value_ever_reaches_the_snapshot(self):
        secret = 'synthetic-fixture-value-must-not-appear'
        lines = '\n'.join([
            f'4194304 /usr/bin/curl -H apikey:{secret} https://example.invalid',
            f'2097152 node --token={secret} /srv/app/server.js',
            f'1048576 npm exec @scope/pkg@1.2.3 --key {secret}',
            f'1048576 SUPABASE_SERVICE_ROLE_KEY={secret} node x.js',
        ])
        with patch.object(snapshot, 'command', side_effect=OSError('no sysctl here')):
            result = snapshot.memory_snapshot(lines)
        self.assertNotIn(secret, json.dumps(result))
        self.assertNotIn('example.invalid', json.dumps(result))
        self.assertEqual(result['processes'], 4)

    def test_families_are_ranked_by_resident_memory_and_bounded(self):
        rows = ['1048576 node /a/vitest.mjs'] * 3 + ['4194304 /x/Python big.py'] + \
               [f'1024 /bin/tool{n}' for n in range(20)]
        with patch.object(snapshot, 'command', side_effect=OSError('no sysctl here')):
            result = snapshot.memory_snapshot('\n'.join(rows))
        self.assertEqual(result['top'][0], {'family': 'Python big.py', 'count': 1, 'rss_gib': 4.0})
        self.assertEqual(result['top'][1], {'family': 'node vitest.mjs', 'count': 3, 'rss_gib': 3.0})
        self.assertEqual(len(result['top']), snapshot.TOP_FAMILIES)

    def test_pressure_and_swap_are_read_and_unknown_stays_unknown(self):
        def fake(args, timeout=None):
            if args[-1] == 'kern.memorystatus_vm_pressure_level':
                return subprocess.CompletedProcess(args, 0, '4\n')
            if args[-1] == 'vm.swapusage':
                return subprocess.CompletedProcess(args, 0, 'total = 2048.00M  used = 1536.25M  free = 511.75M\n')
            raise subprocess.TimeoutExpired(args, 3)
        with patch.object(snapshot, 'command', side_effect=fake):
            result = snapshot.memory_snapshot()
        self.assertEqual(result['pressure'], 'critical')
        self.assertEqual(result['swap_used_mb'], 1536)
        self.assertEqual(result['error'], 'ps timed out')
        self.assertNotIn('top', result)
        with patch.object(snapshot, 'command', side_effect=OSError('gone')):
            unknown = snapshot.memory_snapshot()
        self.assertIsNone(unknown['pressure'])
        self.assertIsNone(unknown['swap_used_mb'])

    def test_swap_parser_handles_m_g_k_and_malformed_safely(self):
        self.assertEqual(snapshot.parse_swap_used_mb('total = 2048.00M  used = 1536.25M  free = 511.75M'), 1536)
        self.assertEqual(snapshot.parse_swap_used_mb('total = 16.00G  used = 2.50G  free = 13.50G'), 2560)
        self.assertEqual(snapshot.parse_swap_used_mb('total = 2048.00K  used = 1024.00K  free = 1024.00K'), 1)
        self.assertIsNone(snapshot.parse_swap_used_mb(''))
        self.assertIsNone(snapshot.parse_swap_used_mb('unparseable output'))

    def test_memory_snapshot_surfaces_top_3_process_families_and_pressure_summary(self):
        rows = '\n'.join([
            '4194304 /x/Python big.py',
            '1048576 node /a/vitest.mjs',
            '1048576 node /a/vitest.mjs',
            '524288 /usr/bin/git gc',
            '10240 /bin/tiny',
        ])
        def fake(args, timeout=None):
            if args[-1] == 'kern.memorystatus_vm_pressure_level':
                return subprocess.CompletedProcess(args, 0, '2\n')
            if args[-1] == 'vm.swapusage':
                return subprocess.CompletedProcess(args, 0, 'total = 4096.00M  used = 1024.00M  free = 3072.00M\n')
            raise AssertionError('unexpected command: ' + str(args))
        with patch.object(snapshot, 'command', side_effect=fake):
            result = snapshot.memory_snapshot(rows)
        self.assertEqual(result['swap_used_mb'], 1024)
        self.assertEqual(len(result['top_process_families']), 3)
        self.assertEqual(result['top_process_families'][0],
                         {'family': 'Python big.py', 'count': 1, 'rss_mb': 4096, 'rss_gib': 4.0})
        self.assertEqual(result['top_process_families'][1],
                         {'family': 'node vitest.mjs', 'count': 2, 'rss_mb': 2048, 'rss_gib': 2.0})
        self.assertEqual(result['top_process_families'][2],
                         {'family': 'git', 'count': 1, 'rss_mb': 512, 'rss_gib': 0.5})
        self.assertIn('pressure=warn', result['pressure_summary'])
        self.assertIn('swap=1024MiB', result['pressure_summary'])
        self.assertIn('Python big.py x1 (4096 MiB)', result['pressure_summary'])
        self.assertNotIn('tiny', result['pressure_summary'])

    def test_firing_payload_includes_swap_top_3_families_and_pressure_summary(self):
        state, events = snapshot.memory_events(
            {'open': None, 'pending': []},
            {
                'pressure': 'warn',
                'swap_used_mb': 2048,
                'top': [
                    {'family': 'node vitest', 'count': 10, 'rss_gib': 20.0},
                    {'family': 'Google Chrome', 'count': 4, 'rss_gib': 5.0},
                    {'family': 'python3 runner.py', 'count': 2, 'rss_gib': 2.0},
                    {'family': 'git', 'count': 1, 'rss_gib': 0.5},
                ],
            },
            'T1',
        )
        self.assertEqual(len(events), 1)
        payload = events[0]['payload']
        self.assertEqual(payload['swap_used_mb'], 2048)
        self.assertEqual(len(payload['top_process_families']), 3)
        self.assertEqual(payload['top_process_families'][0]['rss_mb'], 20480)
        self.assertIn('swap=2048MiB', payload['pressure_summary'])
        self.assertIn('node vitest x10 (20480 MiB)', payload['pressure_summary'])
        self.assertIn('swap 2048 MiB', payload['alert']['annotations']['summary'])


class MemoryPressureAlertTests(unittest.TestCase):
    """2026-12-10: the host thrashed and nothing paged until its consequences did."""

    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.state = Path(self.folder.name) / 'memory.json'
        self.sent = []

    def beat(self, pressure, now, fail=False):
        snap = {'memory': {'pressure': pressure, 'swap_used_mb': 900,
                           'top': [{'family': 'node vitest', 'count': 40, 'rss_gib': 61.2}]}}
        def send(sql):
            if fail:
                raise RuntimeError('db.sh timed out')
            self.sent.append(sql)
        return snapshot.run_memory_alerts(json.dumps(snap), self.state, send=send, now=now)

    def saved(self):
        return json.loads(self.state.read_text())

    def test_normal_and_unknown_pressure_send_nothing(self):
        self.beat('normal', 'T1')
        self.beat(None, 'T2')
        self.assertEqual(self.sent, [])

    def test_warn_opens_one_episode_naming_the_largest_families(self):
        self.beat('warn', 'T1')
        self.beat('warn', 'T2')
        self.assertEqual(len(self.sent), 1)
        sql = self.sent[0]
        self.assertIn('fn_record_operational_alert', sql)
        self.assertIn('HostMemoryPressure', sql)
        self.assertIn("''warning''", sql)
        self.assertIn('node vitest x40 61.2 GiB', sql)
        self.assertIn('memory-pressure:ops-mac-studio:warn:T1:firing', sql)
        self.assertEqual(self.saved()['open']['since'], 'T1')

    def test_normal_ends_the_original_row_not_a_twin(self):
        self.beat('critical', 'T1')
        self.sent.clear()
        self.beat('normal', 'T2')
        self.assertEqual(len(self.sent), 1)
        self.assertIn('UPDATE public.operational_alert_events', self.sent[0])
        self.assertIn('memory-pressure:ops-mac-studio:critical:T1:firing', self.sent[0])
        self.assertNotIn('fn_record_operational_alert', self.sent[0])
        self.assertIsNone(self.saved()['open'])

    def test_a_change_of_level_is_a_new_episode(self):
        self.beat('warn', 'T1')
        self.sent.clear()
        self.beat('critical', 'T2')
        self.assertEqual(len(self.sent), 2)
        self.assertIn('UPDATE public.operational_alert_events', self.sent[0])
        self.assertIn("''critical''", self.sent[1])
        self.assertIn('memory-pressure:ops-mac-studio:critical:T2:firing', self.sent[1])

    def test_an_unknown_level_never_clears_an_open_episode(self):
        self.beat('critical', 'T1')
        self.sent.clear()
        self.beat(None, 'T2')
        self.assertEqual(self.sent, [])
        self.assertEqual(self.saved()['open']['level'], 'critical')

    def test_a_failed_send_is_resent_under_the_same_key(self):
        note = self.beat('critical', 'T1', fail=True)
        self.assertIn('not sent', note)
        self.assertEqual(len(self.saved()['pending']), 1)
        self.beat('critical', 'T2')
        self.assertEqual(len(self.sent), 1)
        self.assertIn('memory-pressure:ops-mac-studio:critical:T1:firing', self.sent[0])
        self.assertEqual(self.saved()['pending'], [])

    def test_a_broken_state_file_never_raises_or_sends(self):
        self.state.write_text('{not json')
        self.assertIn('failed', self.beat('critical', 'T1'))
        self.assertEqual(self.sent, [])
        self.assertEqual(self.state.read_text(), '{not json')


class HeartbeatSnapshotTests(unittest.TestCase):
    def test_blocked_filesystem_probe_has_a_deadline(self):
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder) / 'blocked_disk.py'
            script.write_text('import time\ntime.sleep(30)\n')
            start = time.monotonic()
            result = snapshot.disk_snapshot(script, timeout=0.1)
            self.assertLess(time.monotonic() - start, 3)
            self.assertEqual(result, {'error': 'disk_report.py timed out', 'timeout_s': 0.1})
            self.assertNotIn('free_pct', result)

    def test_success_preserves_disk_identity_and_missing_mount(self):
        expected = {'work': {'mounted': False}, 'root': {'path': '/', 'mounted': True, 'free_pct': 20}}
        with patch.object(snapshot, 'command', return_value=subprocess.CompletedProcess([], 0, json.dumps(expected))):
            self.assertEqual(snapshot.disk_snapshot('disk_report.py'), expected)

    def test_missing_corrupt_or_failed_report_is_unknown(self):
        for result in [subprocess.CompletedProcess([], 1, ''), subprocess.CompletedProcess([], 0, 'bad'), subprocess.CompletedProcess([], 0, '[]')]:
            with self.subTest(result=result), patch.object(snapshot, 'command', return_value=result):
                self.assertIn('error', snapshot.disk_snapshot('disk_report.py'))
        with patch.object(snapshot, 'command', side_effect=FileNotFoundError('missing')):
            self.assertIn('error', snapshot.disk_snapshot('missing'))

    def test_optional_commands_cannot_silence_snapshot(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(snapshot, 'command', side_effect=subprocess.TimeoutExpired('probe', 3)):
            result = snapshot.snapshot(folder, folder)
        self.assertIsNone(result['uptime_s'])
        self.assertIsNone(result['install_queue']['service_alive'])
        self.assertIsNone(result['claude_app_running'])
        self.assertIn('error', result['disks'])
        self.assertIn('load', result)
        self.assertIsNone(result['install_queue']['pending'])
        self.assertIsNone(result['install_queue']['running'])

    def test_real_queue_counts_and_invalid_counts_stay_distinct(self):
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / 'pending').mkdir()
            (Path(folder) / 'pending/a.job').write_text('fixture')
            self.assertEqual(snapshot.queue_snapshot(folder), {'pending': 1, 'running': 0})
        with patch.object(snapshot, 'command', return_value=subprocess.CompletedProcess([], 0, '{}')):
            self.assertEqual(snapshot.queue_snapshot('unknown'), {'pending': None, 'running': None})

    def test_whole_job_timeout_kills_a_stalled_child_and_preserves_normal_exit(self):
        started = time.monotonic()
        result = snapshot.run_job([sys.executable, '-c',
            'import signal,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); time.sleep(30)'], timeout=0.1, grace=0.1)
        self.assertEqual(result, 124)
        self.assertLess(time.monotonic() - started, 3)
        self.assertEqual(snapshot.run_job([sys.executable, '-c', 'raise SystemExit(7)']), 7)

    def assert_process_stopped(self, pid):
        # An orphan may briefly remain a reaped-by-init zombie in containers.
        for _ in range(100):
            result = subprocess.run(['ps', '-o', 'stat=', '-p', str(pid)], capture_output=True, text=True, timeout=2)
            if result.returncode or result.stdout.strip().startswith('Z'):
                return
            time.sleep(0.01)
        self.fail('heartbeat descendant remained running after its owner stopped')

    def test_timeout_also_kills_descendant_when_shell_leader_exits_first(self):
        with tempfile.TemporaryDirectory() as folder:
            pid_file = Path(folder) / 'child-pid'
            child = 'import signal,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); time.sleep(30)'
            script = ('import subprocess,sys,time; from pathlib import Path; '
                      f'p=subprocess.Popen([sys.executable,"-c",{child!r}]); '
                      f'Path({str(pid_file)!r}).write_text(str(p.pid)); time.sleep(30)')
            self.assertEqual(snapshot.run_job([sys.executable, '-c', script], timeout=0.3, grace=0.1), 124)
            self.assert_process_stopped(int(pid_file.read_text()))

    def test_stopping_wrapper_also_stops_its_owned_job(self):
        with tempfile.TemporaryDirectory() as folder:
            pid_file = Path(folder) / 'child-pid'
            child = ('import os,time; from pathlib import Path; '
                     f'Path({str(pid_file)!r}).write_text(str(os.getpid())); time.sleep(30)')
            outer = ('import importlib.util,sys; '
                     f's=importlib.util.spec_from_file_location("hb",{str(HERE / "heartbeat_snapshot.py")!r}); '
                     'm=importlib.util.module_from_spec(s);s.loader.exec_module(m); '
                     f'raise SystemExit(m.run_job([sys.executable,"-c",{child!r}],grace=0.1))')
            process = subprocess.Popen([sys.executable, '-c', outer])
            try:
                for _ in range(200):
                    if pid_file.exists():
                        break
                    time.sleep(0.01)
                self.assertTrue(pid_file.exists(), 'fixture job did not start')
                process.send_signal(signal.SIGTERM)
                self.assertEqual(process.wait(timeout=3), 143)
                self.assert_process_stopped(int(pid_file.read_text()))
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait(timeout=3)
                if pid_file.exists():
                    try:
                        os.kill(int(pid_file.read_text()), signal.SIGKILL)
                    except ProcessLookupError:
                        pass

    def test_pgrep_distinguishes_absent_from_unknown(self):
        for code, expected in [(0, True), (1, False), (2, None)]:
            with patch.object(snapshot, 'command', return_value=subprocess.CompletedProcess([], code, '')):
                self.assertIs(snapshot.process_running(['pgrep', 'test']), expected)

    def test_running_script_and_installer_use_the_bounded_collector(self):
        shell = (HERE / 'heartbeat.sh').read_text()
        self.assertIn('python3 -B "$O/heartbeat_snapshot.py"', shell)
        self.assertNotIn('m.report()', shell)
        self.assertIn('cp $SRC/heartbeat_snapshot.py $O/', (HERE / 'setup.sh').read_text())
        self.assertIn('--run-job "$0"', shell)


if __name__ == '__main__':
    unittest.main()
