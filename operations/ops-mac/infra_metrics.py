#!/usr/bin/env python3
"""One bounded sample of PokerIQ-Production's infrastructure figures (2026-12-10).

Called by heartbeat.sh every 5 minutes (com.smarter-poker.ops-heartbeat). Prints
one JSON object for smarter_private.record_infra_metrics_sample; never raises,
never prints a credential, and gives up on each source after 10 seconds.

Sources (the Dec 8 cost and capacity review listed these as unavailable):
- the project's Prometheus-compatible endpoint
  https://<ref>.supabase.co/customer/v1/privileged/metrics (basic auth
  service_role:<secret key>): CPU seconds, memory, swap, disk operations and
  bytes, the data volume's size and free space, connections, realtime
  postgres_changes subscriptions. Counters; the database turns two samples
  into rates.
- the Supabase Management API (the Supabase CLI login on this Mac), at most
  once an hour: compute add-on (tier, cores, memory), provisioned disk
  (size, IOPS, throughput, type), hourly API request counts incl. realtime.

Billed realtime messages and peak realtime connections are not served by
either: the organisation usage endpoints answer "Unsupported access token" to
a personal access token, and the metrics endpoint carries no realtime
connection or message series. The digest says so instead of guessing.
"""
import base64
import json
import os
import re
import subprocess
import sys
import time
import urllib.request

REF = 'kuklfnapbkmacvwxktbh'
CREDS = os.path.expanduser('~/.config/smarter-poker/agent-credentials.env')
STATE = os.path.expanduser('~/.smarter-poker/state/infra-mgmt-last')
MGMT_EVERY_S = 55 * 60
LINE = re.compile(r'^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{[^}]*\})?\s+(\S+)')
LABEL = re.compile(r'(\w+)="([^"]*)"')


def secret_key():
    try:
        for line in open(CREDS):
            k, _, v = line.strip().partition('=')
            if k == 'CLUB_ARENA_SUPABASE_SERVICE_ROLE_KEY':
                return v.strip().strip('"').strip("'")
    except OSError:
        pass
    return os.environ.get('SUPABASE_SERVICE_ROLE_KEY')


def management_token():
    t = os.environ.get('SUPABASE_ACCESS_TOKEN')
    if t:
        return t
    r = subprocess.run(['security', 'find-generic-password', '-s', 'Supabase CLI', '-w'],
                       capture_output=True, text=True, timeout=10)
    t = r.stdout.strip()
    if t.startswith('go-keyring-base64:'):
        t = base64.b64decode(t[len('go-keyring-base64:'):]).decode()
    return t or None


def get(url, headers):
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=10) as r:
        return r.read().decode('utf-8', 'replace')


def parse(text):
    """{name: [(labels, value)]} for the series this sample keeps."""
    out = {}
    for line in text.splitlines():
        if not line or line[0] == '#':
            continue
        m = LINE.match(line)
        if not m:
            continue
        try:
            v = float(m.group(3))
        except ValueError:
            continue
        out.setdefault(m.group(1), []).append((dict(LABEL.findall(m.group(2) or '')), v))
    return out


def total(series, name, **want):
    vals = [v for lab, v in series.get(name, []) if all(lab.get(k) == x for k, x in want.items())]
    return sum(vals) if vals else None


