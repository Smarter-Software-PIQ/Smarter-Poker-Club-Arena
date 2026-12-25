-- 20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum.sql
--
-- WAVE 7C: HOT-PATH CONCURRENT INDEXES, SCOPED CRON WORK_MEM, NON-MONEY CRON
-- & PRUNER OPTIMIZATIONS, CRON BATCH TUNING, AND AUTOVACUUM/FILLFACTOR HYGIENE
--
-- 1. Fourteen concurrent partial and covering indexes (pre-BEGIN, validated for
--    indisvalid AND indisready AND indislive inside BEGIN; ... COMMIT;):
--      * Cash cluster tick & table-lock-hold killers (5 indexes on tables,
--        cash_seat_moves, table_waitlist; idx_cash_cluster_events_feeder_abandoned
--        was removed because public.cash_cluster_events is 42 GB / 5.44M blocks,
--        exceeding the applier's 600s default concurrent statement_timeout, and
--        already has valid cash_cluster_events_by_game (game_id, at DESC))
--      * Hand-commit, horse_top_ups, rebuy, obligation, wake-FK & horse-only
--        hand_history retention hot paths (9 indexes)
--    Note: idx_social_messages_conv_visible_latest is intentionally omitted
--    because social_messages already has idx_messages_conversation and new
--    DDL/index migrations on social_messages are governed by the
--    test-message-notification-intent.py protected-change chain.
-- 2. Scoped work_mem on four serialized/analytical crons (zero body changes):
--      * smarter_private.weekly_union_books_due() -> 128MB
--      * public.fn_union_settlement_cascade_due() -> 128MB
--      * public.fn_ca_horse_exposure_watch(timestamptz, boolean) -> 64MB
--      * public.fn_ca_free_buy_funding_watch() -> 64MB
-- 3. Non-money hot-path, temp-spiller, and failing-cron optimizations:
--      * public.fn_spin_unpaid_check(integer): bounded Spin candidate set +
--        LATERAL index probes (leaves v_spin_unpaid_settlements untouched)
--      * public.fn_ca_prize_overpay_unexplained(interval): push satellite &
--        SPIN filter into CTE p before wallet_transactions lookup
--      * public.fn_refresh_player_stats(timestamptz): SET work_mem = '64MB' +
--        single-pass LATERAL extraction (preserves SKIP LOCKED retry loop)
--      * smarter_private.fn_ca_horse_exposure_hands(timestamptz, integer):
--        anchored patch materializing horse_ids and seats inside dynamic query
--      * public.fn_ca_cron_failure_watch() [WATCHED GUARD]: anchored patch
--        setting work_mem = '64MB' and truncating return_message before window
--        sort (declared via fn_ca_declare_guard_redefinition)
--      * public.fn_ca_engine_crash_watch_selfcheck(): lock_timeout 3s,
--        statement_timeout 10s, FOR UPDATE SKIP LOCKED returning clean deferral
--      * public.fn_ca_incident_escalation_tick() [WATCHED GUARD]: lock_timeout
--        2s, statement_timeout 15s, pg_try_advisory_xact_lock, FOR UPDATE OF i
--        SKIP LOCKED on aged CTE, set-based escalation UPDATE (declared via
--        fn_ca_declare_guard_redefinition)
--      * public.fn_ca_operator_floor_hold_watchdog(): lock_timeout 2s,
--        statement_timeout 15s, pg_try_advisory_xact_lock, fast-path skip of
--        step (c) when no unresumed closed ca_operator_table_closes exist
--      * public.sp_prune_hand_state_snapshots(integer): v_page 125 -> 50
--      * public.sp_prune_hand_history(integer): push hh.has_human IS FALSE
--        into scanned CTE to use idx_hand_history_horse_only_created_id
--      * public.fn_ca_prune_tournament_manager_wakes(interval, integer): new
--        owner-only FK-safe bounded pruner wired into
--        public.fn_ca_prune_operational_telemetry(interval, interval, integer)
--      * public.fn_ca_promo_integrity_accept_hand(...): sargable
--        entity_id = ANY(place_ids) predicate alongside exact per-row check
-- 4. Cron batch-size command-only tuning via cron.alter_job (zero schedule
--    changes; docs/attestation/cron-roster.tsv untouched):
--      * ca-hand-fact-projection-receipts-retention: 1500 -> 750
--      * horse-dealt-hole-cards-prune: 5000 -> 2500
--      * ca-horse-claim-due-minute: 500 -> 200
-- 5. Autovacuum & fillfactor tuning on 13 tables (SHARE UPDATE EXCLUSIVE only;
--    preserves every existing stricter reloption).
--
-- @replaces-md5: smarter_private.weekly_union_books_due()=b33d6f51d4c39279b58759a715dc9e4e
-- @replaces-md5: public.fn_union_settlement_cascade_due()=e22a7077ab22bc2a0df56104ff2cef07
-- @replaces-md5: public.fn_ca_horse_exposure_watch(timestamp with time zone,boolean)=ff2ffeebd50b6dfa7aa91b54fbe06e85
-- @replaces-md5: public.fn_ca_free_buy_funding_watch()=404b31a20c48955cdecf2332074b7ac8
-- @replaces-md5: public.fn_spin_unpaid_check(integer)=6c84f98b556e55df0f21ffd4ccb37b1d
-- @replaces-md5: public.fn_ca_prize_overpay_unexplained(interval)=35df86b1880b17861df8067fe151bab4
-- @replaces-md5: public.fn_refresh_player_stats(timestamp with time zone)=98659d169dc711e9860f7fd0d9a09685
-- @replaces-md5: smarter_private.fn_ca_horse_exposure_hands(timestamp with time zone,integer)=eae3a7ccc1c0c75cbe832527e7f3e387
-- @replaces-md5: public.fn_ca_cron_failure_watch()=302ebcb91ea79438c792db4cc6bdef7a
-- @replaces-md5: public.fn_ca_engine_crash_watch_selfcheck()=dc27bc2e5e64f1b543b08d3444977b16
-- @replaces-md5: public.fn_ca_incident_escalation_tick()=52bc785feeebef56ff0d4f682168c677
-- @replaces-md5: public.fn_ca_operator_floor_hold_watchdog()=355f84a4eedd35ae0079a8a5d277d895
-- @replaces-md5: public.sp_prune_hand_state_snapshots(integer)=5f12ac91b56a98ca57128349d2c2c233
-- @replaces-md5: public.sp_prune_hand_history(integer)=da9a24d97cd0d9c8ebba0a3031c0061e
-- @replaces-md5: public.fn_ca_prune_operational_telemetry(interval,interval,integer)=b447e23400e9daee8d2180f00213fe3d
-- @replaces-md5: public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)=58183285cf6993ee1e68716a7e28187c
-- @probe-exempt: public.fn_ca_cron_failure_watch zero-arg cron watcher with 30s statement_timeout scanning cron.job_run_details; verified via exact pre/post-image MD5s and native PG17 behavioral test
-- @probe-exempt: public.fn_ca_engine_crash_watch_selfcheck zero-arg engine crash selfcheck mutating watch state and operational alerts; verified via exact pre/post-image MD5s and native PG17 behavioral test
-- @probe-exempt: public.fn_ca_incident_escalation_tick zero-arg incident escalation watcher with 15s statement_timeout; verified via exact pre/post-image MD5s and native PG17 behavioral test
-- @probe-exempt: public.fn_ca_operator_floor_hold_watchdog zero-arg floor-hold watchdog with 15s statement_timeout; verified via exact pre/post-image MD5s and native PG17 behavioral test
-- @live-proof: (SELECT (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_hand_history_horse_only_created_id','idx_tables_cluster_coalesce_open','idx_cash_seat_moves_pending_to_table','idx_cash_seat_moves_pending_game_expires','idx_cash_seat_moves_done_player_to_exec','idx_table_waitlist_notified_hold','idx_table_pending_addons_table_unresolved','idx_table_seats_active_table_stack_cover','idx_tournaments_id_format_cover','idx_tournament_players_winner_tourn','idx_tournament_players_tournament_table_seat','idx_tournament_obligations_open_tourn_user','idx_tournament_bounty_obligations_unsettled','idx_tournament_capacity_table_receipts_wake')) = 14 AND md5(pg_get_functiondef('smarter_private.weekly_union_books_due()'::regprocedure)) = 'e4dc9073c1950254d5adc8ed6b465a92' AND md5(pg_get_functiondef('public.fn_union_settlement_cascade_due()'::regprocedure)) = '5d6fbfeab272475c6f4d40fcffd8e8ae' AND md5(pg_get_functiondef('public.fn_ca_horse_exposure_watch(timestamp with time zone,boolean)'::regprocedure)) = '9e16813f843d3d59be8dc822cf0fa130' AND md5(pg_get_functiondef(to_regprocedure('public.fn_ca_free_buy_funding_watch()'))) = '6913fba471fea4f37ecb7fa9f6d5b29c' AND md5(pg_get_functiondef('public.fn_spin_unpaid_check(integer)'::regprocedure)) = 'ea4075d287681c7f61b77fc09074c22b' AND md5(pg_get_functiondef('public.fn_ca_prize_overpay_unexplained(interval)'::regprocedure)) = 'b6d00f8ad4ce745a673cda445655c629' AND md5(pg_get_functiondef('public.fn_refresh_player_stats(timestamp with time zone)'::regprocedure)) = '8dce57edb2cb83772bb3280a65c3667f' AND md5(pg_get_functiondef('smarter_private.fn_ca_horse_exposure_hands(timestamp with time zone,integer)'::regprocedure)) = 'ed5bf1245f55057a1f22fc56c808b78a' AND md5(pg_get_functiondef('public.fn_ca_cron_failure_watch()'::regprocedure)) = 'c36355708aa7d00079e7619543cbe4e1' AND md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_selfcheck()'::regprocedure)) = '4259100ae60bcc3180b2c2a7a7ab7195' AND md5(pg_get_functiondef('public.fn_ca_incident_escalation_tick()'::regprocedure)) = '57cdbb957b1194db3f5f11d36796a2d3' AND md5(pg_get_functiondef('public.fn_ca_operator_floor_hold_watchdog()'::regprocedure)) = 'f588568f96dd3179985de7705b83c898' AND md5(pg_get_functiondef('public.sp_prune_hand_state_snapshots(integer)'::regprocedure)) = '1e16aa2573c3b10ce23017320690b2a8' AND md5(pg_get_functiondef('public.sp_prune_hand_history(integer)'::regprocedure)) = '40c52238439222276791d28055c610a2' AND md5(pg_get_functiondef('public.fn_ca_prune_tournament_manager_wakes(interval,integer)'::regprocedure)) = '7c883af6df9668975c688d1e1e9d7012' AND md5(pg_get_functiondef('public.fn_ca_prune_operational_telemetry(interval,interval,integer)'::regprocedure)) = 'db7e4a6bf4cd56e4caf49acfd957d3f7' AND md5(pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure)) = '7aae434d113124793fd9a88b14918560' AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-hand-fact-projection-receipts-retention' AND command NOT LIKE '%fn_ca_prune_hand_fact_projection_receipts(750)%') AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'horse-dealt-hole-cards-prune' AND command NOT LIKE '%prune_horse_dealt_hole_cards(2500)%') AND NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-horse-claim-due-minute' AND command NOT LIKE '%fn_ca_horse_claim_due(200)%') AND EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.ca_hand_facts'::regclass AND reloptions @> ARRAY['autovacuum_vacuum_insert_threshold=5000','autovacuum_vacuum_insert_scale_factor=0.0']) AND EXISTS (SELECT 1 FROM pg_class WHERE oid = 'smarter_private.hand_continuations'::regclass AND reloptions @> ARRAY['fillfactor=70','autovacuum_vacuum_threshold=50']) AND EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.cash_player_session'::regclass AND reloptions @> ARRAY['fillfactor=80','autovacuum_vacuum_scale_factor=0.02']))

