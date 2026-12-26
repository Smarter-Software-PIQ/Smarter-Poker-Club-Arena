#!/usr/bin/env python3
"""The second place the engine is checked from (2026-12-25, alert 463683).

Runs under launchd (com.smarter-poker.engine-second-probe) on the ops Mac, whose
network shares nothing with the database host's path to engine-01. Every 15
seconds it reads https://engine.smarter.poker/health and hands the result to
public.fn_ca_engine_second_probe_report. The database's own watch
(fn_ca_engine_crash_watch_step) asks for that reading before it calls a failed
path an outage; an old, failed or missing reading never holds a page back.

A redirect, a body that is not the engine's health report, and any error are
reported as reached=false with the reason. A reading that cannot be delivered is
logged and dropped, never queued: a late reading says nothing about now.

Usage: engine_second_probe.py            loop until stopped
       engine_second_probe.py --once     one reading, delivered
       engine_second_probe.py --dry-run  one reading, printed
Environment (tests only): ENGINE_HEALTH_URL, ENGINE_PROBE_DB, ENGINE_PROBE_LOG.
"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

EVERY_S = 15
READ_TIMEOUT_S = 5
DB_TIMEOUT_S = 12
LOG_LIMIT = 5 * 1024 * 1024
SQL = "SELECT public.fn_ca_engine_second_probe_report(:'r'::jsonb);"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def reading():
    url = os.environ.get('ENGINE_HEALTH_URL', 'https://engine.smarter.poker/health')
    # The time the read began: a reading counts only if it began after the
    # other place started failing.
    out = {'read_at': datetime.now(timezone.utc).isoformat(), 'reached': False}
    began = time.monotonic()
    try:
        request = urllib.request.Request(url, headers={'User-Agent': 'club-arena-engine-second-probe'})
        with urllib.request.build_opener(NoRedirect).open(request, timeout=READ_TIMEOUT_S) as answer:
            out['http_status'] = answer.status
            body = json.loads(answer.read(4 * 1024 * 1024))
        uptime = body.get('uptime') if isinstance(body, dict) else None
        instance = (body.get('instanceId') or (body.get('lease') or {}).get('instanceId')) if isinstance(body, dict) else None
        if isinstance(uptime, (int, float)) and not isinstance(uptime, bool) and instance:
            out.update(reached=True, instance_id=str(instance), uptime_s=int(uptime))
        else:
            out['error'] = 'the answer was not an engine health report'
    except urllib.error.HTTPError as e:
        out.update(http_status=e.code, error=f'HTTP {e.code}')
    except ValueError:
        out['error'] = 'the body was not JSON'
    except Exception as e:  # any network failure is the observation itself
        out['error'] = f'{type(e).__name__}: {e}'[:200]
    out['elapsed_ms'] = int((time.monotonic() - began) * 1000)
    return out


def log(line):
    path = Path(os.environ.get('ENGINE_PROBE_LOG', str(Path.home() / '.smarter-poker/logs/engine-second-probe.log')))
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.stat().st_size > LOG_LIMIT:
        path.replace(path.with_name(path.name + '.1'))
    with path.open('a') as f:
        f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())} {line}\n")


def deliver(r):
    db = os.environ.get('ENGINE_PROBE_DB', str(Path.home() / '.smarter-poker/ops/db.sh'))
    try:
        p = subprocess.run([db, '-v', 'ON_ERROR_STOP=1', '-v', f'r={json.dumps(r)}', '-f', '-'], input=SQL,
                           capture_output=True, text=True, timeout=DB_TIMEOUT_S)
        return p.returncode, ' '.join((p.stdout + ' ' + p.stderr).split())[:300]
    except (OSError, subprocess.TimeoutExpired) as e:
        return 99, type(e).__name__


def main(argv):
    if '--dry-run' in argv:
        print(json.dumps(reading()))
        return 0
    last = None
    while True:
        began = time.monotonic()
        r = reading()
        rc, answer = deliver(r)
        # Every change is logged, and a steady state once an hour.
        state = (r['reached'], rc)
        if state != last or int(time.time()) % 3600 < EVERY_S:
            log(f"reached={r['reached']} ms={r['elapsed_ms']} error={r.get('error') or '-'} db_rc={rc} {answer}")
            last = state
        if '--once' in argv:
            if rc != 0:
                print(f'not delivered: rc={rc} {answer}', file=sys.stderr)
            return 0 if rc == 0 else 1
        time.sleep(max(1.0, EVERY_S - (time.monotonic() - began)))


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
