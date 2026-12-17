-- 20261217184427_the_database_disk_wait_names_its_cause
-- @live-proof: (to_regclass('smarter_private.db_disk_wait_ticks') IS NOT NULL AND to_regclass('smarter_private.db_io_statement_snapshot') IS NOT NULL AND position('fn_db_disk_wait_watch(v_at)' IN pg_get_functiondef('smarter_private.record_infra_metrics_sample(jsonb)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'smarter_private.fn_db_disk_wait_watch(timestamptz)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.fn_db_disk_wait_watch(timestamptz)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'smarter_private.record_infra_metrics_sample(jsonb)', 'EXECUTE'))
-- periodic-work: none new in the database (no cron job, trigger or loop). The watch runs inside smarter_private.record_infra_metrics_sample, which the Ops Mac heartbeat already calls every 5 minutes (launchd com.smarter-poker.ops-heartbeat). Each call reads pg_stat_statements counters once (no query text), replaces one snapshot table of about 4,700 rows, writes one history row, and prunes history older than 35 days.
--
-- THE DATABASE DISK WAIT NAMES ITS CAUSE
--
-- What players saw: "Unintended Delay Between Hands" from 2026-12-13, the day
-- PokerIQ-Production moved 4XL -> 2XL (64 -> 32 GB RAM) and the disk was cut
-- to 4,000 IOPS / 150 MiB/s. Reads that came out of page cache on 4XL came
-- off the disk on 2XL, and the disk was full.
--
-- What we had: smarter_private.infra_metric_samples already held the 5 minute
-- counters (cpu_iowait_s, cpu_total_s, disk_read_b, disk_reads, disk_writes)
-- and the hourly provisioned disk. Nobody read them live. Re-reading them now,
-- per Chicago day, 5 minute intervals with CPU waiting on disk over 20%:
--   Dec 10-12 (4XL): 3, 0, 5.   Dec 13-16 (2XL): 27, 60, 94, 51.
-- Disk reads sat at 98% of the 150 MiB/s cap for hours on Dec 14-16. The
-- delay was visible in the database 20 minutes after each evening began and
-- was found by hand days later.
--
-- What this adds:
-- 1. smarter_private.fn_db_disk_wait_watch(timestamptz): for the latest
--    sample and the one before it: CPU waiting on disk (% of all CPU time),
--    disk read MiB/s, read+write IOPS, against the provisioned disk from the
--    hourly Management API reading. A 5 minute interval breaches on iowait
--    > 20%, reads > 85% of provisioned throughput, or IOPS > 85% of
--    provisioned IOPS. Two consecutive breaching intervals (10 minutes) raise
--    ONE financial_alerts row, severity 'warning', source
--    fn_ca_db_disk_wait_watch, naming the cause and the top statements by
--    shared_blks_read since the last tick (pg_stat_statements counters are
--    snapshotted each tick and diffed; the statement text is read only when
--    raising). Ten quiet minutes resolve it.
-- 2. smarter_private.db_disk_wait_ticks (one row per tick, 35 days)
--    and smarter_private.db_io_statement_snapshot (the previous counters).
-- 3. smarter_private.record_infra_metrics_sample runs the watch once per new
--    sample. A watch failure is returned in 'disk_wait_watch' and never loses
--    the sample. Every other line is the production definition.
--
-- WHERE IT GOES (Dan's alert rules, Dec 10 2026: only real money-integrity
-- problems may reach him): severity 'warning', and fn_ca_owner_page_kind has no
-- route for this source, so it never pages the owner. It reaches the operations
-- path the way fn_ca_hand_gap_watch does (financial_alerts -> operational alert
-- intake -> Reliability Controller), and nothing else.
--
-- COST: no compute, disk or plan change. Two CREATE OR REPLACE FUNCTION and
-- two new tables in one transaction (one PostgREST schema reload). No lock on
-- a live table. Applied outside :50-:03 UTC.
--
-- PROOF: scripts/ci/test-disk-wait-watch-postgres.py (native PostgreSQL 17 with
-- pg_stat_statements): this file applied verbatim, both probes run, quiet ->
-- nothing; one breaching interval -> history only; two -> one warning alert
-- naming iowait / read_throughput / iops and the top reader by delta; a third
-- -> no duplicate; ten quiet minutes -> resolved; a counter reset -> no
-- reading; the sample writer keeps its exact return shape and never loses a
-- sample to the watch; anon, authenticated and service_role cannot run it.
-- Law: tests/the-database-disk-wait-names-its-cause.law.test.ts.
--
-- UNDO: re-run 20261210133823's CREATE OR REPLACE of
-- smarter_private.record_infra_metrics_sample; the new function and tables are
-- then unused and may be dropped.
--
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. One tick per infra sample: what the disk did, whether it breached, who read.
CREATE TABLE IF NOT EXISTS smarter_private.db_disk_wait_ticks (
  sampled_at          timestamptz PRIMARY KEY,
  previous_sampled_at timestamptz NOT NULL,
  interval_s          numeric     NOT NULL,
  iowait_pct          numeric,
  read_mibps          numeric,
  iops                numeric,
  provisioned_mibps   numeric,
  provisioned_iops    numeric,
  causes              text[]      NOT NULL DEFAULT '{}',
  breaching           boolean     NOT NULL,
  sustained           boolean     NOT NULL,
  top_readers         jsonb,
  recorded_at         timestamptz NOT NULL DEFAULT now()
);

-- 2. The previous pg_stat_statements read counters, so each tick reads a delta.
--    Statements with no shared block reads are not kept (a missing row is a 0).
CREATE TABLE IF NOT EXISTS smarter_private.db_io_statement_snapshot (
  queryid          bigint           NOT NULL,
  userid           oid              NOT NULL,
  dbid             oid              NOT NULL,
  shared_blks_read bigint           NOT NULL,
  calls            bigint           NOT NULL,
  total_exec_ms    double precision NOT NULL,
  snapshot_at      timestamptz      NOT NULL,
  PRIMARY KEY (queryid, userid, dbid)
);

ALTER TABLE smarter_private.db_disk_wait_ticks ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.db_io_statement_snapshot ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.db_disk_wait_ticks FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON smarter_private.db_io_statement_snapshot FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON smarter_private.db_disk_wait_ticks TO service_role;

-- 3. The watch.
CREATE OR REPLACE FUNCTION smarter_private.fn_db_disk_wait_watch(p_sampled_at timestamptz DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  c_source      constant text     := 'fn_ca_db_disk_wait_watch';
  c_iowait_pct  constant numeric  := 20;    -- share of all CPU time waiting on disk
  c_share       constant numeric  := 0.85;  -- of the provisioned disk
  c_max_gap     constant interval := interval '11 minutes';
  c_prov_age    constant interval := interval '2 days';
  c_keep        constant interval := interval '35 days';
  c_top         constant int      := 8;
  c_block_b     constant numeric  := 8192;
  cur record; prev record;
  v_secs numeric; v_iowait numeric; v_read_mibps numeric; v_iops numeric;
  v_prov jsonb; v_prov_mibps numeric; v_prov_iops numeric;
  v_causes text[] := '{}';
  v_breach boolean; v_prev_breach boolean; v_sustained boolean;
  v_baseline timestamptz;
  v_top jsonb;
  v_now timestamptz := clock_timestamp();
  v_open uuid;
  v_opened int := 0; v_resolved int := 0;
  v_waiters int;
  v_cause_text text;
BEGIN
  SELECT s.sampled_at, s.sample INTO cur
    FROM smarter_private.infra_metric_samples s
   WHERE s.sampled_at <= COALESCE(p_sampled_at, 'infinity'::timestamptz)
   ORDER BY s.sampled_at DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('skipped', 'no_sample');
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.db_disk_wait_ticks h WHERE h.sampled_at = cur.sampled_at) THEN
    RETURN jsonb_build_object('skipped', 'already_evaluated', 'sampled_at', cur.sampled_at);
  END IF;

  -- The statement read deltas since the last tick, then the new baseline.
  -- pg_stat_statements(false): counters only, never the query text file.
  SELECT max(o.snapshot_at) INTO v_baseline FROM smarter_private.db_io_statement_snapshot o;
  IF v_baseline IS NOT NULL AND v_baseline >= v_now - c_max_gap THEN
    WITH n AS (
      SELECT s.queryid, s.userid, s.dbid,
             sum(s.shared_blks_read)::bigint AS blks, sum(s.calls)::bigint AS calls,
             sum(s.total_exec_time) AS ms
        FROM extensions.pg_stat_statements(false) s
       WHERE s.queryid IS NOT NULL
       GROUP BY s.queryid, s.userid, s.dbid
    ), d AS (
      -- A counter lower than the baseline was reset or re-entered: its whole
      -- value is the delta. A statement absent from the baseline had read 0.
      SELECT n.queryid, n.userid,
             CASE WHEN o.queryid IS NULL OR n.blks < o.shared_blks_read THEN n.blks ELSE n.blks - o.shared_blks_read END AS blks_d,
             CASE WHEN o.queryid IS NULL OR n.calls < o.calls THEN n.calls ELSE n.calls - o.calls END AS calls_d,
             CASE WHEN o.queryid IS NULL OR n.ms < o.total_exec_ms THEN n.ms ELSE n.ms - o.total_exec_ms END AS ms_d
        FROM n
        LEFT JOIN smarter_private.db_io_statement_snapshot o
          ON o.queryid = n.queryid AND o.userid = n.userid AND o.dbid = n.dbid
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'queryid', t.queryid::text,
             'role', COALESCE((SELECT r.rolname FROM pg_catalog.pg_roles r WHERE r.oid = t.userid), t.userid::text),
             'shared_blks_read', t.blks_d,
             'read_mib', round(t.blks_d * c_block_b / 1048576.0, 1),
             'calls', t.calls_d,
             'mean_ms', CASE WHEN t.calls_d > 0 THEN round((t.ms_d / t.calls_d)::numeric, 1) END)
             ORDER BY t.blks_d DESC), '[]'::jsonb)
      INTO v_top
      FROM (SELECT * FROM d WHERE d.blks_d > 0 ORDER BY d.blks_d DESC LIMIT c_top) t;
  END IF;
  DELETE FROM smarter_private.db_io_statement_snapshot WHERE true;  -- every row: the whole previous baseline is replaced
  INSERT INTO smarter_private.db_io_statement_snapshot
         (queryid, userid, dbid, shared_blks_read, calls, total_exec_ms, snapshot_at)
  SELECT s.queryid, s.userid, s.dbid, sum(s.shared_blks_read), sum(s.calls), sum(s.total_exec_time), v_now
    FROM extensions.pg_stat_statements(false) s
   WHERE s.queryid IS NOT NULL
   GROUP BY s.queryid, s.userid, s.dbid
  HAVING sum(s.shared_blks_read) > 0;

  SELECT s.sampled_at, s.sample INTO prev
    FROM smarter_private.infra_metric_samples s
   WHERE s.sampled_at < cur.sampled_at AND s.sampled_at >= cur.sampled_at - c_max_gap
   ORDER BY s.sampled_at DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('skipped', 'no_previous_sample', 'sampled_at', cur.sampled_at);
  END IF;

  -- Seconds between the two scrapes (their own `at`), else between the rows.
  v_secs := COALESCE(
    extract(epoch FROM (cur.sample->>'at')::timestamptz - (prev.sample->>'at')::timestamptz),
    extract(epoch FROM cur.sampled_at - prev.sampled_at));
  IF v_secs IS NULL OR v_secs <= 0 THEN
    RETURN jsonb_build_object('skipped', 'no_interval', 'sampled_at', cur.sampled_at);
  END IF;

  -- Counters that went backwards (a database restart) give no reading.
  v_iowait := CASE WHEN (cur.sample->>'cpu_total_s')::numeric > (prev.sample->>'cpu_total_s')::numeric
                    AND (cur.sample->>'cpu_iowait_s')::numeric >= (prev.sample->>'cpu_iowait_s')::numeric
                   THEN round(100 * ((cur.sample->>'cpu_iowait_s')::numeric - (prev.sample->>'cpu_iowait_s')::numeric)
                              / ((cur.sample->>'cpu_total_s')::numeric - (prev.sample->>'cpu_total_s')::numeric), 1) END;
  v_read_mibps := CASE WHEN (cur.sample->>'disk_read_b')::numeric >= (prev.sample->>'disk_read_b')::numeric
                       THEN round(((cur.sample->>'disk_read_b')::numeric - (prev.sample->>'disk_read_b')::numeric)
                                  / v_secs / 1048576, 1) END;
  v_iops := CASE WHEN (cur.sample->>'disk_reads')::numeric >= (prev.sample->>'disk_reads')::numeric
                  AND (cur.sample->>'disk_writes')::numeric >= (prev.sample->>'disk_writes')::numeric
                 THEN round(((cur.sample->>'disk_reads')::numeric - (prev.sample->>'disk_reads')::numeric
                           + (cur.sample->>'disk_writes')::numeric - (prev.sample->>'disk_writes')::numeric) / v_secs) END;

  -- The provisioned disk, from the hourly Management API reading in the samples.
  SELECT s.sample->'disk_provisioned' INTO v_prov
    FROM smarter_private.infra_metric_samples s
   WHERE s.sampled_at <= cur.sampled_at AND s.sampled_at > cur.sampled_at - c_prov_age
     AND jsonb_typeof(s.sample->'disk_provisioned') = 'object'
   ORDER BY s.sampled_at DESC LIMIT 1;
  v_prov_mibps := CASE WHEN jsonb_typeof(v_prov->'throughput_mibps') = 'number' THEN (v_prov->>'throughput_mibps')::numeric END;
  v_prov_iops  := CASE WHEN jsonb_typeof(v_prov->'iops') = 'number' THEN (v_prov->>'iops')::numeric END;

  IF v_iowait > c_iowait_pct THEN v_causes := v_causes || 'iowait'::text; END IF;
  IF v_prov_mibps > 0 AND v_read_mibps > c_share * v_prov_mibps THEN v_causes := v_causes || 'read_throughput'::text; END IF;
  IF v_prov_iops > 0 AND v_iops > c_share * v_prov_iops THEN v_causes := v_causes || 'iops'::text; END IF;
  v_breach := cardinality(v_causes) > 0;

  -- Ten minutes: this five minute interval and the one before it both breached.
  SELECT h.breaching INTO v_prev_breach
    FROM smarter_private.db_disk_wait_ticks h
   WHERE h.sampled_at = prev.sampled_at;
  v_sustained := v_breach AND COALESCE(v_prev_breach, false);

  INSERT INTO smarter_private.db_disk_wait_ticks
         (sampled_at, previous_sampled_at, interval_s, iowait_pct, read_mibps, iops,
          provisioned_mibps, provisioned_iops, causes, breaching, sustained, top_readers)
  VALUES (cur.sampled_at, prev.sampled_at, round(v_secs, 1), v_iowait, v_read_mibps, v_iops,
          v_prov_mibps, v_prov_iops, v_causes, v_breach, v_sustained, v_top);

  SELECT fa.id INTO v_open
    FROM public.financial_alerts fa
   WHERE fa.source = c_source AND NOT fa.resolved
   ORDER BY fa.created_at DESC LIMIT 1;

  IF v_sustained AND v_open IS NULL THEN
    -- The statement text, only for the readers named, only when raising.
    IF jsonb_array_length(COALESCE(v_top, '[]'::jsonb)) > 0 THEN
      SELECT jsonb_agg(e || jsonb_build_object('query', (
               SELECT left(regexp_replace(s.query, '\s+', ' ', 'g'), 240)
                 FROM extensions.pg_stat_statements(true) s
                WHERE s.queryid = (e->>'queryid')::bigint LIMIT 1)) ORDER BY ord)
        INTO v_top
        FROM jsonb_array_elements(v_top) WITH ORDINALITY AS x(e, ord);
    END IF;
    SELECT count(*) INTO v_waiters
      FROM pg_catalog.pg_stat_activity a
     WHERE a.wait_event_type = 'IO' AND a.wait_event = 'DataFileRead';
    v_cause_text := concat_ws('; ',
      CASE WHEN 'iowait' = ANY (v_causes) THEN format('CPU waiting on disk %s%% (limit %s%%)', v_iowait, c_iowait_pct) END,
      CASE WHEN 'read_throughput' = ANY (v_causes) THEN format('disk reads %s MiB/s of %s MiB/s provisioned', v_read_mibps, v_prov_mibps) END,
      CASE WHEN 'iops' = ANY (v_causes) THEN format('%s IOPS of %s provisioned', v_iops, v_prov_iops) END);
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning', c_source,
            format('Database disk wait for 10 minutes: %s. Biggest reader in the last 5 minutes: %s.',
                   v_cause_text,
                   COALESCE(format('%s MiB by queryid %s (%s)', v_top->0->>'read_mib', v_top->0->>'queryid',
                                   left(v_top->0->>'query', 120)), 'not known yet (no statement baseline)')),
            jsonb_strip_nulls(jsonb_build_object(
              'kind', 'database_disk_wait',
              'audience', 'operations',
              'causes', to_jsonb(v_causes),
              'sampled_at', cur.sampled_at,
              'sustained_minutes', 10,
              'iowait_pct', v_iowait, 'iowait_limit_pct', c_iowait_pct,
              'read_mibps', v_read_mibps, 'provisioned_mibps', v_prov_mibps,
              'iops', v_iops, 'provisioned_iops', v_prov_iops,
              'limit_share_of_provisioned', c_share,
              'datafile_read_waiters_now', v_waiters,
              'top_readers', v_top,
              'history', 'smarter_private.db_disk_wait_ticks')))
    RETURNING id INTO v_open;
    v_opened := 1;
  ELSIF v_open IS NOT NULL AND NOT v_breach AND NOT COALESCE(v_prev_breach, false) THEN
    UPDATE public.financial_alerts fa
       SET resolved = true, resolved_at = now(),
           resolution = format('Disk back under the limits for 10 minutes (CPU waiting on disk %s%%, reads %s MiB/s, %s IOPS).',
                               COALESCE(v_iowait::text, '?'), COALESCE(v_read_mibps::text, '?'), COALESCE(v_iops::text, '?'))
     WHERE fa.id = v_open AND NOT fa.resolved;
    GET DIAGNOSTICS v_resolved = ROW_COUNT;
  END IF;

  DELETE FROM smarter_private.db_disk_wait_ticks WHERE sampled_at < v_now - c_keep;

  RETURN jsonb_build_object(
    'sampled_at', cur.sampled_at, 'iowait_pct', v_iowait, 'read_mibps', v_read_mibps, 'iops', v_iops,
    'causes', to_jsonb(v_causes), 'breaching', v_breach, 'sustained', v_sustained,
    'opened', v_opened, 'resolved', v_resolved, 'top_readers', jsonb_array_length(COALESCE(v_top, '[]'::jsonb)));
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_db_disk_wait_watch(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- 4. The sample writer runs the watch once per new sample. A watch failure is
--    recorded in the return value and never loses the sample. Every other line
--    is the production definition (pg_get_functiondef, 2026-12-17 18:40 UTC).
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
  v_watch jsonb;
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
  -- The disk-wait watch (2026-12-17): one evaluation per new sample.
  IF v_inserted = 1 THEN
    BEGIN
      v_watch := smarter_private.fn_db_disk_wait_watch(v_at);
    EXCEPTION WHEN OTHERS THEN
      v_watch := jsonb_build_object('error', SQLSTATE, 'message', left(SQLERRM, 200));
    END;
  END IF;
  RETURN jsonb_build_object('sampled_at', v_at, 'inserted', v_inserted, 'stored_day', v_stored)
         || CASE WHEN v_watch IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('disk_wait_watch', v_watch) END;
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.record_infra_metrics_sample(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.fn_db_disk_wait_watch
DO $probe$
DECLARE
  v jsonb;
  -- Tomorrow: no real sample can sit between the probe's own, and history
  -- retention (35 days) cannot prune them. All undone.
  t0 timestamptz := date_trunc('minute', now()) + interval '1 day';
BEGIN
  INSERT INTO smarter_private.infra_metric_samples (sampled_at, sample) VALUES
    (t0, jsonb_build_object('at', t0, 'cpu_total_s', 1000, 'cpu_iowait_s', 0, 'disk_read_b', 0, 'disk_reads', 0, 'disk_writes', 0,
                            'disk_provisioned', jsonb_build_object('iops', 6000, 'throughput_mibps', 300))),
    (t0 + interval '5 minutes', jsonb_build_object('at', t0 + interval '5 minutes', 'cpu_total_s', 3400, 'cpu_iowait_s', 1200,
                            'disk_read_b', 94371840000, 'disk_reads', 1500000, 'disk_writes', 300000)),
    (t0 + interval '10 minutes', jsonb_build_object('at', t0 + interval '10 minutes', 'cpu_total_s', 5800, 'cpu_iowait_s', 2400,
                            'disk_read_b', 188743680000, 'disk_reads', 3000000, 'disk_writes', 600000));
  v := smarter_private.fn_db_disk_wait_watch(t0 + interval '5 minutes');
  v := smarter_private.fn_db_disk_wait_watch(t0 + interval '10 minutes');
  IF NOT COALESCE((v->>'sustained')::boolean, false) OR (v->>'opened')::int IS DISTINCT FROM 1
     OR NOT (v->'causes') ? 'iowait' OR NOT (v->'causes') ? 'read_throughput' THEN
    RAISE EXCEPTION 'disk wait watch probe: expected a sustained iowait + read_throughput alert, got %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.record_infra_metrics_sample
DO $probe$
DECLARE v jsonb;
BEGIN
  v := smarter_private.record_infra_metrics_sample('{"v":1,"probe":true}'::jsonb);
  IF v ? 'disk_wait_watch' AND v->'disk_wait_watch' ? 'error' THEN
    RAISE EXCEPTION 'record_infra_metrics_sample probe: the watch failed: %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