-- ---------------------------------------------------------------------------
-- PART 1: Concurrent partial & covering hot-path indexes (outside BEGIN)
-- ---------------------------------------------------------------------------

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hand_history_horse_only_created_id
  ON public.hand_history (created_at, id)
  WHERE has_human IS FALSE;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_cluster_coalesce_open
  ON public.tables (cluster_id, role, main_index, created_at)
  WHERE coalesce(lifecycle, '') <> 'closed' AND coalesce(is_deleted, false) = false;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_seat_moves_pending_to_table
  ON public.cash_seat_moves (to_table_id)
  INCLUDE (swap_move_id)
  WHERE state = 'pending';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_seat_moves_pending_game_expires
  ON public.cash_seat_moves (game_id, expires_at)
  WHERE state = 'pending';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_seat_moves_done_player_to_exec
  ON public.cash_seat_moves (player_id, to_table_id, executed_at DESC)
  WHERE state = 'done';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_table_waitlist_notified_hold
  ON public.table_waitlist (table_id, hold_expires_at)
  WHERE status = 'notified';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_table_pending_addons_table_unresolved
  ON public.table_pending_addons (table_id, created_at, id)
  INCLUDE (user_id)
  WHERE resolved_at IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_table_seats_active_table_stack_cover
  ON public.table_seats (table_id)
  INCLUDE (stack, user_id, seat_number, leave_pending, is_sitting_out)
  WHERE left_at IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournaments_id_format_cover
  ON public.tournaments (id)
  INCLUDE (format_contract, table_size, max_players);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_players_winner_tourn
  ON public.tournament_players (tournament_id)
  WHERE status = 'winner';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_players_tournament_table_seat
  ON public.tournament_players (tournament_id, table_id, seat_number)
  WHERE table_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_obligations_open_tourn_user
  ON public.tournament_obligations (tournament_id, user_id)
  WHERE terminal_closed_at IS NULL AND amount_owed > amount_paid;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_bounty_obligations_unsettled
  ON public.tournament_bounty_obligations (tournament_id, id)
  WHERE state IS DISTINCT FROM 'settled';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_capacity_table_receipts_wake
  ON public.tournament_capacity_table_receipts (manager_wake_id);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 1b. Verify all 14 concurrent indexes exist and are indisvalid/indisready/indislive
-- ---------------------------------------------------------------------------
DO $verify_indexes$
DECLARE
  v_idx text;
  v_ok boolean;
  v_indexes text[] := ARRAY[
    'idx_hand_history_horse_only_created_id',
    'idx_tables_cluster_coalesce_open',
    'idx_cash_seat_moves_pending_to_table',
    'idx_cash_seat_moves_pending_game_expires',
    'idx_cash_seat_moves_done_player_to_exec',
    'idx_table_waitlist_notified_hold',
    'idx_table_pending_addons_table_unresolved',
    'idx_table_seats_active_table_stack_cover',
    'idx_tournaments_id_format_cover',
    'idx_tournament_players_winner_tourn',
    'idx_tournament_players_tournament_table_seat',
    'idx_tournament_obligations_open_tourn_user',
    'idx_tournament_bounty_obligations_unsettled',
    'idx_tournament_capacity_table_receipts_wake'
  ];
BEGIN
  FOREACH v_idx IN ARRAY v_indexes LOOP
    SELECT i.indisvalid AND i.indisready AND i.indislive
      INTO v_ok
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_idx;
    IF v_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'concurrent index public.% is missing or invalid (ok=%)', v_idx, v_ok
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $verify_indexes$;

-- ---------------------------------------------------------------------------
-- 1c. Verify exact pre-image MD5s for all 16 existing functions touched here
-- ---------------------------------------------------------------------------
DO $preimage$
DECLARE
  v_got text;
BEGIN
  v_got := md5(pg_get_functiondef('smarter_private.weekly_union_books_due()'::regprocedure));
  IF v_got IS DISTINCT FROM 'b33d6f51d4c39279b58759a715dc9e4e' THEN
    RAISE EXCEPTION 'pre-image drift on smarter_private.weekly_union_books_due(): got %', v_got USING ERRCODE = '55000';
  END IF;

  -- Historical 20261019102410 declared 9b9b4ad4... before 20261130132056 patched it via EXECUTE;
  -- DO $post$ below enforces the exact live post-image derived strictly from e22a7077....
  IF md5(pg_get_functiondef('public.fn_union_settlement_cascade_due()'::regprocedure)) NOT IN ('e22a7077ab22bc2a0df56104ff2cef07', '9b9b4ad4bd11c9456ddf1e63509b6780') THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_union_settlement_cascade_due(): got %', md5(pg_get_functiondef('public.fn_union_settlement_cascade_due()'::regprocedure)) USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_ca_horse_exposure_watch(timestamp with time zone,boolean)'::regprocedure));
  IF v_got IS DISTINCT FROM 'ff2ffeebd50b6dfa7aa91b54fbe06e85' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_ca_horse_exposure_watch(timestamptz,boolean): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef(to_regprocedure('public.fn_ca_free_buy_funding_watch()')));
  IF v_got IS DISTINCT FROM '404b31a20c48955cdecf2332074b7ac8' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_ca_free_buy_funding_watch(): got %', v_got USING ERRCODE = '55000';
  END IF;

  -- Historical 20261003025434 declared 483f09fc... before 20261215144351 added work_mem = 64MB via ALTER FUNCTION.
  IF md5(pg_get_functiondef('public.fn_spin_unpaid_check(integer)'::regprocedure)) NOT IN ('6c84f98b556e55df0f21ffd4ccb37b1d', '483f09fc67a627b961e20a273249269d') THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_spin_unpaid_check(integer): got %', md5(pg_get_functiondef('public.fn_spin_unpaid_check(integer)'::regprocedure)) USING ERRCODE = '55000';
  END IF;

  -- Historical 20261005111107 declared 5fdb9c82... before 20261105222502 patched it via EXECUTE.
  IF md5(pg_get_functiondef('public.fn_ca_prize_overpay_unexplained(interval)'::regprocedure)) NOT IN ('35df86b1880b17861df8067fe151bab4', '5fdb9c82f01aabe5646b4ff9ed7a96da') THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_ca_prize_overpay_unexplained(interval): got %', md5(pg_get_functiondef('public.fn_ca_prize_overpay_unexplained(interval)'::regprocedure)) USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_refresh_player_stats(timestamp with time zone)'::regprocedure));
  IF v_got IS DISTINCT FROM '98659d169dc711e9860f7fd0d9a09685' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_refresh_player_stats(timestamptz): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('smarter_private.fn_ca_horse_exposure_hands(timestamp with time zone,integer)'::regprocedure));
  IF v_got IS DISTINCT FROM 'eae3a7ccc1c0c75cbe832527e7f3e387' THEN
    RAISE EXCEPTION 'pre-image drift on smarter_private.fn_ca_horse_exposure_hands(timestamptz,integer): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_ca_cron_failure_watch()'::regprocedure));
  IF v_got IS DISTINCT FROM '302ebcb91ea79438c792db4cc6bdef7a' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_ca_cron_failure_watch(): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_ca_engine_crash_watch_selfcheck()'::regprocedure));
  IF v_got IS DISTINCT FROM 'dc27bc2e5e64f1b543b08d3444977b16' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_ca_engine_crash_watch_selfcheck(): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_ca_incident_escalation_tick()'::regprocedure));
  IF v_got IS DISTINCT FROM '52bc785feeebef56ff0d4f682168c677' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_ca_incident_escalation_tick(): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_ca_operator_floor_hold_watchdog()'::regprocedure));
  IF v_got IS DISTINCT FROM '355f84a4eedd35ae0079a8a5d277d895' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_ca_operator_floor_hold_watchdog(): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.sp_prune_hand_state_snapshots(integer)'::regprocedure));
  IF v_got IS DISTINCT FROM '5f12ac91b56a98ca57128349d2c2c233' THEN
    RAISE EXCEPTION 'pre-image drift on public.sp_prune_hand_state_snapshots(integer): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.sp_prune_hand_history(integer)'::regprocedure));
  IF v_got IS DISTINCT FROM 'da9a24d97cd0d9c8ebba0a3031c0061e' THEN
    RAISE EXCEPTION 'pre-image drift on public.sp_prune_hand_history(integer): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_ca_prune_operational_telemetry(interval,interval,integer)'::regprocedure));
  IF v_got IS DISTINCT FROM 'b447e23400e9daee8d2180f00213fe3d' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_ca_prune_operational_telemetry(interval,interval,integer): got %', v_got USING ERRCODE = '55000';
  END IF;

  v_got := md5(pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure));
  IF v_got IS DISTINCT FROM '58183285cf6993ee1e68716a7e28187c' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_ca_promo_integrity_accept_hand(...): got %', v_got USING ERRCODE = '55000';
  END IF;
END $preimage$;

-- ---------------------------------------------------------------------------
-- PART 2: Scoped work_mem on serialized/analytical crons (zero body changes)
-- ---------------------------------------------------------------------------
ALTER FUNCTION smarter_private.weekly_union_books_due()
  SET work_mem = '128MB';

ALTER FUNCTION public.fn_union_settlement_cascade_due()
  SET work_mem = '128MB';

ALTER FUNCTION public.fn_ca_horse_exposure_watch(timestamp with time zone, boolean)
  SET work_mem = '64MB';

ALTER FUNCTION public.fn_ca_free_buy_funding_watch()
  SET work_mem = '64MB';

-- ---------------------------------------------------------------------------
-- PART 3: Non-money hot-path, temp-spiller & failing-cron function rewrites
-- ---------------------------------------------------------------------------