def prometheus(sample):
    key = secret_key()
    if not key:
        sample['prom_error'] = 'no service role key in agent-credentials.env'
        return
    auth = base64.b64encode(('service_role:' + key).encode()).decode()
    try:
        s = parse(get(f'https://{REF}.supabase.co/customer/v1/privileged/metrics',
                      {'Authorization': 'Basic ' + auth}))
    except Exception as e:  # noqa: BLE001 - one source failing never stops the sample
        sample['prom_error'] = (type(e).__name__ + ': ' + str(e))[:160]
        return
    cpu = {}
    for lab, v in s.get('node_cpu_seconds_total', []):
        cpu[lab.get('mode', '?')] = cpu.get(lab.get('mode', '?'), 0.0) + v
    data = [lab.get('device') for lab, _ in s.get('node_filesystem_size_bytes', []) if lab.get('mountpoint') == '/data']
    sample.update({
        'cpu_cores': len(s.get('node_cpu_online', [])) or None,
        'cpu_total_s': round(sum(cpu.values()), 2) if cpu else None,
        'cpu_idle_s': round(cpu.get('idle', 0.0), 2) if cpu else None,
        'cpu_iowait_s': round(cpu.get('iowait', 0.0), 2) if cpu else None,
        'cpu_steal_s': round(cpu.get('steal', 0.0), 2) if cpu else None,
        'load1': total(s, 'node_load1'),
        'mem_total_b': total(s, 'node_memory_MemTotal_bytes'),
        'mem_available_b': total(s, 'node_memory_MemAvailable_bytes'),
        'swap_total_b': total(s, 'node_memory_SwapTotal_bytes'),
        'swap_free_b': total(s, 'node_memory_SwapFree_bytes'),
        'disk_reads': total(s, 'node_disk_reads_completed_total'),
        'disk_writes': total(s, 'node_disk_writes_completed_total'),
        'disk_read_b': total(s, 'node_disk_read_bytes_total'),
        'disk_written_b': total(s, 'node_disk_written_bytes_total'),
        'fs_data_size_b': total(s, 'node_filesystem_size_bytes', mountpoint='/data'),
        'fs_data_avail_b': total(s, 'node_filesystem_avail_bytes', mountpoint='/data'),
        'fs_data_device': data[0] if data else None,
        'db_connections': total(s, 'connection_stats_connection_count'),
        'max_connections': total(s, 'max_connections_connection_count'),
        'realtime_pg_changes_subscriptions': total(s, 'realtime_postgres_changes_total_subscriptions'),
        'realtime_pg_changes_clients': total(s, 'realtime_postgres_changes_client_subscriptions'),
        'realtime_slot_lag_b': total(s, 'replication_realtime_lag_bytes'),
        'pg_wal_size_mb': total(s, 'pg_wal_size_mb'),
        'oom_kills': total(s, 'node_vmstat_oom_kill'),
    })


def management(sample):
    try:
        if time.time() - os.path.getmtime(STATE) < MGMT_EVERY_S:
            return
    except OSError:
        pass
    try:
        tok = management_token()
    except Exception as e:  # noqa: BLE001
        tok = None
        sample['mgmt_error'] = ('token: ' + type(e).__name__)[:160]
    if not tok:
        sample.setdefault('mgmt_error', 'no Supabase CLI login on this Mac')
        return
    h = {'Authorization': 'Bearer ' + tok}
    base = f'https://api.supabase.com/v1/projects/{REF}'
    got = False
    try:
        for a in json.loads(get(base + '/billing/addons', h)).get('selected_addons', []):
            if a.get('type') == 'compute_instance':
                v = a.get('variant') or {}
                meta = v.get('meta') or {}
                sample['compute'] = {'id': v.get('id'), 'name': v.get('name'), 'cpu_cores': meta.get('cpu_cores'),
                                     'cpu_dedicated': meta.get('cpu_dedicated'), 'memory_gb': meta.get('memory_gb'),
                                     'price_hourly': (v.get('price') or {}).get('amount')}
                got = True
    except Exception as e:  # noqa: BLE001
        sample['mgmt_error'] = ('addons: ' + type(e).__name__ + ' ' + str(e))[:160]
    try:
        d = json.loads(get(base + '/config/disk', h)).get('attributes') or {}
        sample['disk_provisioned'] = {k: d.get(k) for k in ('size_gb', 'iops', 'throughput_mibps', 'type')}
        got = True
    except Exception as e:  # noqa: BLE001
        sample['mgmt_error'] = ('disk: ' + type(e).__name__ + ' ' + str(e))[:160]
    try:
        rows = json.loads(get(base + '/analytics/endpoints/usage.api-counts?interval=1day', h)).get('result') or []
        sample['api_counts_hourly'] = [
            {'t': r.get('timestamp'), 'realtime': r.get('total_realtime_requests'), 'rest': r.get('total_rest_requests'),
             'auth': r.get('total_auth_requests'), 'storage': r.get('total_storage_requests')}
            for r in rows[-48:]]
        got = True
    except Exception as e:  # noqa: BLE001
        sample['mgmt_error'] = ('api-counts: ' + type(e).__name__ + ' ' + str(e))[:160]
    if got:
        os.makedirs(os.path.dirname(STATE), exist_ok=True)
        open(STATE, 'w').close()


def main():
    sample = {'v': 1, 'at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
    try:
        prometheus(sample)
    except Exception as e:  # noqa: BLE001
        sample['prom_error'] = ('unexpected: ' + type(e).__name__)[:160]
    if '--no-management' not in sys.argv:
        try:
            management(sample)
        except Exception as e:  # noqa: BLE001
            sample['mgmt_error'] = ('unexpected: ' + type(e).__name__)[:160]
    print(json.dumps(sample, separators=(',', ':')))


if __name__ == '__main__':
    main()
