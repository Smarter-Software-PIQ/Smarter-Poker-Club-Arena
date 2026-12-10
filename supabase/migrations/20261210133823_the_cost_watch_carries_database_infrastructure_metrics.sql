-- 20261210133823_the_cost_watch_carries_database_infrastructure_metrics.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: (to_regclass('smarter_private.infra_metric_samples') IS NOT NULL AND to_regclass('smarter_private.infra_metric_days') IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_sp_digest_cost_watch((now() AT TIME ZONE 'America/Chicago')::date - 1) -> 'rows') r WHERE r ->> 'label' = 'Database CPU Busy') AND EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_sp_digest_cost_watch((now() AT TIME ZONE 'America/Chicago')::date - 1) -> 'rows') r WHERE r ->> 'label' = 'Horse Journal Retirement Gap' AND r ->> 'worse' = 'false') AND NOT has_function_privilege('anon', 'smarter_private.record_infra_metrics_sample(jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_sp_digest_infra_day(date)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_sp_digest_infra_day(date)', 'EXECUTE'))
-- periodic-work: none in the database (no cron job, trigger or loop). Samples arrive from the Ops Mac heartbeat that already runs every 5 minutes (launchd com.smarter-poker.ops-heartbeat); each call inserts one row, deletes rows older than 35 days by primary key, and once a day stores one summary row.
--
-- ============================================================================
-- THE COST WATCH CARRIES DATABASE INFRASTRUCTURE METRICS (cost review 2026-12-08)
-- ============================================================================
--
-- WHY. The Dec 8 cost and capacity review had to list as "Unavailable": CPU
-- utilisation, RAM and swap, disk read and write operations, compute tier,
-- provisioned and free disk, realtime use. The Dec 11 and Dec 15 assessments
-- (and any later decision about the compute tier) need real numbers.
--
-- WHERE THE NUMBERS COME FROM (read-only, nothing here can change them):
-- operations/ops-mac/infra_metrics.py, called by the existing 5 minute Ops Mac
-- heartbeat, reads the project's Prometheus-compatible endpoint
-- (https://<ref>.supabase.co/customer/v1/privileged/metrics) and, at most once
-- an hour, the Supabase Management API (compute add-on, provisioned disk,
-- hourly API request counts). It sends one JSON sample here.
--
-- WHAT THIS CHANGES:
-- 1. smarter_private.infra_metric_samples: one row per 5 minute sample, raw
--    counters (kept 35 days, about 10,000 rows).
-- 2. smarter_private.infra_metric_days: one summary row per Chicago day,
--    stored after 02:00 Chicago the next day (kept for good, one row a day).
-- 3. smarter_private.record_infra_metrics_sample(jsonb): the only writer.
-- 4. smarter_private.infra_metrics_compute_day(date): day average and busiest
--    5 minutes of CPU busy (waiting on disk shown apart), memory used, swap
--    used, disk reads and writes per second; lowest free disk; peak
--    connections; peak realtime database change subscriptions; realtime
--    requests for the day; the compute tier and provisioned disk.
-- 5. public.fn_sp_digest_infra_day(date): the stored day, else computed live.
-- 6. public.fn_sp_digest_cost_watch: seven new rows (Database CPU Busy,
--    Database Memory Used, Disk Reads Per Second, Disk Writes Per Second,
--    Database Disk Free, Database Connections Peak, Realtime Requests) and a
--    live row "Horse Journal Retirement Gap" (red when the 30 minute pace is
--    not published). Same signature and keys; the email renders every row the
--    database sends, so no app change is needed. Body = 20261207170249's
--    plus the tournament rows 20261210073731 added (production md5 pinned
--    below), plus anchored additions. REPAIRED IN PLACE 2026-12-10, before
--    this file ever installed: it was written over the body from before
--    073731 (pin 81009bb2), and the two merged three seconds apart, so the
--    applier refused it with INFRA_COST_WATCH_PREIMAGE_DRIFT and every later
--    ordinary file queued behind it. Keeping the tournament rows is the fix.
--
-- NOT AVAILABLE, AND WHY: billed realtime messages and peak realtime
-- connections. The Management API's organisation usage endpoints answer
-- "Unsupported access token" to a personal access token, and the metrics
-- endpoint carries no realtime connection or message series. The row says so.
--
-- HORSES ARE PLAYERS (CLAUDE.md 10.5): nothing here reads or touches a hand,
-- seat, wallet or player. No new alert channel: the figures go only into the
-- existing daily digest's Cost Watch card.
--
-- UNDO: re-run 20261207170249's CREATE OR REPLACE of fn_sp_digest_cost_watch;
-- then the new functions and tables are unused and may be dropped.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_sp_digest_cost_watch(date)'::regprocedure))
     IS DISTINCT FROM '1fc608742dec51f8d5b86c8f087949c2' THEN
    RAISE EXCEPTION 'INFRA_COST_WATCH_PREIMAGE_DRIFT: fn_sp_digest_cost_watch is not the pinned preimage';
  END IF;
END
$pre$;

CREATE TABLE IF NOT EXISTS smarter_private.infra_metric_samples (
  sampled_at timestamptz PRIMARY KEY,
  sample jsonb NOT NULL CHECK (jsonb_typeof(sample) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS smarter_private.infra_metric_days (
  day date PRIMARY KEY,
  metrics jsonb NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.infra_metric_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.infra_metric_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.infra_metric_samples FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON smarter_private.infra_metric_days FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON smarter_private.infra_metric_samples TO service_role;
GRANT SELECT ON smarter_private.infra_metric_days TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.infra_fmt(p text, p_digits integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $function$
  SELECT CASE WHEN p IS NULL OR NOT pg_input_is_valid(p, 'numeric') THEN '?'
              ELSE to_char(round(p::numeric, p_digits),
                           CASE WHEN p_digits <= 0 THEN 'FM999,999,999,990'
                                ELSE 'FM999,999,999,990.' || repeat('0', p_digits) END) END
$function$;
REVOKE ALL ON FUNCTION smarter_private.infra_fmt(text, integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.infra_metrics_compute_day(p_day date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH d AS (
    SELECT (p_day::timestamp AT TIME ZONE 'America/Chicago') AS t0,
           ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago') AS t1
  ),
  s AS (
    SELECT x.sampled_at, x.sample,
           extract(epoch FROM x.sampled_at - lag(x.sampled_at) OVER w) AS dt,
           (x.sample ->> 'cpu_total_s')::numeric - lag((x.sample ->> 'cpu_total_s')::numeric) OVER w AS d_total,
           (x.sample ->> 'cpu_idle_s')::numeric - lag((x.sample ->> 'cpu_idle_s')::numeric) OVER w AS d_idle,
           (x.sample ->> 'cpu_iowait_s')::numeric - lag((x.sample ->> 'cpu_iowait_s')::numeric) OVER w AS d_iowait,
           (x.sample ->> 'disk_reads')::numeric - lag((x.sample ->> 'disk_reads')::numeric) OVER w AS d_reads,
           (x.sample ->> 'disk_writes')::numeric - lag((x.sample ->> 'disk_writes')::numeric) OVER w AS d_writes
      FROM d JOIN smarter_private.infra_metric_samples x
        ON x.sampled_at >= d.t0 - interval '20 minutes' AND x.sampled_at < d.t1
    WINDOW w AS (ORDER BY x.sampled_at)
  ),
  day AS (SELECT s.* FROM s, d WHERE s.sampled_at >= d.t0),
  iv AS (
    SELECT * FROM day
     WHERE dt BETWEEN 60 AND 1200 AND d_total > 0 AND d_idle >= 0 AND d_iowait >= 0
       AND d_reads >= 0 AND d_writes >= 0
  ),
  agg AS (
    SELECT count(*) AS intervals,
           round(100 * (1 - sum(d_idle + d_iowait) / NULLIF(sum(d_total), 0)), 1) AS cpu_busy_avg_pct,
           round(max(100 * (1 - (d_idle + d_iowait) / d_total)), 1) AS cpu_busy_peak_pct,
           round(100 * sum(d_iowait) / NULLIF(sum(d_total), 0), 1) AS cpu_iowait_avg_pct,
           round(sum(d_reads) / NULLIF(sum(dt), 0)) AS read_iops_avg,
           round(max(d_reads / dt)) AS read_iops_peak,
           round(sum(d_writes) / NULLIF(sum(dt), 0)) AS write_iops_avg,
           round(max(d_writes / dt)) AS write_iops_peak,
           round(max((d_reads + d_writes) / dt)) AS rw_iops_peak
      FROM iv
  ),
  pt AS (
    SELECT count(*) AS samples,
           count(*) FILTER (WHERE sample ? 'prom_error') AS prom_errors,
           round(avg(100 * (1 - (sample ->> 'mem_available_b')::numeric
                            / NULLIF((sample ->> 'mem_total_b')::numeric, 0))), 1) AS mem_used_avg_pct,
           round(max(100 * (1 - (sample ->> 'mem_available_b')::numeric
                            / NULLIF((sample ->> 'mem_total_b')::numeric, 0))), 1) AS mem_used_peak_pct,
           round(max((sample ->> 'mem_total_b')::numeric) / 1073741824.0) AS mem_total_gb,
           round(max((sample ->> 'swap_total_b')::numeric - (sample ->> 'swap_free_b')::numeric) / 1048576) AS swap_used_peak_mb,
           round(max((sample ->> 'swap_total_b')::numeric) / 1048576) AS swap_total_mb,
           round(min((sample ->> 'fs_data_avail_b')::numeric) / 1073741824.0, 1) AS fs_avail_gb_min,
           round(max((sample ->> 'fs_data_size_b')::numeric) / 1073741824.0) AS fs_size_gb,
           max((sample ->> 'db_connections')::numeric) AS connections_peak,
           max((sample ->> 'max_connections')::numeric) AS max_connections,
           max((sample ->> 'realtime_pg_changes_subscriptions')::numeric) AS realtime_subscriptions_peak,
           max((sample ->> 'cpu_cores')::numeric) AS cpu_cores,
           max((sample ->> 'oom_kills')::numeric) - min((sample ->> 'oom_kills')::numeric) AS oom_kills
      FROM day
  ),
  mg AS (
    SELECT x.sample -> 'compute' AS compute
      FROM d JOIN smarter_private.infra_metric_samples x
        ON x.sampled_at >= d.t0 - interval '1 day' AND x.sampled_at < d.t1 + interval '3 hours'
     WHERE jsonb_typeof(x.sample -> 'compute') = 'object'
     ORDER BY x.sampled_at DESC LIMIT 1
  ),
  dk AS (
    SELECT x.sample -> 'disk_provisioned' AS disk
      FROM d JOIN smarter_private.infra_metric_samples x
        ON x.sampled_at >= d.t0 - interval '1 day' AND x.sampled_at < d.t1 + interval '3 hours'
     WHERE jsonb_typeof(x.sample -> 'disk_provisioned') = 'object'
     ORDER BY x.sampled_at DESC LIMIT 1
  ),
  hr AS (
    SELECT DISTINCT ON (h.ts) h.ts, h.rt
      FROM (
        SELECT ((e ->> 't')::timestamp AT TIME ZONE 'UTC') AS ts, (e ->> 'realtime')::numeric AS rt, x.sampled_at
          FROM d JOIN smarter_private.infra_metric_samples x
            ON x.sampled_at >= d.t0 AND x.sampled_at < d.t1 + interval '1 day'
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(x.sample -> 'api_counts_hourly') = 'array'
                 THEN x.sample -> 'api_counts_hourly' ELSE '[]'::jsonb END) e
         WHERE pg_input_is_valid(e ->> 't', 'timestamp') AND jsonb_typeof(e -> 'realtime') = 'number'
      ) h, d
     WHERE h.ts >= d.t0 AND h.ts < d.t1
     ORDER BY h.ts, h.sampled_at DESC
  ),
  rt AS (SELECT count(*) AS hours, sum(rt) AS requests FROM hr)
  SELECT jsonb_build_object(
    'day', p_day,
    'samples', pt.samples,
    'intervals', agg.intervals,
    'prom_errors', pt.prom_errors,
    'cpu_cores', pt.cpu_cores,
    'cpu_busy_avg_pct', agg.cpu_busy_avg_pct,
    'cpu_busy_peak_pct', agg.cpu_busy_peak_pct,
    'cpu_iowait_avg_pct', agg.cpu_iowait_avg_pct,
    'mem_total_gb', pt.mem_total_gb,
    'mem_used_avg_pct', pt.mem_used_avg_pct,
    'mem_used_peak_pct', pt.mem_used_peak_pct,
    'swap_used_peak_mb', pt.swap_used_peak_mb,
    'swap_total_mb', pt.swap_total_mb,
    'oom_kills', pt.oom_kills,
    'read_iops_avg', agg.read_iops_avg,
    'read_iops_peak', agg.read_iops_peak,
    'write_iops_avg', agg.write_iops_avg,
    'write_iops_peak', agg.write_iops_peak,
    'rw_iops_peak', agg.rw_iops_peak,
    'fs_avail_gb_min', pt.fs_avail_gb_min,
    'fs_size_gb', pt.fs_size_gb,
    'connections_peak', pt.connections_peak,
    'max_connections', pt.max_connections,
    'realtime_subscriptions_peak', pt.realtime_subscriptions_peak,
    'realtime_requests', CASE WHEN rt.hours > 0 THEN rt.requests END,
    'realtime_hours', rt.hours,
    'compute_name', mg.compute ->> 'name',
    'compute_id', mg.compute ->> 'id',
    'compute_memory_gb', mg.compute -> 'memory_gb',
    'compute_price_hourly', mg.compute -> 'price_hourly',
    'iops_provisioned', dk.disk -> 'iops',
    'disk_provisioned_gb', dk.disk -> 'size_gb',
    'disk_type', dk.disk ->> 'type',
    'disk_throughput_mibps', dk.disk -> 'throughput_mibps')
    FROM agg, pt, rt LEFT JOIN mg ON true LEFT JOIN dk ON true;
$function$;
REVOKE ALL ON FUNCTION smarter_private.infra_metrics_compute_day(date) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION smarter_private.record_infra_metrics_sample(p_sample jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_at timestamptz := date_trunc('minute', clock_timestamp());
  v_local timestamp := clock_timestamp() AT TIME ZONE 'America/Chicago';
  v_day date := (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1;
  v_inserted integer;
  v_stored date;
BEGIN
  IF p_sample IS NULL OR jsonb_typeof(p_sample) <> 'object' OR pg_column_size(p_sample) > 32768 THEN
    RAISE EXCEPTION 'INFRA_SAMPLE_SHAPE: a sample is one JSON object of at most 32 KB';
  END IF;
  INSERT INTO smarter_private.infra_metric_samples (sampled_at, sample)
  VALUES (v_at, p_sample)
  ON CONFLICT (sampled_at) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  DELETE FROM smarter_private.infra_metric_samples WHERE sampled_at < clock_timestamp() - interval '35 days';
  -- Yesterday's summary, once, after the Management API has counted its last hour.
  IF v_local::time >= time '02:00'
     AND NOT EXISTS (SELECT 1 FROM smarter_private.infra_metric_days WHERE day = v_day)
     AND EXISTS (SELECT 1 FROM smarter_private.infra_metric_samples
                  WHERE sampled_at >= (v_day::timestamp AT TIME ZONE 'America/Chicago')
                    AND sampled_at < ((v_day + 1)::timestamp AT TIME ZONE 'America/Chicago')) THEN
    INSERT INTO smarter_private.infra_metric_days (day, metrics)
    VALUES (v_day, smarter_private.infra_metrics_compute_day(v_day))
    ON CONFLICT (day) DO NOTHING;
    v_stored := v_day;
  END IF;
  RETURN jsonb_build_object('sampled_at', v_at, 'inserted', v_inserted, 'stored_day', v_stored);
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.record_infra_metrics_sample(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_sp_digest_infra_day(p_day date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT COALESCE((SELECT m.metrics FROM smarter_private.infra_metric_days m WHERE m.day = p_day),
                  smarter_private.infra_metrics_compute_day(p_day));
$function$;
REVOKE ALL ON FUNCTION public.fn_sp_digest_infra_day(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_infra_day(date) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_sp_digest_cost_watch(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  m jsonb; p jsonb; w jsonb;          -- the day, the day before, the same weekday last week
  i jsonb; ip jsonb; iw jsonb;        -- database infrastructure for the same three days
  v_gap numeric; v_gap_version bigint;
  v_rows jsonb := '[]'::jsonb;
  v_worst_pct numeric := 15;          -- only a change for the worse above 15% is named
  v_worst text;
  r record;
  v_note text; v_value text; v_worse boolean;
  v_pct numeric; v_base numeric; v_against text;
BEGIN
  SELECT metrics INTO m FROM public.sp_daily_metrics WHERE day = p_day;
  IF m IS NULL THEN
    RETURN jsonb_build_object('day', p_day, 'recorded', false, 'rows', '[]'::jsonb, 'regression', NULL,
      'note', 'The nightly figures for this day have not been stored');
  END IF;
  SELECT metrics INTO p FROM public.sp_daily_metrics WHERE day = p_day - 1;
  SELECT metrics INTO w FROM public.sp_daily_metrics WHERE day = p_day - 7;
  i := public.fn_sp_digest_infra_day(p_day);
  ip := public.fn_sp_digest_infra_day(p_day - 1);
  iw := public.fn_sp_digest_infra_day(p_day - 7);

  FOR r IN
    WITH lsn AS (
      SELECT x.day, x.metrics #>> '{cost,wal_lsn}' AS lsn
        FROM public.sp_daily_metrics x
       WHERE x.day IN (p_day, p_day - 1, p_day - 2, p_day - 7, p_day - 8)
    ),
    wal AS (
      SELECT a.day,
             CASE WHEN pg_input_is_valid(a.lsn, 'pg_lsn') AND pg_input_is_valid(b.lsn, 'pg_lsn')
                  THEN round(pg_wal_lsn_diff(a.lsn::pg_lsn, b.lsn::pg_lsn) / 1024.0 ^ 3, 1) END AS gb
        FROM lsn a JOIN lsn b ON b.day = a.day - 1
    ),
    src(ord, label, cur, prev, week, direction, digits, unit, extra) AS (
      VALUES
        (1, 'Total Hands', (m #>> '{play,hands}')::numeric, (p #>> '{play,hands}')::numeric,
            (w #>> '{play,hands}')::numeric, 'up', 0, '', NULL::text),
        (2, 'Hands With A Person', (m #>> '{play,hands_with_human}')::numeric, (p #>> '{play,hands_with_human}')::numeric,
            (w #>> '{play,hands_with_human}')::numeric, 'down', 0, '', NULL),
        (3, 'Hands With No Person',
            (m #>> '{play,hands}')::numeric - (m #>> '{play,hands_with_human}')::numeric,
            (p #>> '{play,hands}')::numeric - (p #>> '{play,hands_with_human}')::numeric,
            (w #>> '{play,hands}')::numeric - (w #>> '{play,hands_with_human}')::numeric, 'up', 0, '',
            CASE WHEN (m #>> '{play,hands}')::numeric > 0
                 THEN to_char(100.0 * ((m #>> '{play,hands}')::numeric - (m #>> '{play,hands_with_human}')::numeric)
                              / (m #>> '{play,hands}')::numeric, 'FM990.0') || '% of all hands' END),
        (4, 'Cash Hands', (m #>> '{play,hands_cash}')::numeric, (p #>> '{play,hands_cash}')::numeric,
            (w #>> '{play,hands_cash}')::numeric, 'none', 0, '', NULL),
        (5, 'Tournament Hands', (m #>> '{play,hands_tournament}')::numeric, (p #>> '{play,hands_tournament}')::numeric,
            (w #>> '{play,hands_tournament}')::numeric, 'none', 0, '', NULL),
        (6, 'Satellites Dealt With No Person', (m #>> '{cost,satellites_dealt_no_person}')::numeric,
            (p #>> '{cost,satellites_dealt_no_person}')::numeric, (w #>> '{cost,satellites_dealt_no_person}')::numeric,
            'up', 0, '',
            CASE WHEN m #>> '{cost,satellite_hands_no_person}' IS NOT NULL
                 THEN 'should be 0; they dealt ' || to_char((m #>> '{cost,satellite_hands_no_person}')::numeric, 'FM999,999,999,990') || ' hands' END),
        (7, 'Cash Table Hours Run', (m #>> '{cost,cash_table_hours}')::numeric, (p #>> '{cost,cash_table_hours}')::numeric,
            (w #>> '{cost,cash_table_hours}')::numeric, 'none', 1, '', NULL),
        (8, 'Cash Table Hours With No Person', (m #>> '{cost,cash_table_hours_no_person}')::numeric,
            (p #>> '{cost,cash_table_hours_no_person}')::numeric, (w #>> '{cost,cash_table_hours_no_person}')::numeric,
            'up', 1, '',
            CASE WHEN m #>> '{cost,cash_table_hours_limit_no_person}' IS NOT NULL
                 THEN 'designed limit ' || to_char((m #>> '{cost,cash_table_hours_limit_no_person}')::numeric, 'FM999,990') || ' table hours' END),
        (9, 'Database Size', (m #>> '{capacity,db_size_gb}')::numeric, (p #>> '{capacity,db_size_gb}')::numeric,
            (w #>> '{capacity,db_size_gb}')::numeric, 'size', 1, ' GB', NULL),
        (10, 'Database Change Log Written', (SELECT gb FROM wal WHERE day = p_day), (SELECT gb FROM wal WHERE day = p_day - 1),
            (SELECT gb FROM wal WHERE day = p_day - 7), 'up', 1, ' GB', NULL),
        (11, 'Database CPU Busy', (i ->> 'cpu_busy_avg_pct')::numeric, (ip ->> 'cpu_busy_avg_pct')::numeric,
            (iw ->> 'cpu_busy_avg_pct')::numeric, 'none', 1, '%',
            CASE WHEN i ->> 'cpu_busy_avg_pct' IS NOT NULL
                 THEN 'day average; busiest 5 minutes ' || smarter_private.infra_fmt(i ->> 'cpu_busy_peak_pct', 1) || '%; waiting on disk '
                      || smarter_private.infra_fmt(i ->> 'cpu_iowait_avg_pct', 1) || '%; ' || COALESCE(i ->> 'compute_name', 'tier not read')
                      || ', ' || smarter_private.infra_fmt(i ->> 'cpu_cores', 0) || ' cores' END),
        (12, 'Database Memory Used', (i ->> 'mem_used_avg_pct')::numeric, (ip ->> 'mem_used_avg_pct')::numeric,
            (iw ->> 'mem_used_avg_pct')::numeric, 'none', 1, '%',
            CASE WHEN i ->> 'mem_used_avg_pct' IS NOT NULL
                 THEN 'day average of ' || smarter_private.infra_fmt(i ->> 'mem_total_gb', 0) || ' GB; peak ' || smarter_private.infra_fmt(i ->> 'mem_used_peak_pct', 1)
                      || '%; swap used peak ' || smarter_private.infra_fmt(i ->> 'swap_used_peak_mb', 0) || ' of ' || smarter_private.infra_fmt(i ->> 'swap_total_mb', 0) || ' MB' END),
        (13, 'Disk Reads Per Second', (i ->> 'read_iops_avg')::numeric, (ip ->> 'read_iops_avg')::numeric,
            (iw ->> 'read_iops_avg')::numeric, 'none', 0, '',
            CASE WHEN i ->> 'read_iops_avg' IS NOT NULL
                 THEN 'day average; busiest 5 minutes ' || smarter_private.infra_fmt(i ->> 'read_iops_peak', 0) || '; reads plus writes peak '
                      || smarter_private.infra_fmt(i ->> 'rw_iops_peak', 0) || ' of ' || smarter_private.infra_fmt(i ->> 'iops_provisioned', 0) || ' provisioned' END),
        (14, 'Disk Writes Per Second', (i ->> 'write_iops_avg')::numeric, (ip ->> 'write_iops_avg')::numeric,
            (iw ->> 'write_iops_avg')::numeric, 'none', 0, '',
            CASE WHEN i ->> 'write_iops_avg' IS NOT NULL
                 THEN 'day average; busiest 5 minutes ' || smarter_private.infra_fmt(i ->> 'write_iops_peak', 0) END),
        (15, 'Database Disk Free', (i ->> 'fs_avail_gb_min')::numeric, (ip ->> 'fs_avail_gb_min')::numeric,
            (iw ->> 'fs_avail_gb_min')::numeric, 'size', 1, ' GB',
            CASE WHEN i ->> 'fs_avail_gb_min' IS NOT NULL
                 THEN 'lowest of the day, on a ' || smarter_private.infra_fmt(i ->> 'fs_size_gb', 0) || ' GB volume; provisioned '
                      || smarter_private.infra_fmt(i ->> 'disk_provisioned_gb', 0) || ' GB ' || COALESCE(i ->> 'disk_type', '?') || ' at '
                      || smarter_private.infra_fmt(i ->> 'disk_throughput_mibps', 0) || ' MiB/s' END),
        (16, 'Database Connections Peak', (i ->> 'connections_peak')::numeric, (ip ->> 'connections_peak')::numeric,
            (iw ->> 'connections_peak')::numeric, 'none', 0, '',
            CASE WHEN i ->> 'connections_peak' IS NOT NULL
                 THEN 'of ' || smarter_private.infra_fmt(i ->> 'max_connections', 0) || ' allowed' END),
        (17, 'Realtime Requests', (i ->> 'realtime_requests')::numeric, (ip ->> 'realtime_requests')::numeric,
            (iw ->> 'realtime_requests')::numeric, 'none', 0, '',
            CASE WHEN i ->> 'realtime_requests' IS NOT NULL
                 THEN 'counted over ' || smarter_private.infra_fmt(i ->> 'realtime_hours', 0) || ' of 24 hours; peak database change subscriptions '
                      || smarter_private.infra_fmt(i ->> 'realtime_subscriptions_peak', 0)
                      || '; billed realtime messages and peak realtime connections are not served to a project access token' END)
    )
    SELECT * FROM src ORDER BY ord
  LOOP
    v_worse := false;
    IF r.cur IS NULL THEN
      v_value := 'Not Recorded Yet';
      v_note := CASE WHEN r.ord = 10 THEN 'needs two nightly readings; the first figure appears on the second morning'
                     WHEN r.ord >= 11 THEN 'database infrastructure is sampled every 5 minutes from 2026-12-10; this day has no samples'
                     ELSE 'this figure is stored from the first night after it was added' END;
    ELSE
      v_value := to_char(r.cur, CASE WHEN r.digits = 1 THEN 'FM999,999,999,990.0' ELSE 'FM999,999,999,990' END) || r.unit;
      v_note := NULL;
      FOR v_against, v_base IN SELECT * FROM (VALUES ('day before', r.prev), ('same day last week', r.week)) c(a, b) LOOP
        IF v_base IS NULL THEN
          v_note := concat_ws('; ', v_note, v_against || ' not recorded');
          CONTINUE;
        END IF;
        IF r.direction = 'size' THEN
          v_note := concat_ws('; ', v_note, v_against || ' '
            || to_char(v_base, 'FM999,999,999,990.0') || r.unit || ' ('
            || CASE WHEN r.cur > v_base THEN 'up ' WHEN r.cur < v_base THEN 'down ' ELSE 'no change ' END
            || to_char(abs(r.cur - v_base), 'FM999,999,990.0') || r.unit || ')');
          CONTINUE;
        END IF;
        v_pct := CASE WHEN v_base = 0 THEN CASE WHEN r.cur = 0 THEN 0 ELSE NULL END
                      ELSE round(100.0 * (r.cur - v_base) / v_base, 0) END;
        v_note := concat_ws('; ', v_note, v_against || ' '
          || to_char(v_base, CASE WHEN r.digits = 1 THEN 'FM999,999,999,990.0' ELSE 'FM999,999,999,990' END) || r.unit || ' ('
          || CASE WHEN v_pct IS NULL THEN 'up from none'
                  WHEN v_pct > 0 THEN 'up ' || to_char(v_pct, 'FM999,990') || '%'
                  WHEN v_pct < 0 THEN 'down ' || to_char(-v_pct, 'FM999,990') || '%'
                  ELSE 'no change' END || ')');
        -- "Worse" is more work for nobody (up) or less play by people (down).
        IF (r.direction = 'up' AND (v_pct IS NULL OR v_pct > 15))
           OR (r.direction = 'down' AND v_pct < -15) THEN
          v_worse := true;
          IF COALESCE(abs(v_pct), 1000000) > v_worst_pct THEN
            v_worst_pct := COALESCE(abs(v_pct), 1000000);
            v_worst := r.label || ' '
              || CASE WHEN v_pct IS NULL THEN 'rose from none to ' || v_value
                      WHEN r.direction = 'up' THEN 'rose ' || to_char(v_pct, 'FM999,990') || '%'
                      ELSE 'fell ' || to_char(-v_pct, 'FM999,990') || '%' END
              || ' against the ' || v_against || ' ('
              || v_value || ' against '
              || to_char(v_base, CASE WHEN r.digits = 1 THEN 'FM999,999,999,990.0' ELSE 'FM999,999,999,990' END) || r.unit || ')';
          END IF;
        END IF;
      END LOOP;
      v_note := concat_ws('; ', r.extra, v_note);
    END IF;
    v_rows := v_rows || jsonb_build_object('label', r.label, 'value', v_value, 'note', v_note, 'worse', v_worse);
  END LOOP;

  -- The horse journal retirement pace as it is live now (cost review 2026-12-08).
  SELECT (c #>> '{settings,horseAdaptiveJournal.minRetirementPassGapMs}')::numeric, (c ->> 'version')::bigint
    INTO v_gap, v_gap_version
    FROM public.fn_ca_engine_runtime_settings_current() c;
  v_rows := v_rows || jsonb_build_object(
    'label', 'Horse Journal Retirement Gap',
    'value', CASE WHEN v_gap IS NULL THEN 'Not Published'
                  ELSE smarter_private.infra_fmt((v_gap / 60000.0)::text, 0) || ' Minutes' END,
    'note', CASE WHEN v_gap IS NULL
                 THEN 'live settings version ' || COALESCE(v_gap_version::text, 'unknown')
                      || ' leaves horseAdaptiveJournal.minRetirementPassGapMs out, so complete retirement passes run every second'
                 WHEN v_gap < 1800000
                 THEN 'below the 30 minute pace set by the cost review (live settings version ' || v_gap_version || ')'
                 ELSE 'live now, settings version ' || v_gap_version
                      || '; complete horse journal retirement passes wait at least this long' END,
    'worse', v_gap IS NULL OR v_gap < 1800000);

  v_rows := v_rows || jsonb_build_object(
    'label', 'Largest Change For The Worse',
    'value', CASE WHEN v_worst IS NULL THEN 'None Over 15%' ELSE 'See Note' END,
    'note', COALESCE(v_worst, 'no figure got worse by more than 15% against the day before or the same day last week'),
    'worse', v_worst IS NOT NULL);

  RETURN jsonb_build_object(
    'day', p_day,
    'recorded', true,
    'cost_recorded', (m -> 'cost') IS NOT NULL AND NOT ((m -> 'cost') ? 'unavailable'),
    'unavailable', m #>> '{cost,unavailable}',
    'rows', v_rows || public.fn_sp_digest_tournament_watch(p_day),
    'regression', v_worst);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_cost_watch(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_cost_watch(date) TO service_role;

-- @probe-for: smarter_private.infra_fmt
-- @probe-for: smarter_private.infra_metrics_compute_day
-- @probe-for: smarter_private.record_infra_metrics_sample
-- @probe-for: public.fn_sp_digest_infra_day
-- @probe-for: public.fn_sp_digest_cost_watch
-- Rolled back: two hand-made samples five minutes apart on 2001-01-02 give
-- the hand-computed figures; the digest block carries the new rows; the
-- recorder takes a sample.
DO $probe$
DECLARE
  v jsonb;
  v_watch jsonb;
  v_rec jsonb;
  v_labels text[];
BEGIN
  INSERT INTO smarter_private.infra_metric_samples (sampled_at, sample) VALUES
    ('2001-01-02 12:00:00 America/Chicago', '{"cpu_cores":16,"cpu_total_s":1000,"cpu_idle_s":600,"cpu_iowait_s":100,"disk_reads":1000,"disk_writes":500,"mem_total_b":1073741824,"mem_available_b":536870912,"swap_total_b":1048576,"swap_free_b":0,"fs_data_size_b":10737418240,"fs_data_avail_b":5368709120,"db_connections":40,"max_connections":480,"realtime_pg_changes_subscriptions":7,"compute":{"name":"4XL","id":"ci_4xlarge"},"disk_provisioned":{"size_gb":10,"iops":3000,"type":"gp3","throughput_mibps":125},"api_counts_hourly":[{"t":"2001-01-02T18:00:00","realtime":5},{"t":"2001-01-02T19:00:00","realtime":3}]}'),
    ('2001-01-02 12:05:00 America/Chicago', '{"cpu_cores":16,"cpu_total_s":4000,"cpu_idle_s":2400,"cpu_iowait_s":400,"disk_reads":31000,"disk_writes":15500,"mem_total_b":1073741824,"mem_available_b":268435456,"swap_total_b":1048576,"swap_free_b":524288,"fs_data_size_b":10737418240,"fs_data_avail_b":4294967296,"db_connections":60,"max_connections":480,"realtime_pg_changes_subscriptions":9,"api_counts_hourly":[{"t":"2001-01-02T19:00:00","realtime":4}]}');
  v := smarter_private.infra_metrics_compute_day('2001-01-02');
  -- busy = 1 - (1800 + 300) / 3000 = 30%; iowait 10%; reads 30000 / 300 s = 100; writes 50
  IF (v ->> 'cpu_busy_avg_pct')::numeric <> 30 OR (v ->> 'cpu_iowait_avg_pct')::numeric <> 10
     OR (v ->> 'read_iops_avg')::numeric <> 100 OR (v ->> 'write_iops_peak')::numeric <> 50
     OR (v ->> 'rw_iops_peak')::numeric <> 150 OR (v ->> 'mem_used_avg_pct')::numeric <> 62.5
     OR (v ->> 'mem_used_peak_pct')::numeric <> 75 OR (v ->> 'swap_used_peak_mb')::numeric <> 1
     OR (v ->> 'fs_avail_gb_min')::numeric <> 4 OR (v ->> 'connections_peak')::numeric <> 60
     OR (v ->> 'realtime_requests')::numeric <> 9 OR (v ->> 'realtime_hours')::numeric <> 2
     OR v ->> 'compute_name' <> '4XL' OR (v ->> 'iops_provisioned')::numeric <> 3000
     OR (v ->> 'samples')::numeric <> 2 OR (v ->> 'intervals')::numeric <> 1 THEN
    RAISE EXCEPTION 'INFRA_PROBE: the day figures are wrong (%)', v;
  END IF;
  IF public.fn_sp_digest_infra_day('2001-01-02') IS DISTINCT FROM v THEN
    RAISE EXCEPTION 'INFRA_PROBE: the digest day differs from the computed day';
  END IF;
  IF smarter_private.infra_fmt('1234.56', 1) <> '1,234.6' OR smarter_private.infra_fmt(NULL, 0) <> '?' THEN
    RAISE EXCEPTION 'INFRA_PROBE: formatting is wrong';
  END IF;
  -- A fixture day (2001-01-02, rolled back), never the live window.
  INSERT INTO public.sp_daily_metrics (day, metrics, attention, computed_at)
  VALUES ('2001-01-02', '{"play":{"hands":1,"hands_with_human":1}}', '{}', clock_timestamp())
  ON CONFLICT (day) DO NOTHING;
  v_watch := public.fn_sp_digest_cost_watch('2001-01-02');
  SELECT array_agg(r ->> 'label') INTO v_labels FROM jsonb_array_elements(v_watch -> 'rows') r;
  IF NOT (v_watch ->> 'recorded')::boolean OR array_length(v_labels, 1) <> 19 + jsonb_array_length(public.fn_sp_digest_tournament_watch('2001-01-02'))
     OR (SELECT COALESCE(jsonb_agg(r.value ORDER BY r.ordinality), '[]'::jsonb)
           FROM jsonb_array_elements(v_watch -> 'rows') WITH ORDINALITY AS r(value, ordinality)
          WHERE r.ordinality > 19) IS DISTINCT FROM public.fn_sp_digest_tournament_watch('2001-01-02')
     OR v_labels[11] <> 'Database CPU Busy' OR v_labels[17] <> 'Realtime Requests'
     OR v_labels[18] <> 'Horse Journal Retirement Gap' OR v_labels[19] <> 'Largest Change For The Worse'
     OR (v_watch #>> '{rows,10,value}') <> '30.0%' THEN
    RAISE EXCEPTION 'INFRA_PROBE: the cost watch rows are wrong (%)', v_watch;
  END IF;
  -- Last: the recorder also deletes samples older than 35 days (the fixture above).
  v_rec := smarter_private.record_infra_metrics_sample('{"v":1,"probe":true}');
  IF NOT v_rec ? 'sampled_at' THEN
    RAISE EXCEPTION 'INFRA_PROBE: the recorder did not answer (%)', v_rec;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- Declare the post-image, so a later migration that pins this body knows it.
DO $post_images$
BEGIN
 IF md5(pg_get_functiondef('public.fn_sp_digest_cost_watch(date)'::regprocedure)) IS DISTINCT FROM '233a81f248aa04e068a42b3fecb15cbf' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_sp_digest_cost_watch(date)'; END IF;
END $post_images$;

COMMIT;
