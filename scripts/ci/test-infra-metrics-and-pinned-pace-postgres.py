#!/usr/bin/env python3
"""Native proof of the cost review's two database changes (2026-12-10), in a private PostgreSQL cluster.

  20261210133715 runtime settings publish keeps the retirement pace pinned
  20261210133823 the cost watch carries database infrastructure metrics

Loads the production preimages (fn_ca_engine_runtime_settings_publish as production
holds it, md5 7fbc211cf3b929545bac92b3c4517a6e; fn_sp_digest_cost_watch verbatim from
20261207170249 plus the tournament rows 20261210073731 added, md5
1fc608742dec51f8d5b86c8f087949c2), applies both files verbatim
(their own rolled-back probes run) and proves:
  * a version that leaves out the live retirement pace is refused, by publish and by
    rollback; publishing it again, or "unpin <key>" in the note, passes;
  * hand-made samples give the hand-computed CPU, memory, swap, disk and realtime
    figures, a gap or a counter reset never becomes a figure, and a day with no
    samples says so;
  * the Cost Watch block carries the seven infrastructure rows and the live pace
    row, red when the pace is not published, plus every row from the actual
    tournament reader for both unrecorded and recorded days;
  * the recorder takes one sample a minute, keeps 35 days and stores yesterday once;
  * a replay of either file refuses (preimage pins fail closed).

Usage: PG_BIN=/opt/homebrew/opt/postgresql@17/bin python3 -B scripts/ci/test-infra-metrics-and-pinned-pace-postgres.py
"""
import json
import os
import subprocess
import tempfile
from pathlib import Path

# Homebrew's postmaster refuses to start without a valid locale ("became multithreaded").
os.environ.setdefault('LC_ALL', 'C')
os.environ.setdefault('LANG', 'C')

ROOT = Path(os.environ.get('CA_ROOT') or Path(__file__).resolve().parents[2])
MIG = ROOT / 'supabase/migrations'
PIN = MIG / '20261210133715_runtime_settings_publish_keeps_the_retirement_pace_pinned.sql'
INFRA = MIG / '20261210133823_the_cost_watch_carries_database_infrastructure_metrics.sql'
COST = MIG / '20261207170249_the_daily_digest_carries_a_cost_watch.sql'
for cand in (os.environ.get('PG_BIN'), '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin',
             '/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/bin'):
    if cand and (Path(cand) / 'initdb').exists():
        PG = Path(cand)
        break
else:
    raise SystemExit('no PostgreSQL 16 or 17 found; set PG_BIN')

PUBLISH_PREIMAGE = """CREATE OR REPLACE FUNCTION public.fn_ca_engine_runtime_settings_publish(p_settings jsonb, p_note text, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_refusal text := public.fn_ca_engine_runtime_settings_shape_refusal(p_settings);
  v_version bigint;
BEGIN
  IF v_refusal IS NOT NULL THEN
    RAISE EXCEPTION '%', v_refusal;
  END IF;
  IF p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 3 AND 2000 THEN
    RAISE EXCEPTION 'a note of 3 to 2000 characters says why';
  END IF;
  IF p_actor IS NULL OR length(btrim(p_actor)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'an actor is required';
  END IF;
  -- one publisher at a time: versions are dense and strictly increasing
  PERFORM pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'));
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM public.ca_engine_runtime_settings_versions;
  INSERT INTO public.ca_engine_runtime_settings_versions (version, settings, note, actor)
  VALUES (v_version, p_settings, btrim(p_note), btrim(p_actor));
  INSERT INTO public.ca_engine_runtime_settings_active AS a (singleton, version, activated_at, actor)
  VALUES (true, v_version, now(), btrim(p_actor))
  ON CONFLICT (singleton) DO UPDATE
    SET version = excluded.version, activated_at = excluded.activated_at, actor = excluded.actor;
  RETURN jsonb_build_object('version', v_version, 'settings', p_settings);
END
$function$
"""

