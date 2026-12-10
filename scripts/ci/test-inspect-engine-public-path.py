#!/usr/bin/env python3
"""Offline regression for the real read-only host collector; no network or socket."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SOURCE = Path(sys.argv.pop(1)) if len(sys.argv) > 1 else ROOT / 'scripts/ci/inspect-engine-restart-evidence.py'
spec = importlib.util.spec_from_file_location('engine_evidence', SOURCE)
subject = importlib.util.module_from_spec(spec)
spec.loader.exec_module(subject)
SHA = 'a' * 40


def completed(code=0, output='', error=''):
    return subprocess.CompletedProcess([], code, output, error)


def metadata(**changes):
    values = {'remote_ip': '192.0.2.10', 'remote_port': 443, 'http_code': 200,
              'ssl_verify_result': 0, 'proxy_used': 0, 'time_namelookup': 0.01,
              'time_connect': 0.04, 'time_appconnect': 0.08, 'time_total': 0.1}
    values.update(changes)
    return json.dumps(values)


class PublicPath(unittest.TestCase):
    def sample(self, lookup=None, request=None):
        calls = []
        answers = [lookup if lookup is not None else completed(output='192.0.2.10 STREAM engine.smarter.poker\n192.0.2.10 DGRAM engine.smarter.poker\n'),
                   request if request is not None else completed(output=metadata())]
        def runner(argv, **kwargs):
            calls.append((argv, kwargs))
            answer = answers[len(calls) - 1]
            if isinstance(answer, Exception):
                raise answer
            return answer
        result = subject.public_path_now(runner=runner, clock=lambda: '2026-12-09T18:00:00+00:00')
        self.assertEqual(len(calls), 2, 'exactly one resolver read and one HTTPS request')
        return result, calls

    def test_success_retains_observed_peer_and_unique_resolver_addresses(self):
        result, _ = self.sample()
        self.assertEqual(result['resolver'], {'status': 'observed', 'addresses': ['192.0.2.10']})
        self.assertEqual(result['request']['connectedPeerIp'], '192.0.2.10')
        self.assertTrue(result['request']['successfulVerifiedHttpsResponse'])
        self.assertFalse(result['historicalWindowEvidence'])

    def test_tls_failure_keeps_peer_without_mistaking_verify_zero_for_success(self):
        result, _ = self.sample(request=completed(35, metadata(http_code=0, time_appconnect=0), 'OpenSSL SSL_ERROR_SYSCALL secret'))
        self.assertEqual(result['request']['status'], 'tls_error')
        self.assertEqual(result['request']['connectedPeerIp'], '192.0.2.10')
        self.assertFalse(result['request']['successfulVerifiedHttpsResponse'])
        self.assertNotIn('secret', json.dumps(result))

    def test_dns_failure_has_no_invented_destination(self):
        result, _ = self.sample(lookup=completed(2), request=completed(6, metadata(remote_ip='', http_code=0)))
        self.assertEqual(result['resolver']['status'], 'unreadable')
        self.assertEqual(result['request']['status'], 'dns_error')
        self.assertIsNone(result['request']['connectedPeerIp'])

    def test_lookup_timeout_does_not_discard_independent_curl_evidence(self):
        result, _ = self.sample(lookup=subprocess.TimeoutExpired('getent', 5))
        self.assertEqual(result['resolver']['status'], 'timeout')
        self.assertEqual(result['request']['httpStatus'], 200)

    def test_request_deadline_is_unknown_not_healthy(self):
        result, _ = self.sample(request=subprocess.TimeoutExpired('curl', 12, output='private'))
        self.assertEqual(result['request']['status'], 'process_timeout')
        self.assertFalse(result['request']['successfulVerifiedHttpsResponse'])
        self.assertNotIn('private', json.dumps(result))

    def test_missing_binary_is_explicit(self):
        result, _ = self.sample(request=FileNotFoundError('curl'))
        self.assertEqual(result['request']['status'], 'unavailable')

    def test_malformed_metadata_is_not_exported_or_accepted(self):
        for value in ['not-json secret', '[]', 'x' * 65537]:
            with self.subTest(value=value[:10]):
                result, _ = self.sample(request=completed(output=value))
                self.assertFalse(result['request']['metadataReadable'])
                self.assertFalse(result['request']['successfulVerifiedHttpsResponse'])
                self.assertNotIn('secret', json.dumps(result))

    def test_invalid_and_nonfinite_fields_are_unknown(self):
        result, _ = self.sample(request=completed(output=metadata(remote_ip='<script>', remote_port=70000,
                                        time_total=float('nan'), time_connect=10**400, ssl_verify_result='0')))
        self.assertIsNone(result['request']['connectedPeerIp'])
        self.assertIsNone(result['request']['connectedPeerPort'])
        self.assertIsNone(result['request']['timingsSeconds']['time_total'])
        self.assertIsNone(result['request']['timingsSeconds']['time_connect'])
        self.assertFalse(result['request']['successfulVerifiedHttpsResponse'])

    def test_proxy_peer_is_identified_without_exporting_proxy_values(self):
        result, _ = self.sample(request=completed(output=metadata(proxy_used=1, proxy_url='https://private:secret@example.test')))
        self.assertIs(result['request']['proxyUsed'], True)
        self.assertIn('can be a proxy', result['limitation'])
        self.assertNotIn('secret', json.dumps(result))

    def test_scope_text_and_zero_network_fields_remain_unknown(self):
        result, _ = self.sample(request=completed(output=metadata(remote_ip='fe80::1%secret',
                                 remote_port=0, http_code=0, proxy_used=True)))
        self.assertIsNone(result['request']['connectedPeerIp'])
        self.assertIsNone(result['request']['connectedPeerPort'])
        self.assertIsNone(result['request']['httpStatus'])
        self.assertIsNone(result['request']['proxyUsed'])
        self.assertFalse(result['request']['successfulVerifiedHttpsResponse'])
        self.assertNotIn('secret', json.dumps(result))

    def test_old_curl_proxy_observation_remains_unknown(self):
        raw = json.loads(metadata()); raw.pop('proxy_used')
        result, _ = self.sample(request=completed(output=json.dumps(raw)))
        self.assertIsNone(result['request']['proxyUsed'])

    def test_non_200_or_invalid_certificate_never_qualifies(self):
        for code, status, verify in [(22, 503, 0), (60, 0, 20), (0, 302, 0)]:
            with self.subTest(code=code):
                result, _ = self.sample(request=completed(code, metadata(http_code=status, ssl_verify_result=verify)))
                self.assertFalse(result['request']['successfulVerifiedHttpsResponse'])

    def test_request_is_fixed_bounded_and_never_pinned_or_retried(self):
        _, calls = self.sample()
        self.assertEqual(calls[0][0], ['getent', 'ahosts', 'engine.smarter.poker'])
        self.assertEqual(calls[0][1]['timeout'], 5)
        command, options = calls[1]
        self.assertEqual(command[:2], ['curl', '-q'])
        self.assertEqual(command[-1], 'https://engine.smarter.poker/health')
        self.assertEqual(command[command.index('--output')+1], '/dev/null')
        self.assertIn('--no-insecure', command)
        self.assertIn('--no-proxy-insecure', command)
        self.assertEqual(options['timeout'], 12)
        self.assertFalse(options.get('shell', False))
        for forbidden in ['--resolve', '--connect-to', '--insecure', '-k', '--doh-url', '--retry', '--location']:
            self.assertNotIn(forbidden, command)

    def test_backup_mode_reads_no_engine_container(self):
        output = io.StringIO()
        with patch.object(subject, 'public_path_now', return_value={'sample': True}) as read, patch.object(subject, 'identity', side_effect=AssertionError('private origin access')):
            with contextlib.redirect_stdout(output):
                self.assertEqual(subject.cli(['inspector', '--public-path-only', SHA]), 0)
        read.assert_called_once_with()
        value = json.loads(output.getvalue())
        self.assertEqual(value['scope'], 'backup_current_public_path')
        self.assertTrue(value['readOnly'])
        self.assertFalse(value['rawLogsExported'])

    def test_invalid_backup_sha_runs_no_network(self):
        with patch.object(subject, 'public_path_now') as read, contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(subject.cli(['inspector', '--public-path-only', 'invalid']), 1)
        read.assert_not_called()

    def test_engine_main_includes_current_sample_before_final_identity(self):
        source = SOURCE.read_text()
        self.assertLess(source.index("report['publicPathNow'] = public_path_now()"),
                        source.index("report['identityAfter'] = identity(expected)"))


class Wiring(unittest.TestCase):
    def test_backup_comparison_runs_after_failure_without_ignoring_cancellation(self):
        workflow = (ROOT / '.github/workflows/inspect-engine-restart-evidence.yml').read_text()
        steps = re.split(r'^      - ', workflow, flags=re.M)
        backup_steps = [step for step in steps[1:]
                        if step.splitlines()[0] == 'name: Read current public path from Backup with pinned SSH']
        self.assertEqual(len(backup_steps), 1, 'one independent Backup comparison step')
        conditions = re.findall(r'^        if: ([^\n]+)$', backup_steps[0], flags=re.M)
        self.assertEqual(conditions, ['${{ !cancelled() }}'],
                         'Backup must run after a primary diagnostic failure, but not after cancellation')

    def test_backup_host_pins_match_the_maintained_certifier(self):
        workflow = (ROOT / '.github/workflows/inspect-engine-restart-evidence.yml').read_text()
        backup = (ROOT / '.github/workflows/backup-engine.yml').read_text()
        for key in ['STANDBY_HOST', 'STANDBY_HOST_KEY']:
            def value(text):
                match = re.search(r'^\s*' + key + r': ([^\n]+)$', text, re.M)
                self.assertIsNotNone(match)
                return match.group(1).strip().strip("'\"")
            self.assertEqual(value(workflow), value(backup))

    def test_each_ssh_is_pinned_once_and_both_artifacts_survive_failure(self):
        workflow = (ROOT / '.github/workflows/inspect-engine-restart-evidence.yml').read_text()
        self.assertEqual(workflow.count(' -o BatchMode=yes'), 2)
        self.assertEqual(workflow.count('-o StrictHostKeyChecking=yes'), 2)
        self.assertEqual(workflow.count('-o IdentitiesOnly=yes'), 2)
        self.assertIn('50s ssh', workflow)
        self.assertIn('python3 - --public-path-only', workflow)
        self.assertIn('if: always()', workflow)
        self.assertIn('backup-public-path-evidence.json', workflow)
        self.assertIn('engine-restart-evidence.json', workflow)
        self.assertNotIn('continue-on-error', workflow)
        self.assertNotIn('schedule:', workflow)


if __name__ == '__main__':
    unittest.main()
