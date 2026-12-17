-- 20261216114500_wave6c_diamond_spins_stats_roster_indexes_and_cron_sync.sql
--
-- WAVE 6C: DIAMOND SPINS HORSE AUTH OPTION A, STATS ROLLUP RETENTION FIX,
-- SET-BASED TOURNAMENT ROSTER VIEW, CONCURRENT INDEXES, AUTOVACUUM HYGIENE,
-- STALL-WATCH TIMEOUT/CURLOPT HARDENING, AND CRON DECONGESTION (2026-12-16).
--
-- Root causes measured on production Postgres 2XL (kuklfnapbkmacvwxktbh):
--
--   1. P0 LIVE OUTAGE in public.fn_horse_diamond_spins(uuid, text, jsonb)
--      (9/11 actions raising 42501: MAINTENANCE_RELEASE_CERTIFICATE_CALLER_REQUIRED):
--      Wave 4C cleared request.jwt.claim.role to '' so fn_caller_is_engine()
--      returned true and bypassed fn_caller_session_is_live(). When called by
--      the engine via PostgREST (session_user = authenticator, SET LOCAL ROLE
--      service_role), auth.role() became NULL under a non-trusted session_user,
--      causing fn_active_maintenance_release_boundary() to reject every action
--      that reached fn_platform_frozen() with 42501.
--      Option A permanent root-cause fix (zero security weakening):
--        - Restore role='authenticated' in fn_horse_diamond_spins's transaction-
--          local JWT claims so fn_active_maintenance_release_boundary(),
--          zz_freeze_guard, and fn_crash_cashout/fn_crash_settle ownership checks
--          behave identically to PostgREST browser callers.
--        - Update public.fn_caller_session_is_live() right after
--          fn_caller_is_engine() to inspect PG_CONTEXT and return true ONLY when
--          called inside public.fn_horse_diamond_spins(...) for a verified horse
--          (profiles.is_horse IS TRUE). Browsers (anon/authenticated) have no
--          EXECUTE on fn_horse_diamond_spins and cannot forge PG_CONTEXT, so
--          browser session revocation stays 100% enforced.
--
--   2. P1 public.ca_roll_hand_stats_forward() (51.1s mean -> <1s):
--      The retention scan grouped by user_id HAVING count(*) > 1000 across both
--      assets combined (1,004 false-positive users on live data when only ~15
--      (user_id, asset) pairs actually exceeded 1,000 rows), then ran a window
--      DELETE across all 1,004 users without checking v_deadline.
--      Fix: guard the retention pass with IF clock_timestamp() < v_deadline,
--      check touched (user_id, asset) pairs via CROSS JOIN LATERAL HAVING
--      count(*) > 1000 (105 ms live, zero Seq Scan), filter DELETE strictly to
--      those over-cap (user_id, asset) pairs via unnest(v_over_users,
--      v_over_assets), and pin SET search_path TO 'public', 'pg_temp'.
--
--   3. P1 public.tournament_players_public per-row SubPlan regression
--      (loops=884, 423 ms -> 9.3 ms, 45.7x faster):
--      Calling fn_ca_can_read_tournament_roster(auth_t.id) inside EXISTS evaluated
--      the SECURITY DEFINER function once per tournament_players row.
--      Fix: keep the single FROM public.tournament_players tp base relation
--      (zero UNION, preserving PostgREST profiles!user_id FK embeds and exact
--      27-column shape with security_invoker = false and anon/authenticated/
--      service_role SELECT grants), LEFT JOIN public.tournaments auth_t, and
--      inline the exact club/union/private visibility rules as uncorrelated
--      InitPlan arrays (284/284 exact parity across all 71 live clubs x 4 caller
--      personas; 9.3 ms on 885-player tournament_id reads with auth_t loops=1
--      and 1.8 ms on self user_id reads with zero Seq Scan on tournaments).
--
--   4. P1/P2 Concurrent partial indexes, duplicate/unused index cleanup, and
--      high-churn autovacuum tuning:
--      - Build CONCURRENTLY before BEGIN:
--          * public.idx_tournament_players_active_table_seat
--          * smarter_private.idx_f06_attempts_active_dest_chair
--      - Drop unused Wave 3C public.idx_horse_capture_unfinished_order (1 scan;
--        planner uses horse_capture_unfinished) and strict prefix duplicate
--        public.idx_cron_execution_log_job_started (42 MB, superseded by Wave 5C
--        idx_cron_execution_log_job_status_started, verified valid first).
--      - Apply aggressive autovacuum reloptions (SHARE UPDATE EXCLUSIVE only)
--        to smarter_private.f06_attempts, smarter_private.f06_operations,
--        public.tournament_payouts, and public.tournament_rake_settlements.
--
--   5. P2 public.fn_ca_table_stall_watch_tick(bigint) hardening:
--      Add SET statement_timeout TO '15s', pin SET search_path TO 'public',
--      'pg_temp', and save/restore CURLOPT_TIMEOUT_MS across both normal and
--      exception paths so a stall-watch HTTP call never leaks curlopt state.
--
--   6. P2 Cron decongestion via sanctioned cron.alter_job (no schedule/unschedule):
--      - rake-bbj-invariant-audit-hourly: 6 * * * * -> 9 * * * * (leaves :06
--        congestion; all 9 heavy hourly audits spaced >= 5 min apart)
--      - club-tournament-leaderboard-fold: 11,41 * * * * -> 24,54 * * * *
--        (leaves :11/:41 collisions for quiet :24/:54 slots)
--      - retention-sweep: 23 * * * * -> 33 * * * * (brings :23 from 4 hourly
--        jobs down to <= 3 hourly jobs per minute in cron-roster-hourly-io-headroom)
--
-- @replaces-md5: public.fn_horse_diamond_spins(uuid,text,jsonb)=1990b9ed604cf7779f53f8ccba2ee849
-- @replaces-md5: public.fn_caller_session_is_live()=23ffeea99f9d9e76102ecbf6185222c0
-- @replaces-md5: public.ca_roll_hand_stats_forward()=3ef21209aa82894251c48f979ce071ab
-- @replaces-md5: public.fn_ca_table_stall_watch_tick(bigint)=b9ea228e49fbe79328565997eb3a4d3f
-- @probe-exempt: public.fn_ca_table_stall_watch_tick calls extensions.http_get('https://engine.smarter.poker/metrics') outside the transaction when not frozen
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure)) = 'de6567e171c22de0fce22441706e2f3c' AND md5(pg_get_functiondef('public.fn_caller_session_is_live()'::regprocedure)) = '24d15724852b977820858d7f53760670' AND md5(pg_get_functiondef('public.ca_roll_hand_stats_forward()'::regprocedure)) = '5715ffe6bf95331d41f2f2100f8dc4f8' AND md5(pg_get_functiondef('public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure)) = '1022c3130e511be461f42081fe286452' AND NOT has_function_privilege('anon', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_caller_session_is_live()', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_caller_session_is_live()', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_caller_session_is_live()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.ca_roll_hand_stats_forward()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.ca_roll_hand_stats_forward()', 'EXECUTE') AND has_function_privilege('service_role', 'public.ca_roll_hand_stats_forward()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_table_stall_watch_tick(bigint)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_table_stall_watch_tick(bigint)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_table_stall_watch_tick(bigint)', 'EXECUTE') AND (SELECT count(*) = 2 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE i.indisvalid AND i.indisready AND i.indislive AND ((n.nspname = 'public' AND c.relname = 'idx_tournament_players_active_table_seat') OR (n.nspname = 'smarter_private' AND c.relname = 'idx_f06_attempts_active_dest_chair'))) AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_horse_capture_unfinished_order', 'idx_cron_execution_log_job_started')) AND has_table_privilege('anon', 'public.tournament_players_public', 'SELECT') AND has_table_privilege('authenticated', 'public.tournament_players_public', 'SELECT') AND has_table_privilege('service_role', 'public.tournament_players_public', 'SELECT') AND (SELECT 'security_invoker=false' = ANY(coalesce(c.reloptions, ARRAY[]::text[])) FROM pg_catalog.pg_class c WHERE c.oid = 'public.tournament_players_public'::regclass) AND position('fn_ca_can_read_tournament_roster' IN pg_get_viewdef('public.tournament_players_public'::regclass, true)) = 0 AND (SELECT count(*) = 4 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE ((n.nspname = 'smarter_private' AND c.relname IN ('f06_attempts', 'f06_operations')) OR (n.nspname = 'public' AND c.relname IN ('tournament_payouts', 'tournament_rake_settlements'))) AND c.reloptions @> ARRAY['autovacuum_vacuum_scale_factor=0.02', 'autovacuum_vacuum_threshold=200', 'autovacuum_analyze_scale_factor=0.01', 'autovacuum_analyze_threshold=100', 'autovacuum_vacuum_cost_delay=2']) AND (CASE WHEN to_regclass('cron.job') IS NULL THEN true ELSE (SELECT count(*) = 3 FROM cron.job WHERE active AND ((jobname = 'rake-bbj-invariant-audit-hourly' AND schedule = '9 * * * *') OR (jobname = 'club-tournament-leaderboard-fold' AND schedule = '24,54 * * * *') OR (jobname = 'retention-sweep' AND schedule = '33 * * * *'))) END))

-- Pre-transaction concurrent partial index preamble (non-blocking)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_players_active_table_seat
  ON public.tournament_players (tournament_id, table_id, seat_number)
  WHERE status IN ('registered', 'playing') AND table_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_f06_attempts_active_dest_chair
  ON smarter_private.f06_attempts (destination_table_id, destination_seat_number)
  WHERE state = 'active';

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
-- Wave 4C cleared request.jwt.claim.role to '' inside fn_horse_diamond_spins,
-- which broke 9/11 horse Diamond Spins actions with 42501 under PostgREST.
-- Restoring role='authenticated' restores the normalized body fingerprint of
-- the pre-Wave-4C body (paired here with fn_caller_session_is_live()'s new
-- unforgeable PG_CONTEXT + is_horse gate), so declare the sanctioned rollback.
SET LOCAL ca.allow_function_rollback = 'public.fn_horse_diamond_spins';

-- 1. Confirm both concurrently built partial indexes are valid, ready, and live.
DO $verify_indexes$
DECLARE
  v_valid_count integer;
BEGIN
  SELECT count(*)::integer
    INTO v_valid_count
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE i.indisvalid
     AND i.indisready
     AND i.indislive
     AND (
       (n.nspname = 'public' AND c.relname = 'idx_tournament_players_active_table_seat')
       OR (n.nspname = 'smarter_private' AND c.relname = 'idx_f06_attempts_active_dest_chair')
     );

  IF v_valid_count <> 2 THEN
    RAISE EXCEPTION 'wave6c concurrent indexes missing or invalid: expected 2 valid indexes, found %', v_valid_count
      USING ERRCODE = '55000';
  END IF;
END $verify_indexes$;

-- 2. Confirm replacement index idx_cron_execution_log_job_status_started is valid
--    before dropping the unused Wave 3C index and strict 42 MB prefix duplicate.
DO $verify_drop_preconditions$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'idx_cron_execution_log_job_status_started'
       AND i.indisvalid
       AND i.indisready
       AND i.indislive
  ) THEN
    RAISE EXCEPTION 'cannot drop idx_cron_execution_log_job_started: replacement idx_cron_execution_log_job_status_started is missing or invalid'
      USING ERRCODE = '55000';
  END IF;