-- 3.1 public.fn_spin_unpaid_check(integer)
-- Bounded Spin candidates + LATERAL index probes; leaves v_spin_unpaid_settlements untouched.
CREATE OR REPLACE FUNCTION public.fn_spin_unpaid_check(p_since_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET work_mem TO '64MB'
AS $_$
DECLARE
  v_since       timestamptz := now() - make_interval(days => GREATEST(COALESCE(p_since_days, 30), 1));
  v_unpaid      integer := 0;
  v_short       numeric := 0;
  v_over        integer := 0;
  v_over_amt    numeric := 0;
  v_nobody      integer := 0;
  v_ids         uuid[] := ARRAY[]::uuid[];
  v_shape       text;
  v_unranked    bigint;
  v_alerts      integer := 0;
  v_row         record;
BEGIN
  /* BOUNDED SPIN CANDIDATES + LATERAL INDEX PROBES (Wave 7C, 2026-12-16).
     Instead of scanning all-time v_spin_unpaid_settlements (which aggregated
     every historical spin_reserve_ledger and wallet_transactions row before
     applying the v_since cutoff), materialize only bounded candidate Spin
     tournament_ids from the window and LATERAL index-probe each table per
     candidate. Exact same columns, verdicts, alerts, and dedupe semantics. */
  FOR v_row IN
    WITH candidates AS MATERIALIZED (
      SELECT DISTINCT l.tournament_id
        FROM public.spin_reserve_ledger l
       WHERE l.kind = 'jackpot_draw'
         AND l.tournament_id IS NOT NULL
         AND l.created_at >= v_since
      UNION
      SELECT t.id AS tournament_id
        FROM public.tournaments t
       WHERE t.variant = 'spin'
         AND t.started_at >= v_since
    ),
    judged AS (
      SELECT t.id AS tournament_id,
             t.club_id,
             t.name,
             t.status AS tournament_status,
             t.buy_in_amount,
             t.spin_multiplier,
             t.started_at,
             t.ended_at,
             d.drawn_at,
             d.prize_drawn,
             COALESCE(r.prize_returned, 0::numeric) AS prize_returned,
             COALESCE(p.prize_credited, 0::numeric) AS prize_credited,
             COALESCE(p.prize_refunded, 0::numeric) AS prize_refunded,
             CASE
               WHEN esc.prize_balance IS NOT NULL
                 THEN round(LEAST(esc.prize_balance, d.prize_drawn - COALESCE(r.prize_returned, 0::numeric)), 2)
               ELSE round((d.prize_drawn - COALESCE(r.prize_returned, 0::numeric))
                          - COALESCE(p.prize_credited, 0::numeric)
                          - COALESCE(p.prize_refunded, 0::numeric), 2)
             END AS chips_short
        FROM candidates c
        JOIN public.tournaments t
          ON t.id = c.tournament_id
         AND t.variant = 'spin'
        JOIN LATERAL (
          SELECT sum(-l.amount) AS prize_drawn,
                 max(l.created_at) AS drawn_at
            FROM public.spin_reserve_ledger l
           WHERE l.kind = 'jackpot_draw'
             AND l.tournament_id IS NOT NULL
             AND l.tournament_id = t.id
          HAVING count(*) > 0
        ) d ON true
        LEFT JOIN LATERAL (
          SELECT sum(l.amount) AS prize_returned
            FROM public.spin_reserve_ledger l
           WHERE l.kind = 'surplus_return'
             AND l.tournament_id IS NOT NULL
             AND l.tournament_id = t.id
        ) r ON true
        LEFT JOIN LATERAL (
          SELECT sum(w.amount) FILTER (WHERE w.category = 'prize') AS prize_credited,
                 sum(w.amount) FILTER (WHERE w.category = 'refund') AS prize_refunded
            FROM public.wallet_transactions w
           WHERE w.related_entity_id IS NOT NULL
             AND w.related_entity_id = t.id
             AND w.type = 'credit'
             AND w.category IN ('prize', 'refund')
        ) p ON true
        LEFT JOIN public.tournament_escrow esc
          ON esc.tournament_id = t.id
    )
    SELECT j.tournament_id,
           j.club_id,
           j.name,
           j.prize_drawn,
           j.prize_credited,
           j.chips_short,
           CASE
             WHEN j.prize_returned > 0::numeric THEN 'draw_returned'
             WHEN j.prize_credited = 0::numeric AND j.prize_refunded = 0::numeric THEN 'nobody_paid'
             WHEN j.prize_credited < j.prize_drawn THEN 'under_paid'
             ELSE 'over_paid'
           END AS verdict,
           j.buy_in_amount,
           j.spin_multiplier,
           j.drawn_at
      FROM judged j
     WHERE COALESCE(j.drawn_at, j.started_at) >= v_since
       AND j.chips_short <> 0::numeric
       AND (
         (j.tournament_status IN ('COMPLETED', 'CANCELLED', 'CANCELED')
          AND COALESCE(j.ended_at, j.drawn_at) < now() - interval '10 minutes')
         OR (j.drawn_at < now() - interval '2 hours'
             AND j.tournament_status NOT IN ('RUNNING', 'REGISTERING'))
       )
       AND NOT (
         j.prize_credited > j.prize_drawn
         AND j.spin_multiplier IS NOT NULL
         AND j.prize_credited = round(j.buy_in_amount * j.spin_multiplier, 2)
       )
     ORDER BY j.chips_short DESC
  LOOP
    IF v_row.verdict = 'nobody_paid' THEN v_nobody := v_nobody + 1; END IF;
    IF v_row.chips_short < 0 THEN
      v_over := v_over + 1;
      v_over_amt := v_over_amt - v_row.chips_short;
    END IF;
    CONTINUE WHEN v_row.chips_short IS NULL OR v_row.chips_short <= 0;
    v_unpaid := v_unpaid + 1;
    v_short := v_short + v_row.chips_short;
    v_ids := v_ids || v_row.tournament_id;

    SELECT CASE
             WHEN count(*) FILTER (WHERE tp."position" IS NULL) > 0 THEN 'unranked_survivor'
             WHEN count(*) FILTER (WHERE tp."position" = 1) = 1 THEN 'ranked_but_unpaid'
             ELSE 'other'
           END,
           count(*) FILTER (WHERE tp."position" IS NULL)
      INTO v_shape, v_unranked
      FROM public.tournament_players tp
     WHERE tp.tournament_id = v_row.tournament_id;

    -- One alert per offending tournament, never a duplicate while unresolved.
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'fn_spin_unpaid_check',
           format('Spin drew %s from the reserve and credited %s to players: %s',
                  v_row.prize_drawn, v_row.prize_credited,
                  COALESCE(v_row.name, v_row.tournament_id::text)),
           jsonb_build_object('tournament_id', v_row.tournament_id,
                              'club_id',       v_row.club_id,
                              'prize_drawn',   v_row.prize_drawn,
                              'prize_credited',v_row.prize_credited,
                              'chips_short',   v_row.chips_short,
                              'verdict',       v_row.verdict,
                              'seat_shape',    v_shape,
                              'unranked_seats',v_unranked,
                              'buy_in',        v_row.buy_in_amount,
                              'multiplier',    v_row.spin_multiplier,
                              'drawn_at',      v_row.drawn_at,
                              'detail',        'no money was moved by this check; a human decides the payout')
     WHERE NOT EXISTS (
       SELECT 1 FROM public.financial_alerts fa
        WHERE fa.source = 'fn_spin_unpaid_check'
          AND fa.resolved IS NOT TRUE
          AND fa.context->>'tournament_id' = v_row.tournament_id::text);
    IF FOUND THEN v_alerts := v_alerts + 1; END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok',                    true,
    'since_days',            GREATEST(COALESCE(p_since_days, 30), 1),
    'unpaid_count',          v_unpaid,
    'nobody_paid_count',     v_nobody,
    'chips_at_risk',         round(v_short, 2),
    'over_paid_count',       v_over,
    'chips_over_paid',       round(v_over_amt, 2),
    'alerts_raised',         v_alerts,
    'tournament_ids',        to_jsonb(v_ids));
END;
$_$;

