-- 20261221140208_attention_four_orphaned_checks_digest_proof_and_test_week_winddown.sql
--
-- ROOT-CAUSE FIXES AND HARDENING FOR THE 2026-12-21 NEEDS-YOUR-ATTENTION (4) SET:
--
-- 1. public.fn_ca_orphaned_checks() & public.ca_check_sweep_exemptions
--    (drift incident 6d2f6169-6678-4af3-a671-75290f3cff6d, 1 drift incidents are
--    open past their deadline):
--    WHY IT BROKE: On 2026-12-21 03:23Z World Hub installed interactive test-inbox
--    RPC public.run_inbox_delivery_check(p_user uuid, p_operation uuid)
--    (pages/api/notifications/attention.js, service_role only). At 06:18Z
--    fn_ca_orphaned_checks() matched `_check$` and checked identity arguments for
--    `(p_actor|p_op_id|p_case_id|p_request_id|p_value|p_session_id)` - omitting
--    `p_operation` and `p_user` - so it misclassified a per-user interactive door
--    as an unscheduled fleet-wide sweep.
--    FIX: Broaden the per-request door argument rule in fn_ca_orphaned_checks()
--    to `(p_actor|p_op_id|p_operation|p_user|p_case_id|p_request_id|p_value|p_session_id)`,
--    record an explicit audit-trail exemption for `run_inbox_delivery_check` in
--    public.ca_check_sweep_exemptions, and close open fn_ca_orphaned_checks_watch
--    drift 6d2f6169 once fn_ca_orphaned_checks() returns zero rows.
--
-- 2. smarter_private.commander_test_week_tick()
--    (Club Commander rooms: 1 event needs result review; 2 rooms open over 20 hours):
--    WHY IT BROKE: commander_test_week_tick() auto-started "10PM Late Night Hyper NLH",
--    refreshed 6 synthetic cash games / 40 sessions / 40 seats, and called
--    fn_commander_open_day ('Commander test week daily auto-open') on pilot/test
--    venues 1996 and 3710, then hit `IF v_now > TIMESTAMPTZ '2026-12-20 06:00:00+00'`
--    and returned `'test_week_ended'` without winding down the synthetic state it
--    had just opened.
--    FIX: On post-cutoff ticks (`v_now > TIMESTAMPTZ '2026-12-20 06:00:00+00'`),
--    perform a fast EXISTS check; if unretired `commander-test-week-20261210`
--    tournaments, cash games, sessions, seats, or `Commander test week daily auto-open`
--    open-room flags remain on venues 1996 or 3710, atomically complete/close them
--    before returning `'test_week_ended'`, then execute once on install.
--
-- 3. public.fn_sp_daily_digest(date,boolean)
--    (65 production verification checks failed on 2026-12-20 - Recorded Alert;
--    Assignment Unconfirmed):
--    WHY IT BROKE: fn_sp_digest_failed_production_checks emits `dispatch: false`
--    (no `alert_event_id`), and fn_sp_daily_digest had live proof branches for
--    `deploy_failed`, `rake_rollup_mismatch`, `critical_alert_rising`, and
--    `drift_past_deadline`, but none for `production_check_failed` - stranding it
--    in `WHEN NOT (it ? 'alert_event_id') THEN 'tracked'` with `resolution: NULL`.
--    FIX: Add `check_group` lateral proof reading public.ca_production_check_outcomes
--    after each check's last failure on `v_day`: report `'recovered'` when every
--    failed check type passed on its latest recorded run (never `'fixed'` without
--    verified investigation), or `'not_picked_up'` naming how many passed vs still
--    failing or not yet rerun.
--
-- 4. smarter_private.fn_player_rake_share_calendar_cents(uuid,timestamptz,timestamptz,text)
--    & public.ca_player_rake_stats_calendar(uuid,integer,text,text)
--    (client_error_events 57014 statement timeouts on rake calendar reads):
--    WHY IT BROKE: ca_player_rake_stats_calendar evaluated a per-row `clubs` subquery
--    across lifetime cash `ca_hand_facts` rows and unconditionally called
--    `fn_player_rake_share_calendar_cents`, whose `MATERIALIZED` CTE chain scanned
--    `cash_participant_funding_receipts` even when the caller had zero rows in
--    `smarter_private.player_rake_share_rules`.
--    FIX: Short-circuit `fn_player_rake_share_calendar_cents` when the player has
--    no matching `player_rake_share_rules` row (benefiting both
--    `ca_player_rake_stats_calendar` and `ca_player_rake_stats_calendar_by_club`),
--    and pre-fetch diamond club IDs once in `ca_player_rake_stats_calendar`.
--
-- @replaces-md5: public.fn_ca_orphaned_checks()=017f27b1667e17a378553ff7cc7b5b98
-- @replaces-md5: public.fn_sp_daily_digest(date,boolean)=63ae70fc2ec79c5cb5cff86fa337b1ce
-- @replaces-md5: smarter_private.commander_test_week_tick()=80b6ea43bf5e168076d5e569d093465b
-- @replaces-md5: public.ca_player_rake_stats_calendar(uuid,integer,text,text)=e18523d6e81f65020d0c069f4ee04b08
-- @replaces-md5: smarter_private.fn_player_rake_share_calendar_cents(uuid,timestamptz,timestamptz,text)=231e88d29189919ba19bcf2d8d2bafa0
-- @probe-exempt: public.fn_sp_daily_digest executes full-day report subqueries (including fn_ca_promo_daily_digest) that exceed the 8 s ordinary migration transaction timeout; verified by exact post-image MD5 and post-install readback
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) = '9effd24ddff26ae0a24664395080de17' AND md5(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure)) = '1cdddd36965dee245a4422df6d440b84' AND md5(pg_get_functiondef('smarter_private.commander_test_week_tick()'::regprocedure)) = '53cc3e00354ce095bcf188b987265634' AND md5(pg_get_functiondef('public.ca_player_rake_stats_calendar(uuid,integer,text,text)'::regprocedure)) = '4a4622f8fac091fe37d1498689f57f95' AND md5(pg_get_functiondef('smarter_private.fn_player_rake_share_calendar_cents(uuid,timestamptz,timestamptz,text)'::regprocedure)) = '6dff87f41b0ff534beb231285177639e' AND EXISTS (SELECT 1 FROM public.ca_check_sweep_exemptions WHERE proname = 'run_inbox_delivery_check') AND (NOT EXISTS (SELECT 1 FROM cron.job LIMIT 1) OR (NOT EXISTS (SELECT 1 FROM public.fn_ca_orphaned_checks()) AND NOT EXISTS (SELECT 1 FROM public.ca_drift_incidents WHERE source = 'fn_ca_orphaned_checks_watch' AND resolved_at IS NULL))) AND NOT EXISTS (SELECT 1 FROM public.commander_tournaments WHERE status IN ('running', 'paused', 'final_table') AND settings->>'test_batch' = 'commander-test-week-20261210') AND NOT EXISTS (SELECT 1 FROM public.commander_games WHERE status IN ('running', 'breaking') AND settings->>'test_batch' = 'commander-test-week-20261210') AND NOT EXISTS (SELECT 1 FROM public.commander_venue_settings WHERE venue_id IN (1996, 3710) AND room_open IS TRUE AND desk_customization->'tc_config'->'last_open_day'->>'notes' = 'Commander test week daily auto-open'))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
SET LOCAL timezone = 'UTC';

