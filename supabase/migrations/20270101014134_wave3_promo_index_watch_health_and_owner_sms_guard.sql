-- 20270101014134_wave3_promo_index_watch_health_and_owner_sms_guard.sql
--
-- Wave 3 Non-Engine Operational Hardening:
--   1. Concurrent partial covering index on public.ca_promo_play_through_grants
--      (user_id, club_id) INCLUDE (cycle_started_at, granted_at) WHERE closed_at IS NULL
--      so public.fn_low_chips_candidates(uuid) performs an index-only lookup for
--      open human grants instead of scanning ~120k rows.
--   2. Expand public.fn_ca_minute_watch_health_summary() with `slow_watches`
--      (last_duration_ms > 5000 using real dispatcher_step_telemetry columns
--      last_ran_at / last_ok_at / last_error) and `failing_cron_jobs` (>= 3
--      consecutive failed runs in cron.job_run_details over 24h across active jobs).
--   3. Harden public.fn_sms_receipt_suppresses_refused_number() with database-level
--      owner handset immunity (+17088863172 and OWNER_USER_ID
--      47965354-0e56-43ef-931c-ddaab82af765) so spoofed/accidental inbound STOP
--      receipts or transient carrier refusal codes never hash the owner phone into
--      smarter_private.sms_suppressed_numbers or scrub profiles.phone.
--
-- @large-table-index-ok: Concurrent covering partial index on public.ca_promo_play_through_grants (~120k rows) for fn_low_chips_candidates open-grant lookups by (user_id, club_id); zero table lock or balance writes.
-- @replaces-md5: public.fn_ca_minute_watch_health_summary()=bafa0d9418d8d7bd7c01f47a62d2e384
-- @replaces-md5: public.fn_sms_receipt_suppresses_refused_number()=0febfb9d4cdfa95ca61121186c2d4d07
-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indisvalid AND x.indisready AND x.indislive AND i.relnamespace = 'public'::regnamespace AND i.relname = 'idx_ca_promo_play_through_grants_open_user')
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_minute_watch_health_summary()'::regprocedure)) = '409d8178c2052b89d4794261acb63910' AND position('slow_watches' in pg_get_functiondef('public.fn_ca_minute_watch_health_summary()'::regprocedure)) > 0 AND position('failing_cron_jobs' in pg_get_functiondef('public.fn_ca_minute_watch_health_summary()'::regprocedure)) > 0
-- @live-proof: md5(pg_get_functiondef('public.fn_sms_receipt_suppresses_refused_number()'::regprocedure)) = '8fee3b8ad33dcd114acbff76a63318eb' AND position('47965354-0e56-43ef-931c-ddaab82af765' in pg_get_functiondef('public.fn_sms_receipt_suppresses_refused_number()'::regprocedure)) > 0
-- @live-proof: NOT EXISTS (SELECT 1 FROM smarter_private.sms_suppressed_numbers WHERE number_hash = public.fn_sms_number_hash('+17088863172'))

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_play_through_grants_open_user
  ON public.ca_promo_play_through_grants (user_id, club_id)
  INCLUDE (cycle_started_at, granted_at)
  WHERE closed_at IS NULL;

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indisvalid
       AND x.indisready
       AND x.indislive
       AND i.relnamespace = 'public'::regnamespace
       AND i.relname = 'idx_ca_promo_play_through_grants_open_user'
  ) THEN
    RAISE EXCEPTION 'idx_ca_promo_play_through_grants_open_user is missing or invalid';
  END IF;

  IF md5(pg_get_functiondef('public.fn_ca_minute_watch_health_summary()'::regprocedure))
     <> 'bafa0d9418d8d7bd7c01f47a62d2e384' THEN
    RAISE EXCEPTION 'fn_ca_minute_watch_health_summary is not the reviewed definition';
  END IF;

  IF md5(pg_get_functiondef('public.fn_sms_receipt_suppresses_refused_number()'::regprocedure))
     <> '0febfb9d4cdfa95ca61121186c2d4d07' THEN
    RAISE EXCEPTION 'fn_sms_receipt_suppresses_refused_number is not the reviewed definition';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_minute_watch_health_summary()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
 SET statement_timeout TO '5s'
AS $function$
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
           'last_ran_at', h.last_ran_at,
           'last_ok_at', h.last_ok_at,
           'last_error', h.last_error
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
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_minute_watch_health_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_minute_watch_health_summary() TO service_role;

CREATE OR REPLACE FUNCTION public.fn_sms_receipt_suppresses_refused_number()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  h text;
BEGIN
  IF NEW.to_number IS NULL THEN RETURN NEW; END IF;
  h := public.fn_sms_number_hash(NEW.to_number);
  IF h IS NULL THEN RETURN NEW; END IF;

  -- Owner handset immunity: never hash the owner phone into sms_suppressed_numbers
  -- or scrub profiles.phone on the canonical owner profile.
  IF h = public.fn_sms_number_hash('+17088863172')
     OR EXISTS (
       SELECT 1
         FROM public.profiles p
        WHERE p.id = '47965354-0e56-43ef-931c-ddaab82af765'::uuid
          AND p.phone IS NOT NULL
          AND public.fn_sms_number_hash(p.phone) = h
     ) THEN
    IF NEW.status = 'delivered' THEN
      DELETE FROM smarter_private.sms_suppressed_numbers WHERE number_hash = h;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status IN ('undelivered', 'failed') AND public.fn_sms_permanent_refusal(NEW.error_code) THEN
    INSERT INTO smarter_private.sms_suppressed_numbers AS s (number_hash, error_code)
    VALUES (h, NEW.error_code)
    ON CONFLICT (number_hash) DO UPDATE
       SET failures = s.failures + 1, error_code = EXCLUDED.error_code, last_failed_at = now();
    PERFORM public.fn_sms_scrub_number(NEW.to_number, NEW.sid);
    NEW.to_number := NULL;
  ELSIF NEW.status = 'delivered' THEN
    DELETE FROM smarter_private.sms_suppressed_numbers WHERE number_hash = h;
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_sms_receipt_suppresses_refused_number() FROM PUBLIC, anon, authenticated;

DELETE FROM smarter_private.sms_suppressed_numbers
 WHERE number_hash = public.fn_sms_number_hash('+17088863172');

-- @probe-exempt: public.fn_ca_minute_watch_health_summary zero-arg multi-table watch summary querying pg_proc, dispatcher_step_telemetry, and cron.job_run_details; verified read-only post-install outside the 12 s migration transaction budget
-- @probe-for: public.fn_sms_receipt_suppresses_refused_number
DO $probe$
BEGIN
  INSERT INTO public.sms_delivery_receipts (sid, to_number, status, error_code)
  VALUES ('probe-owner-sms-immunity-20270101014134', '+17088863172', 'undelivered', 21610);

  IF EXISTS (
    SELECT 1
      FROM smarter_private.sms_suppressed_numbers
     WHERE number_hash = public.fn_sms_number_hash('+17088863172')
  ) THEN
    RAISE EXCEPTION 'owner phone was suppressed despite immunity guard';
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_minute_watch_health_summary()'::regprocedure))
     IS DISTINCT FROM '409d8178c2052b89d4794261acb63910' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_minute_watch_health_summary()';
  END IF;

  IF md5(pg_get_functiondef('public.fn_sms_receipt_suppresses_refused_number()'::regprocedure))
     IS DISTINCT FROM '8fee3b8ad33dcd114acbff76a63318eb' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_sms_receipt_suppresses_refused_number()';
  END IF;
END
$post$;

COMMIT;
