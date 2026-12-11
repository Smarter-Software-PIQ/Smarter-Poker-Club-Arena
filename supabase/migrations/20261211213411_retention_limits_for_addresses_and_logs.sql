-- 20261211213411_retention_limits_for_addresses_and_logs.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- RETENTION LIMITS (security swarm, front door, Dan 2026-12-11: "FULLY BUILD,
-- FIX AND ENHANCE"). Measured on production 2026-12-11: raw network addresses
-- and user agents were kept with no limit in action_audit_logs (186,465 rows
-- with an address, 117,696 older than 30 days), anti_cheat_device_sightings,
-- user_sessions, pwa_prompt_log, notification_prompt_log, anti_farming_ips
-- and admin_audit_log; client_crash_log (full page URLs with query strings
-- and user agents), client_shell_telemetry (1,053,374 rows) and
-- signup_errors_archive (emails and raw metadata) had no expiry at all.
-- Full policy, exclusions and reasons: Smarter-Poker-World-Hub
-- docs/security/DATA-RETENTION.md.
--
-- WHAT THIS CHANGES
--   * public.fn_retention_sweep(p_batch): owner-only, advisory-locked, each
--     step bounded to p_batch rows (max 20,000) and run in its own
--     sub-transaction so one refused step never stops the others. Steps:
--       - raw addresses older than 30 days become a keyed one-way name
--         (smarter_private.fn_front_door_key, salted HMAC, 'h:' prefix) in
--         text columns, or NULL in inet columns; raw user agents older than 30
--         days become a keyed name too. Rows are KEPT.
--       - append-only audit tables (admin_audit_log, audit_trail) are changed
--         only through their sanctioned erasure path (app.audit_erasure), and
--         the copy that path writes to ca_audit_erasure_log has its address
--         and agent replaced the same way, so no raw copy survives there.
--       - deletes: client_crash_log after 90 days, client_shell_telemetry
--         after 90 days, signup_errors_archive after 90 days, sessions and
--         device sightings idle for 400 days, the scrape audit rows of
--         data_audit_log (venue_daily_tournaments, poker_events only) after
--         180 days, CSP violation shapes idle for 90 days, expired
--         front-door passes after 1 day, front-door day counters after 400.
--   * big tables walk a cursor (smarter_private.retention_cursors) over their
--     existing created_at index, so a run never re-reads rows it already did.
--   * no new index: client_crash_log (3,076 rows) and signup_errors_archive
--     (8,963 rows) are small enough to scan, and the forward hygiene law
--     refuses a non-concurrent CREATE INDEX on an existing table.
--   * cron job retention-sweep hourly at :23 (outside the :50-:03 break
--     window), statement_timeout 30s, lock_timeout 1s.
--
-- NEVER TOUCHED: money and ledger rows, hand history, rake, rakeback,
-- tournament and settlement records, rake_attributions audit rows,
-- commander_audit_logs (its hash chain covers the address), auth.* (owned by
-- Supabase Auth). The money action types in action_audit_logs keep every
-- column except the raw address.
--
-- periodic-work: retention only. Bounded rolling retention of personal data
-- (raw network addresses, user agents) and disposable logs is the product;
-- nothing upstream fails that this compensates for.
--
-- @live-proof: to_regprocedure('public.fn_retention_sweep(integer)') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_retention_sweep(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_retention_sweep(integer)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.fn_retention_sweep(integer)', 'EXECUTE') AND to_regclass('smarter_private.retention_cursors') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'retention-sweep' AND active AND command LIKE '%fn_retention_sweep%')

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE IF NOT EXISTS smarter_private.retention_cursors (
  step       text        PRIMARY KEY CHECK (step ~ '^[a-z0-9_]{1,60}$'),
  last_ts    timestamptz NOT NULL DEFAULT '-infinity',
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON smarter_private.retention_cursors FROM PUBLIC, anon, authenticated, service_role;


-- One table, one timestamp column, a list of text columns to turn into keyed
-- names and a list of inet columns to clear, for rows older than p_keep.
-- Small tables only (each is a few thousand rows); the big ones use cursors.
CREATE OR REPLACE FUNCTION smarter_private.fn_retention_pseudonymise(
  p_table regclass, p_ts text, p_text_cols text[], p_inet_cols text[], p_keep interval, p_batch integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private', 'public'
AS $function$
DECLARE
  v_set   text[] := '{}';
  v_where text[] := '{}';
  v_col   text;
  v_n     integer := 0;
BEGIN
  FOREACH v_col IN ARRAY COALESCE(p_text_cols, '{}') LOOP
    v_set := v_set || format('%1$I = CASE WHEN %1$I IS NULL OR %1$I LIKE %2$L THEN %1$I ELSE smarter_private.fn_front_door_key(%3$L, %1$I) END',
                             v_col, 'h:%', CASE WHEN v_col ~ 'agent' THEN 'agent' ELSE 'address' END);
    v_where := v_where || format('(%1$I IS NOT NULL AND %1$I NOT LIKE %2$L)', v_col, 'h:%');
  END LOOP;
  FOREACH v_col IN ARRAY COALESCE(p_inet_cols, '{}') LOOP
    v_set := v_set || format('%I = NULL', v_col);
    v_where := v_where || format('%I IS NOT NULL', v_col);
  END LOOP;
  IF cardinality(v_set) = 0 THEN
    RETURN 0;
  END IF;
  EXECUTE format(
    'UPDATE %1$s t SET %2$s WHERE t.ctid IN (SELECT s.ctid FROM %1$s s WHERE s.%3$I < now() - $1 AND (%4$s) LIMIT $2)',
    p_table, array_to_string(v_set, ', '), p_ts, array_to_string(v_where, ' OR '))
  USING p_keep, p_batch;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_retention_pseudonymise(regclass, text, text[], text[], interval, integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.fn_retention_pseudonymise
DO $probe$
BEGIN
  CREATE TEMP TABLE retention_probe (seen timestamptz, ip text, ua text, addr inet) ON COMMIT DROP;
  INSERT INTO retention_probe VALUES
    (now() - interval '40 days', '198.51.100.7', 'Probe Agent', '198.51.100.7'),
    (now(), '198.51.100.8', 'Probe Agent', '198.51.100.8');
  -- The call and the checks are separate statements: one query would read
  -- the rows through the snapshot taken before the function's UPDATE.
  DECLARE
    v_changed integer;
  BEGIN
    v_changed := smarter_private.fn_retention_pseudonymise('retention_probe'::regclass, 'seen',
                   ARRAY['ip', 'ua'], ARRAY['addr'], interval '30 days', 10);
    IF v_changed <> 1
       OR EXISTS (SELECT 1 FROM retention_probe WHERE seen < now() - interval '30 days'
                   AND (ip NOT LIKE 'h:%' OR ua NOT LIKE 'h:%' OR addr IS NOT NULL))
       OR NOT EXISTS (SELECT 1 FROM retention_probe WHERE ip = '198.51.100.8') THEN
      RAISE EXCEPTION 'pseudonymise changed the wrong rows' USING ERRCODE = 'P0001';
    END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_retention_sweep(p_batch integer DEFAULT 5000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private', 'public'
AS $function$
DECLARE
  v_batch   integer := LEAST(20000, GREATEST(COALESCE(p_batch, 5000), 1));
  v_out     jsonb := '{}'::jsonb;
  v_n       integer;
  v_cursor  timestamptz;
  v_next    timestamptz;
  v_mark    bigint;
  c_reason  constant text := 'retention: raw address and user agent replaced by a keyed name after 30 days';

  -- Small helper: run one step, record its count or its refusal, never stop.
  v_step    text;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('fn_retention_sweep', 0)) THEN
    RETURN jsonb_build_object('skipped', true);
  END IF;

  -- 1. action_audit_logs: addresses only, money rows included (the address is
  --    the only column changed). Cursor over idx_audit_logs_ip_time.
  v_step := 'action_audit_logs_address';
  BEGIN
    IF to_regclass('public.action_audit_logs') IS NOT NULL THEN
      SELECT COALESCE((SELECT last_ts FROM smarter_private.retention_cursors WHERE step = v_step), '-infinity') INTO v_cursor;
      WITH picked AS MATERIALIZED (
        SELECT a.id, a.created_at
          FROM public.action_audit_logs a
         WHERE a.ip_address IS NOT NULL
           AND a.created_at >= v_cursor
           AND a.created_at < now() - interval '30 days'
         ORDER BY a.created_at
         LIMIT v_batch
      ), done AS (
        UPDATE public.action_audit_logs t
           SET ip_address = smarter_private.fn_front_door_key('address', t.ip_address)
          FROM picked p
         WHERE t.id = p.id AND t.ip_address NOT LIKE 'h:%'
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM done), (SELECT max(created_at) FROM picked) INTO v_n, v_next;
      IF v_next IS NOT NULL THEN
        INSERT INTO smarter_private.retention_cursors (step, last_ts, updated_at) VALUES (v_step, v_next, now())
        ON CONFLICT (step) DO UPDATE SET last_ts = excluded.last_ts, updated_at = now();
      END IF;
      v_out := v_out || jsonb_build_object(v_step, v_n);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_out := v_out || jsonb_build_object(v_step, 'refused: ' || SQLSTATE);
  END;

  -- 2. Small tables with raw addresses and agents (rows kept).
  v_step := 'small_tables_address';
  BEGIN
    v_n := 0;
    IF to_regclass('public.anti_cheat_device_sightings') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.anti_cheat_device_sightings', 'last_seen', ARRAY['ip', 'user_agent'], NULL, interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.user_sessions') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.user_sessions', 'last_active', ARRAY['user_agent'], ARRAY['ip_address'], interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.pwa_prompt_log') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.pwa_prompt_log', 'responded_at', ARRAY['ip_address'], NULL, interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.notification_prompt_log') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.notification_prompt_log', 'responded_at', ARRAY['ip_address'], NULL, interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.anti_farming_ips') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.anti_farming_ips', 'created_at', ARRAY['ip_address'], NULL, interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.user_tos_acceptances') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.user_tos_acceptances', 'created_at', ARRAY['user_agent'], ARRAY['ip_address'], interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.venue_verification_log') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.venue_verification_log', 'created_at', ARRAY['ip_address', 'user_agent'], NULL, interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.qr_code_scans') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.qr_code_scans', 'scanned_at', ARRAY['ip_address', 'user_agent'], NULL, interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.table_sessions') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.table_sessions', 'seated_at', ARRAY['ip_address', 'user_agent'], NULL, interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.abuse_logs') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.abuse_logs', 'created_at', ARRAY['ip_address'], NULL, interval '30 days', v_batch);
    END IF;
    IF to_regclass('public.signup_abuse_log') IS NOT NULL THEN
      v_n := v_n + smarter_private.fn_retention_pseudonymise('public.signup_abuse_log', 'last_signup_at', ARRAY['ip_address'], NULL, interval '30 days', v_batch);
    END IF;
    v_out := v_out || jsonb_build_object(v_step, v_n);
  EXCEPTION WHEN OTHERS THEN
    v_out := v_out || jsonb_build_object(v_step, 'refused: ' || SQLSTATE);
  END;

  -- 3. Append-only audit tables: through the sanctioned erasure path, then
  --    the erasure copy loses its raw address and agent the same way.
  v_step := 'append_only_audit_address';
  BEGIN
    v_n := 0;
    IF to_regclass('public.ca_audit_erasure_log') IS NOT NULL THEN
      SELECT COALESCE(max(id), 0) INTO v_mark FROM public.ca_audit_erasure_log;
      PERFORM set_config('app.audit_erasure', c_reason, true);
      IF to_regclass('public.admin_audit_log') IS NOT NULL THEN
        v_n := v_n + smarter_private.fn_retention_pseudonymise('public.admin_audit_log', 'created_at', ARRAY['ip_address', 'user_agent'], NULL, interval '30 days', v_batch);
      END IF;
      IF to_regclass('public.audit_trail') IS NOT NULL THEN
        v_n := v_n + smarter_private.fn_retention_pseudonymise('public.audit_trail', 'created_at', ARRAY['user_agent'], ARRAY['ip_address'], interval '30 days', v_batch);
      END IF;
      PERFORM set_config('app.audit_erasure', '', true);
      UPDATE public.ca_audit_erasure_log e
         SET old_row = e.old_row
               || CASE WHEN e.old_row ? 'ip_address' AND jsonb_typeof(e.old_row -> 'ip_address') = 'string'
                       THEN jsonb_build_object('ip_address', smarter_private.fn_front_door_key('address', e.old_row ->> 'ip_address'))
                       ELSE '{}'::jsonb END
               || CASE WHEN e.old_row ? 'user_agent' AND jsonb_typeof(e.old_row -> 'user_agent') = 'string'
                       THEN jsonb_build_object('user_agent', smarter_private.fn_front_door_key('agent', e.old_row ->> 'user_agent'))
                       ELSE '{}'::jsonb END
       WHERE e.id > v_mark
         AND e.erased_by = c_reason;
    END IF;
    v_out := v_out || jsonb_build_object(v_step, v_n);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.audit_erasure', '', true);
    v_out := v_out || jsonb_build_object(v_step, 'refused: ' || SQLSTATE);
  END;

  -- 4. Crash, telemetry and signup error logs: 90 days.
  v_step := 'error_logs_90_days';
  BEGIN
    v_n := 0;
    IF to_regclass('public.client_crash_log') IS NOT NULL THEN
      WITH d AS (
        DELETE FROM public.client_crash_log t
         WHERE t.id IN (SELECT s.id FROM public.client_crash_log s
                         WHERE s.created_at < now() - interval '90 days'
                         ORDER BY s.created_at LIMIT v_batch)
        RETURNING 1)
      SELECT v_n + count(*) INTO v_n FROM d;
    END IF;
    IF to_regclass('public.client_shell_telemetry') IS NOT NULL THEN
      WITH d AS (
        DELETE FROM public.client_shell_telemetry t
         WHERE t.id IN (SELECT s.id FROM public.client_shell_telemetry s
                         WHERE s.created_at < now() - interval '90 days'
                         ORDER BY s.created_at LIMIT v_batch)
        RETURNING 1)
      SELECT v_n + count(*) INTO v_n FROM d;
    END IF;
    IF to_regclass('public.signup_errors_archive') IS NOT NULL THEN
      WITH d AS (
        DELETE FROM public.signup_errors_archive t
         WHERE t.id IN (SELECT s.id FROM public.signup_errors_archive s
                         WHERE s.occurred_at < now() - interval '90 days'
                         ORDER BY s.occurred_at LIMIT v_batch)
        RETURNING 1)
      SELECT v_n + count(*) INTO v_n FROM d;
    END IF;
    v_out := v_out || jsonb_build_object(v_step, v_n);
  EXCEPTION WHEN OTHERS THEN
    v_out := v_out || jsonb_build_object(v_step, 'refused: ' || SQLSTATE);
  END;

  -- 5. Idle sessions and device sightings: 400 days.
  v_step := 'idle_sessions_400_days';
  BEGIN
    v_n := 0;
    IF to_regclass('public.user_sessions') IS NOT NULL THEN
      WITH d AS (
        DELETE FROM public.user_sessions t
         WHERE t.id IN (SELECT s.id FROM public.user_sessions s
                         WHERE s.last_active < now() - interval '400 days' LIMIT v_batch)
        RETURNING 1)
      SELECT v_n + count(*) INTO v_n FROM d;
    END IF;
    IF to_regclass('public.anti_cheat_device_sightings') IS NOT NULL THEN
      WITH d AS (
        DELETE FROM public.anti_cheat_device_sightings t
         WHERE t.ctid IN (SELECT s.ctid FROM public.anti_cheat_device_sightings s
                           WHERE s.last_seen < now() - interval '400 days' LIMIT v_batch)
        RETURNING 1)
      SELECT v_n + count(*) INTO v_n FROM d;
    END IF;
    v_out := v_out || jsonb_build_object(v_step, v_n);
  EXCEPTION WHEN OTHERS THEN
    v_out := v_out || jsonb_build_object(v_step, 'refused: ' || SQLSTATE);
  END;

  -- 6. Scrape audit rows: 180 days, venue_daily_tournaments and poker_events
  --    ONLY (rake_attributions audit rows are money evidence and stay).
  --    Cursor over idx_data_audit_log_created_at.
  v_step := 'scrape_audit_180_days';
  BEGIN
    IF to_regclass('public.data_audit_log') IS NOT NULL THEN
      SELECT COALESCE((SELECT last_ts FROM smarter_private.retention_cursors WHERE step = v_step), '-infinity') INTO v_cursor;
      WITH window_rows AS MATERIALIZED (
        SELECT a.id, a.created_at, a.table_name
          FROM public.data_audit_log a
         WHERE a.created_at >= v_cursor
           AND a.created_at < now() - interval '180 days'
         ORDER BY a.created_at
         LIMIT v_batch
      ), d AS (
        DELETE FROM public.data_audit_log t
         USING window_rows w
         WHERE t.id = w.id
           AND w.table_name IN ('venue_daily_tournaments', 'poker_events')
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM d), (SELECT max(created_at) FROM window_rows) INTO v_n, v_next;
      IF v_next IS NOT NULL THEN
        INSERT INTO smarter_private.retention_cursors (step, last_ts, updated_at) VALUES (v_step, v_next, now())
        ON CONFLICT (step) DO UPDATE SET last_ts = excluded.last_ts, updated_at = now();
      END IF;
      v_out := v_out || jsonb_build_object(v_step, v_n);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_out := v_out || jsonb_build_object(v_step, 'refused: ' || SQLSTATE);
  END;

  -- 7. Front-door records of this lane.
  v_step := 'front_door_records';
  BEGIN
    v_n := 0;
    IF to_regclass('smarter_private.csp_violation_shapes') IS NOT NULL THEN
      WITH d AS (DELETE FROM smarter_private.csp_violation_shapes WHERE last_seen < now() - interval '90 days' RETURNING 1)
      SELECT v_n + count(*) INTO v_n FROM d;
    END IF;
    IF to_regclass('smarter_private.front_door_passes') IS NOT NULL THEN
      WITH d AS (
        DELETE FROM smarter_private.front_door_passes t
         WHERE t.pass_id IN (SELECT s.pass_id FROM smarter_private.front_door_passes s
                              WHERE s.expires_at < now() - interval '1 day' ORDER BY s.expires_at LIMIT v_batch)
        RETURNING 1)
      SELECT v_n + count(*) INTO v_n FROM d;
    END IF;
    IF to_regclass('smarter_private.front_door_daily_outcomes') IS NOT NULL THEN
      WITH d AS (DELETE FROM smarter_private.front_door_daily_outcomes WHERE day < (now() - interval '400 days')::date RETURNING 1)
      SELECT v_n + count(*) INTO v_n FROM d;
    END IF;
    v_out := v_out || jsonb_build_object(v_step, v_n);
  EXCEPTION WHEN OTHERS THEN
    v_out := v_out || jsonb_build_object(v_step, 'refused: ' || SQLSTATE);
  END;

  RETURN v_out;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_retention_sweep(integer) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_retention_sweep
DO $probe$
BEGIN
  -- One row per step, undone with the probe. Every step must report a count,
  -- never a refusal.
  DECLARE
    v jsonb := public.fn_retention_sweep(1);
    k text;
  BEGIN
    FOR k IN SELECT jsonb_object_keys(v) LOOP
      IF jsonb_typeof(v -> k) <> 'number' AND k <> 'skipped' THEN
        RAISE EXCEPTION 'retention step % answered %', k, v ->> k USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMENT ON FUNCTION public.fn_retention_sweep(integer) IS
  'Owner-only bounded retention: raw addresses and user agents older than 30 days become keyed names; crash, shell telemetry and signup error logs deleted after 90 days; idle sessions and sightings after 400; scrape audit rows after 180. Never touches money, ledger, hand history or rake records. Policy: World Hub docs/security/DATA-RETENTION.md.';

SELECT cron.schedule(
  'retention-sweep',
  '23 * * * *',
  $cron$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT public.fn_retention_sweep(5000);$cron$
);

COMMIT;
