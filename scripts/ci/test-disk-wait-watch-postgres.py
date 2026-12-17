#!/usr/bin/env python3
"""Native proof of 20261217184427_the_database_disk_wait_names_its_cause, in a private PostgreSQL cluster.

Starts PostgreSQL 16/17 with pg_stat_statements preloaded and a tiny shared_buffers (so a
scan really reads blocks), loads the production preimage of
smarter_private.record_infra_metrics_sample from 20261210133823 and the shape of
public.financial_alerts, applies the migration verbatim (its two rolled-back probes run),
then proves:
  * quiet samples write history and raise nothing;
  * one breaching 5 minute interval is history only; two in a row raise ONE warning
    financial_alerts row from fn_ca_db_disk_wait_watch naming iowait, read_throughput
    and iops, with the top reader by shared_blks_read delta and its statement text;
  * a third breaching interval raises no duplicate; two quiet intervals resolve it;
  * a counter reset gives no reading and no breach; a missing provisioned disk only
    turns off the share checks;
  * the same sample is never evaluated twice;
  * the sample writer keeps its exact return shape when nothing new was inserted,
    adds disk_wait_watch when it was, and never loses a sample to a failing watch;
  * anon, authenticated and service_role cannot run either function.

Usage: PG_BIN=/opt/homebrew/opt/postgresql@17/bin python3 -B scripts/ci/test-disk-wait-watch-postgres.py
"""
import json
from datetime import datetime, timedelta, timezone
import os
import re
import subprocess
import tempfile
from pathlib import Path

os.environ.setdefault('LC_ALL', 'C')
os.environ.setdefault('LANG', 'C')

ROOT = Path(os.environ.get('CA_ROOT') or Path(__file__).resolve().parents[2])
MIG = ROOT / 'supabase/migrations'
WATCH = MIG / '20261217184427_the_database_disk_wait_names_its_cause.sql'
INFRA = MIG / '20261210133823_the_cost_watch_carries_database_infrastructure_metrics.sql'
for cand in (os.environ.get('PG_BIN'), '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin',
             '/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/bin'):
    if cand and (Path(cand) / 'initdb').exists():
        PG = Path(cand)
        break
else:
    raise SystemExit('no PostgreSQL 16 or 17 found; set PG_BIN')

PORT = '55441'

BASE = r"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
CREATE EXTENSION pg_stat_statements WITH SCHEMA extensions;
CREATE TABLE public.financial_alerts (
  id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
  severity text NOT NULL CHECK (severity = ANY (ARRAY['critical','warning','info'])),
  source text NOT NULL, message text NOT NULL, context jsonb DEFAULT '{}'::jsonb,
  resolved boolean DEFAULT false NOT NULL, resolved_at timestamptz,
  created_at timestamptz DEFAULT now() NOT NULL, resolved_by uuid, resolution text);
