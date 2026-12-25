#!/usr/bin/env python3
"""The .env credential check: verdicts, parsing, and no value ever leaves it."""
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
import urllib.error

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('env_credentials', HERE / 'env_credentials.py')
creds = importlib.util.module_from_spec(spec)
spec.loader.exec_module(creds)

SERVICE = 'synthetic-fixture-service-value'
ANON = 'synthetic-fixture-public-value'


class Response:
    def __init__(self, status):
        self.status = status
    def __enter__(self):
        return self
    def __exit__(self, *exc):
        return False


def opener_for(codes, seen):
    def opener(request, timeout=None):
        seen.append(request)
        code = codes[request.full_url]
        if isinstance(code, Exception):
            raise code
        if code >= 400:
            raise urllib.error.HTTPError(request.full_url, code, 'x', {}, io.BytesIO(b''))
        return Response(code)
    return opener


class EnvCredentialTests(unittest.TestCase):
    def write(self, text):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name) / '.env'
        path.write_text(text)
        return str(path)

    def urls(self):
        return {creds.PROJECT_URL + p: None for p in creds.CHECKS.values()}

    def test_a_refused_key_is_rejected_and_a_good_one_accepted(self):
        env = self.write(f'VITE_SUPABASE_URL={creds.PROJECT_URL}\nSUPABASE_SERVICE_ROLE_KEY="{SERVICE}"\nVITE_SUPABASE_ANON_KEY={ANON}\n')
        codes = {creds.PROJECT_URL + creds.CHECKS['SUPABASE_SERVICE_ROLE_KEY']: 401,
                 creds.PROJECT_URL + creds.CHECKS['VITE_SUPABASE_ANON_KEY']: 200}
        seen = []
        result = creds.check(env, opener_for(codes, seen))
        self.assertEqual(result['checks']['SUPABASE_SERVICE_ROLE_KEY'], {'verdict': 'rejected', 'status': 401})
        self.assertEqual(result['checks']['VITE_SUPABASE_ANON_KEY'], {'verdict': 'accepted', 'status': 200})
        # The service key is sent only to the admin endpoint, with its own value.
        sent = {r.full_url: r.get_header('Apikey') for r in seen}
        self.assertEqual(sent[creds.PROJECT_URL + creds.CHECKS['SUPABASE_SERVICE_ROLE_KEY']], SERVICE)

    def test_no_key_value_appears_in_the_result(self):
        env = self.write(f'VITE_SUPABASE_URL={creds.PROJECT_URL}\nSUPABASE_SERVICE_ROLE_KEY={SERVICE}\nVITE_SUPABASE_ANON_KEY={ANON}\n')
        codes = {u: 403 for u in self.urls()}
        out = json.dumps(creds.check(env, opener_for(codes, [])))
        self.assertNotIn(SERVICE, out)
        self.assertNotIn(ANON, out)

    def test_network_trouble_is_unknown_never_a_finding(self):
        env = self.write(f'VITE_SUPABASE_URL={creds.PROJECT_URL}\nSUPABASE_SERVICE_ROLE_KEY={SERVICE}\nVITE_SUPABASE_ANON_KEY={ANON}\n')
        codes = {u: urllib.error.URLError('down') for u in self.urls()}
        codes[creds.PROJECT_URL + creds.CHECKS['VITE_SUPABASE_ANON_KEY']] = 503
        checks = creds.check(env, opener_for(codes, []))['checks']
        self.assertEqual({v['verdict'] for v in checks.values()}, {'unknown'})

    def test_a_missing_variable_is_named_and_nothing_is_sent_for_it(self):
        env = self.write(f'VITE_SUPABASE_URL={creds.PROJECT_URL}\nVITE_SUPABASE_ANON_KEY={ANON}\nSUPABASE_SERVICE_ROLE_KEY=\n')
        seen = []
        result = creds.check(env, opener_for({u: 200 for u in self.urls()}, seen))
        self.assertEqual(result['checks']['SUPABASE_SERVICE_ROLE_KEY']['verdict'], 'missing')
        self.assertEqual(len(seen), 1)

    def test_a_key_is_never_sent_to_another_project(self):
        env = self.write(f'VITE_SUPABASE_URL=https://elsewhere.example.invalid\nSUPABASE_SERVICE_ROLE_KEY={SERVICE}\nVITE_SUPABASE_ANON_KEY={ANON}\n')
        seen = []
        result = creds.check(env, opener_for({}, seen))
        self.assertFalse(result['url_ok'])
        self.assertEqual(seen, [])

    def test_the_last_assignment_wins_like_a_shell_source(self):
        values = creds.parse_env('A=1\nexport A="2"\n# A=3\nB=x # note\n')
        self.assertEqual(values, {'A': '2', 'B': 'x'})

    def test_an_unreadable_file_is_an_error_not_a_verdict(self):
        result = creds.check('/nonexistent/.env', opener_for({}, []))
        self.assertEqual(result['error'], 'env file unreadable')
        self.assertEqual(result['checks'], {})


if __name__ == '__main__':
    unittest.main()
