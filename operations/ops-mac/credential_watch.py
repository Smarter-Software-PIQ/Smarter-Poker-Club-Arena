#!/usr/bin/env python3
"""Do the agents' credentials still work, and can anybody else read them? (2026-12-25)

Once a day, from heartbeat.sh. Two questions:

1. Each provider is asked whether it still accepts the credential in the
   agents' primary .env, and until when. env_credentials.py already asks
   Supabase about its two keys; this asks everybody else. The World Hub's own
   copies are asked from there (src/lib/security/credentialWatch.mjs).
     rejected  refused twice                              -> CredentialNeedsRenewal
     expiring  accepted, and it ends within 14 days       -> CredentialNeedsRenewal
     accepted                                             -> closes the row
     unknown   timeout, 5xx, or a permission it lacks     -> nothing
2. No untracked .env* file in the two shared checkouts may be readable by the
   Mac's other accounts. Fifteen were on 2026-12-25. Names and modes only: the
   files are listed, never opened.                        -> EnvFileReadableByOthers

One open row per problem: the event key and problem_key name the problem, never
the day. Each key goes only to the provider that issued it, in a header. No
value is ever printed, stored or passed on a command line.

  credential_watch.py            prints today's answers
  credential_watch.py --record   once per Chicago day, opens and closes the alerts
"""
import base64
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from env_credentials import DEFAULT_ENV, parse_env  # noqa: E402

SOURCE = 'host-credential-watch'
HOST = 'ops-mac-studio'
TASK = '01a09b86-5ba8-7290-8657-1041f13dd3ca'
WARN = timedelta(days=14)
TIMEOUT = 10
CHECKOUTS = ('~/Documents/club-arena', '~/Documents/Smarter-Poker-World-Hub')
SKIP_DIRS = {'node_modules', '.git', '.next', 'dist', 'build', 'coverage'}
MAX_DEPTH = 5
TEMPLATES = ('.example', '.sample', '.template')  # committed examples, copied into old agent trees; they hold no values


def bearer(key, _env=None):
    return {'Authorization': 'Bearer ' + key}


def twilio(key, env):
    pair = (env.get('TWILIO_ACCOUNT_SID', '') + ':' + key).encode()
    return {'Authorization': 'Basic ' + base64.b64encode(pair).decode()}


def github_expiry(headers, _body):
    text = headers.get('github-authentication-token-expiration') or ''
    match = re.fullmatch(r'(\S+ \S+) (UTC|[+-]\d{4})', text.strip())
    return match and datetime.strptime(match[1] + ' ' + match[2].replace('UTC', '+0000'), '%Y-%m-%d %H:%M:%S %z')


def vercel_expiry(_headers, body):
    at = ((body or {}).get('token') or {}).get('expiresAt')
    return datetime.fromtimestamp(int(at) / 1000, timezone.utc) if at else None


def vercel_rejected(status, body):
    error = (body or {}).get('error') or {}
    return status == 401 or (status == 403 and (error.get('invalidToken') is True or error.get('missingToken') is True))