REVOKE ALL ON FUNCTION public.fn_spin_unpaid_check(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_unpaid_check(integer) TO service_role;

-- 3.2 public.fn_ca_prize_overpay_unexplained(interval)
-- Push satellite_seats and SPIN exclusion into CTE p so correlated wallet_transactions
-- lookups and guarantee floor calculations never execute for Spins or satellites.
CREATE OR REPLACE FUNCTION public.fn_ca_prize_overpay_unexplained(p_window interval DEFAULT '10 days'::interval)
 RETURNS TABLE(tournament_id uuid, name text, ended_at timestamp with time zone, prize_pool numeric, guaranteed_prize numeric, paid numeric, excess numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
  WITH p AS (
    SELECT t.id, t.name, t.ended_at, t.tournament_type,
           round(COALESCE(t.prize_pool, 0), 2)       AS pool,
           public.fn_ca_guarantee_place_floor(t.id, t.prize_pool, t.guaranteed_prize, t.bounty_pool) AS guar,
           COALESCE(t.satellite_seats, 0)            AS seats,
           COALESCE((SELECT round(sum(w.amount), 2)
                       FROM public.wallet_transactions w
                      WHERE w.related_entity_id = t.id
                        AND w.type = 'credit'
                        -- bounty money is funded by the bounty pool, not the
                        -- prize pool, and is reconciled by its own check.
                        -- A registration refund hands back a buy-in that
                        -- never became prize money, so it is not a payout
                        -- either (2026-10-05): counting it read every
                        -- refunded registration as an overpay of exactly
                        -- that refund.
                        AND COALESCE(w.category, '') NOT IN ('bounty', 'refund')), 0) AS paid
      FROM public.tournaments t
     WHERE t.status = 'COMPLETED'
       AND COALESCE(t.prize_pool, 0) > 0
       AND t.ended_at > now() - p_window
       AND COALESCE(t.satellite_seats, 0) = 0
       AND t.tournament_type <> 'SPIN'
  )
  SELECT id, name, ended_at, pool, guar, paid, round(paid - GREATEST(pool, guar), 2)
    FROM p
   WHERE paid > GREATEST(pool, guar) + 0.01
     AND seats = 0                       -- a seat is not a share of the pool
     AND tournament_type <> 'SPIN'       -- a Spin pays a club-funded multiple
   ORDER BY paid - GREATEST(pool, guar) DESC;
$$;

REVOKE ALL ON FUNCTION public.fn_ca_prize_overpay_unexplained(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_prize_overpay_unexplained(interval) TO service_role;

-- 3.3 public.fn_refresh_player_stats(timestamp with time zone)
-- Scoped work_mem = 64MB + single-pass LATERAL extraction over hand_history so
-- wide players/actions JSONB is never materialized twice to temp disk, and uses
-- typed PL/pgSQL variables (zero CREATE TEMP TABLE catalog churn) while
-- preserving exact SKIP LOCKED key-ordered upsert and 3-try deadlock retry loop.
CREATE OR REPLACE FUNCTION public.fn_refresh_player_stats(p_since timestamp with time zone DEFAULT (now() - '7 days'::interval))
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET work_mem TO '64MB'
AS $$
DECLARE
  v_users integer := 0;
  v_hands integer := 0;
  v_try integer;
  v_stats jsonb := '[]'::jsonb;
  v_locked_keys text[] := ARRAY[]::text[];
BEGIN
  WITH agg AS (
    SELECT x.user_id,
           t.club_id,
           count(*)::int AS hands,
           count(*) FILTER (WHERE x.vpip)::int AS vpip_hands,
           count(*) FILTER (WHERE x.pfr)::int  AS pfr_hands
      FROM public.hand_history hh
      JOIN public.tables t ON t.id = hh.table_id
      CROSS JOIN LATERAL (
        WITH preflop_acts AS (
          SELECT (a->>'seat')::int AS seat,
                 bool_or(a->>'action' IN ('call','raise','bet','all_in','allin')) AS vpip,
                 bool_or(a->>'action' IN ('raise','bet','all_in','allin')) AS pfr
            FROM jsonb_array_elements(
                   CASE WHEN jsonb_typeof(hh.actions) = 'array' THEN hh.actions ELSE '[]'::jsonb END
                 ) a
           WHERE lower(COALESCE(a->>'stage','')) = 'preflop'
             AND a->>'seat' IS NOT NULL
           GROUP BY 1
        )
        SELECT (pl->>'userId')::uuid AS user_id,
               COALESCE(pa.vpip, false) AS vpip,
               COALESCE(pa.pfr, false)  AS pfr
          FROM jsonb_array_elements(hh.players) pl
          LEFT JOIN preflop_acts pa ON pa.seat = (pl->>'seat')::int
         WHERE pl->>'userId' IS NOT NULL
           AND pl->>'seat' IS NOT NULL
      ) x
     WHERE hh.created_at >= p_since
       AND t.club_id IS NOT NULL
       AND public.fn_ca_launch_accounting_accepts(t.club_id, hh.created_at)
       AND hh.players IS NOT NULL
       AND jsonb_typeof(hh.players) = 'array'
     GROUP BY x.user_id, t.club_id
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(agg)), '[]'::jsonb),
         count(*)::int,
         COALESCE(sum(agg.hands), 0)::int
    INTO v_stats, v_users, v_hands
    FROM agg;

  IF v_users = 0 THEN
    RETURN jsonb_build_object('users', 0, 'hands_counted', 0, 'since', p_since);
  END IF;

  /* A REFRESH STEPS AROUND A LIVE HAND (2026-10-03). The hourly upsert
     wrote every (user, club) row of the last 90 minutes in one statement, in
     no particular order, while the per-hand writers (the hand_history
     fold-stats trigger and the post-commit projection) update the same
     player_stats rows for the seats of each hand they settle. Two writers
     taking the same rows in different orders deadlock: 2 of the 7 runs to
     03:17 UTC were chosen as the victim ("while inserting index tuple ... in
     relation player_stats"), and the whole hour's refresh rolled back.
     Now the refresh first locks, in key order, only the existing rows no live
     hand is holding (SKIP LOCKED), and writes those plus the rows that do not
     exist yet, in key order. A row a hand holds right now is left to that
     hand and refreshed by the next run, which reads the same 90-minute window
     again. If a deadlock still picks this run (a brand-new key raced by a
     hand), only this block rolls back - releasing what it locked - and it
     tries again, up to three times, before failing as before. */
  FOR v_try IN 1 .. 3 LOOP
    BEGIN
      SELECT COALESCE(array_agg(lk.user_id::text || ':' || lk.club_id::text), ARRAY[]::text[])
        INTO v_locked_keys
        FROM (
          SELECT ps.user_id, ps.club_id
            FROM public.player_stats ps
            JOIN jsonb_to_recordset(v_stats) AS rec(user_id uuid, club_id uuid, hands integer, vpip_hands integer, pfr_hands integer)
              ON rec.user_id = ps.user_id AND rec.club_id = ps.club_id
           ORDER BY ps.user_id, ps.club_id
             FOR UPDATE OF ps SKIP LOCKED
        ) lk;

      INSERT INTO public.player_stats (user_id, club_id, hands_played, vpip, pfr, updated_at)
      SELECT rec.user_id, rec.club_id, rec.hands,
             round((rec.vpip_hands::numeric / NULLIF(rec.hands, 0)) * 100, 2),
             round((rec.pfr_hands::numeric  / NULLIF(rec.hands, 0)) * 100, 2),
             now()
        FROM jsonb_to_recordset(v_stats) AS rec(user_id uuid, club_id uuid, hands integer, vpip_hands integer, pfr_hands integer)
       WHERE (rec.user_id::text || ':' || rec.club_id::text) = ANY(v_locked_keys)
          OR NOT EXISTS (SELECT 1 FROM public.player_stats ps
                          WHERE ps.user_id = rec.user_id AND ps.club_id = rec.club_id)
       ORDER BY rec.user_id, rec.club_id
      ON CONFLICT (user_id, club_id) DO UPDATE
         SET hands_played = GREATEST(COALESCE(player_stats.hands_played, 0), EXCLUDED.hands_played),
             vpip = EXCLUDED.vpip,
             pfr  = EXCLUDED.pfr,
             updated_at = now();
      EXIT;
    EXCEPTION WHEN deadlock_detected THEN
      IF v_try >= 3 THEN RAISE; END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object('users', v_users, 'hands_counted', v_hands, 'since', p_since);
END;
$$;

REVOKE ALL ON FUNCTION public.fn_refresh_player_stats(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_refresh_player_stats(timestamp with time zone) TO service_role;

-- 3.4 smarter_private.fn_ca_horse_exposure_hands(timestamp with time zone, integer)
-- Anchored edit preserving LANGUAGE plpgsql STABLE + RETURN QUERY EXECUTE $q$ ... USING p_at, p_per
-- (pinned by tests/the-horse-exposure-hands-are-planned-for-their-own-window.law.test.ts).
DO $edit_horse_exposure_hands$
DECLARE
  v_fn regprocedure := 'smarter_private.fn_ca_horse_exposure_hands(timestamp with time zone,integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $old$  WITH base AS (
    SELECT hh.id, hh.created_at
      FROM public.hand_history hh
     WHERE hh.has_human AND hh.created_at > $1 - interval '60 days' AND hh.created_at <= $1
       AND hh.game_variant IN ('plo4', 'plo5') AND hh.tournament_id IS NULL AND hh.bomb_pot IS NULL
  ), seats AS (
    SELECT f.hand_id, f.user_id, f.game_variant AS game, b.created_at AS played_at,
           COALESCE(p.is_horse, false) AS horse,
           f.net_bb::numeric AS n, COALESCE(f.ev_net_bb, f.net_bb)::numeric AS e
      FROM base b
      JOIN public.ca_hand_facts f ON f.hand_id = b.id
      LEFT JOIN public.profiles p ON p.id = f.user_id
  ),$old$;
  v_new text := $new$  WITH horse_ids AS MATERIALIZED (
    SELECT p.id
      FROM public.profiles p
     WHERE p.is_horse IS TRUE
  ), base AS (
    SELECT hh.id, hh.created_at
      FROM public.hand_history hh
     WHERE hh.has_human AND hh.created_at > $1 - interval '60 days' AND hh.created_at <= $1
       AND hh.game_variant IN ('plo4', 'plo5') AND hh.tournament_id IS NULL AND hh.bomb_pot IS NULL
  ), seats AS MATERIALIZED (
    SELECT f.hand_id, f.user_id, f.game_variant AS game, b.created_at AS played_at,
           (hi.id IS NOT NULL) AS horse,
           f.net_bb::numeric AS n, COALESCE(f.ev_net_bb, f.net_bb)::numeric AS e
      FROM base b
      JOIN public.ca_hand_facts f ON f.hand_id = b.id
      LEFT JOIN horse_ids hi ON hi.id = f.user_id
  ),$new$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'smarter_private.fn_ca_horse_exposure_hands anchor mismatch'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
END $edit_horse_exposure_hands$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_horse_exposure_hands(timestamp with time zone, integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- 3.5 public.fn_ca_cron_failure_watch() [WATCHED GUARD]
-- Anchored edit setting work_mem = '64MB' and truncating return_message to 200 chars
-- inside runs CTE before the window sort, preserving all 20261122145848 invariants.
DO $edit_cron_failure_watch$
DECLARE
  v_fn regprocedure := 'public.fn_ca_cron_failure_watch()'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $old$    WITH runs AS (
      SELECT d.jobid, d.status, d.start_time, d.return_message,$old$;
  v_new text := $new$    WITH runs AS (
      SELECT d.jobid, d.status, d.start_time, left(d.return_message, 200) AS return_message,$new$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.fn_ca_cron_failure_watch anchor mismatch'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  IF position($inv$SELECT 1 FROM public.ca_detector_runs pr$inv$ IN v_def) = 0
     OR position($inv$COALESCE((pr.detail->>'pass')::boolean, true)$inv$ IN v_def) = 0
     OR position($inv$day.runs_7d = 1$inv$ IN v_def) = 0
     OR position($inv$ORDER BY ((day.runs_24h = 0 OR day.runs_7d = 1) AND day.last_finished_failed) DESC$inv$ IN v_def) = 0 THEN
    RAISE EXCEPTION 'public.fn_ca_cron_failure_watch lost a pinned recovery invariant'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE v_def;
END $edit_cron_failure_watch$;

ALTER FUNCTION public.fn_ca_cron_failure_watch()
  SET work_mem = '64MB';

REVOKE ALL ON FUNCTION public.fn_ca_cron_failure_watch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_cron_failure_watch() TO service_role;

-- 3.6 public.fn_ca_engine_crash_watch_selfcheck()
-- Bounded lock_timeout/statement_timeout + FOR UPDATE SKIP LOCKED so an in-flight
-- ca-engine-crash-watch-15s tick never stalls or fails selfcheck with a lock timeout.
CREATE OR REPLACE FUNCTION public.fn_ca_engine_crash_watch_selfcheck()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'smarter_private'
 SET lock_timeout TO '3s'
 SET statement_timeout TO '10s'
AS $function$
DECLARE
  st smarter_private.ca_engine_crash_watch_state;
  v_problem text;
  v_key text;
  v_tick_in_flight boolean := false;
  v_defer boolean := false;
BEGIN
  SELECT * INTO st
    FROM smarter_private.ca_engine_crash_watch_state
   WHERE watch_key = 'live'
     FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'problem', NULL,
      'last_run_at', NULL,
      'deferred_tick_in_flight', true
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-engine-crash-watch-15s' AND active) THEN
    v_problem := 'the 15-second job ca-engine-crash-watch-15s is missing or switched off';
  ELSIF st.last_run_at IS NULL OR st.last_run_at < clock_timestamp() - interval '90 seconds' THEN
    -- Probe whether ca-engine-crash-watch-15s is actively in flight (holding
    -- its exclusive transaction advisory lock). Defer firing between 90s and
    -- 150s while a live tick is completing so an in-flight probe does not
    -- false-fire EngineCrashAlarmSilent (2026-12-14 10:09:55Z incident).
    v_tick_in_flight := NOT pg_catalog.pg_try_advisory_lock_shared(hashtextextended('ca-engine-crash-watch-tick', 0));
    IF NOT v_tick_in_flight THEN
      PERFORM pg_catalog.pg_advisory_unlock_shared(hashtextextended('ca-engine-crash-watch-tick', 0));
    END IF;
    IF v_tick_in_flight AND st.last_run_at IS NOT NULL AND st.last_run_at >= clock_timestamp() - interval '150 seconds' THEN
      v_defer := true;
    ELSE
      v_problem := 'the 15-second engine crash watch has not completed a read since '
                   || smarter_private.ca_engine_crash_chicago(st.last_run_at);
    END IF;
  END IF;

  IF v_problem IS NOT NULL AND st.silent_event_key IS NULL THEN
    v_key := 'silent:' || floor(extract(epoch FROM clock_timestamp()))::bigint::text;
    PERFORM public.fn_record_operational_alert('engine-crash-alarm', v_key, 'EngineCrashAlarmSilent', 'firing', 'critical',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                         'summary', 'The engine crash alarm stopped watching: ' || v_problem,
                         'detected_at', clock_timestamp(),
                         'labels', jsonb_build_object('alertname', 'EngineCrashAlarmSilent', 'severity', 'critical',
                                                      'component', 'engine', 'scope_id', 'engine-crash-alarm')));
    UPDATE smarter_private.ca_engine_crash_watch_state SET silent_event_key = v_key WHERE watch_key = 'live';
  ELSIF v_problem IS NULL AND NOT v_defer AND st.silent_event_key IS NOT NULL THEN
    PERFORM public.fn_record_operational_alert('engine-crash-alarm', st.silent_event_key || ':resolved', 'EngineCrashAlarmSilent', 'resolved', 'critical',
      jsonb_build_object('target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca',
                         'resolved_at', clock_timestamp(), 'resolves', st.silent_event_key,
                         'labels', jsonb_build_object('alertname', 'EngineCrashAlarmSilent', 'severity', 'critical',
                                                      'component', 'engine', 'scope_id', 'engine-crash-alarm')));
    UPDATE smarter_private.ca_engine_crash_watch_state SET silent_event_key = NULL WHERE watch_key = 'live';
  END IF;
  RETURN jsonb_build_object('ok', v_problem IS NULL, 'problem', v_problem, 'last_run_at', st.last_run_at, 'deferred_tick_in_flight', v_defer);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_engine_crash_watch_selfcheck() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_engine_crash_watch_selfcheck() TO service_role;

-- 3.7 public.fn_ca_incident_escalation_tick() [WATCHED GUARD]
-- Non-blocking advisory lock, bounded lock/statement timeouts, FOR UPDATE OF i
-- SKIP LOCKED on aged-out resolution, and set-based escalation UPDATE.
CREATE OR REPLACE FUNCTION public.fn_ca_incident_escalation_tick()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '2s'
 SET statement_timeout TO '15s'
AS $$
DECLARE
  v_auto int := 0;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(hashtextextended('ca_incident_escalation_tick', 0)) THEN
    RETURN 0;
  END IF;

  /* PHASE 6.3 (2026-09-05): AUTO-RESOLVE ON CLEAR. A detector registered with
     auto_resolve_hours names a transient finding (an hour's drift, a refused
     leg, a shadow disagreement): if the same dedupe_key has not been seen
     again for that long, the finding cleared itself and the row says so.
     A finding that keeps recurring keeps its last_seen_at fresh and stays open.

     2026-09-20: "IT CLEARED ITSELF" IS A GUESS, SO IT IS NAMED AS ONE.
     This branch used to write status='resolved' with
     correction_ref = 'verified: not seen again for N hours', and its comment
     said "the detector kept running". For a POLLING detector that is true, and
     fn_ca_resolve_cleared_incidents closes those properly on two recorded
     clean runs. For an EVENT MIRROR - financial_alerts and
     ledger_reconcile_log copied onto the board by their triggers - there is no
     detector still running: a quiet stream means only that nothing was
     written, which happens both when a defect is fixed and when the writer
     dies. Law 10.86 rule 1: that outcome is "I could not tell", it gets its own
     name, and it never borrows the word "verified". */
  WITH aged_targets AS (
    SELECT i.id, r.auto_resolve_hours
      FROM public.ca_drift_incidents i
      JOIN public.ca_detector_registry r
        ON r.source = i.source
       AND r.status = 'active'
       AND r.auto_resolve_hours IS NOT NULL
     WHERE i.status IN ('open','acknowledged','reconciling')
       AND COALESCE(i.last_seen_at, i.detected_at) < now() - make_interval(hours => r.auto_resolve_hours)
     ORDER BY i.id
       FOR UPDATE OF i SKIP LOCKED
  ),
  aged AS (
    UPDATE public.ca_drift_incidents i
       SET status        = 'resolved',
           closure_basis = 'aged_out_unverified',
           resolved_at   = now(),
           resolution    = format(
             'AGED OUT - NOT VERIFIED. This finding was last reported at %s and has not been '
             'reported again for %s hours, which is the quiet window measured for %s '
             '(ca_detector_registry.auto_resolve_hours, derived as 3x the source''s own p99 '
             'inter-arrival gap, floored at 24h). NOTHING WAS RE-MEASURED AND NO CHIPS MOVED. '
             'A silent stream is not proof the condition was fixed - it is equally what a dead '
             'writer looks like. This row is cleared off the board so the board keeps meaning '
             'something; if the condition is still live it will be filed again as a fresh '
             'incident the next time it is reported.',
             to_char(COALESCE(i.last_seen_at, i.detected_at), 'YYYY-MM-DD HH24:MI:SS UTC'),
             t.auto_resolve_hours, i.source),
           root_cause    = CASE
             WHEN length(btrim(coalesce(i.root_cause,''))) >= 40 THEN i.root_cause
             ELSE 'Never established. This incident was retired because its source stopped '
                  'reporting it, not because anyone found out what was wrong. If it matters, '
                  'the evidence is in ca_incident_events and in the source stream behind it.'
             END,
           correction_ref = format(
             'aged-out: %s stopped reporting this for %s hours (last seen %s); not re-measured',
             i.source, t.auto_resolve_hours,
             to_char(COALESCE(i.last_seen_at, i.detected_at), 'YYYY-MM-DD HH24:MI:SS'))
      FROM aged_targets t
     WHERE i.id = t.id
    RETURNING i.id, i.source, i.severity, i.dedupe_key, i.occurrences,
              COALESCE(i.last_seen_at, i.detected_at) AS last_seen,
              t.auto_resolve_hours AS window_hours
  )
  INSERT INTO public.ca_incident_events (incident_id, kind, actor_label, detail)
  SELECT a.id, 'status_change', 'ca-incident-escalation-tick',
         jsonb_build_object(
           'note', 'aged out, not verified: no report for ' || a.window_hours
                   || 'h (ca_detector_registry.auto_resolve_hours). Nothing was re-measured.',
           'closure_basis', 'aged_out_unverified',
           'source', a.source, 'severity', a.severity, 'dedupe_key', a.dedupe_key,
           'occurrences_at_close', a.occurrences,
           'last_seen_at', a.last_seen, 'quiet_window_hours', a.window_hours)
    FROM aged a;
  GET DIAGNOSTICS v_auto = ROW_COUNT;

  -- ONE PUSH PER DRIFT (Dan, 2026-09-01): the raise already pushed; this tick
  -- keeps the dashboard's clock honest in one set-based SKIP LOCKED update.
  WITH candidates AS (
    SELECT i.id,
           i.escalation_level,
           i.past_target,
           extract(epoch FROM now() - i.detected_at) / 60.0 AS age_min,
           COALESCE(r.sla_hours, 24)::numeric AS sla_hours
      FROM public.ca_drift_incidents i
      LEFT JOIN public.ca_detector_registry r ON r.source = i.source
     WHERE i.status IN ('open','acknowledged','reconciling')
       AND i.severity IN ('critical','warning')
     ORDER BY i.detected_at
     LIMIT 200
  ),
  computed AS (
    SELECT c.id,
           CASE
             WHEN c.age_min >= c.sla_hours * 60 AND c.past_target IS NOT TRUE
               THEN GREATEST(c.escalation_level, 4)
             WHEN c.age_min >= 15 AND c.escalation_level < 3 THEN 3
             WHEN c.age_min >= 10 AND c.escalation_level < 2 THEN 2
             WHEN c.age_min >= 5  AND c.escalation_level < 1 THEN 1
             ELSE c.escalation_level
           END AS new_level,
           CASE
             WHEN c.age_min >= c.sla_hours * 60 AND c.past_target IS NOT TRUE
               THEN true
             ELSE c.past_target
           END AS new_past_target,
           c.escalation_level AS old_level,
           c.past_target AS old_past_target
      FROM candidates c
  ),
  to_update AS (
    SELECT i.id, u.new_level, u.new_past_target
      FROM computed u
      JOIN public.ca_drift_incidents i ON i.id = u.id
     WHERE u.new_level IS DISTINCT FROM u.old_level
        OR u.new_past_target IS DISTINCT FROM u.old_past_target
     ORDER BY i.id
       FOR UPDATE OF i SKIP LOCKED
  )
  UPDATE public.ca_drift_incidents i
     SET escalation_level = u.new_level,
         past_target      = u.new_past_target
    FROM to_update u
   WHERE i.id = u.id;

  RETURN v_auto;
END $$;

REVOKE ALL ON FUNCTION public.fn_ca_incident_escalation_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_incident_escalation_tick() TO service_role;

-- Declare both watched guard redefinitions in the same transaction so
-- fn_ca_guard_defs_watch records the new baselines cleanly.
DO $declare_guards$
BEGIN
  IF to_regprocedure('public.fn_ca_declare_guard_redefinition(text,text)') IS NOT NULL THEN
    PERFORM public.fn_ca_declare_guard_redefinition(
      'fn_ca_cron_failure_watch',
      'migration 20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum'
    );
    PERFORM public.fn_ca_declare_guard_redefinition(
      'fn_ca_incident_escalation_tick',
      'migration 20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum'
    );
  END IF;
END $declare_guards$;

-- 3.8 public.fn_ca_operator_floor_hold_watchdog()
-- Anchored edit setting lock_timeout = 2s, statement_timeout = 15s,
-- non-blocking pg_try_advisory_xact_lock(530093), and fast-path skip of
-- step (c) when no unresumed closed ca_operator_table_closes exist.
DO $edit_floor_hold_watchdog$
DECLARE
  v_fn regprocedure := 'public.fn_ca_operator_floor_hold_watchdog()'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old_idle text := $old$     AND NOT EXISTS (
       SELECT 1
       FROM public.ca_operator_table_closes c
       JOIN public.ca_launch_operator_scopes m ON m.operation_id = c.operation_id AND m.actor_id = c.actor_id
       JOIN public.ca_engine_operator_commands cc ON cc.id = c.operation_id AND cc.actor_id = c.actor_id
            AND cc.domain = 'floor' AND cc.action = 'close_cash' AND cc.status = 'completed'
       JOIN public.tables t ON t.id = c.table_id AND t.tournament_id IS NULL
            AND (t.club_id = ANY(m.club_ids) OR t.union_id = ANY(m.club_ids))
       JOIN LATERAL (
         SELECT r.* FROM public.ca_operator_floor_hold_releases r
          WHERE r.scoped AND r.actor_id = c.actor_id AND r.released_at >= cc.created_at
          ORDER BY r.released_at DESC LIMIT 1) r ON true
   WHERE c.status = 'closed'
        AND NOT EXISTS (SELECT 1 FROM public.ca_operator_floor_hold)
        AND public.fn_ca_launch_cash_close_resumed(c.table_id, c.operation_id) IS NOT TRUE
     ) THEN$old$;
  v_new_idle text := $new$     AND (
       NOT EXISTS (
         SELECT 1
           FROM public.ca_operator_table_closes c
          WHERE c.status = 'closed'
            AND NOT EXISTS (
              SELECT 1 FROM public.ca_launch_floor_resume_receipts rr
               WHERE rr.table_id = c.table_id AND rr.close_operation_id = c.operation_id
            )
       )
       OR NOT EXISTS (
         SELECT 1
         FROM public.ca_operator_table_closes c
         JOIN public.ca_launch_operator_scopes m ON m.operation_id = c.operation_id AND m.actor_id = c.actor_id
         JOIN public.ca_engine_operator_commands cc ON cc.id = c.operation_id AND cc.actor_id = c.actor_id
              AND cc.domain = 'floor' AND cc.action = 'close_cash' AND cc.status = 'completed'
         JOIN public.tables t ON t.id = c.table_id AND t.tournament_id IS NULL
              AND (t.club_id = ANY(m.club_ids) OR t.union_id = ANY(m.club_ids))
         JOIN LATERAL (
           SELECT r.* FROM public.ca_operator_floor_hold_releases r
            WHERE r.scoped AND r.actor_id = c.actor_id AND r.released_at >= cc.created_at
            ORDER BY r.released_at DESC LIMIT 1) r ON true
        WHERE c.status = 'closed'
          AND NOT EXISTS (SELECT 1 FROM public.ca_operator_floor_hold)
          AND public.fn_ca_launch_cash_close_resumed(c.table_id, c.operation_id) IS NOT TRUE
       )
     ) THEN$new$;
  v_old_lock text := $old$  -- The same lane every floor command takes, so a park, a resume and this
  -- watch never interleave.
  PERFORM pg_advisory_xact_lock(530093);$old$;
  v_new_lock text := $new$  -- The same lane every floor command takes, taken non-blockingly so a live
  -- park or resume command never piles up watchdog ticks behind it.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(530093) THEN
    EXIT reconcile_floor;
  END IF;$new$;
  v_old_step_c text := $old$  -- (c) A close that finished after its hold was released gets its receipt now,
  -- from the release row, so the table is proven resumed.
  INSERT INTO public.ca_launch_floor_resume_receipts (table_id, close_operation_id, park_operation_id, resume_operation_id, actor_id)
  SELECT c.table_id, c.operation_id, r.park_operation_id, r.resume_operation_id, c.actor_id
    FROM public.ca_operator_table_closes c
    JOIN public.ca_launch_operator_scopes m ON m.operation_id = c.operation_id AND m.actor_id = c.actor_id
    JOIN public.ca_engine_operator_commands cc ON cc.id = c.operation_id AND cc.actor_id = c.actor_id
         AND cc.domain = 'floor' AND cc.action = 'close_cash' AND cc.status = 'completed'
    JOIN public.tables t ON t.id = c.table_id AND t.tournament_id IS NULL
         AND (t.club_id = ANY(m.club_ids) OR t.union_id = ANY(m.club_ids))
    JOIN LATERAL (
      SELECT r.* FROM public.ca_operator_floor_hold_releases r
       WHERE r.scoped AND r.actor_id = c.actor_id AND r.released_at >= cc.created_at
       ORDER BY r.released_at DESC LIMIT 1) r ON true
   WHERE c.status = 'closed'
     AND NOT EXISTS (SELECT 1 FROM public.ca_operator_floor_hold)
     AND public.fn_ca_launch_cash_close_resumed(c.table_id, c.operation_id) IS NOT TRUE
  ON CONFLICT (table_id, close_operation_id) DO NOTHING;
  GET DIAGNOSTICS v_late_receipts = ROW_COUNT;$old$;
  v_new_step_c text := $new$  -- (c) A close that finished after its hold was released gets its receipt now,
  -- from the release row, so the table is proven resumed. Fast-path skip when
  -- no unresumed closed ca_operator_table_closes exist.
  IF NOT EXISTS (SELECT 1 FROM public.ca_operator_floor_hold)
     AND EXISTS (
       SELECT 1
         FROM public.ca_operator_table_closes c
        WHERE c.status = 'closed'
          AND NOT EXISTS (
            SELECT 1 FROM public.ca_launch_floor_resume_receipts rr
             WHERE rr.table_id = c.table_id AND rr.close_operation_id = c.operation_id
          )
     ) THEN
    INSERT INTO public.ca_launch_floor_resume_receipts (table_id, close_operation_id, park_operation_id, resume_operation_id, actor_id)
    SELECT c.table_id, c.operation_id, r.park_operation_id, r.resume_operation_id, c.actor_id
      FROM public.ca_operator_table_closes c
      JOIN public.ca_launch_operator_scopes m ON m.operation_id = c.operation_id AND m.actor_id = c.actor_id
      JOIN public.ca_engine_operator_commands cc ON cc.id = c.operation_id AND cc.actor_id = c.actor_id
           AND cc.domain = 'floor' AND cc.action = 'close_cash' AND cc.status = 'completed'
      JOIN public.tables t ON t.id = c.table_id AND t.tournament_id IS NULL
           AND (t.club_id = ANY(m.club_ids) OR t.union_id = ANY(m.club_ids))
      JOIN LATERAL (
        SELECT r.* FROM public.ca_operator_floor_hold_releases r
         WHERE r.scoped AND r.actor_id = c.actor_id AND r.released_at >= cc.created_at
         ORDER BY r.released_at DESC LIMIT 1) r ON true
     WHERE c.status = 'closed'
       AND NOT EXISTS (SELECT 1 FROM public.ca_operator_floor_hold)
       AND public.fn_ca_launch_cash_close_resumed(c.table_id, c.operation_id) IS NOT TRUE
    ON CONFLICT (table_id, close_operation_id) DO NOTHING;
    GET DIAGNOSTICS v_late_receipts = ROW_COUNT;
  END IF;$new$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old_idle, ''))) / length(v_old_idle) <> 1
     OR (length(v_def) - length(replace(v_def, v_old_lock, ''))) / length(v_old_lock) <> 1
     OR (length(v_def) - length(replace(v_def, v_old_step_c, ''))) / length(v_old_step_c) <> 1 THEN
    RAISE EXCEPTION 'public.fn_ca_operator_floor_hold_watchdog anchor mismatch'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old_idle, v_new_idle);
  v_def := replace(v_def, v_old_lock, v_new_lock);
  v_def := replace(v_def, v_old_step_c, v_new_step_c);
  EXECUTE v_def;
