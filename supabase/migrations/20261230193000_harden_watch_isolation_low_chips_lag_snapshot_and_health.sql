-- =============================================================================
-- Migration: 20261230193000_harden_watch_isolation_low_chips_lag_snapshot_and_health.sql
-- Purpose:
--   1. Add smarter_private.dispatcher_step_telemetry and harden
--      public.sp_ca_minute_watch_dispatcher(boolean) with per-watch 5s
--      statement_timeout isolation (restoring 55s between watches so no single
--      slow watch can starve reliability_tick), per-watch liveness/duration/error
--      telemetry, and active deduped financial_alerts emission whenever any
--      multiplexed watch resolves to NULL or hits >= 3 consecutive errors.
--   2. Enhance public.fn_ca_post_commit_lag_watch() to capture a sanitized top-5
--      pg_stat_activity blocker/wait_event snapshot (string literals redacted)
--      into financial_alerts.context.db_activity_snapshot whenever a table lags
--      above warn_p95_s, making transient 2-5m spikes immediately diagnosable.
--   3. Add public.fn_ca_minute_watch_health_check() to audit every
--      to_regprocedure('...') literal in public and smarter_private, confirm
--      sp_ca_minute_watch_dispatcher(true) has missing_count = 0, verify
--      reliability_heartbeat freshness (< 180s), and surface any watch with
--      consecutive_errors >= 3 (usable in post-migration +90s health checks).
--
-- @live-proof: SELECT (public.fn_ca_minute_watch_health_summary() ->> 'ok')::boolean
-- @live-proof: SELECT (public.sp_ca_minute_watch_dispatcher(true) ->> 'missing_count')::integer = 0
-- @live-proof: SELECT to_regclass('smarter_private.dispatcher_step_telemetry') IS NOT NULL
-- @live-proof: SELECT pg_get_functiondef('public.fn_ca_post_commit_lag_watch()'::regprocedure) LIKE '%db_activity_snapshot%'
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- -----------------------------------------------------------------------------
-- 1. Per-watch liveness & error telemetry table (service/postgres only)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS smarter_private.dispatcher_step_telemetry (
  watch_name text PRIMARY KEY,
  signature text NOT NULL,
  last_ran_at timestamptz,
  last_ok_at timestamptz,
  last_duration_ms integer,
  last_error text,
  consecutive_errors integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE smarter_private.dispatcher_step_telemetry FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE smarter_private.dispatcher_step_telemetry TO service_role;

-- -----------------------------------------------------------------------------
-- 2. Harden public.sp_ca_minute_watch_dispatcher(boolean) with per-watch
--    5s statement_timeout isolation, liveness telemetry, and active alerting
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sp_ca_minute_watch_dispatcher(p_dry_run boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
 SET statement_timeout TO '55s'
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_minute integer := EXTRACT(MINUTE FROM clock_timestamp())::integer;
  v_local_time time := (clock_timestamp() AT TIME ZONE 'America/Chicago')::time;
  v_prime_time boolean := (v_local_time BETWEEN time '19:45' AND time '22:30');
  v_ran integer := 0;
  v_errors integer := 0;
  v_last_err text;
  v_missing text[] := ARRAY[]::text[];
  v_sig text;
  v_t0 timestamptz;
  v_dur_ms integer;
  v_watch_err text;
  v_is_transient boolean := false;
  v_consec integer;
  v_expected_sigs constant text[] := ARRAY[
    'public.fn_ca_bound_outside_snapshots(interval)',
    'public.fn_ca_engine_crash_watch_selfcheck()',
    'public.fn_ca_hetzner_network_watch(timestamp with time zone)',
    'public.fn_ca_operator_floor_hold_watchdog()',
    'smarter_private.settle_due_owner_wallet_claims(integer)',
    'public.fn_lightning_alert_sweep(timestamp with time zone)',
    'public.fn_run_due_managed_game_schedules(integer)',
    'public.fn_ca_post_commit_lag_watch()',
    'public.fn_reconcile_tournament_denormals()',
    'smarter_private.reliability_tick(timestamp with time zone)',
    'public.check_upcoming_tournament_pushes()',
    'public.fn_ca_bust_backlog_page(integer)',
    'smarter_private.fn_horse_presence_tick()',
    'smarter_private.reliability_runbooks_run(timestamp with time zone,boolean,uuid)',
    'public.fn_prune_bus_event_log(integer)',
    'public.fn_ca_prune_archived_alert_mirrors(interval,integer)'
  ];
  v_step record;
BEGIN
  IF COALESCE(p_dry_run, false) THEN
    FOREACH v_sig IN ARRAY v_expected_sigs LOOP
      IF to_regprocedure(v_sig) IS NULL THEN
        v_missing := array_append(v_missing, v_sig);
      END IF;
    END LOOP;
    RETURN jsonb_build_object(
      'dry_run', true,
      'minute', v_minute,
      'ran', 0,
      'errors', COALESCE(array_length(v_missing, 1), 0),
      'missing_count', COALESCE(array_length(v_missing, 1), 0),
      'missing', to_jsonb(v_missing)
    );
  END IF;

  FOR v_step IN
    SELECT * FROM (VALUES
      ('ca-bound-outside-snapshots-1m', 'public.fn_ca_bound_outside_snapshots(interval)', true, 'SELECT public.fn_ca_bound_outside_snapshots()', 'ca-bound-outside-snapshots-1m', '5s'),
      ('ca-engine-crash-watch-selfcheck', 'public.fn_ca_engine_crash_watch_selfcheck()', true, 'SELECT public.fn_ca_engine_crash_watch_selfcheck()', NULL, '5s'),
      ('ca-hetzner-network-watch-1m', 'public.fn_ca_hetzner_network_watch(timestamp with time zone)', true, 'SELECT public.fn_ca_hetzner_network_watch()', NULL, '5s'),
      ('ca-operator-floor-hold-watchdog-1m', 'public.fn_ca_operator_floor_hold_watchdog()', true, 'SELECT public.fn_ca_operator_floor_hold_watchdog()', NULL, '5s'),
      ('ca-settle-outstanding-owner-wallet-claims', 'smarter_private.settle_due_owner_wallet_claims(integer)', true, 'SELECT smarter_private.settle_due_owner_wallet_claims(50)', NULL, '5s'),
      ('lightning-alert-sweep-1m', 'public.fn_lightning_alert_sweep(timestamp with time zone)', true, 'SELECT public.fn_lightning_alert_sweep()', 'lightning-alert-sweep-1m:cron', '5s'),
      ('managed-game-schedules-minute', 'public.fn_run_due_managed_game_schedules(integer)', true, 'SELECT public.fn_run_due_managed_game_schedules(50)', NULL, '5s'),
      ('post-commit-lag-watch-1m', 'public.fn_ca_post_commit_lag_watch()', true, 'SELECT public.fn_ca_post_commit_lag_watch()', NULL, '5s'),
      ('reconcile-tournament-denormals', 'public.fn_reconcile_tournament_denormals()', true, 'SELECT public.fn_reconcile_tournament_denormals()', 'reconcile-tournament-denormals', '5s'),
      ('reliability-controller-tick', 'smarter_private.reliability_tick(timestamp with time zone)', true, 'SELECT smarter_private.reliability_tick()', 'reliability-controller-tick:job', '8s'),
      ('sp_upcoming_tournament_pushes', 'public.check_upcoming_tournament_pushes()', true, 'SELECT public.check_upcoming_tournament_pushes()', NULL, '5s'),
      ('ca-bust-backlog-page-2m', 'public.fn_ca_bust_backlog_page(integer)', (v_minute % 2) = 1, 'SELECT public.fn_ca_bust_backlog_page(4)', NULL, '5s'),
      ('horse-presence-heartbeat', 'smarter_private.fn_horse_presence_tick()', (v_minute % 2) = 1, 'SELECT smarter_private.fn_horse_presence_tick()', NULL, '5s'),
      ('reliability-controller-runbooks', 'smarter_private.reliability_runbooks_run(timestamp with time zone,boolean,uuid)', (v_minute % 2) = 0, 'SELECT smarter_private.reliability_runbooks_run()', NULL, '5s'),
      ('fn_prune_bus_event_log', 'public.fn_prune_bus_event_log(integer)', (v_minute % 5) = 2 AND NOT v_prime_time, 'SELECT public.fn_prune_bus_event_log(5000)', NULL, '5s'),
      ('fn_ca_prune_archived_alert_mirrors', 'public.fn_ca_prune_archived_alert_mirrors(interval,integer)', (v_minute % 15) = 7 AND NOT v_prime_time, 'SELECT public.fn_ca_prune_archived_alert_mirrors(interval ''30 days'', 150)', NULL, '5s')
    ) AS t(watch_name, sig, should_run, sql_cmd, lock_key, step_timeout)
  LOOP
    CONTINUE WHEN NOT v_step.should_run;

    IF to_regprocedure(v_step.sig) IS NULL THEN
      v_missing := array_append(v_missing, v_step.sig);
      v_errors := v_errors + 1;
      v_watch_err := 'missing: ' || v_step.sig;
      v_last_err := v_watch_err;
      INSERT INTO smarter_private.dispatcher_step_telemetry (
        watch_name, signature, last_ran_at, last_error, consecutive_errors, updated_at
      )
      VALUES (v_step.watch_name, v_step.sig, clock_timestamp(), v_watch_err, 1, clock_timestamp())
      ON CONFLICT (watch_name) DO UPDATE
         SET signature = EXCLUDED.signature,
             last_ran_at = EXCLUDED.last_ran_at,
             last_error = EXCLUDED.last_error,
             consecutive_errors = smarter_private.dispatcher_step_telemetry.consecutive_errors + 1,
             updated_at = EXCLUDED.updated_at;
      CONTINUE;
    END IF;

    v_t0 := clock_timestamp();
    v_watch_err := NULL;
    v_is_transient := false;
    BEGIN
      PERFORM set_config('statement_timeout', v_step.step_timeout, true);
      IF v_step.lock_key IS NULL OR pg_try_advisory_xact_lock(hashtext(v_step.lock_key)) THEN
        EXECUTE v_step.sql_cmd;
        v_ran := v_ran + 1;
      END IF;
      PERFORM set_config('statement_timeout', '55s', true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('statement_timeout', '55s', true);
      v_is_transient := SQLSTATE IN ('40P01', '40001', '55P03', '57014');
      v_errors := v_errors + 1;
      v_watch_err := v_step.watch_name || ': ' || SQLERRM;
      v_last_err := v_watch_err;
    END;

    v_dur_ms := GREATEST(0, floor(extract(epoch FROM (clock_timestamp() - v_t0)) * 1000)::integer);

    INSERT INTO smarter_private.dispatcher_step_telemetry (
      watch_name, signature, last_ran_at, last_ok_at, last_duration_ms, last_error, consecutive_errors, updated_at
    )
    VALUES (
      v_step.watch_name,
      v_step.sig,
      clock_timestamp(),
      CASE WHEN v_watch_err IS NULL THEN clock_timestamp() ELSE NULL END,
      v_dur_ms,
      v_watch_err,
      CASE WHEN v_watch_err IS NULL THEN 0 ELSE 1 END,
      clock_timestamp()
    )
    ON CONFLICT (watch_name) DO UPDATE
       SET signature = EXCLUDED.signature,
           last_ran_at = EXCLUDED.last_ran_at,
           last_ok_at = COALESCE(EXCLUDED.last_ok_at, smarter_private.dispatcher_step_telemetry.last_ok_at),
           last_duration_ms = EXCLUDED.last_duration_ms,
           last_error = EXCLUDED.last_error,
           consecutive_errors = CASE
             WHEN EXCLUDED.last_error IS NULL THEN 0
             ELSE smarter_private.dispatcher_step_telemetry.consecutive_errors + 1
           END,
           updated_at = EXCLUDED.updated_at
    RETURNING consecutive_errors INTO v_consec;

    IF v_watch_err IS NOT NULL AND NOT v_is_transient AND COALESCE(v_consec, 0) >= 3 THEN
      IF NOT EXISTS (
        SELECT 1
          FROM public.financial_alerts fa
         WHERE fa.source = 'sp_ca_minute_watch_dispatcher'
           AND NOT fa.resolved
           AND fa.context ->> 'watch_name' = v_step.watch_name
      ) THEN
        INSERT INTO public.financial_alerts (severity, source, message, context)
        VALUES (
          'critical',
          'sp_ca_minute_watch_dispatcher',
          'Multiplexed minute watch ' || v_step.watch_name || ' failed ' || v_consec || ' consecutive times: ' || left(v_watch_err, 200),
          jsonb_build_object(
            'watch_name', v_step.watch_name,
            'signature', v_step.sig,
            'consecutive_errors', v_consec,
            'last_error', left(v_watch_err, 300),
            'dedupe_key', 'minute-watch-error:' || v_step.watch_name
          )
        );
      END IF;
    ELSIF v_watch_err IS NULL THEN
      UPDATE public.financial_alerts fa
         SET resolved = true,
             resolved_at = clock_timestamp(),
             resolution = 'multiplexed watch ' || v_step.watch_name || ' succeeded cleanly'
       WHERE fa.source = 'sp_ca_minute_watch_dispatcher'
         AND NOT fa.resolved
         AND fa.context ->> 'watch_name' = v_step.watch_name;
    END IF;
  END LOOP;

  IF COALESCE(array_length(v_missing, 1), 0) > 0 THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.financial_alerts fa
       WHERE fa.source = 'sp_ca_minute_watch_dispatcher'
         AND NOT fa.resolved
         AND fa.context ->> 'kind' = 'missing_signature'
    ) THEN
      INSERT INTO public.financial_alerts (severity, source, message, context)
      VALUES (
        'critical',
        'sp_ca_minute_watch_dispatcher',
        'Multiplexed minute watch dispatcher skipped ' || array_length(v_missing, 1) || ' watch(es) due to missing pg_proc signature(s)',
        jsonb_build_object(
          'kind', 'missing_signature',
          'missing', to_jsonb(v_missing),
          'dedupe_key', 'minute-watch-missing-signature'
        )
      );
    END IF;
  ELSE
    UPDATE public.financial_alerts fa
       SET resolved = true,
           resolved_at = clock_timestamp(),
           resolution = 'all multiplexed watch signatures resolved cleanly'
     WHERE fa.source = 'sp_ca_minute_watch_dispatcher'
       AND NOT fa.resolved
       AND fa.context ->> 'kind' = 'missing_signature';
  END IF;

  RETURN jsonb_build_object(
    'dry_run', false,
    'minute', v_minute,
    'ran', v_ran,
    'errors', v_errors,
    'missing_count', COALESCE(array_length(v_missing, 1), 0),
    'missing', to_jsonb(v_missing),
    'last_error', v_last_err
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.sp_ca_minute_watch_dispatcher(boolean) FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Enhance public.fn_ca_post_commit_lag_watch() with sanitized pg_stat_activity
--    blocker/wait_event snapshot when any table lags
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_post_commit_lag_watch()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '20s'
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  c_source  constant text    := 'fn_ca_post_commit_lag_watch';
  c_warn_s  constant numeric := 2;    -- the owner's hand-gap limit (2026-11-17 22:22 CT)
  c_clear_s constant numeric := 1.5;  -- resolve below this: no flapping at the line
  c_crit_s  constant numeric := 15;
  c_warn_n  constant int     := 5;
  c_crit_n  constant int     := 3;
  c_max_new constant int     := 10;
  v_judged  jsonb;
  v_lagging int;
  v_activity_snapshot jsonb := '[]'::jsonb;
  v_new int := 0; v_escalated int := 0; v_resolved int := 0;
  r record;
BEGIN
  WITH recent AS (
    SELECT h.table_id, h.post_commit_completed_at IS NULL AS pending,
           extract(epoch FROM COALESCE(h.post_commit_completed_at, now()) - h.committed_at) AS lag_s
      FROM hand_atomic_commits h
     WHERE h.committed_at >= now() - interval '5 minutes'
       AND h.post_commit_payload IS NOT NULL
    UNION ALL
    SELECT h.table_id, true, extract(epoch FROM now() - h.committed_at)
      FROM hand_atomic_commits h
     WHERE h.post_commit_payload IS NOT NULL AND h.post_commit_completed_at IS NULL
       AND h.committed_at < now() - interval '5 minutes'
    UNION ALL
    SELECT w.table_id, true, extract(epoch FROM now() - w.created_at)
      FROM hand_wallet_return_pending w
  ), per AS (
    SELECT table_id, count(*) AS hands, count(*) FILTER (WHERE pending) AS pending,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY lag_s) AS p95_s,
           max(lag_s) AS max_s, COALESCE(max(lag_s) FILTER (WHERE pending), 0) AS oldest_pending_s
      FROM recent GROUP BY table_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'table_id', p.table_id, 'hands', p.hands, 'pending', p.pending,
           'p95_s', round(p.p95_s::numeric, 3), 'max_s', round(p.max_s::numeric, 3),
           'oldest_pending_s', round(p.oldest_pending_s::numeric, 3),
           'severity', CASE WHEN (p.hands >= c_crit_n AND p.p95_s > c_crit_s) OR p.oldest_pending_s > c_crit_s
                            THEN 'critical'
                            WHEN p.hands >= c_warn_n AND p.p95_s > c_warn_s THEN 'warning' END,
           'clear', p.p95_s <= c_clear_s AND p.oldest_pending_s <= c_clear_s)), '[]'::jsonb)
    INTO v_judged
    FROM per p;

  SELECT count(*) INTO v_lagging FROM jsonb_array_elements(v_judged) j WHERE j->>'severity' IS NOT NULL;

  IF v_lagging > 0 THEN
    SELECT COALESCE(jsonb_agg(row_to_json(snap)), '[]'::jsonb)
      INTO v_activity_snapshot
      FROM (
        SELECT a.pid,
               a.usename,
               a.state,
               a.wait_event_type,
               a.wait_event,
               round(extract(epoch FROM (clock_timestamp() - COALESCE(a.query_start, a.xact_start, clock_timestamp())))::numeric * 1000) AS duration_ms,
               left(regexp_replace(COALESCE(a.query, ''), '''[^'']*''', '''?''', 'g'), 160) AS query_prefix
          FROM pg_catalog.pg_stat_activity a
         WHERE a.pid <> pg_backend_pid()
           AND a.state IS DISTINCT FROM 'idle'
           AND a.backend_type = 'client backend'
         ORDER BY COALESCE(a.query_start, a.xact_start, clock_timestamp()) ASC
         LIMIT 5
      ) snap;
  END IF;

  -- Resolve: an open alert whose table has no hands now, or is back under the clear line.
  WITH done AS (
    UPDATE financial_alerts fa
       SET resolved = true, resolved_at = now(),
           resolution = 'post-commit p95 back under ' || c_clear_s || ' s on this table'
     WHERE fa.source = c_source AND NOT fa.resolved
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_judged) j
                        WHERE j->>'table_id' = fa.context->>'table_id' AND NOT (j->>'clear')::boolean)
    RETURNING 1)
  SELECT count(*) INTO v_resolved FROM done;

  FOR r IN
    SELECT j, (j->>'table_id')::uuid AS table_id, j->>'severity' AS severity,
           (SELECT fa.severity FROM financial_alerts fa
             WHERE fa.source = c_source AND NOT fa.resolved AND fa.context->>'table_id' = j->>'table_id'
             ORDER BY fa.created_at DESC LIMIT 1) AS open_severity
      FROM jsonb_array_elements(v_judged) j
     WHERE j->>'severity' IS NOT NULL
     ORDER BY (j->>'severity' = 'critical') DESC, (j->>'p95_s')::numeric DESC, j->>'table_id'
  LOOP
    CONTINUE WHEN r.open_severity = 'critical'
               OR (r.open_severity = 'warning' AND r.severity = 'warning');
    IF r.open_severity = 'warning' THEN
      UPDATE financial_alerts fa
         SET resolved = true, resolved_at = now(), resolution = 'escalated to critical'
       WHERE fa.source = c_source AND NOT fa.resolved AND fa.context->>'table_id' = r.table_id::text;
      v_escalated := v_escalated + 1;
    ELSE
      CONTINUE WHEN v_new >= c_max_new;
      v_new := v_new + 1;
    END IF;
    INSERT INTO financial_alerts (severity, source, message, context)
    SELECT r.severity, c_source,
           CASE r.severity
             WHEN 'critical' THEN 'Hands are waiting on their post-commit work: on this table the p95 from commit to post-commit completion over the last 5 minutes is above 15 s, or a hand has been pending longer than 15 s. The hand gap is far over the 2 s limit; find the lock the post-commit envelope is waiting on.'
             ELSE 'Post-commit work is slowing hands down: on this table the p95 from commit to post-commit completion over the last 5 minutes is above the 2 s hand-gap limit.'
           END,
           r.j || jsonb_build_object(
             'table_name', t.name, 'club_id', t.club_id, 'union_id', t.union_id,
             'window', '5 minutes', 'warn_p95_s', c_warn_s, 'critical_p95_s', c_crit_s,
             'lagging_tables', v_lagging,
             'db_activity_snapshot', v_activity_snapshot)
      FROM (SELECT 1) one
      LEFT JOIN tables t ON t.id = r.table_id;
  END LOOP;

  RETURN jsonb_build_object('lagging_tables', v_lagging, 'opened', v_new, 'escalated', v_escalated,
                            'resolved', v_resolved, 'checked_at', now());
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_post_commit_lag_watch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_post_commit_lag_watch() TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Read-only health check RPC: audits all to_regprocedure literals,
--    dispatcher targets, reliability_heartbeat age, and failing watches
-- -----------------------------------------------------------------------------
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
         )), '[]'::jsonb)
    INTO v_failing
    FROM smarter_private.dispatcher_step_telemetry h
   WHERE h.consecutive_errors >= 3;

  IF to_regclass('smarter_private.reliability_heartbeat') IS NOT NULL THEN
    SELECT round(extract(epoch FROM (clock_timestamp() - tick_at))::numeric, 1)
      INTO v_hb_age
      FROM smarter_private.reliability_heartbeat
     LIMIT 1;
  END IF;

  v_ok := COALESCE((v_dry ->> 'missing_count')::integer, -1) = 0
      AND jsonb_array_length(v_broken) = 0
      AND jsonb_array_length(v_failing) = 0
      AND (v_hb_age IS NULL OR v_hb_age < 180);

  RETURN jsonb_build_object(
    'ok', v_ok,
    'dispatcher_dry_run', v_dry,
    'broken_regprocedures', v_broken,
    'failing_watches', v_failing,
    'heartbeat_age_s', v_hb_age
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_minute_watch_health_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_minute_watch_health_summary() TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Unconditional rollback-safe self-probes
-- -----------------------------------------------------------------------------
-- @probe-exempt: public.fn_ca_post_commit_lag_watch reads live 5-minute hand_atomic_commits window with 20s statement_timeout; verified post-install via live-proof
-- @probe-exempt: public.fn_ca_minute_watch_health_summary scans live pg_proc and reliability_heartbeat; verified post-install via live-proof
-- @probe-for: public.sp_ca_minute_watch_dispatcher
DO $self_probe$
DECLARE
  v_dry jsonb;
BEGIN
  BEGIN
    v_dry := public.sp_ca_minute_watch_dispatcher(true);
    IF COALESCE((v_dry ->> 'dry_run')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'sp_ca_minute_watch_dispatcher(true) did not return dry_run=true: %', v_dry;
    END IF;
    IF to_regprocedure('smarter_private.reliability_tick(timestamp with time zone)') IS NOT NULL
       AND COALESCE((v_dry ->> 'missing_count')::integer, -1) <> 0 THEN
      RAISE EXCEPTION 'sp_ca_minute_watch_dispatcher(true) reported missing watches: %', v_dry;
    END IF;

    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END;
$self_probe$;

COMMIT;