GITHUB = {'provider': 'GitHub', 'url': 'https://api.github.com/rate_limit', 'headers': bearer, 'expiry': github_expiry}
HETZNER = {'provider': 'Hetzner', 'url': 'https://api.hetzner.cloud/v1/locations', 'headers': bearer}
# variable in the .env -> who issued it, and the lightest read that proves it
CREDENTIALS = {
    'GH_PAT': GITHUB,
    'GITHUB_PAT_FINE_GRAINED': GITHUB,
    'HETZNER_API_TOKEN': HETZNER,
    'HETZNER_TOKEN_DEFAULT': HETZNER,
    'HETZNER_TOKEN_SMARTER_POKER': HETZNER,
    'VERCEL_TOKEN': {'provider': 'Vercel', 'url': 'https://api.vercel.com/v5/user/tokens/current', 'headers': bearer,
                     'expiry': vercel_expiry, 'rejected': vercel_rejected},
    'ANTHROPIC_API_KEY': {'provider': 'Anthropic', 'url': 'https://api.anthropic.com/v1/models?limit=1',
                          'headers': lambda key, _env: {'x-api-key': key, 'anthropic-version': '2023-06-01'}},
    'TWILIO_AUTH_TOKEN': {'provider': 'Twilio', 'headers': twilio, 'needs': 'TWILIO_ACCOUNT_SID',
                          'url': 'https://api.twilio.com/2010-04-01/Accounts.json?PageSize=1'},
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A credential is never carried on to another address."""
    def redirect_request(self, *_args):
        return None


def ask_once(spec, key, env, opener):
    request = urllib.request.Request(spec['url'], headers={**spec['headers'](key, env), 'User-Agent': 'ops-mac-credential-watch/1'})
    try:
        try:
            with opener(request, timeout=TIMEOUT) as response:
                status, headers, raw = response.status, response.headers, response.read(200_000)
        except urllib.error.HTTPError as exc:
            status, headers, raw = exc.code, exc.headers or {}, exc.read(200_000)
    except Exception:
        return {'verdict': 'unknown', 'status': None}
    try:
        body = json.loads(raw)
    except ValueError:
        body = None
    body = body if isinstance(body, dict) else None
    if spec.get('rejected', lambda code, _body: code == 401)(status, body):
        return {'verdict': 'rejected', 'status': status}
    if not 200 <= status < 300:
        return {'verdict': 'unknown', 'status': status}
    try:
        at = spec['expiry'](headers, body) if 'expiry' in spec else None
    except (ValueError, TypeError, OverflowError):
        at = None
    return {'verdict': 'accepted', 'status': status, **({'expires_at': at} if at else {})}


def ask_providers(env, opener=None, now=None, pause=2):
    opener = opener or urllib.request.build_opener(NoRedirect).open
    now = now or datetime.now(timezone.utc)
    answers = {}
    for name, spec in CREDENTIALS.items():
        key = env.get(name, '')
        if not key or (spec.get('needs') and not env.get(spec['needs'])):
            continue
        answer = ask_once(spec, key, env, opener)
        if answer['verdict'] == 'rejected':  # one bad answer is not a dead key
            time.sleep(pause)
            answer = ask_once(spec, key, env, opener)
        if answer['verdict'] == 'accepted' and answer.get('expires_at') and answer['expires_at'] <= now + WARN:
            answer['verdict'] = 'expiring'
        answers[name] = {'provider': spec['provider'], **answer}
    return answers


def open_env_files(root):
    """Untracked .env* files under root that group or others can read, as [name, mode]; None when it cannot be told."""
    root = Path(os.path.expanduser(root))
    if not root.is_dir():
        return None
    found = []
    for folder, dirs, files in os.walk(root):
        depth = len(Path(folder).relative_to(root).parts)
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and depth < MAX_DEPTH and not (Path(folder) / d / '.git').exists()]
        for name in files:
            path = Path(folder) / name
            if name.startswith('.env') and not name.endswith(TEMPLATES) and not path.is_symlink():
                mode = stat.S_IMODE(path.stat().st_mode)
                if mode & 0o044:
                    found.append((str(path.relative_to(root)), mode))
    if not found:
        return []
    tracked = subprocess.run(['git', '-C', str(root), 'ls-files', '-z', '--', *[name for name, _ in found]],
                             capture_output=True, text=True, timeout=30)
    if tracked.returncode != 0:
        return None
    committed = set(tracked.stdout.split('\0'))
    return sorted([name, format(mode, '03o')] for name, mode in found if name not in committed)


def alerts(answers, readable):
    """One event per problem. A resolved one is written only where a row is open (see SQL)."""
    events = []

    def add(problem, alertname, status, payload):
        events.append({'event_key': problem + ':open', 'alertname': alertname, 'status': status,
                       'payload': {'target_task_id': TASK, 'problem_key': problem, 'host': HOST, **payload}})

    for name, answer in answers.items():
        provider, verdict = answer['provider'], answer['verdict']
        if verdict == 'unknown':
            continue
        at = answer.get('expires_at')
        payload = {'variable': name, 'provider': provider, 'state': verdict, 'file': '~/Documents/club-arena/.env'}
        if verdict == 'accepted':
            payload['resolution'] = provider + ' accepts it again'
        else:
            payload['http_status'] = answer['status']
            payload['action'] = ('Make a new ' + provider + ' credential and replace ' + name + ' in that file. Never paste it into a chat. '
                                 'This row closes itself when ' + provider + ' accepts it.')
            if at:
                payload['expires_at'] = at.astimezone(timezone.utc).isoformat()
            payload['summary'] = (provider + ' no longer accepts ' + name if verdict == 'rejected'
                                  else name + ' expires on ' + at.date().isoformat())
        add('credential:' + HOST + ':' + name, 'CredentialNeedsRenewal', 'resolved' if verdict == 'accepted' else 'firing', payload)

    # One row for the Mac. A checkout that could not be read says nothing either way.
    if any(readable.values()):
        files = {root: names for root, names in readable.items() if names}
        count = sum(len(names) for names in files.values())
        add('env-file-readable:' + HOST, 'EnvFileReadableByOthers', 'firing', {
            'summary': str(count) + ' .env file(s) can be read by every account on the Mac', 'files': files,
            'action': 'chmod 600 each file named here. The row closes itself at the next daily check.'})
    elif readable and all(names == [] for names in readable.values()):
        add('env-file-readable:' + HOST, 'EnvFileReadableByOthers', 'resolved', {'resolution': 'no .env file is readable by others'})
    return events


# A firing event is written; a resolved one only when its row is open, so a
# healthy credential leaves nothing behind.
SQL = """SELECT count(public.fn_record_operational_alert(:'src', e->>'event_key', e->>'alertname', e->>'status', 'warning', e->'payload'))
  FROM jsonb_array_elements(:'events'::jsonb) e
 WHERE e->>'status' = 'firing'
    OR EXISTS (SELECT 1 FROM public.operational_alert_events o
                WHERE o.source = :'src' AND o.status = 'firing'
                  AND (o.event_key = e->>'event_key' OR o.payload->>'problem_key' = e->'payload'->>'problem_key'));
"""


def record(events, run=subprocess.run, source=SOURCE, timeout=60):
    done = run([str(HERE / 'db.sh'), '-v', 'ON_ERROR_STOP=1', '-v', 'src=' + source, '-v', 'events=' + json.dumps(events), '-f', '-'],
               input=SQL, capture_output=True, text=True, timeout=timeout)
    return done.returncode == 0


def main():
    day = datetime.now(ZoneInfo('America/Chicago')).strftime('%Y%m%d')
    marker = HERE / 'work' / ('credential-watch-' + day + '.done')
    recording = '--record' in sys.argv[1:]
    if recording and marker.exists():
        return 0
    try:
        with open(DEFAULT_ENV, encoding='utf-8', errors='replace') as handle:
            env = parse_env(handle.read())
    except OSError:
        env = {}
    answers = ask_providers(env)
    readable = {root: open_env_files(root) for root in CHECKOUTS}
    print(json.dumps({'credentials': {n: {k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in a.items()} for n, a in answers.items()},
                      'env_files_others_can_read': readable}))
    if recording:
        if not record(alerts(answers, readable)):
            print('credential-watch: the alerts could not be written; the next heartbeat tries again')
            return 1
        marker.touch()
    return 0


if __name__ == '__main__':
    sys.exit(main())