END $edit_floor_hold_watchdog$;

ALTER FUNCTION public.fn_ca_operator_floor_hold_watchdog()
  SET lock_timeout = '2s';
ALTER FUNCTION public.fn_ca_operator_floor_hold_watchdog()
  SET statement_timeout = '15s';

REVOKE ALL ON FUNCTION public.fn_ca_operator_floor_hold_watchdog() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_operator_floor_hold_watchdog() TO service_role;

-- 3.9 public.sp_prune_hand_state_snapshots(integer)
-- Lower inner v_page from 125 to 50 while preserving 8s deadline, cursor, and all guards.
CREATE OR REPLACE FUNCTION public.sp_prune_hand_state_snapshots(p_batch integer DEFAULT 5000)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '20s'
AS $$
DECLARE
 v_cursor smarter_private.snapshot_retention_scan;
 v_seen integer := 0;
 v_page integer;
 v_page_seen integer;
 v_last_at timestamptz;
 v_last_id uuid;
 v_n integer;
 v_deleted integer := 0;
 v_limit integer := LEAST(10000, GREATEST(COALESCE(p_batch,5000),1));
 v_deadline timestamptz := clock_timestamp() + interval '8 seconds';
BEGIN
 -- SNAPSHOT RETENTION PAGES BY ITS COVERED INDEX (2026-11-19, 20261119173316).
 -- The cron already takes its advisory lock. Other callers must not race
 -- the same scan position or wait behind a long retention transaction.
 SELECT * INTO v_cursor FROM smarter_private.snapshot_retention_scan
  WHERE singleton FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN 0; END IF;
 LOOP
  EXIT WHEN v_seen >= v_limit OR clock_timestamp() >= v_deadline;
  v_page := LEAST(50, v_limit - v_seen);
  -- MATERIALIZED is the work boundary: the page is an index-only keyset read
  -- (idx_hand_state_snapshots_retention_cover), and only certified rows with
  -- no reserved permit ever reach the DELETE and its eligibility function.
  WITH page AS MATERIALIZED (
   SELECT s.id,s.created_at,s.table_id,s.hand_number FROM public.hand_state_snapshots s
    WHERE s.created_at >= v_cursor.through_at
      AND (s.created_at,s.id) > (v_cursor.through_at,v_cursor.after_id)
      AND s.created_at < statement_timestamp()-interval '8 days'
    ORDER BY s.created_at,s.id LIMIT v_page
  ), certified AS MATERIALIZED (
   SELECT p.id FROM page p
    WHERE EXISTS (SELECT 1 FROM smarter_private.horse_adaptive_disposal_certificates c
                   WHERE c.table_id=p.table_id AND c.hand_number=p.hand_number)
      AND NOT EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits fp
                       WHERE fp.table_id=p.table_id AND fp.hand_number=p.hand_number AND fp.state='reserved')
  ), doomed AS (
   -- Same authoritative eligibility function, certificate and interrupted
   -- hand holds, rechecked by the DELETE. No human/BBJ/escrow witness relaxed.
   DELETE FROM public.hand_state_snapshots h USING certified d WHERE h.id=d.id
    AND h.updated_at < statement_timestamp()-interval '8 days'
    AND EXISTS (SELECT 1 FROM smarter_private.horse_adaptive_disposal_certificates c
                 WHERE c.table_id=h.table_id AND c.hand_number=h.hand_number)
    AND NOT EXISTS (SELECT 1 FROM smarter_private.f06_hand_permits p
                     WHERE p.table_id=h.table_id AND p.hand_number=h.hand_number AND p.state='reserved')
    AND smarter_private.horse_snapshot_disposable(h.id)
   RETURNING 1
  )
  SELECT (SELECT count(*) FROM doomed),
         (SELECT count(*) FROM page),
         (SELECT created_at FROM page ORDER BY created_at DESC,id DESC LIMIT 1),
         (SELECT id FROM page ORDER BY created_at DESC,id DESC LIMIT 1)
    INTO v_n,v_page_seen,v_last_at,v_last_id;
  EXIT WHEN v_page_seen=0;
  v_deleted := v_deleted+v_n;
  v_seen := v_seen+v_page_seen;
  v_cursor.through_at := v_last_at;
  v_cursor.after_id := v_last_id;
  EXIT WHEN v_page_seen < v_page;
 END LOOP;
 IF v_seen=0 THEN
  -- End of pass: revisit refused witnesses on the next existing cron call.
  -- They may become disposable after their original owning hand completes.
  v_cursor.through_at := '-infinity';
  v_cursor.after_id := '00000000-0000-0000-0000-000000000000';
 END IF;
 UPDATE smarter_private.snapshot_retention_scan
  SET through_at=v_cursor.through_at,after_id=v_cursor.after_id,
      examined=examined+v_seen,updated_at=clock_timestamp() WHERE singleton;
 RETURN v_deleted;