-- 1. Preimage guards across all five functions before any mutation.
DO $preimage_guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) <> '017f27b1667e17a378553ff7cc7b5b98' THEN
    RAISE EXCEPTION 'fn_ca_orphaned_checks pre-image drifted; merge newer body first' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure)) <> '63ae70fc2ec79c5cb5cff86fa337b1ce' THEN
    RAISE EXCEPTION 'fn_sp_daily_digest pre-image drifted; merge newer body first' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.commander_test_week_tick()'::regprocedure)) <> '80b6ea43bf5e168076d5e569d093465b' THEN
    RAISE EXCEPTION 'commander_test_week_tick pre-image drifted; merge newer body first' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.ca_player_rake_stats_calendar(uuid,integer,text,text)'::regprocedure)) <> 'e18523d6e81f65020d0c069f4ee04b08' THEN
    RAISE EXCEPTION 'ca_player_rake_stats_calendar pre-image drifted; merge newer body first' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.fn_player_rake_share_calendar_cents(uuid,timestamptz,timestamptz,text)'::regprocedure)) <> '231e88d29189919ba19bcf2d8d2bafa0' THEN
    RAISE EXCEPTION 'fn_player_rake_share_calendar_cents pre-image drifted; merge newer body first' USING ERRCODE = '55000';
  END IF;
END
$preimage_guard$;

-- 2. public.fn_ca_orphaned_checks() + exemption + watch remeasure
CREATE OR REPLACE FUNCTION public.fn_ca_orphaned_checks()
 RETURNS TABLE(proname text, args text, why text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH sweep AS (
    SELECT COALESCE(
      (SELECT pg_get_functiondef(p.oid)
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname='public' AND p.proname='fn_ca_conservation_sweep'
        LIMIT 1), '') AS body
  ),
  candidates AS (
    SELECT p.oid AS oid, p.proname::text AS pn,
           pg_get_function_identity_arguments(p.oid) AS ar
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.prokind = 'f'
       AND p.prorettype <> 'trigger'::regtype
       AND p.proname ~ '(conservation|_check$|_audit$|_watch$|integrity)'
       AND p.proname NOT LIKE '%selftest%'
       /* Non-Club-Arena product RPC prefixes (World Hub Trivia, Poker Near Me)
          share the public schema but are not Club Arena chip-ledger sweeps
          (2026-11-25: trivia_integrity_review_queue_v1 and
          trivia_record_integrity_signal_v1 falsely opened drift a1fb53c2). */
       AND p.proname !~ '^(trivia_|pnm_)'
       /* Club Commander product RPCs share the public schema (like trivia_ and
          pnm_) for live brick-and-mortar room operations, not Club Arena
          chip-ledger sweeps (2026-12-12: commander_floor_sandbox_audit opened
          drift 5725b8a4). */
       AND p.proname !~ '^commander_'
       /* A VERSIONED APP RPC IS A DOOR (2026-12-11). A name ending in
          _v<digits> is a World Hub API contract the app calls
          (reward_integrity_snapshot_v1 opened drift e1bedf07). Club Arena
          checks carry fn_, so an fn_ check stays monitored even if versioned. */
       AND (p.proname LIKE 'fn\_%' OR p.proname !~ '_v[0-9]+$')
       /* A DOOR IS NOT A CHECK. A function taking an actor, an op/operation id,
          a target user, a case id, a request id, a supplied value or a session
          id is an app-called RPC or per-player helper, not a fleet-wide
          scheduled sweep (2026-12-21: run_inbox_delivery_check(p_user, p_operation)
          opened drift 6d2f6169). */
       AND pg_get_function_identity_arguments(p.oid) !~ '\y(p_actor|p_op_id|p_operation|p_user|p_case_id|p_request_id|p_value|p_session_id)'
       /* AN INTERACTIVE SESSION-GATED RPC IS A DOOR, NOT A SWEEP (2026-12-12).
          An authenticated-executable RPC that invokes fn_caller_session_is_live()
          is a browser/operator door requiring a live caller session (20261211015845),
          not a service_role scheduled sweep (fn_ca_integrity_review_queue and
          fn_ca_integrity_escalate_pair opened drift 5725b8a4). Requiring
          authenticated EXECUTE keeps service_role posture audits monitored. */
       AND NOT (
         has_function_privilege('authenticated', p.oid, 'EXECUTE')
         AND p.prosrc ~ 'fn_caller_session_is_live\s*\('
       )
  )
  SELECT c.pn, c.ar,
         'exists but nothing runs it: no cron entry, not called by fn_ca_conservation_sweep, and no exemption reason'
    FROM candidates c, sweep s
   WHERE NOT EXISTS (SELECT 1 FROM cron.job j WHERE j.command LIKE '%' || c.pn || '%')
     /* A CHECK ANOTHER FUNCTION CALLS IS RUN. The weekly cascade calls
        fn_union_settlement_conservation_assert between its rounds; nothing
        in cron names it, and it is not orphaned. */
     AND NOT EXISTS (SELECT 1 FROM pg_proc q JOIN pg_namespace qn ON qn.oid = q.pronamespace
                      WHERE qn.nspname = 'public' AND q.oid <> c.oid
                        AND q.prosrc LIKE '%' || c.pn || '%')
     AND position(c.pn IN s.body) = 0
     AND NOT EXISTS (SELECT 1 FROM public.ca_check_sweep_exemptions e WHERE e.proname = c.pn)
   ORDER BY 1;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_orphaned_checks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_orphaned_checks() TO service_role;

INSERT INTO public.ca_check_sweep_exemptions (proname, reason)
VALUES (
  'run_inbox_delivery_check',
  'World Hub interactive test-notification door (pages/api/notifications/attention.js, service_role only, takes p_user and p_operation); delivers one user-requested inbox check, not a scheduled Club Arena sweep'
)
ON CONFLICT (proname) DO NOTHING;

DO $close_verified_orphan_drift$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job LIMIT 1)
     AND NOT EXISTS (SELECT 1 FROM public.fn_ca_orphaned_checks()) THEN
    UPDATE public.ca_drift_incidents
       SET status = 'resolved',
           closure_basis = 'verified_remeasured',
           resolved_at = now(),
           root_cause = 'World Hub migration 20261221032302 installed interactive door public.run_inbox_delivery_check(p_user uuid, p_operation uuid); fn_ca_orphaned_checks() omitted p_user and p_operation from its per-request door argument rule',
           correction_ref = 'migration 20261221140208: fn_ca_orphaned_checks() excludes p_user/p_operation doors and returns zero orphaned functions',
           resolution = 'fn_ca_orphaned_checks() broadened to exclude p_user and p_operation per-request doors, run_inbox_delivery_check recorded in ca_check_sweep_exemptions, and fn_ca_orphaned_checks() verified empty'
     WHERE source = 'fn_ca_orphaned_checks_watch'
       AND resolved_at IS NULL;
  END IF;
END
$close_verified_orphan_drift$;

-- 3. smarter_private.commander_test_week_tick(): post-cutoff wind-down of synthetic test-week state
CREATE OR REPLACE FUNCTION smarter_private.commander_test_week_tick()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := now();
  v_today_et text := to_char(now() AT TIME ZONE 'America/New_York', 'YYYY-MM-DD');
  v_venue integer;
  v_cur_bdate text;
  v_cashier_staff_id uuid;
  v_t record;
  v_old record;
  v_entry_count integer;
  v_target_count integer;
  v_needed integer;
  v_tables_needed integer;
  v_tbl_ids uuid[];
  v_tbl_nums integer[];
  v_tbl_counts integer[];
  v_e record;
  v_idx integer;
  v_t_idx integer;
  v_seat_num integer;
  v_dealer_id uuid;
  v_opened integer := 0;
  v_started integer := 0;
  v_completed integer := 0;
  v_added_entries integer := 0;
  v_refreshed_games integer := 0;
  v_closed_games integer := 0;
  v_closed_rooms integer := 0;
