#!/usr/bin/env python3
"""Is each Supabase credential in the agents' .env still accepted? (2026-12-11)

The primary .env (~/Documents/club-arena/.env) is the authoritative credential
source for every agent on this Mac. On 2026-12-10 its SUPABASE_SERVICE_ROLE_KEY
was answered "Unregistered API key" (401) by Supabase, and nothing noticed
until an agent's production browser test failed on it. This asks Supabase
once whether each key is accepted and prints one JSON object:

  {"file": "<path>", "url_ok": true,
   "checks": {"SUPABASE_SERVICE_ROLE_KEY": {"verdict": "rejected", "status": 401}, ...}}

verdict is "accepted", "rejected" (401/403: the key itself was refused),
"missing" (the variable is absent or empty) or "unknown" (anything else:
network, timeout, 5xx). Only "rejected" and "missing" are findings; unknown
never raises an alert. No key value is ever printed, logged or returned.
"""
import json
import os
import sys
import urllib.error
import urllib.request

DEFAULT_ENV = os.path.expanduser('~/Documents/club-arena/.env')
PROJECT_URL = 'https://kuklfnapbkmacvwxktbh.supabase.co'
TIMEOUT = 10
# variable -> endpoint path that needs exactly that key's authority
CHECKS = {
    'SUPABASE_SERVICE_ROLE_KEY': '/auth/v1/admin/users?per_page=1',
    'VITE_SUPABASE_ANON_KEY': '/auth/v1/settings',
}


def parse_env(text):
    """KEY=VALUE lines; later lines win (as a shell `source` would)."""
    values = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        if line.startswith('export '):
            line = line[len('export '):].lstrip()
        key, _, value = line.partition('=')
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in '"\'':
            value = value[1:-1]
        elif ' #' in value:
            value = value.split(' #', 1)[0].rstrip()
        values[key] = value
    return values


def probe(url, key, opener=urllib.request.urlopen):
    request = urllib.request.Request(url, headers={
        'apikey': key, 'Authorization': 'Bearer ' + key, 'User-Agent': 'ops-mac-env-credentials/1'})
    try:
        with opener(request, timeout=TIMEOUT) as response:
            status = response.status
    except urllib.error.HTTPError as exc:
        status = exc.code
    except Exception:
        return {'verdict': 'unknown', 'status': None}
    if 200 <= status < 300:
        return {'verdict': 'accepted', 'status': status}
    if status in (401, 403):
        return {'verdict': 'rejected', 'status': status}
    return {'verdict': 'unknown', 'status': status}


def check(env_file=DEFAULT_ENV, opener=urllib.request.urlopen):
    result = {'file': env_file, 'checks': {}}
    try:
        with open(env_file, encoding='utf-8', errors='replace') as handle:
            values = parse_env(handle.read())
    except OSError:
        result['error'] = 'env file unreadable'
        return result
    url = (values.get('VITE_SUPABASE_URL') or values.get('SUPABASE_URL') or '').rstrip('/')
    # The checker only ever talks to the production project; a different URL
    # in the file is itself a finding, and no key is sent anywhere else.
    result['url_ok'] = url == PROJECT_URL
    for name, path in CHECKS.items():
        key = values.get(name, '')
        if not key:
            result['checks'][name] = {'verdict': 'missing', 'status': None}
        elif not result['url_ok']:
            result['checks'][name] = {'verdict': 'unknown', 'status': None}
        else:
            result['checks'][name] = probe(PROJECT_URL + path, key, opener)
    return result


if __name__ == '__main__':
    print(json.dumps(check(sys.argv[1] if len(sys.argv) > 1 else DEFAULT_ENV)))