CREATE TABLE smarter_private.infra_metric_samples (sampled_at timestamptz PRIMARY KEY, sample jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE smarter_private.infra_metric_days (day date PRIMARY KEY, metrics jsonb NOT NULL);
CREATE FUNCTION smarter_private.infra_metrics_compute_day(p_day date) RETURNS jsonb LANGUAGE sql
  AS $f$ SELECT jsonb_build_object('day', p_day) $f$;
CREATE TABLE public.reader_fixture AS SELECT g AS id, repeat('x', 200) AS pad FROM generate_series(1, 40000) g;
"""


def main():
    with tempfile.TemporaryDirectory() as tmp:
        data, sock = Path(tmp) / 'data', Path(tmp)
        subprocess.run([PG / 'initdb', '-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync'],
                       check=True, capture_output=True)
        opts = (f"-k {sock} -c listen_addresses='' -p {PORT} -c shared_preload_libraries=pg_stat_statements "
                "-c shared_buffers=256kB -c pg_stat_statements.track=all")
        subprocess.run([PG / 'pg_ctl', '-D', data, '-w', '-o', opts, '-l', Path(tmp) / 'log', 'start'],
                       check=True, capture_output=True)
        try:
            run_all(sock)
        finally:
            subprocess.run([PG / 'pg_ctl', '-D', data, '-m', 'immediate', 'stop'], capture_output=True)


def psql(sock, sql=None, file=None, ok=True):
    args = [PG / 'psql', '-h', sock, '-p', PORT, '-U', 'postgres', '-d', 'postgres', '-X', '-At',
            '-v', 'ON_ERROR_STOP=1']
    args += ['-f', file] if file else ['-c', sql]
    r = subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=120)
    if ok and r.returncode != 0:
        raise AssertionError(f'psql failed: {r.stderr}\n{(sql or file)!s:.400}')
    return r


def sample(t, total, iowait, read_b, reads, writes, prov=True):
    s = {'at': t, 'cpu_total_s': total, 'cpu_iowait_s': iowait, 'disk_read_b': read_b,
         'disk_reads': reads, 'disk_writes': writes}
    if prov:
        s['disk_provisioned'] = {'iops': 6000, 'throughput_mibps': 300, 'type': 'gp3'}
    return json.dumps(s)


def run_all(sock):
    q = lambda s: psql(sock, s).stdout.strip()
    J = lambda s: json.loads(q(s))
    psql(sock, BASE)
    infra = INFRA.read_text()
    start = infra.index('CREATE OR REPLACE FUNCTION smarter_private.record_infra_metrics_sample(')
    end = infra.index('$function$;', start) + len('$function$;')
    psql(sock, infra[start:end])
    pre = q("SELECT md5(prosrc) FROM pg_proc WHERE oid = 'smarter_private.record_infra_metrics_sample(jsonb)'::regprocedure")

    # The old writer's return shape, for a sample it already holds (nothing inserted).
    q("SELECT smarter_private.record_infra_metrics_sample('{\"v\":1}'::jsonb)")
    old_dup = J("SELECT smarter_private.record_infra_metrics_sample('{\"v\":1}'::jsonb)")
    q("DELETE FROM smarter_private.infra_metric_samples")

    # The migration, verbatim: its probes run and must pass.
    r = psql(sock, file=WATCH, ok=False)
    assert r.returncode == 0, f'migration failed: {r.stderr}'
    new_src = q("SELECT md5(prosrc) FROM pg_proc WHERE oid = 'smarter_private.record_infra_metrics_sample(jsonb)'::regprocedure")
    assert new_src != pre, 'the writer was not replaced'
    assert q("SELECT count(*) FROM public.financial_alerts") == '0', 'a probe left an alert behind'
    assert q("SELECT count(*) FROM smarter_private.db_disk_wait_ticks") == '0', 'a probe left history'

    # Grants.
    for role in ('anon', 'authenticated', 'service_role'):
        for fn in ('smarter_private.fn_db_disk_wait_watch(timestamptz)', 'smarter_private.record_infra_metrics_sample(jsonb)'):
            assert q(f"SELECT has_function_privilege('{role}', '{fn}', 'EXECUTE')") == 'f', f'{role} can run {fn}'

    ins = lambda at, js: q(f"INSERT INTO smarter_private.infra_metric_samples (sampled_at, sample) VALUES ('{at}', '{js}'::jsonb)")
    watch = lambda at: J(f"SELECT smarter_private.fn_db_disk_wait_watch('{at}')")
    alerts = lambda: q("SELECT count(*) FROM public.financial_alerts WHERE source = 'fn_ca_db_disk_wait_watch'")

    MiB = 1048576
    # Tomorrow, on a 5 minute boundary: inside history retention whenever this runs.
    base = (datetime.now(timezone.utc) + timedelta(days=1)).replace(second=0, microsecond=0)
    base = base.replace(minute=base.minute - base.minute % 5)

    def T(minutes, day_offset=0):
        return (base + timedelta(days=day_offset, minutes=minutes)).strftime('%Y-%m-%dT%H:%M:%SZ')
    # t0 baseline, then quiet: 2% iowait, 50 MiB/s, 1,000 IOPS (300 s intervals).
    ins(T(0), sample(T(0), 0, 0, 0, 0, 0))
    first = watch(T(0))
    assert first.get('skipped') == 'no_previous_sample', first
    ins(T(5), sample(T(5), 2400, 48, 50 * MiB * 300, 250000, 50000))
    w = watch(T(5))
    assert w['iowait_pct'] == 2.0 and w['read_mibps'] == 50.0 and w['iops'] == 1000, w
    assert w['breaching'] is False and w['opened'] == 0, w
    assert watch(T(5)).get('skipped') == 'already_evaluated'

    # A real reader between ticks: the snapshot diff must name it.
    q("SELECT count(*) FROM public.reader_fixture")
    q("SELECT count(*) FROM public.reader_fixture")

    # Breach 1 (iowait 30%): history only.
    ins(T(10), sample(T(10), 4800, 768, 100 * MiB * 300, 550000, 100000))
    w = watch(T(10))
    assert w['causes'] == ['iowait'] and w['breaching'] and not w['sustained'] and w['opened'] == 0, w
    assert alerts() == '0'
    hist = J(f"SELECT top_readers FROM smarter_private.db_disk_wait_ticks WHERE sampled_at = '{T(10)}'")
    assert hist and int(hist[0]['shared_blks_read']) > 0, f'top reader missing: {hist}'

    q("SELECT count(*) FROM public.reader_fixture")
    # Breach 2 (iowait 30%, reads 280 MiB/s > 255, 5,500 IOPS > 5,100): one alert, all three causes.
    ins(T(15), sample(T(15), 7200, 1488, 100 * MiB * 300 + 280 * MiB * 300,
                                    550000 + 1350000, 100000 + 300000))
    w = watch(T(15))
    assert w['sustained'] and w['opened'] == 1, w
    assert set(w['causes']) == {'iowait', 'read_throughput', 'iops'}, w
    a = J("SELECT row_to_json(f) FROM public.financial_alerts f WHERE source = 'fn_ca_db_disk_wait_watch'")
    assert a['severity'] == 'warning' and not a['resolved'], a
    ctx = a['context']
    assert ctx['audience'] == 'operations' and ctx['kind'] == 'database_disk_wait', ctx
    assert ctx['iowait_pct'] == 30.0 and ctx['read_mibps'] == 280.0 and ctx['provisioned_mibps'] == 300, ctx
    top = ctx['top_readers']
    assert top and int(top[0]['shared_blks_read']) > 0 and 'reader_fixture' in (top[0].get('query') or ''), top
    assert 'CPU waiting on disk 30.0%' in a['message'] and 'MiB/s' in a['message'], a['message']

    # Breach 3: no duplicate.
    ins(T(20), sample(T(20), 9600, 2208, 100 * MiB * 300 + 280 * MiB * 300,
                                    1900000, 400000))
    w = watch(T(20))
    assert w['sustained'] and w['opened'] == 0 and alerts() == '1', w

    # Quiet 1: still open (one quiet interval is not ten minutes).
    ins(T(25), sample(T(25), 12000, 2256, 100 * MiB * 300 + 280 * MiB * 300,
                                    2150000, 450000))
    w = watch(T(25))
    assert not w['breaching'] and w['resolved'] == 0, w
    # Quiet 2: resolved.
    ins(T(30), sample(T(30), 14400, 2304, 100 * MiB * 300 + 280 * MiB * 300,
                                    2400000, 500000))
    w = watch(T(30))
    assert w['resolved'] == 1, w
    assert q("SELECT resolved FROM public.financial_alerts WHERE source = 'fn_ca_db_disk_wait_watch'") == 't'

    # A counter reset (database restart): no reading, no breach.
    ins(T(35), sample(T(35), 100, 90, 0, 0, 0))
    w = watch(T(35))
    assert w['iowait_pct'] is None and w['read_mibps'] is None and w['iops'] is None and not w['breaching'], w

    # No provisioned disk within 2 days: share checks off, iowait still judged.
    q("DELETE FROM smarter_private.infra_metric_samples")
    ins(T(0, 2), sample(T(0, 2), 0, 0, 0, 0, 0, prov=False))
    ins(T(5, 2), sample(T(5, 2), 2400, 0, 299 * MiB * 300, 0, 0, prov=False))
    w = watch(T(5, 2))
    assert w['causes'] == [] and w['read_mibps'] == 299.0, w

    # The writer: runs the watch once per new sample, keeps its shape otherwise.
    q("DELETE FROM smarter_private.infra_metric_samples")
    first = J("SELECT smarter_private.record_infra_metrics_sample('{\"v\":1}'::jsonb)")
    assert first['inserted'] == 1 and 'disk_wait_watch' in first, first
    dup = J("SELECT smarter_private.record_infra_metrics_sample('{\"v\":1}'::jsonb)")
    assert set(dup) == set(old_dup) and dup['inserted'] == 0 and dup['stored_day'] is None, (dup, old_dup)
    # A watch that throws never loses the sample.
    q("DELETE FROM smarter_private.infra_metric_samples")
    q("ALTER TABLE smarter_private.db_disk_wait_ticks RENAME TO db_disk_wait_ticks_gone")
    broke = J("SELECT smarter_private.record_infra_metrics_sample('{\"v\":1}'::jsonb)")
    assert broke['inserted'] == 1 and 'error' in broke['disk_wait_watch'], broke
    assert q("SELECT count(*) FROM smarter_private.infra_metric_samples") == '1'
    q("ALTER TABLE smarter_private.db_disk_wait_ticks_gone RENAME TO db_disk_wait_ticks")

    print('disk wait watch: all native checks passed')


if __name__ == '__main__':
    main()