END
$$;

REVOKE ALL ON FUNCTION public.sp_prune_hand_state_snapshots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sp_prune_hand_state_snapshots(integer) TO service_role;

-- 3.10 public.sp_prune_hand_history(integer)
-- Anchored edit pushing hh.has_human IS FALSE into scanned CTE so
-- idx_hand_history_horse_only_created_id is used and forever-retained
-- has_human = true rows are never scanned, locked, or heap-fetched.
DO $edit_sp_prune_hand_history$
DECLARE
  v_fn regprocedure := 'public.sp_prune_hand_history(integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $old$    WITH scanned AS MATERIALIZED (
      SELECT hh.id,hh.created_at FROM public.hand_history hh
       WHERE hh.created_at<now()-v_window$old$;
  v_new text := $new$    WITH scanned AS MATERIALIZED (
      SELECT hh.id,hh.created_at FROM public.hand_history hh
       WHERE hh.has_human IS FALSE
         AND hh.created_at<now()-v_window$new$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'public.sp_prune_hand_history anchor mismatch'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  IF position('horse_retention_days' IN v_def) = 0 THEN
    RAISE EXCEPTION 'public.sp_prune_hand_history lost horse_retention_days config read'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE v_def;
END $edit_sp_prune_hand_history$;

REVOKE ALL ON FUNCTION public.sp_prune_hand_history(integer) FROM PUBLIC, anon, authenticated, service_role;

-- 3.11 public.fn_ca_prune_tournament_manager_wakes(interval, integer)
-- Owner-only FK-safe bounded pruner for consumed tournament_manager_wakes,
-- wired into public.fn_ca_prune_operational_telemetry (no new cron.job row).
CREATE OR REPLACE FUNCTION public.fn_ca_prune_tournament_manager_wakes(
  p_keep interval DEFAULT interval '7 days',
  p_batch integer DEFAULT 5000
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '10s'
 SET lock_timeout TO '1s'
AS $function$
DECLARE
  v_batch integer := LEAST(10000, GREATEST(COALESCE(p_batch, 5000), 1));
  v_cutoff timestamptz;
  v_tourn_id uuid;
  v_deleted integer := 0;
BEGIN
  IF p_keep IS NULL OR p_keep < interval '7 days' THEN
    RAISE EXCEPTION 'tournament_manager_wakes keeps at least 7 days' USING ERRCODE = '22023';
  END IF;

  IF NOT pg_catalog.pg_try_advisory_xact_lock(hashtextextended('ca_prune_tournament_manager_wakes', 0)) THEN
    RETURN 0;
  END IF;

  IF to_regclass('public.tournament_manager_wakes') IS NULL THEN
    RETURN 0;
  END IF;

  v_cutoff := now() - p_keep;

  -- Obey the tournament wake-lock protocol in deterministic tournament_id order
  -- so pruning never deadlocks against fn_ack_tournament_manager_wakes.
  FOR v_tourn_id IN
    SELECT DISTINCT s.tournament_id
      FROM (
        SELECT w.tournament_id
          FROM public.tournament_manager_wakes w
         WHERE w.consumed_at IS NOT NULL
           AND w.consumed_at < v_cutoff
           AND NOT EXISTS (
             SELECT 1
               FROM public.tournament_capacity_table_receipts r
              WHERE r.manager_wake_id = w.id
           )
         ORDER BY w.id
         LIMIT v_batch
      ) s
     ORDER BY s.tournament_id
  LOOP
    PERFORM pg_advisory_xact_lock_shared(
      hashtextextended('ca:tournament-manager-wakes:v1:' || v_tourn_id::text, 0)
    );
  END LOOP;

  WITH doomed AS MATERIALIZED (
    SELECT w.id
      FROM public.tournament_manager_wakes w
     WHERE w.consumed_at IS NOT NULL
       AND w.consumed_at < v_cutoff
       AND NOT EXISTS (
         SELECT 1
           FROM public.tournament_capacity_table_receipts r
          WHERE r.manager_wake_id = w.id
       )
     ORDER BY w.id
     LIMIT v_batch
       FOR UPDATE OF w SKIP LOCKED
  )
  DELETE FROM public.tournament_manager_wakes t
   USING doomed d
   WHERE t.id = d.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_prune_tournament_manager_wakes(interval, integer)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.fn_ca_prune_tournament_manager_wakes(interval, integer) IS
  'Owner-only FK-safe bounded rolling retention for consumed public.tournament_manager_wakes (>= 7 days), preserving rows referenced by public.tournament_capacity_table_receipts.';

-- Wire fn_ca_prune_tournament_manager_wakes into fn_ca_prune_operational_telemetry
-- via anchored substitution (preserves existing cron/heartbeat deletion logic verbatim).
DO $edit_prune_operational_telemetry$
DECLARE
  v_fn regprocedure := 'public.fn_ca_prune_operational_telemetry(interval,interval,integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old_decl text := $old$  v_hb_deleted integer := 0;
BEGIN$old$;
  v_new_decl text := $new$  v_hb_deleted integer := 0;
  v_wakes_deleted integer := 0;
BEGIN$new$;
  v_old_skip text := $old$    RETURN jsonb_build_object(
      'skipped', true,
      'cron_deleted', 0,
      'heartbeat_deleted', 0
    );$old$;
  v_new_skip text := $new$    RETURN jsonb_build_object(
      'skipped', true,
      'cron_deleted', 0,
      'heartbeat_deleted', 0,
      'wakes_deleted', 0
    );$new$;
  v_old_ret text := $old$  RETURN jsonb_build_object(
    'skipped', false,
    'cron_deleted', v_cron_deleted,
    'heartbeat_deleted', v_hb_deleted
  );$old$;
  v_new_ret text := $new$  IF to_regprocedure('public.fn_ca_prune_tournament_manager_wakes(interval,integer)') IS NOT NULL THEN
    v_wakes_deleted := public.fn_ca_prune_tournament_manager_wakes(
      GREATEST(p_cron_keep, interval '7 days'),
      LEAST(v_batch, 5000)
    );
  END IF;

  RETURN jsonb_build_object(
    'skipped', false,
    'cron_deleted', v_cron_deleted,
    'heartbeat_deleted', v_hb_deleted,
    'wakes_deleted', v_wakes_deleted
  );$new$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_old_decl, ''))) / length(v_old_decl) <> 1
     OR (length(v_def) - length(replace(v_def, v_old_skip, ''))) / length(v_old_skip) <> 1
     OR (length(v_def) - length(replace(v_def, v_old_ret, ''))) / length(v_old_ret) <> 1 THEN
    RAISE EXCEPTION 'public.fn_ca_prune_operational_telemetry anchor mismatch'
      USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old_decl, v_new_decl);
  v_def := replace(v_def, v_old_skip, v_new_skip);
  v_def := replace(v_def, v_old_ret, v_new_ret);
  EXECUTE v_def;
