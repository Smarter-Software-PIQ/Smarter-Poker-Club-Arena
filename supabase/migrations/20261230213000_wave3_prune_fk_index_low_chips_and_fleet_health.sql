-- Wave 3 non-engine operational hardening:
--   1. Index operational_source_intake.deliveries(inbox_event_id) to eliminate
--      the 35 MB sequential scan on every row deleted by
--      public.fn_ca_prune_archived_alert_mirrors (which stalled
--      sp_ca_minute_watch_dispatcher for 28.5s).
--   2. Index public.ca_promo_play_through_grants(user_id, club_id) for open
--      grants so public.fn_low_chips_candidates(uuid) uses an index-only lookup
--      for human members instead of scanning all 18k+ horse and human rows.
--   3. Expand public.fn_ca_minute_watch_health_summary() with `slow_watches`
--      (last_duration_ms > 5000) and `failing_cron_jobs` (>= 3 consecutive
--      failed runs in cron.job_run_details across all active pg_cron jobs).
--
-- @live-proof: SELECT public.fn_ca_minute_watch_health_summary() returns ok=true with slow_watches=[] and failing_cron_jobs=[] and both new indexes indisvalid=true.

-- @nullable: operational_source_intake.deliveries.inbox_event_id
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_source_intake_deliveries_inbox_event_id
  ON operational_source_intake.deliveries (inbox_event_id)
  WHERE inbox_event_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_play_through_grants_open_user
  ON public.ca_promo_play_through_grants (user_id, club_id)
  INCLUDE (cycle_started_at, granted_at)
  WHERE closed_at IS NULL;

BEGIN;

DO $$
DECLARE
  v_idx_name text;
  v_valid boolean;
BEGIN
  FOREACH v_idx_name IN ARRAY ARRAY[
    'idx_operational_source_intake_deliveries_inbox_event_id',
    'idx_ca_promo_play_through_grants_open_user'
  ]
  LOOP
    SELECT i.indisvalid
      INTO v_valid
      FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = v_idx_name
     LIMIT 1;
    IF v_valid IS NOT TRUE THEN
      RAISE EXCEPTION 'Required concurrent index % is missing or invalid (indisvalid=%)', v_idx_name, v_valid;
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.fn_ca_minute_watch_health_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, smarter_private
SET statement_timeout = '5s'
AS $$
DECLARE
  v_dry jsonb;
  v_broken jsonb;
  v_failing jsonb;
  v_slow jsonb;
  v_failing_crons jsonb := '[]'::jsonb;
  v_hb_age numeric;
  v_ok boolean;
BEGIN
  v_dry := public.sp_ca_minute_watch_dispatcher(true);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('fn', fn, 'arg', arg)), '[]'::jsonb)
    INTO v_broken
    FROM (
      SELECT n.nspname || '.' || p.proname AS fn, m[1] AS arg
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        CROSS JOIN LATERAL regexp_matches(p.prosrc, 'to_regprocedure\s*\(\s*''([^'']+)''\s*\)', 'g') AS m
       WHERE n.nspname IN ('public', 'smarter_private')
         AND to_regprocedure(m[1]) IS NULL
       ORDER BY 1, 2
    ) b;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'watch_name', h.watch_name,
           'consecutive_errors', h.consecutive_errors,
           'last_error', h.last_error,
           'last_ok_at', h.last_ok_at
         ) ORDER BY h.watch_name), '[]'::jsonb)
    INTO v_failing
    FROM smarter_private.dispatcher_step_telemetry h
   WHERE h.consecutive_errors >= 3;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'watch_name', h.watch_name,
           'last_duration_ms', h.last_duration_ms,
           'last_status', h.last_status,
           'last_run_at', h.last_run_at
         ) ORDER BY h.last_duration_ms DESC, h.watch_name), '[]'::jsonb)
    INTO v_slow
    FROM smarter_private.dispatcher_step_telemetry h
   WHERE h.last_duration_ms > 5000;

  IF to_regclass('cron.job') IS NOT NULL
     AND to_regclass('cron.job_run_details') IS NOT NULL THEN
    WITH ranked AS (
      SELECT j.jobid,
             j.jobname,
             d.status,
             d.return_message,
             d.start_time,
             row_number() OVER (PARTITION BY j.jobid ORDER BY d.runid DESC) AS rn
        FROM cron.job j
        JOIN cron.job_run_details d ON d.jobid = j.jobid
       WHERE j.active = true
         AND d.start_time > now() - interval '24 hours'
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'jobid', f.jobid,
             'jobname', f.jobname,
             'consecutive_failed', f.failed_cnt,
             'latest_error', f.latest_err,
             'latest_start_time', f.latest_start
           ) ORDER BY f.jobid), '[]'::jsonb)
      INTO v_failing_crons
      FROM (
        SELECT jobid,
               jobname,
               count(*) FILTER (WHERE status = 'failed') AS failed_cnt,
               (array_agg(left(return_message, 200) ORDER BY rn))[1] AS latest_err,
               max(start_time) AS latest_start
          FROM ranked
         WHERE rn <= 3
         GROUP BY jobid, jobname
        HAVING count(*) = 3
           AND count(*) FILTER (WHERE status = 'failed') = 3
      ) f;
  END IF;

  IF to_regclass('smarter_private.reliability_heartbeat') IS NOT NULL THEN
    SELECT round(extract(epoch FROM (clock_timestamp() - tick_at))::numeric, 1)
      INTO v_hb_age
      FROM smarter_private.reliability_heartbeat
     LIMIT 1;
  END IF;

  v_ok := COALESCE((v_dry ->> 'missing_count')::integer, -1) = 0
      AND jsonb_array_length(v_broken) = 0
      AND jsonb_array_length(v_failing) = 0
      AND jsonb_array_length(v_slow) = 0
      AND jsonb_array_length(v_failing_crons) = 0
      AND (v_hb_age IS NULL OR v_hb_age < 180);

  RETURN jsonb_build_object(
    'ok', v_ok,
    'dispatcher_dry_run', v_dry,
    'broken_regprocedures', v_broken,
    'failing_watches', v_failing,
    'slow_watches', v_slow,
    'failing_cron_jobs', v_failing_crons,
    'heartbeat_age_s', v_hb_age
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_ca_minute_watch_health_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_minute_watch_health_summary() TO service_role;

-- @probe-exempt: public.fn_ca_minute_watch_health_summary read-only STABLE summary querying pg_proc, dispatcher_step_telemetry, and cron.job_run_details; verified via @live-proof after install and covered by wave3-prune-fk-index-and-fleet-health.law.test.ts

COMMIT;