BEGIN
  -- Strict self-expiring safety window: auto-stops after Saturday Dec 19, 2026 10 PM ET cycle completes.
  -- If synthetic commander-test-week-20261210 tournaments, cash games, sessions, seats, or auto-opened
  -- room days remain open after the cutoff, wind them down once so pilot rooms do not sit open forever.
  IF v_now > TIMESTAMPTZ '2026-12-20 06:00:00+00' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.commander_tournaments
       WHERE venue_id IN (1996, 3710)
         AND status IN ('scheduled', 'registration', 'running', 'paused', 'final_table')
         AND settings->>'test_batch' = 'commander-test-week-20261210'
    ) AND NOT EXISTS (
      SELECT 1 FROM public.commander_games
       WHERE venue_id IN (1996, 3710)
         AND status <> 'closed'
         AND settings->>'test_batch' = 'commander-test-week-20261210'
    ) AND NOT EXISTS (
      SELECT 1 FROM public.commander_venue_settings
       WHERE venue_id IN (1996, 3710)
         AND (room_open IS TRUE OR (room_open IS NULL AND desk_customization->'tc_config'->>'room_status' ILIKE 'open'))
         AND desk_customization->'tc_config'->'last_open_day'->>'notes' = 'Commander test week daily auto-open'
    ) THEN
      RETURN jsonb_build_object('ok', true, 'skipped', 'test_week_ended');
    END IF;

    IF NOT pg_try_advisory_xact_lock(hashtext('commander-test-week-tick')) THEN
      RETURN jsonb_build_object('ok', true, 'skipped', 'locked');
    END IF;

    FOREACH v_venue IN ARRAY ARRAY[1996, 3710] LOOP
      -- 1a. Complete any running/paused/final_table test-batch tournaments and free their tables/dealers.
      FOR v_old IN
        SELECT * FROM public.commander_tournaments
         WHERE venue_id = v_venue
           AND status IN ('running', 'paused', 'final_table')
           AND settings->>'test_batch' = 'commander-test-week-20261210'
         ORDER BY actual_start NULLS FIRST
      LOOP
        WITH ranked AS (
          SELECT id, row_number() OVER (ORDER BY COALESCE(current_chips, 0) DESC, id) AS rn
            FROM public.commander_tournament_entries
           WHERE tournament_id = v_old.id
             AND status IN ('registered', 'seated', 'active')
        )
        UPDATE public.commander_tournament_entries e
           SET status = CASE WHEN r.rn = 1 THEN 'winner' ELSE 'eliminated' END,
               finish_position = r.rn,
               eliminated_at = CASE WHEN r.rn = 1 THEN NULL ELSE v_now END,
               table_number = NULL,
               seat_number = NULL
          FROM ranked r
         WHERE e.id = r.id;

        WITH released_tables AS (
          UPDATE public.commander_tables
             SET tournament_id = NULL,
                 mode = 'inactive',
                 table_purpose = NULL,
                 status = 'available',
                 game_type = NULL,
                 stakes = NULL,
                 assigned_at = NULL,
                 occupied_seats = 0,
                 player_count = 0
           WHERE venue_id = v_venue
             AND tournament_id = v_old.id
           RETURNING id
        ), ended_rot AS (
          UPDATE public.commander_dealer_rotations
             SET ended_at = v_now
           WHERE venue_id = v_venue
             AND ended_at IS NULL
             AND table_id IN (SELECT id FROM released_tables)
           RETURNING dealer_id
        )
        UPDATE public.commander_dealers
           SET current_status = 'available', break_started_at = NULL
         WHERE venue_id = v_venue
           AND id IN (SELECT dealer_id FROM ended_rot);

        UPDATE public.commander_tournaments
           SET status = 'completed',
               ended_at = COALESCE(ended_at, v_now),
               late_reg_open = false,
               tables_remaining = 0,
               settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{clock_state}', 'null'::jsonb),
               updated_at = v_now
         WHERE id = v_old.id;

        v_completed := v_completed + 1;
      END LOOP;

      -- 1b. Cancel any future scheduled/registration test-batch tournaments left queued after test week.
      UPDATE public.commander_tournaments
         SET status = 'cancelled',
             ended_at = COALESCE(ended_at, v_now),
             late_reg_open = false,
             updated_at = v_now
       WHERE venue_id = v_venue
         AND status IN ('scheduled', 'registration')
         AND settings->>'test_batch' = 'commander-test-week-20261210';

      -- 2. Wind down non-closed test-batch cash games, their tables, dealer rotations, sessions, and seats.
      SELECT array_agg(DISTINCT t.id), array_agg(DISTINCT t.table_number)
        INTO v_tbl_ids, v_tbl_nums
        FROM public.commander_games g
        LEFT JOIN public.commander_tables t
          ON t.venue_id = v_venue
         AND (t.id = g.table_id OR t.current_game_id = g.id)
       WHERE g.venue_id = v_venue
         AND g.status <> 'closed'
         AND g.settings->>'test_batch' = 'commander-test-week-20261210'
         AND t.id IS NOT NULL;

      IF array_length(v_tbl_ids, 1) >= 1 THEN
        WITH ended_rot AS (
          UPDATE public.commander_dealer_rotations
             SET ended_at = v_now
           WHERE venue_id = v_venue
             AND ended_at IS NULL
             AND (
               table_id = ANY(v_tbl_ids)
               OR game_id IN (
                 SELECT id FROM public.commander_games
                  WHERE venue_id = v_venue
                    AND status <> 'closed'
                    AND settings->>'test_batch' = 'commander-test-week-20261210'
               )
             )
           RETURNING dealer_id
        )
        UPDATE public.commander_dealers
           SET current_status = 'available', break_started_at = NULL
         WHERE venue_id = v_venue
           AND id IN (SELECT dealer_id FROM ended_rot WHERE dealer_id IS NOT NULL);

        UPDATE public.commander_table_sessions
           SET status = 'ended',
               ended_at = COALESCE(ended_at, v_now),
               updated_at = v_now
         WHERE venue_id = v_venue
           AND table_number = ANY(v_tbl_nums)
           AND status IN ('active', 'paused', 'meal_break');

        UPDATE public.commander_table_seats
           SET status = 'empty',
               player_name = NULL,
               member_id = NULL,
               seated_at = NULL,
               away_status = NULL,
               away_since = NULL,
               missed_blinds = 0,
               current_chips = NULL,
               last_chip_count_at = NULL
         WHERE venue_id = v_venue
           AND table_number = ANY(v_tbl_nums)
           AND status <> 'empty';
      END IF;

      UPDATE public.commander_seats
         SET status = 'empty',
             player_id = NULL,
             player_name = NULL
       WHERE game_id IN (
         SELECT id FROM public.commander_games
          WHERE venue_id = v_venue
            AND status <> 'closed'
            AND settings->>'test_batch' = 'commander-test-week-20261210'
       )
         AND status <> 'empty';

      UPDATE public.commander_games
         SET status = 'closed',
             closed_at = COALESCE(closed_at, v_now),
             current_players = 0
       WHERE venue_id = v_venue
         AND status <> 'closed'
         AND settings->>'test_batch' = 'commander-test-week-20261210';
      GET DIAGNOSTICS v_idx = ROW_COUNT;
      v_closed_games := v_closed_games + v_idx;

      IF array_length(v_tbl_ids, 1) >= 1 THEN
        UPDATE public.commander_tables
           SET status = 'available',
               current_game_id = NULL,
               tournament_id = NULL,
               mode = 'inactive',
               table_purpose = NULL,
               game_type = NULL,
               stakes = NULL,
               occupied_seats = 0,
               player_count = 0
         WHERE id = ANY(v_tbl_ids);
      END IF;

      -- 3. Close the venue day if it was opened by the test-week auto-runner and no real play is active.
      IF NOT EXISTS (
        SELECT 1 FROM public.commander_tournaments
         WHERE venue_id = v_venue AND status IN ('running', 'paused', 'final_table')
      ) AND NOT EXISTS (
        SELECT 1 FROM public.commander_games
         WHERE venue_id = v_venue AND status IN ('running', 'breaking')
      ) AND NOT EXISTS (
        SELECT 1 FROM public.commander_table_sessions
         WHERE venue_id = v_venue AND status IN ('active', 'paused', 'meal_break')
      ) THEN
        UPDATE public.commander_table_seats
           SET status = 'empty',
               player_name = NULL,
               member_id = NULL,
               seated_at = NULL,
               away_status = NULL,
               away_since = NULL,
               missed_blinds = 0,
               current_chips = NULL,
               last_chip_count_at = NULL
         WHERE venue_id = v_venue
           AND status <> 'empty'
           AND EXISTS (
             SELECT 1 FROM public.commander_venue_settings vs
              WHERE vs.venue_id = v_venue
                AND vs.desk_customization->'tc_config'->'last_open_day'->>'notes' = 'Commander test week daily auto-open'
           );

        UPDATE public.commander_venue_settings
           SET room_open = false,
               desk_customization = jsonb_set(
                 COALESCE(desk_customization, '{}'::jsonb),
                 '{tc_config,room_status}',
                 '"closed"'::jsonb,
                 true
               ),
               updated_at = v_now
         WHERE venue_id = v_venue
           AND (room_open IS TRUE OR (room_open IS NULL AND desk_customization->'tc_config'->>'room_status' ILIKE 'open'))
           AND desk_customization->'tc_config'->'last_open_day'->>'notes' = 'Commander test week daily auto-open';
        GET DIAGNOSTICS v_idx = ROW_COUNT;
        v_closed_rooms := v_closed_rooms + v_idx;
      END IF;
    END LOOP;

    RETURN jsonb_build_object(
      'ok', true,
      'skipped', 'test_week_ended',
      'wound_down_at', v_now,
      'completed_tournaments', v_completed,
      'closed_games', v_closed_games,
      'closed_rooms', v_closed_rooms
    );
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtext('commander-test-week-tick')) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'locked');
  END IF;

  FOREACH v_venue IN ARRAY ARRAY[1996, 3710] LOOP
    -- 1. Keep Open Day business_date current in venue timezone (America/New_York)
    SELECT desk_customization->'tc_config'->'last_open_day'->>'business_date'
      INTO v_cur_bdate
      FROM public.commander_venue_settings
     WHERE venue_id = v_venue;

    IF v_cur_bdate IS DISTINCT FROM v_today_et THEN
      PERFORM public.fn_commander_open_day(
        v_venue,
        jsonb_build_object(
          'business_date', v_today_et,
          'opened_at', to_char((v_now - interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
          'opened_by', '47965354-0e56-43ef-931c-ddaab82af765',
          'opened_by_name', CASE WHEN v_venue = 1996 THEN 'DAN BEKAVAC' ELSE 'Daniel Bekavac' END,
          'opening_bank', 1000,
          'operation_id', gen_random_uuid()::text,
          'verified_staff', true,
          'verified_promos', true,
          'verified_devices', true,
          'notes', 'Commander test week daily auto-open'
        ),
        '47965354-0e56-43ef-931c-ddaab82af765'::uuid
      );
    END IF;

    -- 2. Keep the 3 live cash games fresh for /api/games/live (24h LIVE_FRESH_MS window)
    UPDATE public.commander_games
       SET created_at = v_now
     WHERE venue_id = v_venue
       AND status = 'running'
       AND settings->>'test_batch' = 'commander-test-week-20261210'
       AND created_at < v_now - interval '18 hours';
    v_refreshed_games := v_refreshed_games + FOUND::integer;

    SELECT id INTO v_cashier_staff_id
      FROM public.commander_staff
     WHERE venue_id = v_venue AND is_active = true
     ORDER BY CASE role WHEN 'cashier' THEN 1 WHEN 'manager' THEN 2 ELSE 3 END
     LIMIT 1;

    -- 3. Auto-open registration & ensure varied 12-20 players registered for tournaments starting within 65 min
    FOR v_t IN
      SELECT * FROM public.commander_tournaments
       WHERE venue_id = v_venue
         AND status = 'scheduled'
         AND settings->>'test_batch' = 'commander-test-week-20261210'
         AND settings->>'auto_schedule' = 'true'
         AND scheduled_start <= v_now + interval '65 minutes'
         AND scheduled_start > v_now
       ORDER BY scheduled_start
    LOOP
      UPDATE public.commander_tournaments
         SET status = 'registration',
             registration_opens = COALESCE(registration_opens, v_now),
             late_reg_open = true,
             updated_at = v_now
       WHERE id = v_t.id;
      v_opened := v_opened + 1;

      v_target_count := 12 + (abs(hashtext(v_t.id::text || ':cnt')) % 9);

      SELECT count(*) INTO v_entry_count
        FROM public.commander_tournament_entries
       WHERE tournament_id = v_t.id
         AND status IN ('registered', 'seated', 'active');

      v_needed := GREATEST(0, v_target_count - v_entry_count);
      IF v_needed > 0 THEN
        INSERT INTO public.commander_tournament_entries (
          tournament_id, player_id, player_name, registration_method,
          status, current_chips, payment_method, cashier_staff_id, metadata
        )
        SELECT
          v_t.id,
          m.user_id,
          trim(concat_ws(' ', m.first_name, m.last_name)),
          'app',
          'registered',
          v_t.starting_chips,
          'cash',
          v_cashier_staff_id,
          jsonb_build_object('member_id', m.id, 'test_batch', 'commander-test-week-20261210', 'auto_registered', true)
        FROM public.commander_members m
        WHERE m.venue_id = v_venue
          AND m.membership_status = 'active'
          AND m.member_type = 'player'
          AND NOT EXISTS (
            SELECT 1 FROM public.commander_table_sessions s
             WHERE s.venue_id = v_venue AND s.member_id = m.id AND s.status IN ('active', 'paused', 'meal_break')
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.commander_tournament_entries e
             WHERE e.tournament_id = v_t.id
               AND e.status NOT IN ('cancelled', 'eliminated')
               AND (e.player_id = m.user_id OR e.metadata->>'member_id' = m.id::text)
          )
        ORDER BY md5(m.id::text || v_t.id::text)
        LIMIT v_needed;
        GET DIAGNOSTICS v_idx = ROW_COUNT;
        v_added_entries := v_added_entries + v_idx;
      END IF;
    END LOOP;

    -- 4. Auto-start any due auto-schedule tournament (scheduled_start <= now)
    FOR v_t IN
      SELECT * FROM public.commander_tournaments
       WHERE venue_id = v_venue
         AND status IN ('scheduled', 'registration')
         AND settings->>'test_batch' = 'commander-test-week-20261210'
         AND settings->>'auto_schedule' = 'true'
         AND scheduled_start <= v_now
       ORDER BY scheduled_start
       LIMIT 1
    LOOP
      FOR v_old IN
        SELECT * FROM public.commander_tournaments
         WHERE venue_id = v_venue
           AND status IN ('running', 'paused', 'final_table')
           AND settings->>'test_batch' = 'commander-test-week-20261210'
           AND settings->>'auto_schedule' = 'true'
         ORDER BY actual_start NULLS FIRST
      LOOP
        WITH ranked AS (
          SELECT id, row_number() OVER (ORDER BY COALESCE(current_chips, 0) DESC, id) AS rn
            FROM public.commander_tournament_entries
           WHERE tournament_id = v_old.id
             AND status IN ('registered', 'seated', 'active')
        )
        UPDATE public.commander_tournament_entries e
           SET status = CASE WHEN r.rn = 1 THEN 'winner' ELSE 'eliminated' END,
               finish_position = r.rn,
               eliminated_at = CASE WHEN r.rn = 1 THEN NULL ELSE v_now END,
               table_number = NULL,
               seat_number = NULL
          FROM ranked r
         WHERE e.id = r.id;

        WITH released_tables AS (
          UPDATE public.commander_tables
             SET tournament_id = NULL,
                 mode = 'inactive',
                 table_purpose = NULL,
                 status = 'available',
                 game_type = NULL,
                 stakes = NULL,
                 assigned_at = NULL,
                 occupied_seats = 0,
                 player_count = 0
           WHERE venue_id = v_venue
             AND tournament_id = v_old.id
           RETURNING id
        ), ended_rot AS (
          UPDATE public.commander_dealer_rotations
             SET ended_at = v_now
           WHERE venue_id = v_venue
             AND ended_at IS NULL
             AND table_id IN (SELECT id FROM released_tables)
           RETURNING dealer_id
        )
        UPDATE public.commander_dealers
           SET current_status = 'available', break_started_at = NULL
         WHERE venue_id = v_venue
           AND id IN (SELECT dealer_id FROM ended_rot);

        UPDATE public.commander_tournaments
           SET status = 'completed',
               ended_at = v_now,
               late_reg_open = false,
               tables_remaining = 0,
               settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{clock_state}', 'null'::jsonb),
               updated_at = v_now
         WHERE id = v_old.id;

        v_completed := v_completed + 1;
      END LOOP;

      v_target_count := 12 + (abs(hashtext(v_t.id::text || ':cnt')) % 9);

      SELECT count(*) INTO v_entry_count
        FROM public.commander_tournament_entries
       WHERE tournament_id = v_t.id
         AND status IN ('registered', 'seated', 'active');

      v_needed := GREATEST(0, v_target_count - v_entry_count);
      IF v_needed > 0 THEN
        INSERT INTO public.commander_tournament_entries (
          tournament_id, player_id, player_name, registration_method,
          status, current_chips, payment_method, cashier_staff_id, metadata
        )
        SELECT
          v_t.id,
          m.user_id,
          trim(concat_ws(' ', m.first_name, m.last_name)),
          'app',
          'registered',
          v_t.starting_chips,
          'cash',
          v_cashier_staff_id,
          jsonb_build_object('member_id', m.id, 'test_batch', 'commander-test-week-20261210', 'auto_registered', true)
        FROM public.commander_members m
        WHERE m.venue_id = v_venue
          AND m.membership_status = 'active'
          AND m.member_type = 'player'
          AND NOT EXISTS (
            SELECT 1 FROM public.commander_table_sessions s
             WHERE s.venue_id = v_venue AND s.member_id = m.id AND s.status IN ('active', 'paused', 'meal_break')
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.commander_tournament_entries e
             WHERE e.tournament_id = v_t.id
               AND e.status NOT IN ('cancelled', 'eliminated')
               AND (e.player_id = m.user_id OR e.metadata->>'member_id' = m.id::text)
          )
        ORDER BY md5(m.id::text || v_t.id::text)
        LIMIT v_needed;
        GET DIAGNOSTICS v_idx = ROW_COUNT;
        v_added_entries := v_added_entries + v_idx;
      END IF;

      SELECT count(*) INTO v_entry_count
        FROM public.commander_tournament_entries
       WHERE tournament_id = v_t.id
         AND status IN ('registered', 'seated', 'active');

      v_tables_needed := GREATEST(2, CEIL(v_entry_count / 9.0)::integer);

      SELECT array_agg(id ORDER BY table_number), array_agg(table_number ORDER BY table_number)
        INTO v_tbl_ids, v_tbl_nums
        FROM (
          SELECT id, table_number
            FROM public.commander_tables
           WHERE venue_id = v_venue
             AND table_number >= 4
             AND mode <> 'cash'
             AND tournament_id IS NULL
             AND status = 'available'
           ORDER BY table_number
           LIMIT v_tables_needed
        ) sub;

      IF array_length(v_tbl_ids, 1) >= 1 THEN
        UPDATE public.commander_tables
           SET tournament_id = v_t.id,
               mode = 'tournament',
               table_purpose = 'tournament',
               status = 'in_use',
               game_type = 'nlh',
               stakes = 'Tournament',
               assigned_at = v_now
         WHERE id = ANY(v_tbl_ids);

        v_tbl_counts := array_fill(0, ARRAY[array_length(v_tbl_ids, 1)]);
        v_idx := 0;
        FOR v_e IN
          SELECT id FROM public.commander_tournament_entries
           WHERE tournament_id = v_t.id
             AND status IN ('registered', 'seated', 'active')
             AND (table_number IS NULL OR seat_number IS NULL)
           ORDER BY md5(id::text)
        LOOP
          v_idx := v_idx + 1;
          v_t_idx := ((v_idx - 1) % array_length(v_tbl_nums, 1)) + 1;
          v_seat_num := ((v_idx - 1) / array_length(v_tbl_nums, 1)) + 1;

          IF v_seat_num <= 9 THEN
            UPDATE public.commander_tournament_entries
               SET table_number = v_tbl_nums[v_t_idx],
                   seat_number = v_seat_num,
                   status = 'active',
                   current_chips = COALESCE(NULLIF(current_chips, 0), v_t.starting_chips),
                   last_chip_count_at = v_now
             WHERE id = v_e.id;

            v_tbl_counts[v_t_idx] := v_tbl_counts[v_t_idx] + 1;
          END IF;
        END LOOP;

        FOR v_t_idx IN 1..array_length(v_tbl_ids, 1) LOOP
          UPDATE public.commander_tables
             SET occupied_seats = v_tbl_counts[v_t_idx],
                 player_count = v_tbl_counts[v_t_idx]
           WHERE id = v_tbl_ids[v_t_idx];

          IF NOT EXISTS (
            SELECT 1 FROM public.commander_dealer_rotations
             WHERE venue_id = v_venue AND table_id = v_tbl_ids[v_t_idx] AND ended_at IS NULL
          ) THEN
            SELECT id INTO v_dealer_id
              FROM public.commander_dealers
             WHERE venue_id = v_venue AND is_active = true AND current_status = 'available'
             ORDER BY employee_id, name
             LIMIT 1;

            IF v_dealer_id IS NOT NULL THEN
              PERFORM public.commander_floor_dealer(
                v_venue,
                gen_random_uuid(),
                jsonb_build_object('action', 'assign', 'dealer_id', v_dealer_id, 'table_id', v_tbl_ids[v_t_idx])
              );
            END IF;
          END IF;
        END LOOP;

        UPDATE public.commander_tournaments
           SET status = 'running',
               actual_start = v_now,
               current_level = 0,
               late_reg_open = true,
               tables_remaining = array_length(v_tbl_ids, 1),
               settings = jsonb_set(
                 COALESCE(settings, '{}'::jsonb),
                 '{clock_state}',
                 jsonb_build_object(
                   'isRunning', true,
                   'levelStartedAt', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                   'pausedAt', NULL,
                   'pausedDuration', 0,
                   'on_break', false,
                   'break_started_at', NULL
                 )
               ),
               updated_at = v_now
         WHERE id = v_t.id;

        v_started := v_started + 1;
      END IF;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'ran_at', v_now,
    'opened_registration', v_opened,
    'started', v_started,
    'completed', v_completed,
    'added_entries', v_added_entries,
    'refreshed_games', v_refreshed_games
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.commander_test_week_tick() FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.commander_test_week_tick
DO $probe_commander_tick$
BEGIN
  PERFORM smarter_private.commander_test_week_tick();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe_commander_tick$;

-- Execute the idempotent post-expiry wind-down once during installation.
DO $wind_down_test_week$
BEGIN
  PERFORM smarter_private.commander_test_week_tick();
END
$wind_down_test_week$;

-- 4. public.fn_sp_daily_digest(date,boolean): anchored update adding live
--    outcome proof for production_check_failed while verifying the existing
--    deploy containment block and preserving unchanged functions' law pins.
DO $edit_daily_digest$
DECLARE
  v_fn regprocedure := 'public.fn_sp_daily_digest(date,boolean)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_keep text := $k$                              SELECT 1 FROM public.ca_engine_release_containment c
                               WHERE c.shipped_attempt_id = y.id AND c.contained_sha = x.target_sha)))
                   AND y.at BETWEEN x.at - interval '12 hours' AND x.at + interval '12 hours')) AS superseded,
             (NOT x.shipped AND EXISTS (
                SELECT 1 FROM public.ca_engine_deploy_attempts z
                 WHERE z.shipped
                   AND z.target_sha = x.target_sha
                   AND z.at > x.at
                   AND z.at <= x.at + interval '12 hours')) AS retried
        FROM public.ca_engine_deploy_attempts x
       WHERE x.at >= (v_day::timestamp AT TIME ZONE 'America/Chicago')
         AND x.at < ((v_day + 1)::timestamp AT TIME ZONE 'America/Chicago')
    ) a;
  v_row.metrics := jsonb_set(v_row.metrics, '{health,deploys}', jsonb_build_object(
    'attempted', v_deploys_attempted, 'shipped', v_deploys_shipped,
    'superseded', v_deploys_superseded, 'retried', v_deploys_retried));$k$;
  v_old1 text := $o1$        'status', CASE WHEN it->>'rule' = 'deploy_failed'
                            AND v_deploys_attempted > 0 AND v_deploys_shipped >= v_deploys_attempted THEN 'fixed'
                       WHEN it->>'rule' = 'rake_rollup_mismatch'
                            AND abs(v_rake_ledger - v_rake_rollup) <= 1 THEN 'fixed'
                       WHEN it->>'rule' = 'rake_rollup_mismatch' AND abs(v_rake_ledger - v_rake_rollup) > 1
                       THEN CASE WHEN NOT (it ? 'alert_event_id') THEN 'tracked'
                                 WHEN o.investigation_status = 'investigating' THEN 'in_progress'
                                 ELSE 'not_picked_up' END
                       WHEN it->>'rule' = 'critical_alert_rising' THEN
                         CASE WHEN NOT grouped.linkage_complete THEN 'tracked'
                              WHEN grouped.reviewed = grouped.members THEN 'fixed'
                              WHEN grouped.investigating > 0 THEN 'in_progress'
                              WHEN grouped.recovered > 0 AND grouped.reviewed + grouped.recovered = grouped.members THEN 'recovered'
                              ELSE 'not_picked_up' END
                       WHEN it->>'rule' = 'drift_past_deadline' THEN
                         CASE WHEN NOT drift_group.linkage_complete OR drift_group.unverified > 0 THEN 'tracked'
                              WHEN drift_group.reviewed = drift_group.members THEN 'fixed'
                              WHEN drift_group.reviewed > 0 OR drift_group.investigating > 0 THEN 'in_progress'
                              ELSE 'not_picked_up' END
                       WHEN NOT (it ? 'alert_event_id') THEN 'tracked'$o1$;
  v_new1 text := $n1$        'status', CASE WHEN it->>'rule' = 'deploy_failed'
                            AND v_deploys_attempted > 0 AND v_deploys_shipped >= v_deploys_attempted THEN 'fixed'
                       WHEN it->>'rule' = 'rake_rollup_mismatch'
                            AND abs(v_rake_ledger - v_rake_rollup) <= 1 THEN 'fixed'
                       WHEN it->>'rule' = 'rake_rollup_mismatch' AND abs(v_rake_ledger - v_rake_rollup) > 1
                       THEN CASE WHEN NOT (it ? 'alert_event_id') THEN 'tracked'
                                 WHEN o.investigation_status = 'investigating' THEN 'in_progress'
                                 ELSE 'not_picked_up' END
                       WHEN it->>'rule' = 'critical_alert_rising' THEN
                         CASE WHEN NOT grouped.linkage_complete THEN 'tracked'
                              WHEN grouped.reviewed = grouped.members THEN 'fixed'
                              WHEN grouped.investigating > 0 THEN 'in_progress'
                              WHEN grouped.recovered > 0 AND grouped.reviewed + grouped.recovered = grouped.members THEN 'recovered'
                              ELSE 'not_picked_up' END
                       WHEN it->>'rule' = 'drift_past_deadline' THEN
                         CASE WHEN NOT drift_group.linkage_complete OR drift_group.unverified > 0 THEN 'tracked'
                              WHEN drift_group.reviewed = drift_group.members THEN 'fixed'
                              WHEN drift_group.reviewed > 0 OR drift_group.investigating > 0 THEN 'in_progress'
                              ELSE 'not_picked_up' END
                       WHEN it->>'rule' = 'production_check_failed' THEN
                         CASE WHEN NOT check_group.linkage_complete THEN 'tracked'
                              WHEN check_group.passed_after = check_group.check_count THEN 'recovered'
                              ELSE 'not_picked_up' END
                       WHEN NOT (it ? 'alert_event_id') THEN 'tracked'$n1$;
  v_old2 text := $o2$                       WHEN it->>'rule' = 'drift_past_deadline' THEN
                         CASE WHEN NOT drift_group.linkage_complete OR drift_group.unverified > 0
                              THEN 'Original incident linkage or verified closure evidence is incomplete; historical counts are retained. No resolution is inferred.'
                              ELSE format('%s of %s linked original drift incidents are verified resolved; %s remain open. Historical daily counts are retained.',drift_group.reviewed,drift_group.members,drift_group.members-drift_group.reviewed) END
                       ELSE COALESCE(o.investigation->>'resolution',public.fn_sp_original_alert_proof(o.id)->>'reference',public.fn_sp_original_alert_proof(o.id)->>'recovery') END)$o2$;
  v_new2 text := $n2$                       WHEN it->>'rule' = 'drift_past_deadline' THEN
                         CASE WHEN NOT drift_group.linkage_complete OR drift_group.unverified > 0
                              THEN 'Original incident linkage or verified closure evidence is incomplete; historical counts are retained. No resolution is inferred.'
                              ELSE format('%s of %s linked original drift incidents are verified resolved; %s remain open. Historical daily counts are retained.',drift_group.reviewed,drift_group.members,drift_group.members-drift_group.reviewed) END
                       WHEN it->>'rule' = 'production_check_failed' THEN
                         CASE WHEN NOT check_group.linkage_complete
                              THEN 'Production check outcome linkage is incomplete; historical daily counts are retained.'
                              WHEN check_group.passed_after = check_group.check_count
                              THEN format('All %s failed check types from %s passed on their latest recorded run; cause not yet verified fixed. Historical daily counts are retained.',check_group.check_count,v_day)
                              ELSE format('%s of %s failed check types from %s passed on their latest recorded run; %s still need attention (%s failed latest, %s not yet rerun). Historical daily counts are retained.',check_group.passed_after,check_group.check_count,v_day,check_group.check_count-check_group.passed_after,check_group.failed_latest,check_group.not_rerun) END
                       ELSE COALESCE(o.investigation->>'resolution',public.fn_sp_original_alert_proof(o.id)->>'reference',public.fn_sp_original_alert_proof(o.id)->>'recovery') END)$n2$;
  v_old3 text := $o3$      ) drift_group ON it->>'rule'='drift_past_deadline') z;$o3$;
  v_new3 text := $n3$      ) drift_group ON it->>'rule'='drift_past_deadline'
      LEFT JOIN LATERAL (
        WITH check_types AS (
          SELECT c.x->>'check' AS job_name,
                 (SELECT max((f.y->>'completed_at')::timestamptz)
                    FROM jsonb_array_elements(CASE
                      WHEN jsonb_typeof(it#>'{detail,failures}')='array'
                      THEN it#>'{detail,failures}' ELSE '[]'::jsonb END) f(y)
                   WHERE f.y->>'check'=c.x->>'check'
                     AND pg_input_is_valid(f.y->>'completed_at','timestamp with time zone')) AS last_failed_at
            FROM jsonb_array_elements(CASE
              WHEN jsonb_typeof(it#>'{detail,checks}')='array'
              THEN it#>'{detail,checks}' ELSE '[]'::jsonb END) c(x)
           WHERE COALESCE(c.x->>'check','')<>''
        ), latest_after AS (
          SELECT ct.job_name, ct.last_failed_at, lat.conclusion
            FROM check_types ct
            LEFT JOIN LATERAL (
              SELECT oc.conclusion
                FROM public.ca_production_check_outcomes oc
               WHERE oc.job_name = ct.job_name
                 AND oc.conclusion IN ('success','failure')
                 AND ct.last_failed_at IS NOT NULL
                 AND oc.completed_at > ct.last_failed_at
               ORDER BY oc.completed_at DESC, oc.job_id DESC
               LIMIT 1
            ) lat ON true
        )
        SELECT count(*)::int AS check_count,
               count(*) FILTER(WHERE conclusion='success')::int AS passed_after,
               count(*) FILTER(WHERE conclusion='failure')::int AS failed_latest,
               count(*) FILTER(WHERE conclusion IS NULL)::int AS not_rerun,
               count(*)>0 AND count(*)=count(DISTINCT job_name)
                 AND COALESCE(bool_and(last_failed_at IS NOT NULL),false) AS linkage_complete
          FROM latest_after
      ) check_group ON it->>'rule'='production_check_failed') z;$n3$;
BEGIN
  IF position(v_keep IN v_def) = 0
     OR (length(v_def) - length(replace(v_def, v_old1, ''))) / length(v_old1) <> 1
     OR (length(v_def) - length(replace(v_def, v_old2, ''))) / length(v_old2) <> 1
     OR (length(v_def) - length(replace(v_def, v_old3, ''))) / length(v_old3) <> 1 THEN
    RAISE EXCEPTION 'public.fn_sp_daily_digest must hold deploy containment and each status/resolution anchor exactly once'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old1, v_new1);
  v_def := replace(v_def, v_old2, v_new2);
  v_def := replace(v_def, v_old3, v_new3);
  EXECUTE v_def;
END
$edit_daily_digest$;

REVOKE ALL ON FUNCTION public.fn_sp_daily_digest(date, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_daily_digest(date, boolean) TO service_role;

-- 5. smarter_private.fn_player_rake_share_calendar_cents & public.ca_player_rake_stats_calendar
CREATE OR REPLACE FUNCTION smarter_private.fn_player_rake_share_calendar_cents(
  p_user uuid,
  p_since timestamp with time zone,
  p_until timestamp with time zone,
  p_asset text
)
RETURNS TABLE(share_club_id uuid, share_day date, share_cents bigint)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_user IS NULL OR NOT EXISTS (
    SELECT 1
      FROM smarter_private.player_rake_share_rules r
      JOIN public.clubs c ON c.id = r.club_id
     WHERE p_user IN (r.from_user, r.to_user)
       AND coalesce(c.asset, 'chips') = p_asset
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH rules AS MATERIALIZED (
    SELECT r.rule_key, r.club_id, r.from_user, r.to_user, r.share_bps,
           greatest(r.effective_from, coalesce(p_since, '-infinity'::timestamptz)) AS from_at,
           least(r.effective_until, p_until) AS effective_until
      FROM smarter_private.player_rake_share_rules r
      JOIN public.clubs c ON c.id = r.club_id
     WHERE p_user IN (r.from_user, r.to_user)
       AND coalesce(c.asset, 'chips') = p_asset
  ), receipts AS MATERIALIZED (
    SELECT DISTINCT ON (fr.table_id, fr.account_entity_id, fr.seat_joined_at)
           fr.table_id, fr.account_entity_id, fr.seat_joined_at, fr.funding_club_id
      FROM public.cash_participant_funding_receipts fr
     WHERE fr.account_entity_id IN (SELECT rules.from_user FROM rules)
       AND fr.operation_kind = 'buyin'
     ORDER BY fr.table_id, fr.account_entity_id, fr.seat_joined_at, fr.recorded_at DESC, fr.id DESC
  ), funding AS MATERIALIZED (
    SELECT x.*, lead(x.seat_joined_at) OVER (
             PARTITION BY x.table_id, x.account_entity_id ORDER BY x.seat_joined_at) AS until_at
      FROM receipts x
  ), shared AS (
    SELECT r.rule_key, r.club_id, r.from_user, r.share_bps,
           (f.played_at AT TIME ZONE 'UTC')::date AS day,
           sum(coalesce(f.rake_paid, 0)) AS rake
      FROM rules r
      JOIN public.ca_hand_facts f
        ON f.user_id = r.from_user AND f.tournament_id IS NULL
       AND f.played_at >= r.from_at
       AND (r.effective_until IS NULL OR f.played_at < r.effective_until)
      LEFT JOIN funding x
        ON x.account_entity_id = f.user_id AND x.table_id = f.table_id
       AND f.played_at >= x.seat_joined_at AND (x.until_at IS NULL OR f.played_at < x.until_at)
      LEFT JOIN public.rake_attributions ra
        ON x.funding_club_id IS NULL AND ra.hand_id = f.hand_id AND ra.player_id = f.user_id
     WHERE coalesce(x.funding_club_id, ra.club_id, f.club_id) = r.club_id
     GROUP BY r.rule_key, r.club_id, r.from_user, r.share_bps, 5
  )
  SELECT s.club_id, s.day,
         (CASE WHEN s.from_user = p_user THEN -1 ELSE 1 END)
           * round(s.rake * s.share_bps / 100)::bigint
    FROM shared s;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_player_rake_share_calendar_cents(uuid, timestamptz, timestamptz, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ca_player_rake_stats_calendar(
  p_user uuid,
  p_days integer,
  p_asset text,
  p_tz text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_calendar_from timestamptz;
  v_calendar_to timestamptz;
  v_fee_redemption numeric := 0;
  v_rake_share numeric := 0;
  v_uid uuid;
  v_since timestamptz;
  v_hands bigint := 0;
  v_raked_hands bigint := 0;
  v_rake numeric := 0;
  v_bb numeric := 0;
  v_first timestamptz;
  v_last timestamptz;
  v_diamond_clubs uuid[];
BEGIN
  SELECT b.range_days, b.range_tz, coalesce(b.from_at, '-infinity'::timestamptz), b.to_at
    INTO p_days, p_tz, v_calendar_from, v_calendar_to
    FROM public.ca_stats_calendar_bounds(p_days, p_tz) b;
  IF p_asset IS NULL OR p_asset NOT IN ('chips', 'diamonds') THEN
    RAISE EXCEPTION 'unknown stats asset: %', p_asset USING ERRCODE = '22023';
  END IF;
  IF public.fn_caller_is_engine() THEN
    v_uid := coalesce(p_user, auth.uid());
  ELSE
    v_uid := auth.uid();
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'hands', 0, 'raked_hands', 0, 'rake_paid', 0,
      'rake_per_100', 0, 'rake_in_bb', 0, 'days', p_days
    );
  END IF;

  v_since := v_calendar_from;
  v_diamond_clubs := COALESCE(
    ARRAY(SELECT c.id FROM public.clubs c WHERE c.asset = 'diamonds'),
    '{}'::uuid[]
  );

  SELECT count(*),
         count(*) FILTER (WHERE coalesce(f.rake_paid, 0) > 0),
         coalesce(sum(f.rake_paid), 0),
         coalesce(sum(CASE WHEN f.big_blind > 0 THEN f.rake_paid / f.big_blind ELSE 0 END), 0),
         min(f.played_at),
         max(f.played_at)
    INTO v_hands, v_raked_hands, v_rake, v_bb, v_first, v_last
    FROM public.ca_hand_facts f
   WHERE f.user_id = v_uid
     AND f.played_at >= v_since
     AND (v_calendar_to IS NULL OR f.played_at < v_calendar_to)
     AND f.tournament_id IS NULL
     AND coalesce(f.club_id = ANY(v_diamond_clubs), false) = (p_asset = 'diamonds');

  IF p_asset = 'chips' THEN
    SELECT coalesce(sum(r.amount_cents), 0)::numeric / 100
      INTO v_fee_redemption
      FROM smarter_private.player_fee_redemptions r
     WHERE r.user_id = v_uid
       AND (r.effective_on::timestamp AT TIME ZONE 'UTC') >= v_calendar_from
       AND (v_calendar_to IS NULL OR (r.effective_on::timestamp AT TIME ZONE 'UTC') < v_calendar_to);
  END IF;

  IF EXISTS (
    SELECT 1 FROM smarter_private.player_rake_share_rules r
     WHERE v_uid IN (r.from_user, r.to_user)
  ) THEN
    SELECT coalesce(sum(s.share_cents), 0)::numeric / 100
      INTO v_rake_share
      FROM smarter_private.fn_player_rake_share_calendar_cents(v_uid, v_calendar_from, v_calendar_to, p_asset) s;
  END IF;

  v_fee_redemption := v_fee_redemption - v_rake_share;
  v_rake := v_rake - v_fee_redemption;
  RETURN jsonb_build_object(
    'range_tz', p_tz,
    'range_from', CASE WHEN p_days IS NULL THEN NULL ELSE v_calendar_from END,
    'range_to', v_calendar_to,
    'fee_redemption', v_fee_redemption,
    'rake_share', v_rake_share,
    'gross_rake_paid', round(v_rake + v_fee_redemption, 2),
    'hands', v_hands,
    'raked_hands', v_raked_hands,
    'rake_paid', round(v_rake, 2),
    'rake_per_100', CASE WHEN v_hands > 0 THEN round(v_rake * 100.0 / v_hands, 2) ELSE 0 END,
    'rake_in_bb', round(v_bb, 2),
    'bb_per_100', CASE WHEN v_hands > 0 THEN round(v_bb * 100.0 / v_hands, 2) ELSE 0 END,
    'avg_rake_per_raked_hand',
      CASE WHEN v_raked_hands > 0 THEN round(v_rake / v_raked_hands, 4) ELSE 0 END,
    'first_hand_at', v_first,
    'last_hand_at', v_last,
    'days', p_days
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_player_rake_stats_calendar(uuid, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_player_rake_stats_calendar(uuid, integer, text, text) TO authenticated, service_role;

-- @probe-for: public.ca_player_rake_stats_calendar
DO $probe_rake_calendar$
BEGIN
  PERFORM public.ca_player_rake_stats_calendar(NULL::uuid, 7, 'chips', 'America/Chicago');
  PERFORM smarter_private.fn_player_rake_share_calendar_cents(
    '00000000-0000-0000-0000-000000000000'::uuid,
    now() - interval '7 days',
    now(),
    'chips'
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe_rake_calendar$;

-- 6. Postimage MD5 assertions
DO $postimage_guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) <> '9effd24ddff26ae0a24664395080de17' THEN
    RAISE EXCEPTION 'fn_ca_orphaned_checks post-image mismatch: got %',
      md5(pg_get_functiondef('public.fn_ca_orphaned_checks()'::regprocedure)) USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure)) <> '1cdddd36965dee245a4422df6d440b84' THEN
    RAISE EXCEPTION 'fn_sp_daily_digest post-image mismatch: got %',
      md5(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure)) USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.commander_test_week_tick()'::regprocedure)) <> '53cc3e00354ce095bcf188b987265634' THEN
    RAISE EXCEPTION 'commander_test_week_tick post-image mismatch: got %',
      md5(pg_get_functiondef('smarter_private.commander_test_week_tick()'::regprocedure)) USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.ca_player_rake_stats_calendar(uuid,integer,text,text)'::regprocedure)) <> '4a4622f8fac091fe37d1498689f57f95' THEN
    RAISE EXCEPTION 'ca_player_rake_stats_calendar post-image mismatch: got %',
      md5(pg_get_functiondef('public.ca_player_rake_stats_calendar(uuid,integer,text,text)'::regprocedure)) USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.fn_player_rake_share_calendar_cents(uuid,timestamptz,timestamptz,text)'::regprocedure)) <> '6dff87f41b0ff534beb231285177639e' THEN
    RAISE EXCEPTION 'fn_player_rake_share_calendar_cents post-image mismatch: got %',
      md5(pg_get_functiondef('smarter_private.fn_player_rake_share_calendar_cents(uuid,timestamptz,timestamptz,text)'::regprocedure)) USING ERRCODE = '55000';
  END IF;
END
$postimage_guard$;

COMMIT;