END $edit_prune_operational_telemetry$;

REVOKE ALL ON FUNCTION public.fn_ca_prune_operational_telemetry(interval, interval, integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- 3.13 public.fn_ca_promo_integrity_accept_hand(...)
-- Add sargable entity_id = ANY(place_ids) alongside the exact per-row predicate
-- so ca_promo_integrity_place index is used while keeping 100% identical semantics.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_accept_hand(p_hand uuid, p_table uuid, p_stacks jsonb, p_facts jsonb, p_places jsonb, p_bank_fee numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE request jsonb;prior jsonb;positions jsonb;r jsonb;s jsonb;k record;fund record;
 held numeric;promo_before numeric;promo_after numeric;ending numeric;starting numeric;investment numeric;
 lost numeric;forwarded numeric;unused numeric;place uuid;winner uuid;winner_place uuid;winner_club uuid;
 gain numeric;capacity numeric;safe_pair boolean;case_id uuid;donation numeric;exact_amount numeric;
 place_ids uuid[];
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN RETURN; END IF;
 -- Retain only original monetary inputs, never the best-effort hand stats.
 request:=jsonb_build_object('table',p_table,'stacks',p_stacks,
  'facts',jsonb_build_object('contributions',p_facts->'contributions','returned_uncalled',p_facts->'returned_uncalled',
   'insurance_present',COALESCE(p_facts->'insurance','[]'::jsonb) NOT IN('[]'::jsonb,'null'::jsonb)),
  'places',p_places,'bank_fee',p_bank_fee);
 SELECT h.request INTO prior FROM public.ca_promo_integrity_hand_receipts h WHERE h.hand_id=p_hand;
 IF FOUND THEN
  IF prior IS DISTINCT FROM request THEN RAISE EXCEPTION 'original_integrity_hand_conflict'; END IF;
  RETURN;
 END IF;
 place_ids:=ARRAY[p_table] || COALESCE((
  SELECT array_agg(DISTINCT kv.v::uuid)
    FROM jsonb_each_text(CASE WHEN jsonb_typeof(p_places)='object' THEN p_places ELSE '{}'::jsonb END) AS kv(k,v)
   WHERE kv.v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 ), ARRAY[]::uuid[]);
 -- Ordinary unrestricted hands need no enduring integrity receipt.
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND h.entity_id=ANY(place_ids)
   AND h.entity_id=COALESCE((p_places->>h.user_id::text)::uuid,p_table)
   AND h.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=h.case_id)
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=h.user_id::text)
     OR (p_places ? h.user_id::text)
     OR COALESCE((p_facts->'contributions'->>h.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>h.user_id::text)::numeric,0)<>0
   ))
  AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_funding f WHERE f.hand_id=p_hand
   AND f.principal_lost>f.principal_before/2 AND f.principal_lost>0) AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_cash_positions WHERE hand_id=p_hand AND profit_before>0) THEN RETURN; END IF;
 IF p_bank_fee IS NULL OR p_bank_fee<0 OR p_bank_fee::text IN('NaN','Infinity','-Infinity') THEN
  RAISE EXCEPTION 'original_integrity_bank_fee_required'; END IF;
 PERFORM 1 FROM public.ca_promo_integrity_cases c WHERE c.id IN(
  SELECT h.case_id FROM public.ca_promo_integrity_custody h WHERE h.kind='table_stack'
   AND h.entity_id=ANY(place_ids)
   AND h.entity_id=COALESCE((p_places->>h.user_id::text)::uuid,p_table) AND h.amount>0
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=h.user_id::text)
     OR (p_places ? h.user_id::text)
     OR COALESCE((p_facts->'contributions'->>h.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>h.user_id::text)::numeric,0)<>0
   ))
  ORDER BY c.id FOR UPDATE;
 -- Freeze original H positions before any incoming winnings acquire a hold.
 SELECT COALESCE(jsonb_agg(to_jsonb(q)),'[]') INTO positions FROM (
  SELECT c.club_id,c.user_id,c.entity_id,sum(c.amount) AS amount
  FROM public.ca_promo_integrity_custody c
  WHERE c.kind='table_stack' AND c.entity_id=ANY(place_ids)
   AND c.entity_id=COALESCE((p_places->>c.user_id::text)::uuid,p_table)
   AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=c.case_id)
   AND (
     EXISTS(SELECT 1 FROM jsonb_array_elements(p_stacks) e WHERE e->>'user_id'=c.user_id::text)
     OR (p_places ? c.user_id::text)
     OR COALESCE((p_facts->'contributions'->>c.user_id::text)::numeric,0)<>0
     OR COALESCE((p_facts->'returned_uncalled'->>c.user_id::text)::numeric,0)<>0
   )
  GROUP BY c.club_id,c.user_id,c.entity_id) q;
 SELECT (value->>'user_id')::uuid,(value->>'stack')::numeric-(value->>'stack_before')::numeric
 INTO winner,gain FROM jsonb_array_elements(p_stacks)
 WHERE (value->>'stack')::numeric>(value->>'stack_before')::numeric ORDER BY value->>'user_id' LIMIT 1;
 safe_pair:=jsonb_array_length(p_stacks)=2 AND gain>0
  AND COALESCE(p_facts->'insurance','[]'::jsonb) IN('[]'::jsonb,'null'::jsonb)
  AND (SELECT count(*) FROM jsonb_array_elements(p_stacks) WHERE (value->>'stack')::numeric>(value->>'stack_before')::numeric)=1
  AND (SELECT sum((value->>'stack')::numeric-(value->>'stack_before')::numeric) FROM jsonb_array_elements(p_stacks))=-p_bank_fee;
 winner_place:=COALESCE((p_places->>winner::text)::uuid,p_table);
 -- The original accepted provenance binds the recipient's actual funding
 -- club. Never infer a payer from current club membership or best-effort stats.
 SELECT min(f->>'funding_club_id')::uuid INTO winner_club
 FROM public.cash_hand_provenance_receipts h
 CROSS JOIN LATERAL jsonb_array_elements(h.participants) participant
 CROSS JOIN LATERAL jsonb_array_elements(participant->'funding_receipts') f
 WHERE h.hand_id=p_hand AND h.status='captured' AND h.all_players_included AND h.funding_provenance_complete
  AND participant->>'user_id'=winner::text
 HAVING count(DISTINCT f->>'funding_club_id')=1;
 safe_pair:=COALESCE(safe_pair,false) AND winner_club IS NOT NULL;
 capacity:=COALESCE(gain,0);
 FOR r IN SELECT value FROM jsonb_array_elements(positions) ORDER BY value->>'club_id',value->>'user_id' LOOP
  SELECT value INTO s FROM jsonb_array_elements(p_stacks) WHERE value->>'user_id'=r->>'user_id';
  IF s IS NULL THEN
   IF (p_places ? (r->>'user_id'))
    OR COALESCE((p_facts->'contributions'->>(r->>'user_id'))::numeric,0)<>0
    OR COALESCE((p_facts->'returned_uncalled'->>(r->>'user_id'))::numeric,0)<>0 THEN
    RAISE EXCEPTION 'held_original_hand_participant_missing';
   END IF;
   CONTINUE;
  END IF;
  place:=(r->>'entity_id')::uuid;held:=(r->>'amount')::numeric;
  starting:=(s->>'stack_before')::numeric;ending:=(s->>'stack')::numeric;
  SELECT COALESCE(f.principal_before,0) INTO promo_before FROM public.ca_promo_cash_hand_funding f
   WHERE f.hand_id=p_hand AND f.club_id=(r->>'club_id')::uuid AND f.user_id=(r->>'user_id')::uuid;
  promo_before:=COALESCE(promo_before,0);
  promo_after:=public.fn_ca_promo_locked_at((r->>'club_id')::uuid,(r->>'user_id')::uuid,'table_stack',place);
  IF held+promo_before>starting THEN RAISE EXCEPTION 'restricted_hand_principal_exceeds_original_stack'; END IF;
  investment:=GREATEST(COALESCE((p_facts->'contributions'->>(r->>'user_id'))::numeric,0)
   -COALESCE((p_facts->'returned_uncalled'->>(r->>'user_id'))::numeric,0),0);
  lost:=held-LEAST(held,GREATEST(ending-promo_after,0));
  INSERT INTO public.ca_promo_integrity_hand_funding VALUES(p_hand,(r->>'club_id')::uuid,(r->>'user_id')::uuid,place,
   investment,LEAST(held,GREATEST(investment-GREATEST(starting-promo_before-held,0),0)),held,lost);
  forwarded:=0;
  IF safe_pair AND (r->>'user_id')::uuid<>winner THEN
   forwarded:=LEAST(capacity,GREATEST(lost-p_bank_fee,0));
   unused:=public.fn_ca_promo_integrity_move((r->>'club_id')::uuid,(r->>'user_id')::uuid,'table_stack',place,
    'table_stack',winner_place,forwarded,winner_club,winner);
   capacity:=capacity-forwarded;
  END IF;
  unused:=public.fn_ca_promo_integrity_move((r->>'club_id')::uuid,(r->>'user_id')::uuid,'table_stack',place,NULL,NULL,lost-forwarded);
 END LOOP;
 PERFORM public.fn_ca_promo_profit_retire_cash(p_hand);
 FOR fund IN WITH w AS(SELECT club_id,user_id,sum(profit_before-overlap_before) before,sum(profit_lost-overlap_lost) lost FROM public.ca_promo_profit_cash_loss_slices WHERE hand_id=p_hand GROUP BY club_id,user_id),p AS(SELECT * FROM public.ca_promo_cash_hand_funding WHERE hand_id=p_hand)
 SELECT COALESCE(p.club_id,w.club_id) club_id,COALESCE(p.user_id,w.user_id) user_id,COALESCE(p.principal_before,0)+COALESCE(w.before,0) principal_before,COALESCE(p.principal_lost,0)+COALESCE(w.lost,0) principal_lost FROM p FULL JOIN w USING(club_id,user_id)
 WHERE COALESCE(p.principal_lost,0)+COALESCE(w.lost,0)>(COALESCE(p.principal_before,0)+COALESCE(w.before,0))/2 AND COALESCE(p.principal_lost,0)+COALESCE(w.lost,0)>0 ORDER BY 1,2 LOOP
  FOR s IN SELECT value FROM jsonb_array_elements(p_stacks)
   WHERE (value->>'stack')::numeric>(value->>'stack_before')::numeric AND (value->>'user_id')::uuid<>fund.user_id LOOP
   donation:=GREATEST(fund.principal_lost-p_bank_fee,0);
   exact_amount:=CASE WHEN safe_pair AND (s->>'user_id')::uuid=winner THEN LEAST(capacity,donation) ELSE 0 END;
   INSERT INTO public.ca_promo_integrity_cases(hand_id,source_club_id,source_user_id,club_id,recipient_id,amount,evidence)
    VALUES(p_hand,fund.club_id,fund.user_id,COALESCE(winner_club,fund.club_id),(s->>'user_id')::uuid,exact_amount,
     jsonb_build_object('version',1,'source_principal_before',fund.principal_before,'source_principal_lost',fund.principal_lost,
      'source_winnings',(SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.grant_id),'[]') FROM public.ca_promo_profit_cash_loss_slices x WHERE x.hand_id=p_hand AND x.club_id=fund.club_id AND x.user_id=fund.user_id),'bank_fee',p_bank_fee,'recipient_net_gain',(s->>'stack')::numeric-(s->>'stack_before')::numeric,
      'attribution',CASE WHEN safe_pair THEN 'provable_heads_up_lower_bound' ELSE 'evidence_only' END,
      'source_grants',(SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.grant_id),'[]') FROM public.ca_promo_integrity_source_grants x
        WHERE x.hand_id=p_hand AND x.club_id=fund.club_id AND x.user_id=fund.user_id),'accepted_request',request))
    RETURNING id INTO case_id;
   IF exact_amount>0 THEN
    INSERT INTO public.ca_promo_integrity_custody VALUES(case_id,winner_club,winner,'table_stack',winner_place,exact_amount);
    capacity:=capacity-exact_amount;
   END IF;
  END LOOP;
 END LOOP;
 INSERT INTO public.ca_promo_integrity_hand_receipts VALUES(p_hand,request);