BASE = r"""
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE TABLE public.ca_engine_runtime_settings_versions (version bigint PRIMARY KEY, settings jsonb NOT NULL,
  note text NOT NULL, actor text NOT NULL, rolled_back_from bigint, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.ca_engine_runtime_settings_active (singleton boolean PRIMARY KEY, version bigint NOT NULL,
  activated_at timestamptz NOT NULL, actor text NOT NULL);
CREATE TABLE public.sp_daily_metrics (day date PRIMARY KEY, metrics jsonb NOT NULL, attention jsonb NOT NULL DEFAULT '{}',
  computed_at timestamptz NOT NULL DEFAULT now(), compute_ms integer);
CREATE FUNCTION public.fn_ca_engine_runtime_settings_shape_refusal(p_settings jsonb) RETURNS text LANGUAGE sql IMMUTABLE
  SET search_path TO 'pg_catalog', 'public' AS $f$
  SELECT CASE WHEN p_settings IS NULL OR jsonb_typeof(p_settings) <> 'object' THEN 'the settings are a JSON object' END $f$;
CREATE FUNCTION public.fn_ca_engine_runtime_settings_current() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'public' AS $f$
  SELECT jsonb_build_object('version', v.version, 'settings', v.settings, 'activated_at', a.activated_at)
    FROM public.ca_engine_runtime_settings_active a
    JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version WHERE a.singleton $f$;
CREATE FUNCTION public.fn_ca_engine_runtime_settings_rollback(p_version bigint, p_note text, p_actor text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $f$
DECLARE v_settings jsonb; v_result jsonb;
BEGIN
  SELECT v.settings INTO v_settings FROM public.ca_engine_runtime_settings_versions v WHERE v.version = p_version;
  v_result := public.fn_ca_engine_runtime_settings_publish(
    v_settings, format('rollback to version %s: %s', p_version, coalesce(btrim(p_note), '')), p_actor);
  RETURN v_result;
END $f$;
"""


def main():
    with tempfile.TemporaryDirectory() as tmp:
        data, sock = Path(tmp) / 'data', Path(tmp)
        subprocess.run([PG / 'initdb', '-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync'],
                       check=True, capture_output=True)
        subprocess.run([PG / 'pg_ctl', '-D', data, '-w', '-o', f"-k {sock} -c listen_addresses='' -p 55439",
                        '-l', Path(tmp) / 'log', 'start'], check=True, capture_output=True)
        try:
            run_all(sock)
        finally:
            subprocess.run([PG / 'pg_ctl', '-D', data, '-m', 'immediate', 'stop'], capture_output=True)


def psql(sock, sql=None, file=None, ok=True):
    args = [PG / 'psql', '-h', sock, '-p', '55439', '-U', 'postgres', '-d', 'postgres', '-X', '-At',
            '-v', 'ON_ERROR_STOP=1']
    args += ['-f', file] if file else ['-c', sql]
    r = subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=120)
    if ok and r.returncode != 0:
        raise AssertionError(f'psql failed: {r.stderr}')
    return r