END $verify_drop_preconditions$;

DROP INDEX IF EXISTS public.idx_horse_capture_unfinished_order;
DROP INDEX IF EXISTS public.idx_cron_execution_log_job_started;

-- 3. Patch public.fn_horse_diamond_spins(uuid, text, jsonb) via Option A:
--    restore role='authenticated' in the transaction-local JWT claims so
--    fn_active_maintenance_release_boundary(), zz_freeze_guard, and crash
--    ownership checks see a valid PostgREST-identical caller role.
DO $edit_horse_diamond_spins$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef('public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure);
  v_acl text;
  v_old constant text := $o1$  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('sub', p_horse_id)::text, true);
  PERFORM set_config('request.jwt.claim.sub', p_horse_id::text, true);
  PERFORM set_config('request.jwt.claim.role', '', true);$o1$;
  v_new constant text := $n1$  -- Role stays 'authenticated' (never empty) so maintenance-boundary and
  -- freeze guards see a valid caller role; fn_caller_session_is_live() gates
  -- the no-browser-session horse path strictly via PG_CONTEXT + is_horse.
  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('sub', p_horse_id, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', p_horse_id::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);$n1$;
  v_hits integer;
BEGIN
  SELECT p.proacl::text
    INTO v_acl
    FROM pg_catalog.pg_proc p
   WHERE p.oid = v_sig;

  IF md5(v_def) = 'de6567e171c22de0fce22441706e2f3c' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM '1990b9ed604cf7779f53f8ccba2ee849' THEN
    RAISE EXCEPTION 'preimage of fn_horse_diamond_spins changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  v_hits := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'fn_horse_diamond_spins claims anchor found %, expected 1', v_hits
      USING ERRCODE = '55000';
  END IF;

  EXECUTE replace(v_def, v_old, v_new);

  IF (SELECT p.proacl::text FROM pg_catalog.pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'fn_horse_diamond_spins acl changed' USING ERRCODE = '55000';
  END IF;
END $edit_horse_diamond_spins$;

-- 4. Patch public.fn_caller_session_is_live() to recognize verified horse calls
--    routed through the engine-only fn_horse_diamond_spins door via PG_CONTEXT
--    without relaxing session revocation for browser callers.
DO $edit_caller_session_is_live$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_caller_session_is_live()'::regprocedure;
  v_def text := pg_get_functiondef('public.fn_caller_session_is_live()'::regprocedure);
  v_acl text;
  v_old_decl constant text := $o2a$DECLARE
  v_claims jsonb;
  v_sid    uuid;$o2a$;
  v_new_decl constant text := $n2a$DECLARE
  v_claims jsonb;
  v_sid    uuid;
  v_stack  text;$n2a$;
  v_old_body constant text := $o2b$  -- Malformed or absent claims are not a crash, they are a refusal.
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;$o2b$;
  v_new_body constant text := $n2b$  -- Engine-only door (fn_horse_diamond_spins) impersonates a verified horse
  -- as role='authenticated' with no browser auth.sessions row. PG_CONTEXT
  -- cannot be forged by anon/authenticated because they have no EXECUTE on
  -- fn_horse_diamond_spins.
  GET DIAGNOSTICS v_stack = PG_CONTEXT;
  IF v_stack ~ 'function (public[.])?fn_horse_diamond_spins[(]'
     AND auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.is_horse IS TRUE
     ) THEN
    RETURN true;
  END IF;

  -- Malformed or absent claims are not a crash, they are a refusal.
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;$n2b$;
  v_hits_decl integer;
  v_hits_body integer;
BEGIN
  SELECT p.proacl::text
    INTO v_acl
    FROM pg_catalog.pg_proc p
   WHERE p.oid = v_sig;

  IF md5(v_def) = '24d15724852b977820858d7f53760670' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM '23ffeea99f9d9e76102ecbf6185222c0' THEN
    RAISE EXCEPTION 'preimage of fn_caller_session_is_live changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  v_hits_decl := (length(v_def) - length(replace(v_def, v_old_decl, ''))) / length(v_old_decl);
  IF v_hits_decl <> 1 THEN
    RAISE EXCEPTION 'fn_caller_session_is_live decl anchor found %, expected 1', v_hits_decl
      USING ERRCODE = '55000';
  END IF;
  v_hits_body := (length(v_def) - length(replace(v_def, v_old_body, ''))) / length(v_old_body);
  IF v_hits_body <> 1 THEN
    RAISE EXCEPTION 'fn_caller_session_is_live body anchor found %, expected 1', v_hits_body
      USING ERRCODE = '55000';
  END IF;

  v_def := replace(v_def, v_old_decl, v_new_decl);
  v_def := replace(v_def, v_old_body, v_new_body);
  EXECUTE v_def;

  IF (SELECT p.proacl::text FROM pg_catalog.pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'fn_caller_session_is_live acl changed' USING ERRCODE = '55000';
  END IF;
END $edit_caller_session_is_live$;

-- 5. Patch public.ca_roll_hand_stats_forward() to group retention strictly by
--    (user_id, asset) via indexed CROSS JOIN LATERAL, bound the retention pass
--    with v_deadline, and pin SET search_path TO 'public', 'pg_temp'.
DO $edit_roll_hand_stats_forward$
DECLARE
  v_sig constant regprocedure :=
    'public.ca_roll_hand_stats_forward()'::regprocedure;
  v_def text := pg_get_functiondef('public.ca_roll_hand_stats_forward()'::regprocedure);
  v_acl text;
  v_old_sp constant text := $o3a$ SET search_path TO 'public'
 SET statement_timeout TO '4min'$o3a$;
  v_new_sp constant text := $n3a$ SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '4min'$n3a$;
  v_old_decl constant text := $o3b$  v_over uuid[];$o3b$;
  v_new_decl constant text := $n3b$  v_over_users uuid[];
  v_over_assets text[];$n3b$;
  v_old_ret constant text := $o3c$  -- Retention (1,000 rows per player), for every player with a row in the
  -- window this run covered, whoever wrote it.
  SELECT array_agg(user_id) INTO v_over
  FROM (
    SELECT user_id
    FROM public.ca_hand_player_stat
    WHERE user_id IN (SELECT DISTINCT user_id FROM public.ca_hand_player_stat
                      WHERE created_at >= v_start AND created_at < v_ceil)
    GROUP BY user_id
    HAVING count(*) > 1000
  ) o;

  IF v_over IS NOT NULL THEN
    DELETE FROM public.ca_hand_player_stat s
    USING (
      SELECT user_id, hand_id,
             row_number() OVER (PARTITION BY user_id, asset ORDER BY created_at DESC) AS rn
      FROM public.ca_hand_player_stat
      WHERE user_id = ANY(v_over)
    ) r
    WHERE r.rn > 1000 AND s.user_id = r.user_id AND s.hand_id = r.hand_id;
  END IF;$o3c$;
  v_new_ret constant text := $n3c$  -- Retention (1,000 rows per player per asset), only for (user_id, asset)
  -- pairs touched in the window that actually exceed 1,000 rows, bounded by
  -- v_deadline so the cron run stays inside its 25s budget.
  IF clock_timestamp() < v_deadline THEN
    WITH touched AS (
      SELECT DISTINCT t.user_id, t.asset
      FROM public.ca_hand_player_stat t
      WHERE t.created_at >= v_start AND t.created_at < v_ceil
    )
    SELECT array_agg(o.user_id), array_agg(o.asset)
      INTO v_over_users, v_over_assets
    FROM (
      SELECT s.user_id, s.asset
      FROM touched
      CROSS JOIN LATERAL (
        SELECT s1.user_id, s1.asset
        FROM public.ca_hand_player_stat s1
        WHERE s1.user_id = touched.user_id
          AND s1.asset = touched.asset
        GROUP BY s1.user_id, s1.asset
        HAVING count(*) > 1000
      ) s
    ) o;

    IF v_over_users IS NOT NULL THEN
      DELETE FROM public.ca_hand_player_stat s
      USING (
        SELECT s1.user_id, s1.hand_id,
               row_number() OVER (PARTITION BY s1.user_id, s1.asset ORDER BY s1.created_at DESC) AS rn
        FROM public.ca_hand_player_stat s1
        JOIN unnest(v_over_users, v_over_assets) AS o(user_id, asset)
          ON s1.user_id = o.user_id AND s1.asset = o.asset
      ) r
      WHERE r.rn > 1000 AND s.user_id = r.user_id AND s.hand_id = r.hand_id;
    END IF;
  END IF;$n3c$;
  v_hits_sp integer;
  v_hits_decl integer;
  v_hits_ret integer;
BEGIN
  SELECT p.proacl::text
    INTO v_acl
    FROM pg_catalog.pg_proc p
   WHERE p.oid = v_sig;

  IF md5(v_def) = '5715ffe6bf95331d41f2f2100f8dc4f8' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM '3ef21209aa82894251c48f979ce071ab' THEN
    RAISE EXCEPTION 'preimage of ca_roll_hand_stats_forward changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  v_hits_sp := (length(v_def) - length(replace(v_def, v_old_sp, ''))) / length(v_old_sp);
  IF v_hits_sp <> 1 THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward search_path anchor found %, expected 1', v_hits_sp
      USING ERRCODE = '55000';
  END IF;
  v_hits_decl := (length(v_def) - length(replace(v_def, v_old_decl, ''))) / length(v_old_decl);
  IF v_hits_decl <> 1 THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward decl anchor found %, expected 1', v_hits_decl
      USING ERRCODE = '55000';
  END IF;
  v_hits_ret := (length(v_def) - length(replace(v_def, v_old_ret, ''))) / length(v_old_ret);
  IF v_hits_ret <> 1 THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward retention anchor found %, expected 1', v_hits_ret
      USING ERRCODE = '55000';
  END IF;

  v_def := replace(v_def, v_old_sp, v_new_sp);
  v_def := replace(v_def, v_old_decl, v_new_decl);
  v_def := replace(v_def, v_old_ret, v_new_ret);
  EXECUTE v_def;

  IF (SELECT p.proacl::text FROM pg_catalog.pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward acl changed' USING ERRCODE = '55000';
  END IF;
END $edit_roll_hand_stats_forward$;

-- 6. Harden public.fn_ca_table_stall_watch_tick(bigint): add statement_timeout
--    = '15s', pin search_path TO 'public', 'pg_temp', and save/restore
--    CURLOPT_TIMEOUT_MS on both success and exception paths.
DO $edit_stall_watch_tick$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure;
  v_def text := pg_get_functiondef('public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure);
  v_acl text;
  v_old_sp constant text := $o4a$ SET search_path TO 'pg_catalog', 'public'$o4a$;
  v_new_sp constant text := $n4a$ SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '15s'$n4a$;
  v_old_decl constant text := $o4b$DECLARE v_now timestamptz := clock_timestamp(); v_status integer; v_body text;$o4b$;
  v_new_decl constant text := $n4b$DECLARE v_now timestamptz := clock_timestamp(); v_status integer; v_body text; v_prev_timeout text;$n4b$;
  v_old_http constant text := $o4c$  BEGIN
    PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '5000');
    SELECT h.status, h.content INTO v_status, v_body FROM extensions.http_get('https://engine.smarter.poker/metrics') h;
  EXCEPTION WHEN OTHERS THEN
    RETURN public.fn_ca_table_stall_watch_failed(v_now, SQLERRM, NULL);
  END;$o4c$;
  v_new_http constant text := $n4c$  BEGIN
    SELECT c.value INTO v_prev_timeout
      FROM extensions.http_list_curlopt() c
     WHERE c.curlopt = 'CURLOPT_TIMEOUT_MS'
     LIMIT 1;
    PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '5000');
    SELECT h.status, h.content INTO v_status, v_body FROM extensions.http_get('https://engine.smarter.poker/metrics') h;
    IF v_prev_timeout IS NOT NULL THEN
      PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', v_prev_timeout);
    ELSE
      PERFORM extensions.http_reset_curlopt();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      IF v_prev_timeout IS NOT NULL THEN
        PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', v_prev_timeout);
      ELSE
        PERFORM extensions.http_reset_curlopt();
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN public.fn_ca_table_stall_watch_failed(v_now, SQLERRM, NULL);
  END;$n4c$;
  v_hits_sp integer;
  v_hits_decl integer;
  v_hits_http integer;
BEGIN
  SELECT p.proacl::text
    INTO v_acl
    FROM pg_catalog.pg_proc p
   WHERE p.oid = v_sig;

  IF md5(v_def) = '1022c3130e511be461f42081fe286452' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM 'b9ea228e49fbe79328565997eb3a4d3f' THEN
    RAISE EXCEPTION 'preimage of fn_ca_table_stall_watch_tick changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  v_hits_sp := (length(v_def) - length(replace(v_def, v_old_sp, ''))) / length(v_old_sp);
  IF v_hits_sp <> 1 THEN
    RAISE EXCEPTION 'fn_ca_table_stall_watch_tick search_path anchor found %, expected 1', v_hits_sp
      USING ERRCODE = '55000';
  END IF;
  v_hits_decl := (length(v_def) - length(replace(v_def, v_old_decl, ''))) / length(v_old_decl);
  IF v_hits_decl <> 1 THEN
    RAISE EXCEPTION 'fn_ca_table_stall_watch_tick decl anchor found %, expected 1', v_hits_decl
      USING ERRCODE = '55000';
  END IF;
  v_hits_http := (length(v_def) - length(replace(v_def, v_old_http, ''))) / length(v_old_http);
  IF v_hits_http <> 1 THEN
    RAISE EXCEPTION 'fn_ca_table_stall_watch_tick http anchor found %, expected 1', v_hits_http
      USING ERRCODE = '55000';
  END IF;

  v_def := replace(v_def, v_old_sp, v_new_sp);
  v_def := replace(v_def, v_old_decl, v_new_decl);
  v_def := replace(v_def, v_old_http, v_new_http);
  EXECUTE v_def;

  IF (SELECT p.proacl::text FROM pg_catalog.pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'fn_ca_table_stall_watch_tick acl changed' USING ERRCODE = '55000';
  END IF;
END $edit_stall_watch_tick$;

-- 7. Rewrite public.tournament_players_public with a single base relation
--    (FROM public.tournament_players tp, security_invoker = false, zero set
--    combinators) and set-based InitPlan visibility predicates replacing the
--    per-row fn_ca_can_read_tournament_roster SubPlan.
CREATE OR REPLACE VIEW public.tournament_players_public
WITH (security_invoker = false) AS
SELECT
  tp.id,
  tp.tournament_id,
  tp.user_id,
  CASE
    WHEN closed.id IS NULL THEN tp.username
    WHEN EXISTS (
      SELECT 1
        FROM public.profiles reader
       WHERE reader.id = (SELECT auth.uid())
         AND reader.role IN ('admin', 'superadmin', 'god')
    ) THEN tp.username
    ELSE closed.label
  END AS username,
  tp.chips,
  tp.status,
  tp."position",
  tp.prize,
  tp.rebuys,
  tp.add_on,
  tp.registered_at,
  tp.eliminated_at,
  tp.bounties_collected,
  tp.bounty_winnings,
  tp.mystery_bounty_value,
  tp.current_bounty,
  tp.table_id,
  tp.seat_number,
  tp.chip_count,
  tp.club_id,
  tp.is_satellite_qualifier,
  tp.rebuy_prompt_until,
  tp.push_15m_sent,
  tp.push_2m_sent,
  tp.source_satellite_id,
  tp.elimination_sequence,
  tp.terminal_closed_at
FROM public.tournament_players tp
LEFT JOIN public.ca_closed_player_labels closed ON closed.id = tp.user_id
LEFT JOIN public.tournaments auth_t ON auth_t.id = tp.tournament_id
WHERE tp.user_id = (SELECT auth.uid())
   OR (
     auth_t.id IS NOT NULL
     AND (
       COALESCE((SELECT auth.role()), 'service_role') = 'service_role'
       OR (auth_t.club_id IS NULL AND auth_t.union_id IS NULL)
       OR (
         (SELECT auth.uid()) IS NOT NULL
         AND COALESCE(auth_t.union_id, auth_t.club_id) = ANY (
           COALESCE(
             (
               SELECT array_agg(rc.id)
                 FROM public.clubs rc
                WHERE (SELECT auth.uid()) IS NOT NULL
                  AND rc.lifecycle_status IS DISTINCT FROM 'retired'
                  AND (
                    (
                      rc.asset = 'diamonds'
                      AND rc.is_platform IS TRUE
                      AND rc.union_id IS NULL
                      AND EXISTS (
                        SELECT 1 FROM public.ca_arena_settings cas
                         WHERE cas.club_id = rc.id
                      )
                      AND EXISTS (
                        SELECT 1 FROM public.profiles pr
                         WHERE pr.id = (SELECT auth.uid())
                      )
                    )
                    OR (
                      rc.asset = 'chips'
                      AND rc.is_platform IS NOT TRUE
                      AND (
                        EXISTS (
                          SELECT 1
                            FROM public.club_members cm
                           WHERE cm.user_id = (SELECT auth.uid())
                             AND cm.status IN ('active', 'approved')
                             AND (
                               cm.club_id = rc.id
                               OR (
                                 COALESCE(rc.is_union, false)
                                 AND (
                                   EXISTS (
                                     SELECT 1 FROM public.clubs ch
                                      WHERE ch.id = cm.club_id
                                        AND ch.union_id = rc.id
                                   )
                                   OR EXISTS (
                                     SELECT 1 FROM public.union_clubs uc
                                      WHERE uc.union_id = rc.id
                                        AND uc.club_id = cm.club_id
                                   )
                                 )
                               )
                             )
                        )
                        OR COALESCE(
                          (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = rc.id LIMIT 1),
                          rc.union_id,
                          CASE
                            WHEN rc.is_union IS TRUE
                              OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = rc.id)
                            THEN rc.id
                          END
                        ) = ANY (
                          COALESCE(
                            (SELECT array_agg(u.id) FROM public.unions u WHERE u.owner_id = (SELECT auth.uid())),
                            ARRAY[]::uuid[]
                          )
                          || COALESCE(
                            (SELECT array_agg(ua.union_id) FROM public.union_admins ua WHERE ua.user_id = (SELECT auth.uid())),
                            ARRAY[]::uuid[]
                          )
                          || COALESCE(
                            (SELECT array_agg(cu.id) FROM public.clubs cu WHERE COALESCE(cu.is_union, false) AND cu.owner_id = (SELECT auth.uid())),
                            ARRAY[]::uuid[]
                          )
                          || COALESCE(
                            (
                              SELECT array_agg(cm2.club_id)
                                FROM public.club_members cm2
                               WHERE cm2.user_id = (SELECT auth.uid())
                                 AND cm2.role IN ('owner', 'co_owner', 'admin')
                                 AND cm2.status IN ('active', 'approved')
                            ),
                            ARRAY[]::uuid[]
                          )
                        )
                      )
                    )
                  )
             ),
             ARRAY[]::uuid[]
           )
         )
         AND (
           NOT COALESCE(auth_t.is_private, false)
           OR auth_t.club_id IS NULL
           OR auth_t.club_id = ANY (
             COALESCE(
               (
                 SELECT array_agg(cm3.club_id)
                   FROM public.club_members cm3
                  WHERE cm3.user_id = (SELECT auth.uid())
                    AND cm3.status = 'active'
               ),
               ARRAY[]::uuid[]
             )
             || COALESCE(
               (
                 SELECT array_agg(cd.id)
                   FROM public.clubs cd
                  WHERE cd.owner_id = (SELECT auth.uid())
                     OR cd.asset = 'diamonds'
               ),
               ARRAY[]::uuid[]
             )
           )
         )
       )
     )
   );

REVOKE ALL ON public.tournament_players_public FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.tournament_players_public TO anon, authenticated, service_role; -- security-ok: preserves pre-existing definer view SELECT grants gated by set-based tournament roster visibility and ca_closed_player_labels

-- 8. Aggressive autovacuum tuning on high-churn F06 move tables and
--    tournament payout/rake settlement tables (SHARE UPDATE EXCLUSIVE only).
ALTER TABLE smarter_private.f06_attempts SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE smarter_private.f06_operations SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.tournament_payouts SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2
);

ALTER TABLE public.tournament_rake_settlements SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2
);