END $$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_integrity_accept_hand(uuid, uuid, jsonb, jsonb, jsonb, numeric)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- PART 4: Cron batch-size command-only tuning (ZERO schedule changes)
-- ---------------------------------------------------------------------------
DO $tune_cron_batches$
DECLARE
  v_job_id bigint;
BEGIN
  IF to_regclass('cron.job') IS NULL
     OR to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NULL THEN
    RETURN;
  END IF;

  SELECT jobid INTO v_job_id
    FROM cron.job
   WHERE jobname = 'ca-hand-fact-projection-receipts-retention'
   LIMIT 1;
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(
      v_job_id,
      command := $cmd$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT public.fn_ca_prune_hand_fact_projection_receipts(750);$cmd$
    );
  END IF;

  SELECT jobid INTO v_job_id
    FROM cron.job
   WHERE jobname = 'horse-dealt-hole-cards-prune'
   LIMIT 1;
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(
      v_job_id,
      command := $cmd$SET statement_timeout = '30s'; SET lock_timeout = '1s'; SELECT smarter_private.prune_horse_dealt_hole_cards(2500);$cmd$
    );
  END IF;

  SELECT jobid INTO v_job_id
    FROM cron.job
   WHERE jobname = 'ca-horse-claim-due-minute'
   LIMIT 1;
  IF v_job_id IS NOT NULL THEN
    PERFORM cron.alter_job(
      v_job_id,
      command := $cmd$SELECT public.fn_ca_horse_claim_due(200)$cmd$
    );
  END IF;
END $tune_cron_batches$;

-- ---------------------------------------------------------------------------
-- PART 5: Autovacuum & fillfactor tuning (SHARE UPDATE EXCLUSIVE only)
-- Never loosens any existing stricter table reloption.
-- ---------------------------------------------------------------------------
DO $tune_autovacuum$
BEGIN
  -- 6 remaining bloated tables
  IF to_regclass('smarter_private.horse_adaptive_statistics') IS NOT NULL THEN
    ALTER TABLE smarter_private.horse_adaptive_statistics SET (
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_vacuum_threshold = 500,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_analyze_threshold = 250,
      autovacuum_vacuum_cost_delay = 2
    );
  END IF;

  IF to_regclass('public.horse_commitment_reviews') IS NOT NULL THEN
    ALTER TABLE public.horse_commitment_reviews SET (
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_vacuum_threshold = 500,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_analyze_threshold = 250,
      autovacuum_vacuum_cost_delay = 2
    );
  END IF;

  IF to_regclass('smarter_private.cash_hand_chair_clubs') IS NOT NULL THEN
    ALTER TABLE smarter_private.cash_hand_chair_clubs SET (
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_vacuum_threshold = 500,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_analyze_threshold = 250,
      autovacuum_vacuum_cost_delay = 2
    );
  END IF;

  -- Preserves existing fillfactor=85 on public.horse_upgrade_evidence_daily.
  IF to_regclass('public.horse_upgrade_evidence_daily') IS NOT NULL THEN
    ALTER TABLE public.horse_upgrade_evidence_daily SET (
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_vacuum_threshold = 500,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_analyze_threshold = 250,
      autovacuum_vacuum_cost_delay = 2
    );
  END IF;

  IF to_regclass('public.horse_observation_discovery_members') IS NOT NULL THEN
    ALTER TABLE public.horse_observation_discovery_members SET (
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_vacuum_threshold = 500,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_analyze_threshold = 250,
      autovacuum_vacuum_cost_delay = 2
    );
  END IF;

  IF to_regclass('public.cash_player_session') IS NOT NULL THEN
    ALTER TABLE public.cash_player_session SET (
      fillfactor = 80,
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_vacuum_threshold = 500,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_analyze_threshold = 250,
      autovacuum_vacuum_cost_delay = 2
    );
  END IF;

  -- 7 high-churn hot-path & Visibility Map tables
  -- Preserves existing stricter autovacuum_vacuum_scale_factor=0.01,
  -- autovacuum_freeze_max_age=126000000, autovacuum_vacuum_threshold=50000 on ca_hand_facts.
  IF to_regclass('public.ca_hand_facts') IS NOT NULL THEN
    ALTER TABLE public.ca_hand_facts SET (
      autovacuum_vacuum_insert_threshold = 5000,
      autovacuum_vacuum_insert_scale_factor = 0.0,
      autovacuum_vacuum_scale_factor = 0.01,
      autovacuum_analyze_scale_factor = 0.02
    );
  END IF;

  IF to_regclass('smarter_private.hand_continuations') IS NOT NULL THEN
    ALTER TABLE smarter_private.hand_continuations SET (
      fillfactor = 70,
      autovacuum_vacuum_threshold = 50,
      autovacuum_vacuum_scale_factor = 0.01,
      autovacuum_analyze_threshold = 50,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_vacuum_cost_delay = 0
    );
  END IF;

  -- Preserves existing stricter autovacuum_vacuum_scale_factor=0.0 and
  -- autovacuum_analyze_scale_factor=0.0 on smarter_private.f06_hand_permits.
  IF to_regclass('smarter_private.f06_hand_permits') IS NOT NULL THEN
    ALTER TABLE smarter_private.f06_hand_permits SET (
      autovacuum_vacuum_insert_threshold = 5000,
      autovacuum_vacuum_insert_scale_factor = 0.0
    );
  END IF;

  IF to_regclass('public.hand_state_snapshots') IS NOT NULL THEN
    ALTER TABLE public.hand_state_snapshots SET (
      fillfactor = 80,
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_vacuum_cost_delay = 2
    );
  END IF;

  IF to_regclass('public.hand_projection_outbox') IS NOT NULL THEN
    ALTER TABLE public.hand_projection_outbox SET (
      fillfactor = 80,
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_vacuum_cost_delay = 2
    );
  END IF;

  IF to_regclass('public.player_position_stats') IS NOT NULL THEN
    ALTER TABLE public.player_position_stats SET (
      fillfactor = 80,
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_vacuum_cost_delay = 2
    );
  END IF;

  -- Preserves existing stricter autovacuum_vacuum_scale_factor=0.0,
  -- autovacuum_analyze_scale_factor=0.0, cost_delay=2, cost_limit=2000 on ca_hand_player_stat.
  IF to_regclass('public.ca_hand_player_stat') IS NOT NULL THEN
    ALTER TABLE public.ca_hand_player_stat SET (
      fillfactor = 80
    );
  END IF;
END $tune_autovacuum$;

-- ---------------------------------------------------------------------------
-- PART 6a: Post-image MD5 & ACL verification
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  r record;
  v_got text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('smarter_private.weekly_union_books_due()', 'e4dc9073c1950254d5adc8ed6b465a92'),
      ('public.fn_union_settlement_cascade_due()', '5d6fbfeab272475c6f4d40fcffd8e8ae'),
      ('public.fn_ca_horse_exposure_watch(timestamp with time zone,boolean)', '9e16813f843d3d59be8dc822cf0fa130'),
      ('public.fn_ca_free_buy_funding_watch()', '6913fba471fea4f37ecb7fa9f6d5b29c'),
      ('public.fn_spin_unpaid_check(integer)', 'ea4075d287681c7f61b77fc09074c22b'),
      ('public.fn_ca_prize_overpay_unexplained(interval)', 'b6d00f8ad4ce745a673cda445655c629'),
      ('public.fn_refresh_player_stats(timestamp with time zone)', '8dce57edb2cb83772bb3280a65c3667f'),
      ('smarter_private.fn_ca_horse_exposure_hands(timestamp with time zone,integer)', 'ed5bf1245f55057a1f22fc56c808b78a'),
      ('public.fn_ca_cron_failure_watch()', 'c36355708aa7d00079e7619543cbe4e1'),
      ('public.fn_ca_engine_crash_watch_selfcheck()', '4259100ae60bcc3180b2c2a7a7ab7195'),
      ('public.fn_ca_incident_escalation_tick()', '57cdbb957b1194db3f5f11d36796a2d3'),
      ('public.fn_ca_operator_floor_hold_watchdog()', 'f588568f96dd3179985de7705b83c898'),
      ('public.sp_prune_hand_state_snapshots(integer)', '1e16aa2573c3b10ce23017320690b2a8'),
      ('public.sp_prune_hand_history(integer)', '40c52238439222276791d28055c610a2'),
      ('public.fn_ca_prune_tournament_manager_wakes(interval,integer)', '7c883af6df9668975c688d1e1e9d7012'),
      ('public.fn_ca_prune_operational_telemetry(interval,interval,integer)', 'db7e4a6bf4cd56e4caf49acfd957d3f7'),
      ('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', '7aae434d113124793fd9a88b14918560')
    ) AS t(sig, expected)
  LOOP
    v_got := md5(pg_get_functiondef(r.sig::regprocedure));
    IF v_got IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'post-image mismatch on %: expected %, got %', r.sig, r.expected, v_got
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  -- Verify owner-only functions are never granted to anon, authenticated, or service_role.
  IF has_function_privilege('anon', 'public.fn_ca_prune_tournament_manager_wakes(interval,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_prune_tournament_manager_wakes(interval,integer)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.fn_ca_prune_tournament_manager_wakes(interval,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_ca_prune_operational_telemetry(interval,interval,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_prune_operational_telemetry(interval,interval,integer)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.fn_ca_prune_operational_telemetry(interval,interval,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.sp_prune_hand_history(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.sp_prune_hand_history(integer)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.sp_prune_hand_history(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'unexpected non-owner privilege on owner-only Wave 7C function'
      USING ERRCODE = '42501';
  END IF;
END $post$;

-- ---------------------------------------------------------------------------
-- PART 6b: Unwound install-time behavioral probes (empty-DB & prod-DB safe)
-- ---------------------------------------------------------------------------

-- @probe-for: public.fn_spin_unpaid_check
DO $probe$
BEGIN
  PERFORM public.fn_spin_unpaid_check(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_refresh_player_stats
DO $probe$
BEGIN
  PERFORM public.fn_refresh_player_stats(clock_timestamp() + interval '1 day');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_ca_horse_exposure_hands
DO $probe$
BEGIN
  PERFORM * FROM smarter_private.fn_ca_horse_exposure_hands('1970-01-01 00:00:00+00'::timestamptz, 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.sp_prune_hand_state_snapshots
DO $probe$
BEGIN
  PERFORM public.sp_prune_hand_state_snapshots(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.sp_prune_hand_history
DO $probe$
BEGIN
  PERFORM public.sp_prune_hand_history(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_prune_tournament_manager_wakes
DO $probe$
BEGIN
  PERFORM public.fn_ca_prune_tournament_manager_wakes(interval '7 days', 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_prune_operational_telemetry
DO $probe$
BEGIN
  PERFORM public.fn_ca_prune_operational_telemetry(interval '7 days', interval '30 days', 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_integrity_accept_hand
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_integrity_accept_hand(
    gen_random_uuid(),
    gen_random_uuid(),
    '[]'::jsonb,
    '{}'::jsonb,
    '{}'::jsonb,
    0
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
