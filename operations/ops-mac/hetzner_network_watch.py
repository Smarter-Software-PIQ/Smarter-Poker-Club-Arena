#!/usr/bin/env python3
"""The Hetzner network watch (2026-12-18, the Hetzner suspension incident).

Every minute under launchd (com.smarter-poker.hetzner-network-watch) on the ops
Mac, never on a Hetzner host: a host whose public IP Hetzner has blocked cannot
report that it is blocked. Reads every server of the smarter-poker project with
the Mac's own hcloud context and hands one reading to
public.fn_ca_hetzner_network_report(reading) in production, which raises the
critical HetznerPublicIpBlocked page on the first reading that shows a blocked
public IPv4 or IPv6 and resolves it on the first reading that shows none.

WHY. On 2026-12-18 Hetzner suspended the account for an overdue invoice (the
payment was returned by the bank). All seven servers kept running, but Hetzner
blocked their public IPv4 and IPv6 (hcloud: public_net.ipv4.blocked = true).
The engine, the Backup standby and ca-static were unreachable from 04:50:53 to
about 10:18 Chicago, five and a half hours, before anyone found the cause. The
flag that names it was readable the whole time.

A reading the watch cannot take (hcloud missing, a timeout, an API refusal, an
empty or unparsable list) is reported as ok=false with the error. The database
never reads that as "nothing is blocked": it keeps the open page, and a watch
that has delivered no readable list for five minutes raises its own warning.

Usage:
  hetzner_network_watch.py            read, report, log
  hetzner_network_watch.py --dry-run  read and print the reading and the SQL
Environment (tests only): HCLOUD_BIN, HETZNER_WATCH_DB, HETZNER_WATCH_LOG.
"""
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

CONTEXT = 'smarter-poker'
HCLOUD_TIMEOUT_S = 25
DB_TIMEOUT_S = 25
LOG_LIMIT = 5 * 1024 * 1024
SQL = "SELECT public.fn_ca_hetzner_network_report(:'r'::jsonb);"


def now_iso():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def read_servers():
    """One hcloud call. Returns (servers, None) or (None, error)."""
    hcloud = os.environ.get('HCLOUD_BIN', 'hcloud')
    try:
        r = subprocess.run([hcloud, '--context', CONTEXT, 'server', 'list', '-o', 'json'],
                           capture_output=True, text=True, timeout=HCLOUD_TIMEOUT_S)
    except FileNotFoundError:
        return None, f'{hcloud} is not installed'
    except subprocess.TimeoutExpired:
        return None, f'hcloud server list did not answer within {HCLOUD_TIMEOUT_S} s'
    if r.returncode != 0:
        detail = ' '.join((r.stderr or r.stdout or '').split())[:240]
        return None, f'hcloud server list exited {r.returncode}: {detail or "no output"}'
    try:
        listed = json.loads(r.stdout)
    except ValueError:
        return None, 'hcloud server list did not print JSON'
    if not isinstance(listed, list) or not listed:
        return None, 'hcloud server list returned no servers'
    servers = []
    for s in listed:
        if not isinstance(s, dict) or not isinstance(s.get('name'), str):
            return None, 'hcloud server list returned a server without a name'
        net = s.get('public_net') or {}
        v4 = net.get('ipv4') or {}
        v6 = net.get('ipv6') or {}
        servers.append({
            'id': s.get('id'),
            'name': s['name'],
            'status': s.get('status'),
            'ipv4': v4.get('ip'),
            # No public IPv4 at all is null, never a guessed false.
            'ipv4_blocked': v4.get('blocked') if isinstance(v4.get('blocked'), bool) else None,
            'ipv6': v6.get('ip'),
            'ipv6_blocked': v6.get('blocked') if isinstance(v6.get('blocked'), bool) else None,
        })
    return servers, None


def reading():
    servers, error = read_servers()
    out = {'reporter': socket.gethostname().split('.')[0] or 'ops-mac', 'read_at': now_iso(), 'context': CONTEXT}
    if error:
        out.update(ok=False, error=error)
    else:
        out.update(ok=True, servers=servers)
    return out


def log(line):
    path = Path(os.environ.get('HETZNER_WATCH_LOG', str(Path.home() / '.smarter-poker/logs/hetzner-network-watch.log')))
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.stat().st_size > LOG_LIMIT:
        path.replace(path.with_name(path.name + '.1'))
    with path.open('a') as f:
        f.write(line.rstrip('\n') + '\n')


def main(argv):
    r = reading()
    payload = json.dumps(r, separators=(',', ':'))
    if '--dry-run' in argv:
        print(payload)
        print(SQL)
        return 0
    db = os.environ.get('HETZNER_WATCH_DB', str(Path.home() / '.smarter-poker/ops/db.sh'))
    try:
        p = subprocess.run([db, '-v', 'ON_ERROR_STOP=1', '-v', f'r={payload}', '-f', '-'], input=SQL, capture_output=True,
                           text=True, timeout=DB_TIMEOUT_S)
        rc, answer = p.returncode, ' '.join((p.stdout + ' ' + p.stderr).split())[:400]
    except (OSError, subprocess.TimeoutExpired) as e:
        rc, answer = 99, f'{type(e).__name__}: {e}'[:400]
    blocked = [s['name'] for s in r.get('servers', []) if s.get('ipv4_blocked') or s.get('ipv6_blocked')]
    log(f"{now_iso()} ok={r['ok']} blocked={','.join(blocked) or '-'} error={r.get('error') or '-'} db_rc={rc} {answer}")
    return 0 if rc == 0 else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