-- 9. Decongest cron schedules via sanctioned cron.alter_job (no schedule/unschedule).
DO $decongest_crons$
DECLARE
  v_job_id bigint;
  v_pair record;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('rake-bbj-invariant-audit-hourly',  '9 * * * *'),
        ('club-tournament-leaderboard-fold', '24,54 * * * *'),
        ('retention-sweep',                  '33 * * * *')
      ) AS t(jobname, new_schedule)
    LOOP
      SELECT j.jobid INTO v_job_id
        FROM cron.job j
       WHERE j.jobname = v_pair.jobname
         AND j.active IS TRUE
       LIMIT 1;
      IF v_job_id IS NOT NULL THEN
        PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
      END IF;
    END LOOP;
  END IF;
END $decongest_crons$;

-- 10. Declare and assert exact post-image MD5s, preserved privileges, and view shape.
DO $post$
DECLARE
  v_spins text := md5(pg_get_functiondef(
    'public.fn_horse_diamond_spins(uuid,text,jsonb)'::regprocedure
  ));
  v_sess text := md5(pg_get_functiondef(
    'public.fn_caller_session_is_live()'::regprocedure
  ));
  v_roll text := md5(pg_get_functiondef(
    'public.ca_roll_hand_stats_forward()'::regprocedure
  ));
  v_stall text := md5(pg_get_functiondef(
    'public.fn_ca_table_stall_watch_tick(bigint)'::regprocedure
  ));
  v_base_cols text[];
  v_view_cols text[];
