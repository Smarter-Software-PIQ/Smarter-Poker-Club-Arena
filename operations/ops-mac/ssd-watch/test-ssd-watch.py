#!/usr/bin/env python3
"""Exercise the real state machine with an isolated transport and state file."""
import contextlib
from datetime import datetime, timedelta as watch_timedelta
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(os.environ.get('SSD_WATCH_SOURCE', Path(__file__).with_name('ssd-watch.py')))
spec = importlib.util.spec_from_file_location('ssd_watch', SOURCE)
watch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watch)


def volumes(ssd1=True, free=40):
    return {'volumes': {
        'ssd2_work': {'usable': True, 'freeBytes': free * 2**30},
        'ssd2_archives': {'usable': True},
        'ssd1_work': {'usable': ssd1, 'uuid': 'WORK', 'error': 'probe timeout'},
        'ssd1_shared': {'usable': ssd1, 'uuid': 'SHARED', 'error': 'probe timeout'},
        'ssd1_archives': {'usable': ssd1, 'uuid': 'ARCHIVES', 'error': 'probe timeout'},
    }}


class WatchTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.state = Path(self.folder.name) / 'state.json'
        self.input = Path(self.folder.name) / 'input.json'
        self.sent = []

    def run_watch(self, observation, *, dry=False, send=None):
        self.input.write_text(json.dumps(observation))
        args = ['--input', str(self.input), '--state', str(self.state)]
        if dry:
            args.append('--dry-run')
        def record(sql):
            self.sent.append(sql)
            return 'accepted'
        with patch.object(watch, 'send', side_effect=send or record), contextlib.redirect_stdout(io.StringIO()):
            return watch.main(args)

    def saved(self):
        return json.loads(self.state.read_text())

    def unanswered(self):
        observation = volumes()
        observation['volumes']['ssd1_archives'] = {
            'usable': None, 'unresponsive': True, 'uuid': 'ARCHIVES',
            'error': 'diskutil info did not answer within 20 s'}
        return observation

    def test_an_unanswered_probe_is_unknown_not_a_failed_drive(self):
        # Alerts 455278/455282 (2026-12-10): diskutil timed out under load 231
        # while df showed the drive mounted. That must not page as unusable.
        self.assertEqual(self.run_watch(self.unanswered()), 2)
        self.assertEqual(self.sent, [])
        saved = self.saved()
        self.assertEqual(saved['open'], {})
        self.assertIn('ssd1_archives', saved['unresponsive'])
        first = saved['unresponsive']['ssd1_archives']
        self.assertEqual(self.run_watch(self.unanswered()), 2)
        self.assertEqual(self.saved()['unresponsive']['ssd1_archives'], first)
        self.assertEqual(self.sent, [])

    def test_a_probe_unanswered_for_thirty_minutes_is_raised_and_says_why(self):
        since = (datetime.now(watch.timezone.utc) - watch_timedelta(minutes=31)).isoformat()
        self.state.write_text(json.dumps({'open': {}, 'pending': [], 'unresponsive': {'ssd1_archives': since}}))
        self.assertEqual(self.run_watch(self.unanswered()), 1)
        self.assertEqual(len(self.sent), 1)
        self.assertIn('SsdVolumeUnusable', self.sent[0])
        self.assertIn('has not answered for 31 min', self.sent[0])
        self.assertIn('not measured unusable', self.sent[0])
        # Raised once, not on every later unanswered run.
        self.assertEqual(self.run_watch(self.unanswered()), 1)
        self.assertEqual(len(self.sent), 1)

    def test_an_unanswered_probe_never_clears_an_open_episode(self):
        self.run_watch(volumes(False))
        self.sent.clear()
        self.run_watch(self.unanswered())
        self.assertIn('volume:ssd1_archives', self.saved()['open'])
        self.assertFalse(any('ssd1_archives' in sql and 'resolved' in sql for sql in self.sent))

    def test_an_answer_ends_the_unresponsive_record(self):
        self.run_watch(self.unanswered())
        self.assertEqual(self.run_watch(volumes()), 0)
        self.assertEqual(self.saved()['unresponsive'], {})
        self.assertEqual(self.sent, [])

    def test_the_probe_reports_a_timeout_as_unresponsive(self):
        def slow(*args, **kwargs):
            raise subprocess.TimeoutExpired(args[0], 20)
        with patch.object(watch.subprocess, 'run', side_effect=slow):
            observed = watch.probe_diskutil()['volumes']
        self.assertTrue(observed)
        for volume in observed.values():
            self.assertIsNone(volume['usable'])
            self.assertTrue(volume['unresponsive'])

    def test_healthy_volume_sends_nothing(self):
        self.assertEqual(self.run_watch(volumes()), 0)
        self.assertEqual(self.sent, [])

    def test_three_drive_failures_are_distinct_and_do_not_repeat(self):
        self.assertEqual(self.run_watch(volumes(False)), 1)
        self.assertEqual(len(self.sent), 3)
        for name in ['ssd1_work', 'ssd1_shared', 'ssd1_archives']:
            self.assertTrue(any('ssd:' + name in sql for sql in self.sent))
        self.assertEqual(self.run_watch(volumes(False)), 1)
        self.assertEqual(len(self.sent), 3)

    def test_recovery_updates_each_original_row(self):
        self.run_watch(volumes(False))
        opened = self.saved()['open']
        self.sent.clear()
        self.assertEqual(self.run_watch(volumes()), 0)
        self.assertEqual(len(self.sent), 3)
        self.assertEqual(self.saved()['open'], {})
        for condition, episode in opened.items():
            original = condition + ':' + episode['since'] + ':firing'
            sql = next(sql for sql in self.sent if original in sql)
            self.assertIn('UPDATE public.operational_alert_events', sql)
            self.assertNotIn('fn_record_operational_alert', sql)

    def test_low_space_clears_only_after_a_measured_free_space_value(self):
        self.assertEqual(self.run_watch(volumes(free=12)), 1)
        self.assertIn('Ssd2LowFreeSpace', self.sent[0])
        missing = volumes()
        del missing['volumes']['ssd2_work']['freeBytes']
        self.assertEqual(self.run_watch(missing), 1)
        self.assertIn('ssd2-free', self.saved()['open'])
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.run_watch(volumes(free=30)), 0)
        self.assertEqual(len(self.sent), 2)

    def test_firing_timeout_preserves_key_and_sends_recovery_after_retry(self):
        def timed_out(sql):
            self.sent.append(sql)
            raise subprocess.TimeoutExpired('db.sh', 60)
        with self.assertRaises(subprocess.TimeoutExpired):
            self.run_watch(volumes(False), send=timed_out)
        saved = self.saved()
        self.assertEqual(len(saved['pending']), 3)
        original_key = saved['pending'][0][1]
        original_sql = self.sent[0]
        self.assertEqual(self.run_watch(volumes()), 0)
        self.assertEqual(self.sent[1], original_sql)
        self.assertIn(original_key, self.sent[4])
        self.assertEqual(self.saved()['pending'], [])

    def test_recovery_timeout_preserves_exact_resolve_for_retry(self):
        self.run_watch(volumes(False))
        with self.assertRaises(subprocess.TimeoutExpired):
            self.run_watch(volumes(), send=lambda sql: (_ for _ in ()).throw(subprocess.TimeoutExpired('db.sh', 60)))
        saved = self.saved()
        self.assertEqual(saved['open'], {})
        self.assertEqual(len(saved['pending']), 3)
        expected = [watch.sql_for(*event) for event in saved['pending']]
        self.sent.clear()
        self.assertEqual(self.run_watch(volumes()), 0)
        self.assertEqual(self.sent, expected)

    def test_clock_rollback_defers_only_unorderable_recovery_then_drains(self):
        def at(instant, observation):
            with patch.object(watch, 'datetime') as clock:
                clock.now.return_value = datetime.fromisoformat(instant)
                clock.fromisoformat.side_effect = datetime.fromisoformat
                return self.run_watch(observation)

        failed = volumes()
        failed['volumes']['ssd1_work']['usable'] = False
        self.assertEqual(at('2026-12-10T08:00:00+00:00', failed), 1)
        original = self.saved()['open']['volume:ssd1_work'].copy()

        # The first drive recovers while the clock is behind its firing. A
        # separate, valid new failure must still reach the transport now.
        another_failed = volumes()
        another_failed['volumes']['ssd2_archives']['usable'] = False
        self.assertEqual(at('2026-12-10T07:59:00+00:00', another_failed), 1)
        saved = self.saved()
        self.assertEqual(saved['open']['volume:ssd1_work'], original)
        self.assertIn('volume:ssd2_archives', saved['open'])
        self.assertEqual(saved['pending'], [])
        self.assertEqual(len(self.sent), 2)
        self.assertIn('volume:ssd2_archives:2026-12-10T07:59:00+00:00:firing', self.sent[1])
        self.assertFalse(any('UPDATE public.operational_alert_events' in sql for sql in self.sent))

        # The next orderable observation resolves both original identities;
        # no fabricated timestamp or permanently invalid outbox item remains.
        self.assertEqual(at('2026-12-10T08:02:00+00:00', volumes()), 0)
        self.assertEqual(self.saved()['open'], {})
        self.assertEqual(self.saved()['pending'], [])
        self.assertEqual(len(self.sent), 4)
        for volume, since in [('ssd1_work', original['since']),
                              ('ssd2_archives', '2026-12-10T07:59:00+00:00')]:
            sql = next(sql for sql in self.sent[2:] if f'volume:{volume}:{since}:firing' in sql)
            self.assertIn('UPDATE public.operational_alert_events', sql)
            self.assertIn('2026-12-10T08:02:00+00:00', sql)

    def test_dry_run_cannot_acknowledge_pending_or_change_state(self):
        with self.assertRaises(subprocess.TimeoutExpired):
            self.run_watch(volumes(False), send=lambda sql: (_ for _ in ()).throw(subprocess.TimeoutExpired('db.sh', 60)))
        before = self.state.read_bytes()
        self.run_watch(volumes(), dry=True)
        self.assertEqual(self.state.read_bytes(), before)
        self.assertEqual(self.sent, [])

    def test_dry_run_creates_no_state_file(self):
        self.run_watch(volumes(False), dry=True)
        self.assertFalse(self.state.exists())

    def test_missing_volume_is_not_a_recovery(self):
        self.run_watch(volumes(False))
        observation = volumes()
        del observation['volumes']['ssd1_archives']
        self.assertEqual(self.run_watch(observation), 1)
        self.assertEqual(list(self.saved()['open']), ['volume:ssd1_archives'])

    def test_unknown_capacity_neither_raises_nor_clears_a_space_alert(self):
        for free in (None, True, -1, float('nan'), float('inf')):
            observation = volumes()
            observation['volumes']['ssd2_work']['freeBytes'] = free
            self.assertNotIn('ssd2-free', watch.conditions(observation, 20))
            self.assertFalse(watch.is_cleared('ssd2-free', observation, 20))
            self.assertEqual(self.run_watch(observation), 2)

    def test_resolution_cannot_mismatch_the_key_or_precede_the_firing(self):
        since = '2026-12-10T08:00:00+00:00'
        payload = {'condition': 'volume:ssd1_work', 'since': since, 'cleared_at': '2026-12-10T08:01:00+00:00'}
        key = 'volume:ssd1_work:' + since + ':resolved'
        for bad_key, bad_payload in ((key.replace('ssd1_work', 'ssd2_work'), payload),
                                     (key, dict(payload, cleared_at='2026-12-10T07:59:00+00:00')),
                                     (key, dict(payload, cleared_at='2026-12-10T08:01:00'))):
            with self.subTest(key=bad_key), self.assertRaises(ValueError):
                watch.sql_for('SsdVolumeUnusable', bad_key, 'resolved', 'critical', bad_payload)

    def test_empty_or_unknown_observation_preserves_state(self):
        self.run_watch(volumes(False))
        before = self.state.read_bytes()
        for observation in [{}, {'volumes': {}}, {'volumes': {'ssd1_archives': {'usable': None}}}]:
            with self.subTest(observation=observation), self.assertRaises(ValueError):
                self.run_watch(observation)
            self.assertEqual(self.state.read_bytes(), before)

    def test_corrupt_state_cannot_erase_pending_episodes(self):
        self.state.write_text('{corrupt')
        with self.assertRaises(ValueError):
            self.run_watch(volumes())
        self.assertEqual(self.state.read_text(), '{corrupt')

    def test_overlapping_run_cannot_own_the_same_outbox(self):
        with watch.locked_state(str(self.state), False):
            with self.assertRaisesRegex(RuntimeError, 'another ssd-watch'):
                self.run_watch(volumes(False))
        self.assertEqual(self.sent, [])

    def test_quoted_probe_error_stays_data(self):
        observation = volumes(False)
        observation['volumes']['ssd1_archives']['error'] = "x'); drop table t; --"
        self.run_watch(observation)
        # Two SQL literal layers: the DO body and its JSON argument.
        self.assertTrue(any("x''''); drop table t; --" in sql for sql in self.sent))


if __name__ == '__main__':
    unittest.main()
