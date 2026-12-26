#!/usr/bin/env python3
"""The credential watch: what each answer means, one row per problem, and no value ever leaves it."""
from datetime import datetime, timedelta, timezone
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
import urllib.error

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('credential_watch', HERE / 'credential_watch.py')
watch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watch)

SECRET = 'synthetic-fixture-value'
NOW = datetime(2026, 12, 25, 18, tzinfo=timezone.utc)
ENV = {name: SECRET + '-' + name for name in watch.CREDENTIALS} | {'TWILIO_ACCOUNT_SID': 'AC1'}


class Response(io.BytesIO):
    def __init__(self, status, body, headers):
        super().__init__(json.dumps(body).encode())
        self.status, self.headers = status, headers


def opener_for(answer, seen=None):
    def opener(request, timeout=None):
        if seen is not None:
            seen.append(request)
        status, body, headers = answer(request)
        if status >= 400:
            raise urllib.error.HTTPError(request.full_url, status, 'x', headers, io.BytesIO(json.dumps(body).encode()))
        return Response(status, body, headers)
    return opener


def ask(name, status=200, body=None, headers=None):
    return watch.ask_providers({k: ENV[k] for k in (name, 'TWILIO_ACCOUNT_SID')},
                               opener_for(lambda _r: (status, body or {}, headers or {})), NOW, pause=0)[name]


class Answers(unittest.TestCase):
    def test_each_answer_is_read_as_what_it_means(self):
        self.assertEqual(ask('HETZNER_API_TOKEN')['verdict'], 'accepted')
        self.assertEqual(ask('HETZNER_API_TOKEN', 401)['verdict'], 'rejected')
        for status in (403, 429, 500, 503):
            self.assertEqual(ask('HETZNER_API_TOKEN', status)['verdict'], 'unknown', status)
        self.assertEqual(ask('VERCEL_TOKEN', 403, {'error': {'invalidToken': True}})['verdict'], 'rejected')
        self.assertEqual(ask('VERCEL_TOKEN', 403, {'error': {'code': 'forbidden'}})['verdict'], 'unknown')

        def broken(_request, timeout=None):
            raise OSError(SECRET)
        self.assertEqual(watch.ask_providers(ENV, broken, NOW, pause=0)['GH_PAT'], {'provider': 'GitHub', 'verdict': 'unknown', 'status': None})

    def test_one_refusal_is_asked_again(self):
        codes = [401, 200]
        got = watch.ask_providers({'GH_PAT': SECRET}, opener_for(lambda _r: (codes.pop(0), {}, {})), NOW, pause=0)
        self.assertEqual(got['GH_PAT']['verdict'], 'accepted')

    def test_an_end_within_14_days_is_said_in_time(self):
        for days, verdict in ((13, 'expiring'), (15, 'accepted')):
            at = NOW + timedelta(days=days)
            self.assertEqual(ask('VERCEL_TOKEN', body={'token': {'expiresAt': int(at.timestamp() * 1000)}})['verdict'], verdict)
            for text in (at.strftime('%Y-%m-%d %H:%M:%S UTC'), at.strftime('%Y-%m-%d %H:%M:%S +0000')):
                self.assertEqual(ask('GH_PAT', headers={'github-authentication-token-expiration': text})['verdict'], verdict)
        self.assertEqual(ask('GH_PAT', headers={'github-authentication-token-expiration': 'soon'})['verdict'], 'accepted')

    def test_each_key_goes_only_to_its_provider_and_never_into_an_alert(self):
        seen = []
        answers = watch.ask_providers(ENV, opener_for(lambda _r: (401, {'message': SECRET}, {}), seen), NOW, pause=0)
        hosts = {'GH_PAT': 'api.github.com', 'GITHUB_PAT_FINE_GRAINED': 'api.github.com', 'VERCEL_TOKEN': 'api.vercel.com',
                 'ANTHROPIC_API_KEY': 'api.anthropic.com', 'TWILIO_AUTH_TOKEN': 'api.twilio.com'}
        for request in seen:
            self.assertNotIn(SECRET, request.full_url)
            for name in ENV:
                if any(value.endswith(SECRET + '-' + name) for value in request.headers.values()):
                    self.assertEqual(request.host, hosts.get(name, 'api.hetzner.cloud'), name)
        self.assertNotIn(SECRET, json.dumps([answers, watch.alerts(answers, {})]))