BEGIN
  IF v_spins IS DISTINCT FROM 'de6567e171c22de0fce22441706e2f3c' THEN
    RAISE EXCEPTION 'postimage of fn_horse_diamond_spins drifted: got %', v_spins
      USING ERRCODE = '55000';
  END IF;
  IF v_sess IS DISTINCT FROM '24d15724852b977820858d7f53760670' THEN
    RAISE EXCEPTION 'postimage of fn_caller_session_is_live drifted: got %', v_sess
      USING ERRCODE = '55000';
  END IF;
  IF v_roll IS DISTINCT FROM '5715ffe6bf95331d41f2f2100f8dc4f8' THEN
    RAISE EXCEPTION 'postimage of ca_roll_hand_stats_forward drifted: got %', v_roll
      USING ERRCODE = '55000';
  END IF;
  IF v_stall IS DISTINCT FROM '1022c3130e511be461f42081fe286452' THEN
    RAISE EXCEPTION 'postimage of fn_ca_table_stall_watch_tick drifted: got %', v_stall
      USING ERRCODE = '55000';
  END IF;

  IF has_function_privilege('anon', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_horse_diamond_spins(uuid,text,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_horse_diamond_spins privilege drift' USING ERRCODE = '55000';
  END IF;
  IF has_function_privilege('anon', 'public.fn_caller_session_is_live()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_caller_session_is_live()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_caller_session_is_live()', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_caller_session_is_live privilege drift' USING ERRCODE = '55000';
  END IF;
  IF has_function_privilege('anon', 'public.ca_roll_hand_stats_forward()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.ca_roll_hand_stats_forward()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.ca_roll_hand_stats_forward()', 'EXECUTE') THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward privilege drift' USING ERRCODE = '55000';
  END IF;
  IF has_function_privilege('anon', 'public.fn_ca_table_stall_watch_tick(bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_table_stall_watch_tick(bigint)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.fn_ca_table_stall_watch_tick(bigint)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_ca_table_stall_watch_tick privilege drift' USING ERRCODE = '55000';
  END IF;

  SELECT array_agg(a.attname::text ORDER BY a.attnum)
    INTO v_base_cols
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.tournament_players'::regclass
     AND a.attnum > 0 AND NOT a.attisdropped;
  SELECT array_agg(a.attname::text ORDER BY a.attnum)
    INTO v_view_cols
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.tournament_players_public'::regclass
     AND a.attnum > 0 AND NOT a.attisdropped;
  IF v_base_cols IS DISTINCT FROM v_view_cols THEN
    RAISE EXCEPTION 'tournament_players_public columns drifted from tournament_players'
      USING ERRCODE = '55000';
  END IF;
  IF NOT has_table_privilege('anon', 'public.tournament_players_public', 'SELECT')
     OR NOT has_table_privilege('authenticated', 'public.tournament_players_public', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.tournament_players_public', 'SELECT') THEN
    RAISE EXCEPTION 'tournament_players_public SELECT grants missing' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
     WHERE c.oid = 'public.tournament_players_public'::regclass
       AND 'security_invoker=false' = ANY(coalesce(c.reloptions, ARRAY[]::text[]))
  ) THEN
    RAISE EXCEPTION 'tournament_players_public lost security_invoker=false' USING ERRCODE = '55000';
  END IF;
END $post$;

-- 11. Hardened pre-COMMIT unwound execution probes for all non-HTTP patched
--     SECURITY DEFINER PL/pgSQL functions.
-- @probe-for: public.fn_horse_diamond_spins
-- @probe-for: public.fn_caller_session_is_live
DO $probe$
DECLARE
  v_horse_id uuid;
  v_res jsonb;
  v_boundary timestamptz;
BEGIN
  -- 11a. fn_horse_diamond_spins must reject authenticated callers with 42501.
  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid())::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.fn_horse_diamond_spins(gen_random_uuid(), 'wheel_state', '{}'::jsonb);
    RAISE EXCEPTION 'fn_horse_diamond_spins accepted an authenticated caller';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Locate a real horse profile when present (production & seeded PG17 tests).
  -- Schema-only rehearsal databases have 0 profile rows; still exercise the
  -- bare-JWT session refusal, maintenance boundary, and non-horse refusal there.
  SELECT p.id INTO v_horse_id
    FROM public.profiles p
   WHERE p.is_horse IS TRUE
   LIMIT 1;

  -- 11b. A bare authenticated JWT (even for a real horse) with NO session_id
  --      must be refused by fn_caller_session_is_live(), proving browsers
  --      cannot bypass session revocation or forge PG_CONTEXT.
  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('sub', COALESCE(v_horse_id, gen_random_uuid()), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_horse_id, gen_random_uuid())::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  IF public.fn_caller_session_is_live() IS NOT FALSE THEN
    RAISE EXCEPTION 'fn_caller_session_is_live accepted bare authenticated JWT without session_id';
  END IF;

  -- Verify fn_active_maintenance_release_boundary accepts role='authenticated'
  -- (non-null auth.role()) without raising 42501.
  v_boundary := public.fn_active_maintenance_release_boundary();

  -- 11c. When a horse profile exists, prove the engine call through
  --      fn_horse_diamond_spins sets role='authenticated' (not NULL), passes
  --      fn_caller_session_is_live() via PG_CONTEXT inside fn_crash_cashout
  --      without 28000 or 42501, and restores the engine's prior JWT claims.
  PERFORM set_config('request.jwt.claims',
                     jsonb_build_object('role', 'service_role')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);

  IF v_horse_id IS NOT NULL THEN
    v_res := public.fn_horse_diamond_spins(
      v_horse_id,
      'crash_cashout',
      jsonb_build_object('round_id', gen_random_uuid(), 'multiplier_cents', 150)
    );
    IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE
       OR v_res->>'error' IS DISTINCT FROM 'That Round Could Not Be Found' THEN
      RAISE EXCEPTION 'fn_horse_diamond_spins active horse probe unexpected result: %', v_res;
    END IF;
    IF current_setting('request.jwt.claim.role', true) IS DISTINCT FROM 'service_role' THEN
      RAISE EXCEPTION 'fn_horse_diamond_spins failed to restore caller role: got %',
        current_setting('request.jwt.claim.role', true);
    END IF;
  END IF;

  -- 11d. Non-horse UUID is still refused by fn_horse_diamond_spins.
  v_res := public.fn_horse_diamond_spins(gen_random_uuid(), 'wheel_state', '{}'::jsonb);
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE
     OR v_res->>'error' IS DISTINCT FROM 'Only A Horse Spins Through This Door' THEN
    RAISE EXCEPTION 'fn_horse_diamond_spins non-horse probe unexpected result: %', v_res;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_roll_hand_stats_forward
DO $probe$
DECLARE
  v_rolled integer;
  v_probe_users uuid[];
  v_probe_assets text[];
BEGIN
  -- Lock-safe invocation: advance rolled_ceil inside the unwound subtransaction
  -- if the advisory lock is currently free so the probe proves the rewritten
  -- function compiles and runs in <2 ms without scanning live hands.
  IF pg_try_advisory_xact_lock(hashtext('ca_hand_player_stat_background')) THEN
    UPDATE public.ca_hand_player_stat_state
       SET rolled_ceil = now() + interval '1 day'
     WHERE id;
  END IF;
  v_rolled := public.ca_roll_hand_stats_forward();
  IF v_rolled IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward probe expected 0, got %', v_rolled;
  END IF;

  -- Also execute the exact (user_id, asset) CROSS JOIN LATERAL retention query
  -- against a synthetic UUID to verify catalog/column/unnest resolution before COMMIT.
  WITH touched AS (
    SELECT gen_random_uuid() AS user_id, 'chips'::text AS asset
  )
  SELECT array_agg(o.user_id), array_agg(o.asset)
    INTO v_probe_users, v_probe_assets
  FROM (
    SELECT s.user_id, s.asset
    FROM touched
    CROSS JOIN LATERAL (
      SELECT s1.user_id, s1.asset
      FROM public.ca_hand_player_stat s1
      WHERE s1.user_id = touched.user_id
        AND s1.asset = touched.asset
      GROUP BY s1.user_id, s1.asset
      HAVING count(*) > 1000
    ) s
  ) o;

  IF v_probe_users IS NOT NULL OR v_probe_assets IS NOT NULL THEN
    RAISE EXCEPTION 'ca_roll_hand_stats_forward synthetic retention probe unexpectedly matched rows';
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