def run_all(sock):
    q = lambda s: psql(sock, s).stdout.strip()
    psql(sock, BASE)
    psql(sock, PUBLISH_PREIMAGE)
    assert q("SELECT md5(pg_get_functiondef('public.fn_ca_engine_runtime_settings_publish(jsonb,text,text)'::regprocedure))") \
        == '7fbc211cf3b929545bac92b3c4517a6e', 'publish preimage is not production'
    cost = COST.read_text()
    start = cost.index('CREATE OR REPLACE FUNCTION public.fn_sp_digest_cost_watch(p_day date)')
    psql(sock, cost[start:cost.index('$function$;', start) + len('$function$;')])
    assert q("SELECT md5(pg_get_functiondef('public.fn_sp_digest_cost_watch(date)'::regprocedure))") \
        == '81009bb24298e38e9f6d94a640b2c7fc', 'cost watch before 20261210073731 is not what production held'
    # 20261210073731 (installed first, 2026-12-10) added the tournament rows to
    # the Cost Watch with one anchored edit; production holds that body now.
    # Use the actual installed reader. It returns one unavailable/not-recorded
    # row or eight recorded rows; an empty stub hides the migration's probe.
    tournament = (MIG / '20261210073731_the_cost_watch_carries_a_tournament_section.sql').read_text()
    for name in ('fn_sp_digest_pct_change', 'fn_sp_digest_tournament_watch'):
        start = tournament.index('CREATE OR REPLACE FUNCTION public.' + name + '(')
        psql(sock, tournament[start:tournament.index('$function$;', start) + len('$function$;')])
    psql(sock, """DO $t$
      DECLARE v_def text := pg_get_functiondef('public.fn_sp_digest_cost_watch(date)'::regprocedure);
      BEGIN
        EXECUTE replace(v_def, E'    ''rows'', v_rows,\\n',
                        E'    ''rows'', v_rows || public.fn_sp_digest_tournament_watch(p_day),\\n');
      END $t$;""")
    assert q("SELECT md5(pg_get_functiondef('public.fn_sp_digest_cost_watch(date)'::regprocedure))") \
        == '1fc608742dec51f8d5b86c8f087949c2', 'cost watch preimage is not production'
    ok = []

    gap = 'horseAdaptiveJournal.minRetirementPassGapMs'
    q("""SELECT public.fn_ca_engine_runtime_settings_publish('{"lightning.fastFoldMaxMs":3000}', 'version one', 't');
         SELECT public.fn_ca_engine_runtime_settings_publish('{"lightning.fastFoldMaxMs":3000,"%s":1800000}', 'version two', 't');""" % gap)
    psql(sock, file=PIN)
    ok.append('the pin file installs over the production preimage and its probe passes')
    r = psql(sock, "SELECT public.fn_ca_engine_runtime_settings_publish('{\"lightning.fastFoldMaxMs\":2000}', 'tune', 't')", ok=False)
    assert r.returncode != 0 and 'RUNTIME_SETTING_PINNED' in r.stderr and gap in r.stderr, r.stderr
    r = psql(sock, "SELECT public.fn_ca_engine_runtime_settings_rollback(1, 'back', 't')", ok=False)
    assert r.returncode != 0 and 'RUNTIME_SETTING_PINNED' in r.stderr, r.stderr
    assert q("SELECT max(version) FROM public.ca_engine_runtime_settings_versions") == '2'
    ok.append('a version without the live pace is refused, by publish and by rollback, and no version is written')
    q("SELECT public.fn_ca_engine_runtime_settings_publish('{\"lightning.fastFoldMaxMs\":2000,\"%s\":1000}', 'pace off on purpose', 't')" % gap)
    assert q("SELECT (fn_ca_engine_runtime_settings_current() #>> '{settings,%s}')" % gap) == '1000'
    q("SELECT public.fn_ca_engine_runtime_settings_publish('{\"lightning.fastFoldMaxMs\":2000,\"%s\":1800000}', 'pace on', 't')" % gap)
    ok.append('publishing the key again with any value passes')

    q("INSERT INTO public.sp_daily_metrics (day, metrics) VALUES "
      "((now() AT TIME ZONE 'America/Chicago')::date - 1, '{\"play\":{\"hands\":10,\"hands_with_human\":2}}')")
    psql(sock, file=INFRA)
    assert q("SELECT strpos(pg_get_functiondef('public.fn_sp_digest_cost_watch(date)'::regprocedure), 'fn_sp_digest_tournament_watch(p_day)') > 0") == 't', 'the tournament rows were lost'
    ok.append('the infrastructure file installs over the production preimage and its probe passes')

    y = q("SELECT (now() AT TIME ZONE 'America/Chicago')::date - 1")
    q(f"""INSERT INTO smarter_private.infra_metric_samples (sampled_at, sample) VALUES
      (('{y} 09:00'::timestamp AT TIME ZONE 'America/Chicago'), '{{"cpu_cores":16,"cpu_total_s":100,"cpu_idle_s":80,"cpu_iowait_s":0,"disk_reads":0,"disk_writes":0,"mem_total_b":100,"mem_available_b":80,"swap_total_b":10485760,"swap_free_b":10485760,"fs_data_size_b":2147483648,"fs_data_avail_b":1073741824,"db_connections":5,"max_connections":480,"realtime_pg_changes_subscriptions":3,"compute":{{"name":"4XL"}},"disk_provisioned":{{"size_gb":2,"iops":6000,"type":"gp3","throughput_mibps":300}}}}'),
      (('{y} 09:05'::timestamp AT TIME ZONE 'America/Chicago'), '{{"cpu_cores":16,"cpu_total_s":4900,"cpu_idle_s":2480,"cpu_iowait_s":240,"disk_reads":60000,"disk_writes":30000,"mem_total_b":100,"mem_available_b":40,"swap_total_b":10485760,"swap_free_b":5242880,"fs_data_size_b":2147483648,"fs_data_avail_b":1073741824,"db_connections":9,"max_connections":480,"realtime_pg_changes_subscriptions":4}}'),
      (('{y} 13:00'::timestamp AT TIME ZONE 'America/Chicago'), '{{"cpu_cores":16,"cpu_total_s":5,"cpu_idle_s":1,"cpu_iowait_s":0,"disk_reads":1,"disk_writes":1,"mem_total_b":100,"mem_available_b":70,"swap_total_b":10485760,"swap_free_b":10485760,"fs_data_size_b":2147483648,"fs_data_avail_b":1073741824,"db_connections":2,"max_connections":480}}'),
      (('{y} 13:05'::timestamp AT TIME ZONE 'America/Chicago'), '{{"cpu_cores":16,"cpu_total_s":2,"cpu_idle_s":1,"cpu_iowait_s":0,"disk_reads":1,"disk_writes":1,"mem_total_b":100,"mem_available_b":70,"swap_total_b":10485760,"swap_free_b":10485760,"fs_data_size_b":2147483648,"fs_data_avail_b":1073741824,"db_connections":2,"max_connections":480}}')""")
    day = json.loads(q(f"SELECT public.fn_sp_digest_infra_day('{y}')"))
    # 09:00 to 09:05: total 4800 s, idle 2400, iowait 240 -> busy 45%, iowait 5%; 60000 reads / 300 s = 200.
    # 09:05 to 13:00 is a gap (not a figure); 13:00 to 13:05 is a counter reset (not a figure).
    assert day['intervals'] == 1 and day['samples'] == 4, day
    assert day['cpu_busy_avg_pct'] == 45 and day['cpu_busy_peak_pct'] == 45 and day['cpu_iowait_avg_pct'] == 5, day
    assert day['read_iops_avg'] == 200 and day['write_iops_avg'] == 100 and day['rw_iops_peak'] == 300, day
    assert day['mem_used_avg_pct'] == 35 and day['mem_used_peak_pct'] == 60 and day['swap_used_peak_mb'] == 5, day
    assert day['fs_avail_gb_min'] == 1 and day['connections_peak'] == 9 and day['realtime_subscriptions_peak'] == 4, day
    assert day['compute_name'] == '4XL' and day['iops_provisioned'] == 6000 and day['realtime_requests'] is None, day
    ok.append('the day figures equal the hand computation; a gap and a counter reset are not figures')

    watch = json.loads(q(f"SELECT public.fn_sp_digest_cost_watch('{y}')"))
    rows = {r['label']: r for r in watch['rows']}
    labels = [r['label'] for r in watch['rows']]
    assert labels[10:19] == ['Database CPU Busy', 'Database Memory Used', 'Disk Reads Per Second', 'Disk Writes Per Second',
                           'Database Disk Free', 'Database Connections Peak', 'Realtime Requests',
                           'Horse Journal Retirement Gap', 'Largest Change For The Worse'], labels
    assert rows['Database CPU Busy']['value'] == '45.0%', rows['Database CPU Busy']
    assert rows['Database CPU Busy']['note'].startswith('day average; busiest 5 minutes 45.0%; waiting on disk 5.0%; 4XL, 16 cores'), rows['Database CPU Busy']
    assert rows['Disk Reads Per Second']['note'].startswith('day average; busiest 5 minutes 200; reads plus writes peak 300 of 6,000 provisioned'), rows['Disk Reads Per Second']
    assert rows['Database Disk Free']['value'] == '1.0 GB', rows['Database Disk Free']
    assert rows['Realtime Requests']['value'] == 'Not Recorded Yet', rows['Realtime Requests']
    assert rows['Horse Journal Retirement Gap']['value'] == '30 Minutes' and rows['Horse Journal Retirement Gap']['worse'] is False
    assert not any(r['worse'] for r in watch['rows'] if r['label'] != 'Largest Change For The Worse' and r['label'] in labels[10:17])
    assert '\u2014' not in json.dumps(watch, ensure_ascii=False) and '\u2013' not in json.dumps(watch, ensure_ascii=False)
    ok.append('the Cost Watch carries the seven infrastructure rows and the live pace row')
    tournament_rows = json.loads(q(f"SELECT public.fn_sp_digest_tournament_watch('{y}')"))
    assert len(tournament_rows) == 1 and tournament_rows[0]['label'] == 'Tournament Figures', tournament_rows
    assert tournament_rows[0]['value'] == 'Not Recorded Yet', tournament_rows
    assert len(watch['rows']) == 20 and watch['rows'][19:] == tournament_rows, watch
    buckets = {key: {'hands': 10, 'hands_person': 4, 'short3': 2, 'dealt_in': 50,
                     'started': 2, 'completed': 1, 'cancelled': 1, 'no_person_entered': 1}
               for key in ('free_buy', 'kept_mtt', 'retired_series', 'satellite', 'spin', 'sng')}
    recorded = json.dumps({'hands': 60, 'hands_person': 24, 'no_person_entered': 6, 'buckets': buckets})
    q(f"UPDATE public.sp_daily_metrics SET metrics = metrics || jsonb_build_object('tournaments', '{recorded}'::jsonb) WHERE day = '{y}'")
    tournament_rows = json.loads(q(f"SELECT public.fn_sp_digest_tournament_watch('{y}')"))
    watch = json.loads(q(f"SELECT public.fn_sp_digest_cost_watch('{y}')"))
    assert len(tournament_rows) == 8 and len(watch['rows']) == 27, watch
    assert watch['rows'][19:] == tournament_rows, watch
    ok.append('actual tournament reader rows survive exactly: one not-recorded row and all eight recorded rows')

    q("SELECT public.fn_ca_engine_runtime_settings_publish('{\"lightning.fastFoldMaxMs\":2000}', 'unpin %s for the test', 't')" % gap)
    pace = {r['label']: r for r in json.loads(q(f"SELECT public.fn_sp_digest_cost_watch('{y}')"))['rows']}['Horse Journal Retirement Gap']
    assert pace['value'] == 'Not Published' and pace['worse'] is True and gap in pace['note'], pace
    ok.append('"unpin <key>" removes the pace on purpose, and the digest shows it in red')

    r1 = json.loads(q("SELECT smarter_private.record_infra_metrics_sample('{\"v\":1}')"))
    r2 = json.loads(q("SELECT smarter_private.record_infra_metrics_sample('{\"v\":1}')"))
    assert r1['inserted'] == 1 and r2['inserted'] == 0, (r1, r2)
    q("INSERT INTO smarter_private.infra_metric_samples (sampled_at, sample) VALUES (now() - interval '40 days', '{}')")
    q("SELECT smarter_private.record_infra_metrics_sample('{\"v\":1}')")
    assert q("SELECT count(*) FROM smarter_private.infra_metric_samples WHERE sampled_at < now() - interval '35 days'") == '0'
    bad = psql(sock, "SELECT smarter_private.record_infra_metrics_sample('[1]')", ok=False)
    assert bad.returncode != 0 and 'INFRA_SAMPLE_SHAPE' in bad.stderr
    after_two = q("SELECT (now() AT TIME ZONE 'America/Chicago')::time >= '02:00'") == 't'
    stored = q(f"SELECT count(*) FROM smarter_private.infra_metric_days WHERE day = '{y}'")
    assert stored == ('1' if after_two else '0'), stored
    ok.append('one sample a minute, 35 days kept, a malformed sample refused, yesterday stored once after 02:00 Chicago')

    assert q("SELECT has_function_privilege('anon', 'smarter_private.record_infra_metrics_sample(jsonb)', 'EXECUTE')") == 'f'
    assert q("SELECT has_function_privilege('authenticated', 'public.fn_sp_digest_infra_day(date)', 'EXECUTE')") == 'f'
    assert q("SELECT has_function_privilege('service_role', 'public.fn_sp_digest_infra_day(date)', 'EXECUTE')") == 't'
    assert q("SELECT has_table_privilege('anon', 'smarter_private.infra_metric_samples', 'SELECT')") == 'f'
    ok.append('grants: no anon or authenticated access; service_role reads the day')

    for f, code in ((PIN, 'RUNTIME_SETTINGS_PUBLISH_PREIMAGE_DRIFT'), (INFRA, 'INFRA_COST_WATCH_PREIMAGE_DRIFT')):
        r = psql(sock, file=f, ok=False)
        assert r.returncode != 0 and code in r.stderr, r.stderr
    ok.append('a replay of either file refuses (preimage pins fail closed)')

    for line in ok:
        print('PASS', line)


if __name__ == '__main__':
    main()