class OneRowPerProblem(unittest.TestCase):
    def test_the_same_problem_is_the_same_event_every_day(self):
        dead = {'VERCEL_TOKEN': {'provider': 'Vercel', 'verdict': 'rejected', 'status': 403}}
        [event] = watch.alerts(dead, {})
        self.assertEqual((event['event_key'], event['alertname'], event['status'], event['payload']['problem_key']),
                         ('credential:ops-mac-studio:VERCEL_TOKEN:open', 'CredentialNeedsRenewal', 'firing', 'credential:ops-mac-studio:VERCEL_TOKEN'))
        self.assertEqual(watch.alerts(dead, {}), [event])
        ending = {'VERCEL_TOKEN': {'provider': 'Vercel', 'verdict': 'expiring', 'status': 200, 'expires_at': NOW}}
        self.assertEqual(watch.alerts(ending, {})[0]['event_key'], event['event_key'])
        alive = {'VERCEL_TOKEN': {'provider': 'Vercel', 'verdict': 'accepted', 'status': 200}}
        self.assertEqual([(e['event_key'], e['status']) for e in watch.alerts(alive, {})], [(event['event_key'], 'resolved')])
        self.assertEqual(watch.alerts({'VERCEL_TOKEN': {'provider': 'Vercel', 'verdict': 'unknown', 'status': None}}, {}), [])

    def test_a_healthy_credential_writes_only_to_an_open_row(self):
        self.assertRegex(watch.SQL, r"status' = 'firing'\s+OR EXISTS \(SELECT 1 FROM public\.operational_alert_events o\s+WHERE o\.source = :'src' AND o\.status = 'firing'")

    def test_the_heartbeat_runs_it_and_setup_installs_it(self):
        self.assertIn('python3 -B "$O/credential_watch.py" --record', (HERE / 'heartbeat.sh').read_text())
        self.assertIn('cp $SRC/credential_watch.py $O/', (HERE / 'setup.sh').read_text())


class EnvFiles(unittest.TestCase):
    def test_untracked_env_files_others_can_read_are_named_and_never_opened(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            git = lambda *args: subprocess.run(['git', '-C', folder, *args], check=True, capture_output=True)
            git('init', '-q')
            for name, mode in (('.env', 0o600), ('.env.local', 0o644), ('.env.shared', 0o644), ('server/.env', 0o640), ('old-tree/.env.example', 0o644),
                               ('node_modules/x/.env', 0o644), ('copy/.env', 0o644)):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('A=' + SECRET)
                path.chmod(mode)
            (root / 'copy/.git').write_text('gitdir: elsewhere')
            git('add', '-f', '.env.shared')
            found = watch.open_env_files(folder)
            self.assertEqual(found, [['.env.local', '644'], ['server/.env', '640']])
            [event] = watch.alerts({}, {'a': found, 'b': []})
            self.assertEqual((event['alertname'], event['status']), ('EnvFileReadableByOthers', 'firing'))
            self.assertNotIn(SECRET, json.dumps(event))
            for name, _mode in found:
                os.chmod(root / name, 0o600)
            self.assertEqual(watch.open_env_files(folder), [])
        self.assertEqual(watch.alerts({}, {'a': [], 'b': []})[0]['status'], 'resolved')
        self.assertIsNone(watch.open_env_files('/nowhere'))
        self.assertEqual(watch.alerts({}, {'a': [], 'b': None}), [], 'a folder that was not read is not clean')


if __name__ == '__main__':
    unittest.main()
