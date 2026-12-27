-- 20261227093500_satellite_promo_settlement_and_lifecycle_hardening.sql
-- @seat-before-table: public.fn_credit_maintenance_thaw_targets shifts independent frozen table_seats and tables timer batches while maintenance freeze blocks all cash seat writers
-- @seat-before-table: public.fn_thaw_platform_checkpointed shifts independent frozen table_seats and tables timer steps while maintenance freeze blocks all cash seat writers
--
-- SATELLITE SINGLE-WINNER PROMO SETTLEMENT, BUST-REMAINDER PARITY, TARGET/READINESS
-- GUARDS, BOUNTY-ONLY FINAL-TWO AUTO-CLOSE, OVERLAY RISK VISIBILITY & FREE-BUY THAW
-- HARDENING (2026-12-27).
--
-- Root-cause fixes from the post-4522f699 deep lifecycle & financial audit:
--
-- 1. fn_settle_satellite_tournament_pre_money_path_gate(uuid, uuid) (receipt_version = 2):
--    - Omitted from Promo Play Through earning-source binding (20261116200638 /
--      20261117172824). When ca_promo_play_through_settings.enforced_from IS NOT NULL
--      (live in production) and an entrant carries promo principal, inserting a seat
--      transfer leg, fallback ticket escrow leg, or remainder credit threw P0002 in
--      fn_ca_promo_profit_bind_nonwallet_earning / fn_ca_promo_profit_bind_earning_ledger.
--      Now binds app.ca_promo_profit_nonwallet_source via
--      fn_ca_promo_profit_prepare_nonwallet_earning on non-Diamond seat & ticket legs
--      and delegates remainder payout to fn_ca_satellite_pay_left_over_locked.
--    - Omitted from bust-time remainder prepayment awareness (20261209012814). When an
--      mtt-v2 satellite finalized with 1 ticket + remainder while >= 2 players were live,
--      fn_ca_satellite_record_bust_places prepaid 2nd place at bust, causing 1st-place
--      closeout to fail on P0403 (escrow prize_balance <> v_pool) and P0404 (partial
--      settlement evidence). Now subtracts fn_ca_satellite_left_over_paid_at_bust in the
--      escrow proof, admits that validated prepaid tuple in the partial-evidence guard,
--      and adopts it idempotently via fn_ca_satellite_pay_left_over_locked.
--
-- 2. fn_ca_bounty_only_pko_final_two(uuid):
--    - If status = 'RUNNING' and prize_pool_finalized IS NOT TRUE when the field hits 2,
--      atomically finalizes an already-expired entry window via
--      fn_finalize_tournament_entry_pool_locked(..., 'if_closed') instead of refusing
--      'not_running_with_a_final_field' while the engine's async close tick is queued.
--
-- 3. trg_capture_satellite_economics_on_start() & fn_ca_fund_satellite_seats_at_close_locked(uuid):
--    - Support legacy satellite_target pointers via COALESCE(satellite_target_id, satellite_target),
--      normalize satellite_target_id on start so downstream entitlement materialization agrees,
--      and fail closed on conflicting non-null target pointers.
--
-- 4. fn_ca_satellite_target_accepts_new_feeder(uuid) & trg_lock_tournament_start_time_during_launch():
--    - Refuse 0-buy-in / free_buy targets at feeder INSERT/UPDATE so no satellite can be
--      created into a 0-value target and strand in REGISTERING at start_time.
--    - Enforce feeder.start_time < target.start_time on pre-start UPDATE OF start_time
--      for both satellite feeders and targets with live feeders.
--
-- 5. fn_tournament_management_readiness_for_row(jsonb) & fn_guard_tournament_publish_readiness():
--    - Reject self-targeting, conflicting target columns, and 0-value targets in readiness,
--      account for host club_treasury fallback on union seat-only satellite guarantees, and
--      refuse publishing incomplete satellite contracts at INSERT/UPDATE.
--
-- 6. fn_overlay_at_risk(uuid):
--    - Exclude already-finalized tournaments, keep unfinalized RUNNING late-registration
--      tournaments visible past 30 minutes, respect is_private / COALESCE(t.union_id, c.union_id),
--      and add pg_temp to search_path.
--
-- 7. fn_credit_maintenance_thaw_targets(timestamptz, numeric) &
--    fn_thaw_platform_checkpointed(timestamptz, numeric, text):
--    - Shift addon_period_started_at alongside addon_period_ends_at ONLY when
--      addon_from_start = true and the active window is the bounded <= 90s Free Buy closing
--      add-on break, preserving (ends_at - started_at) <= 60s across maintenance thaws so
--      SQL, engine, and client add-on doors never misclassify a thawed closing minute as
--      an unretired early offer.
--
-- Single transaction, pure CREATE OR REPLACE FUNCTION (zero hot-table DDL locks,
-- zero background watchers/cron).
-- @replaces-md5: public.fn_settle_satellite_tournament_pre_money_path_gate(uuid,uuid)=89f1f51eb8066314e7722b3fb7a3fe18
-- @replaces-md5: public.fn_ca_bounty_only_pko_final_two(uuid)=3c2f837c28ca4f3c81be2ccc6a38e0fe
-- @replaces-md5: public.trg_capture_satellite_economics_on_start()=0c9875ba1a0f4bae0e2e4c7d826cef5e
-- @replaces-md5: public.fn_ca_fund_satellite_seats_at_close_locked(uuid)=b65308fa9f38047bfd2f0f61ffd85389
-- @replaces-md5: public.fn_ca_satellite_target_accepts_new_feeder(uuid)=056d68f3cc832e90a22e0571154ab142
-- @replaces-md5: public.trg_lock_tournament_start_time_during_launch()=41d41eef67325a9e463043269d19b9bf
-- @replaces-md5: public.fn_tournament_management_readiness_for_row(jsonb)=8bbfb88e2cdca19877d5b4cc543caadf
-- @replaces-md5: public.fn_guard_tournament_publish_readiness()=0aa1e473750e160884700c441d3953e2
-- @replaces-md5: public.fn_overlay_at_risk(uuid)=0241f065accba286d4e2aa0a9301c3df
-- @replaces-md5: public.fn_credit_maintenance_thaw_targets(timestamp with time zone,numeric)=3d6aee37d2ea9287f5ff4d2b91726a3b
-- @replaces-md5: public.fn_thaw_platform_checkpointed(timestamp with time zone,numeric,text)=b368bf325b622936084c2dc510ca1765
-- @live-proof: (SELECT bool_and(md5(pg_get_functiondef(p.sig::regprocedure)) = p.expected) FROM (VALUES ('public.fn_settle_satellite_tournament_pre_money_path_gate(uuid,uuid)', 'ae149848cf8e6d15fe9ff6c49969cf54'), ('public.fn_ca_bounty_only_pko_final_two(uuid)', '36c61c9679924da0d23d21d2926d5c9d'), ('public.trg_capture_satellite_economics_on_start()', '6a3eb5e26884f69407788b6dce5ac1a7'), ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', '48623ce7341df5141744fb7cc5f04c55'), ('public.fn_ca_satellite_target_accepts_new_feeder(uuid)', '4fe624c8fd0f25e2c75a93c1d31e550e'), ('public.trg_lock_tournament_start_time_during_launch()', 'f70cee1070c7d6cf739c1546dc8ed43b'), ('public.fn_tournament_management_readiness_for_row(jsonb)', '4cf2214bf24d89453d9b798e7defaced'), ('public.fn_guard_tournament_publish_readiness()', '1c4fef54e15c1920946e1a8181f34519'), ('public.fn_overlay_at_risk(uuid)', '8b99a86010de7dd7123dee65c9716603'), ('public.fn_credit_maintenance_thaw_targets(timestamp with time zone,numeric)', 'bda76075a65d857a0f5bea253dfd9ec8'), ('public.fn_thaw_platform_checkpointed(timestamp with time zone,numeric,text)', '7778f1ca0391010bf2e0c1f201660826')) AS p(sig, expected)) AND (SELECT bool_and(p.prosecdef AND p.proowner = 'postgres'::regrole AND COALESCE(p.proacl::text, '') = e.acl) FROM (VALUES ('public.fn_settle_satellite_tournament_pre_money_path_gate(uuid,uuid)', '{postgres=X/postgres,service_role=X/postgres}'), ('public.fn_ca_bounty_only_pko_final_two(uuid)', '{postgres=X/postgres,service_role=X/postgres}'), ('public.trg_capture_satellite_economics_on_start()', '{postgres=X/postgres}'), ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', '{postgres=X/postgres}'), ('public.fn_ca_satellite_target_accepts_new_feeder(uuid)', '{postgres=X/postgres}'), ('public.trg_lock_tournament_start_time_during_launch()', '{postgres=X/postgres}'), ('public.fn_tournament_management_readiness_for_row(jsonb)', '{postgres=X/postgres,service_role=X/postgres}'), ('public.fn_guard_tournament_publish_readiness()', '{postgres=X/postgres,service_role=X/postgres}'), ('public.fn_overlay_at_risk(uuid)', '{postgres=X/postgres,service_role=X/postgres}'), ('public.fn_credit_maintenance_thaw_targets(timestamp with time zone,numeric)', '{postgres=X/postgres}'), ('public.fn_thaw_platform_checkpointed(timestamp with time zone,numeric,text)', '{postgres=X/postgres}')) AS e(sig, acl) JOIN pg_proc p ON p.oid = e.sig::regprocedure)

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.fn_settle_satellite_tournament_pre_money_path_gate(uuid,uuid)', '89f1f51eb8066314e7722b3fb7a3fe18'),
      ('public.fn_ca_bounty_only_pko_final_two(uuid)', '3c2f837c28ca4f3c81be2ccc6a38e0fe'),
      ('public.trg_capture_satellite_economics_on_start()', '0c9875ba1a0f4bae0e2e4c7d826cef5e'),
      ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', 'b65308fa9f38047bfd2f0f61ffd85389'),
      ('public.fn_ca_satellite_target_accepts_new_feeder(uuid)', '056d68f3cc832e90a22e0571154ab142'),
      ('public.trg_lock_tournament_start_time_during_launch()', '41d41eef67325a9e463043269d19b9bf'),
      ('public.fn_tournament_management_readiness_for_row(jsonb)', '8bbfb88e2cdca19877d5b4cc543caadf'),
      ('public.fn_guard_tournament_publish_readiness()', '0aa1e473750e160884700c441d3953e2'),
      ('public.fn_overlay_at_risk(uuid)', '0241f065accba286d4e2aa0a9301c3df'),
      ('public.fn_credit_maintenance_thaw_targets(timestamp with time zone,numeric)', '3d6aee37d2ea9287f5ff4d2b91726a3b'),
      ('public.fn_thaw_platform_checkpointed(timestamp with time zone,numeric,text)', 'b368bf325b622936084c2dc510ca1765')
    ) AS t(sig, expected)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'SATELLITE_PROMO_LIFECYCLE_HARDENING_PREIMAGE_DRIFT: % is % (expected %)',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.expected
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $preimage$;

-- ---------------------------------------------------------------------------
-- 1. public.fn_settle_satellite_tournament_pre_money_path_gate(uuid,uuid)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_settle_satellite_tournament_pre_money_path_gate(p_tournament_id uuid, p_observed_winner_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_prepaid_left_over jsonb;
  v_left_over jsonb;
  v_promo_nonwallet_prior text;
  v_accounting jsonb; v_deferred boolean := false;
  v_source record;
  v_target record;
  v_target_after record;
  v_winner public.tournament_players%ROWTYPE;
  v_finisher public.tournament_players%ROWTYPE;
  v_existing_target public.tournament_players%ROWTYPE;
  v_source_escrow public.tournament_escrow%ROWTYPE;
  v_target_escrow public.tournament_escrow%ROWTYPE;
  v_target_escrow_after public.tournament_escrow%ROWTYPE;
  v_existing_header public.tournament_satellite_settlements%ROWTYPE;
  v_obligation public.tournament_obligations%ROWTYPE;
  v_observed_target_id uuid;
  v_target_id uuid;
  v_target_open boolean := false;
  v_pool numeric;
  v_target_buy_in numeric;
  v_target_fee numeric;
  v_target_is_bounty boolean;              -- 2026-10-16: the target entry split
  v_entry_prize numeric;                   -- 2026-10-16: the target entry split
  v_entry_bounty numeric;                  -- 2026-10-16: the target entry split
  v_ticket_cost numeric;
  v_advertised_seats integer;
  v_ticket_award_count integer;
  v_seat_count integer := 0;
  v_cash_ticket_count integer := 0;
  v_entry_ticket_count integer := 0;
  v_remainder numeric;
  v_bubble_position integer;
  v_bubble_user_id uuid;
  v_field_size integer;
  v_target_count integer := 0;
  v_target_count_before integer := 0;
  v_target_live_count integer := 0;
  v_target_live_count_before integer := 0;
  v_target_counter_before integer := 0;
  v_target_counter_after integer := 0;
  v_target_slots integer := 0;
  v_live_count integer;
  v_eliminated_count integer;
  v_sequenced_count integer;
  v_distinct_sequence_count integer;
  v_place integer;
  v_cap_user_id uuid;
  v_cap_load integer;
  v_rows integer;
  v_registration_id uuid;
  v_admitted public.tournament_players%ROWTYPE;
  v_ticket_id uuid;
  v_ticket_club_id uuid;
  v_ticket_ledger_id uuid;
  v_ticket_transaction_id uuid;
  v_payout_id uuid;
  v_pool_before numeric;
  v_rake_result jsonb;
  v_credited boolean;
  v_payout_count integer;
  v_paid numeric;
  v_delivery_kind text;
  v_payout_key text;
  v_plan jsonb := '[]'::jsonb;
  v_plan_item jsonb;
  v_source_table_ids uuid[] := ARRAY[]::uuid[];
  v_source_seat_ids uuid[] := ARRAY[]::uuid[];
  v_released_seat_ids uuid[] := ARRAY[]::uuid[];
  v_source_table_count integer := 0;
  v_source_seat_count integer := 0;
  v_released_seat_count integer := 0;
  v_closeout_at timestamptz := transaction_timestamp();
  v_source_escrow_close_note text :=
    'atomic satellite terminal receipt: exact zero';
  v_diamond boolean := false;              -- DIAMOND PHASE 9
  v_diamond_seat jsonb;                    -- DIAMOND PHASE 9
  v_target_prize_before numeric;           -- DIAMOND PHASE 9
  v_target_fee_before numeric;             -- DIAMOND PHASE 9
  v_target_bounty_before numeric;          -- DIAMOND PHASE 9
  v_target_custody_before numeric;         -- DIAMOND PHASE 9
  v_unit_cents integer;                    -- DIAMOND PHASE 9
BEGIN
  PERFORM public.fn_ca_lock_mtt_admission_contract();
  -- Every terminal money authority takes this transaction lock before any
  -- row lock. Cash and satellite finishes can pay the same wallets, so one
  -- shared first lock prevents opposite recipient orders from deadlocking.
  -- THAT LOCK IS F, THE FINISH LANE (2026-09-17): exclusive among finishes,
  -- shared with every hand and rolling authority of other tournaments. A
  -- satellite writes its target's rows too, so it holds T(satellite) and
  -- T(target) exclusively, in uuid order, with G shared; the global lane
  -- calls inside re-enter it. No target resolvable: the global lane as before.
  PERFORM public.fn_ca_lock_settlement_lane_for_satellite_finish(p_tournament_id);

  IF p_tournament_id IS NULL OR p_observed_winner_id IS NULL THEN
    RAISE EXCEPTION 'satellite settlement requires tournament and observed winner ids'
      USING ERRCODE = '22004';
  END IF;

  -- A committed header wins before target admission is inspected. Replays can
  -- never turn a previously delivered seat into cash because a target closed.
  SELECT * INTO v_existing_header
    FROM public.tournament_satellite_settlements s
   WHERE s.tournament_id = p_tournament_id
   FOR UPDATE;
  IF FOUND THEN
    RETURN public.fn_ca_satellite_settlement_receipt(
      p_tournament_id, p_observed_winner_id);
  END IF;

  SELECT COALESCE(t.satellite_target_id, t.satellite_target)
    INTO v_observed_target_id
    FROM public.tournaments t
   WHERE t.id = p_tournament_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tournament % does not exist', p_tournament_id
      USING ERRCODE = 'P0002';
  END IF;
  IF v_observed_target_id IS NULL OR v_observed_target_id = p_tournament_id THEN
    RAISE EXCEPTION 'satellite % has no distinct target', p_tournament_id
      USING ERRCODE = '23514';
  END IF;

  -- During the rolling cutover the legacy seat door still takes target before
  -- source. Match that order until stage two removes it; the global lock also
  -- serializes this authority with every new terminal payer.
  -- @lifecycle-exclusive-lock: terminal satellite settlement locks target then source tournament rows under fn_ca_lock_settlement_lane_for_satellite_finish
  PERFORM 1 FROM public.tournaments t
   WHERE t.id IN (p_tournament_id, v_observed_target_id)
   ORDER BY CASE WHEN t.id = v_observed_target_id THEN 0 ELSE 1 END, t.id
   FOR UPDATE;
  SELECT t.id, t.name, t.club_id, t.status, t.variant, t.tournament_type,
         t.satellite_target_id, t.satellite_target, t.satellite_seats,
         t.prize_pool, t.prize_pool_finalized, t.is_bounty, t.is_pko,
         t.is_mystery_bounty, t.is_premium_spin
    INTO v_source FROM public.tournaments t
   WHERE t.id = p_tournament_id;
  IF v_source.id IS NULL THEN
    RAISE EXCEPTION 'tournament % disappeared while being locked', p_tournament_id
      USING ERRCODE = '55000';
  END IF;
  IF v_source.satellite_target_id IS NOT NULL
     AND v_source.satellite_target IS NOT NULL
     AND v_source.satellite_target_id IS DISTINCT FROM v_source.satellite_target THEN
    RAISE EXCEPTION 'satellite % has conflicting target columns',
      p_tournament_id USING ERRCODE = '23514';
  END IF;
  v_target_id := COALESCE(v_source.satellite_target_id, v_source.satellite_target);
  IF v_target_id IS DISTINCT FROM v_observed_target_id THEN
    RAISE EXCEPTION 'satellite % target changed while settlement acquired locks',
      p_tournament_id USING ERRCODE = '55000';
  END IF;

  -- A concurrent caller may have committed while this caller waited above.
  SELECT * INTO v_existing_header
    FROM public.tournament_satellite_settlements s
   WHERE s.tournament_id = p_tournament_id
   FOR UPDATE;
  IF FOUND THEN
    RETURN public.fn_ca_satellite_settlement_receipt(
      p_tournament_id, p_observed_winner_id);
  END IF;

  IF NOT public.fn_poker_diamond_tournament(p_tournament_id) THEN
    PERFORM public.fn_lock_accounting_tournament_recognition_week(p_tournament_id,transaction_timestamp());
  END IF;

  IF lower(COALESCE(v_source.variant, '')) <> 'satellite'
     AND upper(COALESCE(v_source.tournament_type, '')) <> 'SATELLITE'
     AND v_source.satellite_target_id IS NULL
     AND v_source.satellite_target IS NULL THEN
    RAISE EXCEPTION 'tournament % is not a satellite', p_tournament_id
      USING ERRCODE = '22023';
  END IF;
  IF upper(COALESCE(v_source.status, '')) NOT IN ('RUNNING','COMPLETING') THEN
    RAISE EXCEPTION 'satellite % cannot first-settle from status %',
      p_tournament_id, v_source.status USING ERRCODE = '55000';
  END IF;
  IF COALESCE(v_source.prize_pool_finalized, false) IS NOT TRUE THEN
    RAISE EXCEPTION
      'satellite % prize pool is not finalized; guarantee funding is not proven',
      p_tournament_id USING ERRCODE = '55000';
  END IF;
  IF COALESCE(v_source.is_bounty, false)
     OR COALESCE(v_source.is_pko, false)
     OR COALESCE(v_source.is_mystery_bounty, false)
     OR COALESCE(v_source.is_premium_spin, false)
     OR lower(COALESCE(v_source.variant, '')) = 'spin'
     OR upper(COALESCE(v_source.tournament_type, '')) = 'SPIN' THEN
    RAISE EXCEPTION 'satellite % mixes another payout authority', p_tournament_id
      USING ERRCODE = '22023';
  END IF;

  v_pool := v_source.prize_pool;
  v_prepaid_left_over := public.fn_ca_satellite_left_over_paid_at_bust(p_tournament_id);
  v_advertised_seats := COALESCE(v_source.satellite_seats, 0);
  IF v_pool IS NULL OR v_pool::text IN ('NaN','Infinity','-Infinity')
     OR v_pool < 0 OR v_pool IS DISTINCT FROM round(v_pool, 2) THEN
    RAISE EXCEPTION 'satellite % has invalid whole-cent pool %',
      p_tournament_id, v_pool USING ERRCODE = '22003';
  END IF;
  IF v_advertised_seats < 0 THEN
    RAISE EXCEPTION 'satellite % has invalid advertised seat count %',
      p_tournament_id, v_advertised_seats USING ERRCODE = '22003';
  END IF;

  SELECT t.id, t.name, t.club_id, t.status, t.variant, t.tournament_type,
         t.buy_in_amount, t.buy_in_fee, t.is_bounty, t.is_pko,
         t.is_mystery_bounty, t.is_premium_spin,
         t.bounty_amount, t.bounty_pool, t.bounty_pool_paid,
         t.max_players, t.current_players, t.current_level,
         t.late_reg_levels, t.rebuy_levels, t.prize_pool_finalized,
         t.prize_pool, t.total_rake
    INTO v_target FROM public.tournaments t
   WHERE t.id = v_target_id
   -- @lifecycle-exclusive-lock: target row already locked above under satellite finish lane
   FOR UPDATE;
  IF v_target.id IS NULL THEN
    -- PostgreSQL cannot row-lock an absent target. Refuse the settlement so a
    -- concurrent same-id target insert can never race a cash substitution.
    RAISE EXCEPTION
      'satellite % target % is missing; absence cannot authorize cash substitution',
      p_tournament_id, v_target_id USING ERRCODE = 'P0404';
  END IF;
  -- DIAMOND PHASE 9: ASSETS NEVER CROSS. A Diamond satellite seats only a
  -- Diamond target and a chip satellite only a chip target; either crossing
  -- is refused by name here, before any money, roster or escrow row moves.
  v_diamond := public.fn_ca_assert_satellite_asset(p_tournament_id, v_target_id);
  v_target_buy_in := v_target.buy_in_amount;
  v_target_fee := COALESCE(v_target.buy_in_fee, 0);
  IF v_target_buy_in IS NULL
     OR v_target_buy_in::text IN ('NaN','Infinity','-Infinity')
     OR v_target_buy_in < 0
     OR v_target_buy_in IS DISTINCT FROM round(v_target_buy_in, 2)
     OR v_target_fee IS NULL
     OR v_target_fee::text IN ('NaN','Infinity','-Infinity')
     OR v_target_fee < 0
     OR v_target_fee IS DISTINCT FROM round(v_target_fee, 2) THEN
    RAISE EXCEPTION 'satellite % target has an invalid whole-cent entry contract',
      p_tournament_id USING ERRCODE = '22003';
  END IF;
  v_ticket_cost := round(v_target_buy_in + v_target_fee, 2);
  IF v_ticket_cost <= 0 THEN
    RAISE EXCEPTION 'satellite % target ticket has no positive value',
      p_tournament_id USING ERRCODE = '23514';
  END IF;
  -- A SEAT INTO A BOUNTY TARGET IS BOOKED EXACTLY LIKE A PAID ENTRY
  -- (2026-10-16). The ticket is the target's whole buy-in plus fee. A paid
  -- entry splits that charge through fn_tournament_entry_split into prize,
  -- bounty and fee; a seat delivered here is split the same way, by the
  -- same function, so the bounty slice lands on the bounty rail with a
  -- funded head and never on the prize ladder (the 2026-09-07 PKO
  -- shortfall). A Spin target, a premium Spin and a target whose flags are
  -- unknown are still refused: the split cannot be known for them. A
  -- Diamond bounty target is refused too: the Diamond seat transfer has no
  -- bounty part to carry the slice.
  IF (
       v_target.is_bounty IS NULL
       OR v_target.is_pko IS NULL
       OR v_target.is_mystery_bounty IS NULL
       OR v_target.is_premium_spin IS DISTINCT FROM false
       OR lower(COALESCE(v_target.variant,'')) = 'spin'
       OR upper(COALESCE(v_target.tournament_type,'')) = 'SPIN'
     ) THEN
    RAISE EXCEPTION
      'satellite % target % uses an unsupported Spin or unknown entry split',
      p_tournament_id, v_target_id USING ERRCODE = '22023';
  END IF;
  v_target_is_bounty := v_target.is_bounty OR v_target.is_pko
                        OR v_target.is_mystery_bounty;
  IF v_target_is_bounty AND v_diamond THEN
    RAISE EXCEPTION
      'satellite % Diamond target % carries a bounty the Diamond seat transfer cannot fund',
      p_tournament_id, v_target_id USING ERRCODE = '22023';
  END IF;
  SELECT s.prize, s.bounty INTO v_entry_prize, v_entry_bounty
    FROM public.fn_tournament_entry_split(
      v_target_buy_in, v_target_fee, v_target.bounty_amount,
      v_target_is_bounty) s;
  IF v_entry_prize IS NULL OR v_entry_bounty IS NULL
     OR v_entry_prize < 0 OR v_entry_bounty < 0
     OR round(v_entry_prize + v_entry_bounty, 2)
          IS DISTINCT FROM v_target_buy_in THEN
    RAISE EXCEPTION
      'satellite % target % has a misconfigured bounty split (prize %, bounty %, buy-in %)',
      p_tournament_id, v_target_id, v_entry_prize, v_entry_bounty,
      v_target_buy_in USING ERRCODE = '22023';
  END IF;
  IF v_pool < v_advertised_seats * v_ticket_cost THEN
    RAISE EXCEPTION
      'satellite % finalized pool % does not fund its % advertised tickets at % each',
      p_tournament_id, v_pool, v_advertised_seats, v_ticket_cost
      USING ERRCODE = 'P0403';
  END IF;

  -- Open and own only the source escrow before the delivery plan is known. A
  -- cash-only plan must not touch a completed target's immutable escrow merely
  -- to prove that no seat will be delivered there.
  -- DIAMOND PHASE 9: a Diamond satellite's escrow shadow opens from its own
  -- ledger with its exact parts, as the Diamond terminal writer opens one.
  IF v_diamond THEN
    PERFORM public.fn_poker_diamond_tournament_open_shadow(p_tournament_id);
  END IF;
  PERFORM public.fn_ca_escrow_apply(
    p_tournament_id, 'atomic satellite settlement source lock');
  PERFORM 1 FROM public.tournament_escrow e
   WHERE e.tournament_id = p_tournament_id
   FOR UPDATE;
  SELECT * INTO v_source_escrow FROM public.tournament_escrow e
   WHERE e.tournament_id = p_tournament_id;
  IF v_source_escrow.tournament_id IS NULL
     OR COALESCE(v_source_escrow.enforced, false) IS NOT TRUE
     OR v_source_escrow.closed_at IS NOT NULL
     OR v_source_escrow.close_note IS NOT NULL
     OR v_source_escrow.prize_balance IS DISTINCT FROM
          round(v_pool - COALESCE((v_prepaid_left_over->>'amount')::numeric, 0), 2)
     OR v_source_escrow.bounty_balance IS DISTINCT FROM 0::numeric
     OR v_source_escrow.bounty_in IS DISTINCT FROM 0::numeric
     OR v_source_escrow.bounty_out IS DISTINCT FROM 0::numeric
     OR v_source_escrow.refund_bounty IS DISTINCT FROM 0::numeric
     OR v_source_escrow.reserve_out IS DISTINCT FROM 0::numeric
     OR v_source_escrow.reserve_in IS DISTINCT FROM 0::numeric
     OR v_source_escrow.fee_balance IS NULL
     OR v_source_escrow.fee_balance::text IN ('NaN','Infinity','-Infinity')
     OR v_source_escrow.fee_balance < 0
     OR v_source_escrow.fee_balance IS DISTINCT FROM round(v_source_escrow.fee_balance, 2)
     OR EXISTS (
       SELECT 1
         FROM unnest(ARRAY[
           'gross_in','fee_entries_in','satellite_fee_in','bounty_in',
           'overlay_in','satellite_in','prize_out','bounty_out','fee_out',
           'refund_prize','refund_bounty','refund_fee',
           'prize_balance','bounty_balance','fee_balance',
           'reserve_out','reserve_in'
         ]::text[]) AS component(name)
         CROSS JOIN LATERAL (
           SELECT (to_jsonb(v_source_escrow)->>component.name)::numeric AS amount
         ) AS persisted
        WHERE persisted.amount IS NULL
           OR CASE
                WHEN persisted.amount::text IN ('NaN','Infinity','-Infinity')
                  THEN true
                ELSE persisted.amount < 0
                  OR persisted.amount IS DISTINCT FROM round(persisted.amount,2)
              END
     ) THEN
    RAISE EXCEPTION
      'satellite % escrow does not hold exactly its locked pool (pool %, prize %, bounty %, fee %)',
      p_tournament_id, v_pool, v_source_escrow.prize_balance,
      v_source_escrow.bounty_balance, v_source_escrow.fee_balance
      USING ERRCODE = 'P0403';
  END IF;
  PERFORM 1 FROM public.tournament_players tp
   WHERE tp.tournament_id IN (p_tournament_id, v_target_id)
   ORDER BY tp.tournament_id, tp.id FOR UPDATE;

  -- Keep the same root lock order used by every terminal authority: tournament,
  -- tournament roster, source tables, then source seats. The identities are
  -- frozen before any payer runs and become part of the immutable header.
  -- @lifecycle-exclusive-lock: terminal satellite closeout fences source tables and seats before payout and close
  PERFORM 1 FROM public.tables tb
   WHERE tb.tournament_id = p_tournament_id
   ORDER BY tb.id FOR UPDATE;
  -- @lifecycle-exclusive-lock: terminal satellite closeout fences source seats in canonical table/seat order
  PERFORM 1
    FROM public.table_seats ts
    JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.tournament_id = p_tournament_id
   ORDER BY ts.table_id, ts.id FOR UPDATE OF ts;
  SELECT COALESCE(array_agg(tb.id ORDER BY tb.id), ARRAY[]::uuid[])
    INTO v_source_table_ids
    FROM public.tables tb
   WHERE tb.tournament_id = p_tournament_id;
  SELECT COALESCE(array_agg(ts.id ORDER BY ts.table_id, ts.id), ARRAY[]::uuid[]),
         COALESCE(array_agg(ts.id ORDER BY ts.table_id, ts.id)
                    FILTER (WHERE ts.left_at IS NULL), ARRAY[]::uuid[])
    INTO v_source_seat_ids, v_released_seat_ids
    FROM public.table_seats ts
    JOIN public.tables tb ON tb.id = ts.table_id
   WHERE tb.tournament_id = p_tournament_id;
  v_source_table_count := cardinality(v_source_table_ids);
  v_source_seat_count := cardinality(v_source_seat_ids);
  v_released_seat_count := cardinality(v_released_seat_ids);
  IF v_source_table_count < 1 THEN
    RAISE EXCEPTION 'satellite % has no source table to close', p_tournament_id
      USING ERRCODE = 'P0404';
  END IF;

  SELECT count(*) INTO v_field_size FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id;
  SELECT count(*),
         count(*) FILTER (
           WHERE tp.status::text IN ('registered','playing'))
    INTO v_target_count, v_target_live_count
    FROM public.tournament_players tp
   WHERE tp.tournament_id = v_target_id;
  v_target_count_before := v_target_count;
  v_target_live_count_before := v_target_live_count;
  -- Before start, current_players is the live lobby count maintained by the
  -- canonical roster trigger. A RUNNING non-seat-first field uses the same live count,
  -- maintained by the original roster membership trigger on every bust.
  v_target_counter_before := CASE
    WHEN upper(COALESCE(v_target.status, '')) IN ('ANNOUNCED','REGISTERING')
      OR (upper(COALESCE(v_target.status, '')) = 'RUNNING'
          AND NOT public.fn_ca_tournament_recorded_seat_first(v_target_id, true))
      THEN v_target_live_count_before
    ELSE v_target_count_before
  END;
  IF v_field_size < 1 THEN
    RAISE EXCEPTION 'satellite % has no final field', p_tournament_id
      USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND (tp.status IS NULL
         OR tp.status::text NOT IN ('playing','winner','eliminated'))
  ) THEN
    RAISE EXCEPTION 'satellite % still has an unresolved roster',
      p_tournament_id USING ERRCODE = '55000';
  END IF;

  -- Apart from the one explicitly adopted historical miss below, a new
  -- settlement must start with no money, target-seat or cache fragments.
  IF EXISTS (SELECT 1 FROM public.tournament_payouts p
              WHERE p.tournament_id = p_tournament_id
                AND p.id IS DISTINCT FROM (v_prepaid_left_over->>'payout_id')::uuid)
     OR EXISTS (SELECT 1 FROM public.tournament_obligations o
                 WHERE o.tournament_id = p_tournament_id
                   AND NOT (o.kind = 'refund' AND o.source = 'fn_unregister_from_tournament'
                            AND o.settled_at IS NOT NULL AND o.amount_paid = o.amount_owed)
                   AND o.id IS DISTINCT FROM (v_prepaid_left_over->>'obligation_id')::uuid)
     OR EXISTS (SELECT 1 FROM public.tournament_rake_settlements r
                 WHERE r.tournament_id = p_tournament_id)
     OR EXISTS (SELECT 1 FROM public.tournament_players tp
                 WHERE tp.tournament_id = p_tournament_id
                   AND COALESCE(tp.prize, 0) <> 0
                   AND NOT (tp.status::text = 'eliminated'
                            AND tp.user_id = (v_prepaid_left_over->>'user_id')::uuid
                            AND tp.prize = (v_prepaid_left_over->>'amount')::numeric))
     OR EXISTS (
       SELECT 1
         FROM public.tournament_players tp
         JOIN public.chip_ledger l
           ON l.idempotency_key = 'tourney:' || p_tournament_id::text
                                  || ':seat:' || tp.user_id::text
                                  || ':pool_transfer'
        WHERE tp.tournament_id = p_tournament_id
          AND l.from_entity_id = p_tournament_id)
     OR EXISTS (
       SELECT 1 FROM public.tournament_players tp
        WHERE tp.tournament_id = v_target_id
          AND tp.source_satellite_id = p_tournament_id)
     OR EXISTS (
       SELECT 1 FROM public.rake_records r
        WHERE r.tournament_id = v_target_id
          AND r.source = 'fn_award_satellite_seat'
          AND r.metadata->>'satellite_id' = p_tournament_id::text) THEN
    RAISE EXCEPTION 'satellite % has partial or legacy settlement evidence',
      p_tournament_id USING ERRCODE = 'P0404';
  END IF;

  SELECT count(*) INTO v_live_count
    FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id
     AND tp.status::text IN ('playing','winner');
  IF v_live_count > 1 THEN
    RAISE EXCEPTION 'satellite % still has % live players',
      p_tournament_id, v_live_count USING ERRCODE = '55000';
  ELSIF v_live_count = 1 THEN
    SELECT * INTO v_winner FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.status::text IN ('playing','winner');
  ELSE
    SELECT * INTO v_winner FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.user_id = p_observed_winner_id
       AND tp.status::text = 'eliminated'
       AND tp.elimination_sequence IS NOT NULL;
    IF FOUND AND EXISTS (
      SELECT 1 FROM public.tournament_players tp
       WHERE tp.tournament_id = p_tournament_id
         AND tp.id <> v_winner.id
         AND tp.elimination_sequence = v_winner.elimination_sequence
    ) THEN
      RAISE EXCEPTION
        'satellite % has an ambiguous final elimination witness',
        p_tournament_id USING ERRCODE = '23505';
    END IF;
    IF FOUND AND EXISTS (
      SELECT 1 FROM public.tournament_players tp
       WHERE tp.tournament_id = p_tournament_id
         AND tp.status::text = 'eliminated'
         AND (tp.elimination_sequence IS NULL
           OR tp.elimination_sequence > v_winner.elimination_sequence)
    ) THEN
      v_winner := NULL;
    END IF;
  END IF;
  IF v_winner.id IS NULL
     OR v_winner.user_id IS DISTINCT FROM p_observed_winner_id THEN
    RAISE EXCEPTION
      'observed winner % does not match the locked last survivor in satellite %',
      p_observed_winner_id, p_tournament_id USING ERRCODE = '55000';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.position = 1 AND tp.user_id IS DISTINCT FROM v_winner.user_id
  ) THEN
    RAISE EXCEPTION 'satellite % assigns first place to another player',
      p_tournament_id USING ERRCODE = '23505';
  END IF;

  UPDATE public.tournament_players
     SET status = 'winner', position = 1,
         eliminated_at = NULL, elimination_sequence = NULL
   WHERE id = v_winner.id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'satellite % could not promote exactly one winner',
      p_tournament_id USING ERRCODE = 'P0404';
  END IF;

  SELECT count(*), count(tp.elimination_sequence),
         count(DISTINCT tp.elimination_sequence)
    INTO v_eliminated_count, v_sequenced_count, v_distinct_sequence_count
    FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id
     AND tp.status::text = 'eliminated';
  IF v_eliminated_count <> v_field_size - 1
     OR v_sequenced_count <> v_eliminated_count
     OR v_distinct_sequence_count <> v_eliminated_count THEN
    RAISE EXCEPTION
      'satellite % has no complete durable elimination sequence (%/% of %)',
      p_tournament_id, v_sequenced_count, v_distinct_sequence_count,
      v_eliminated_count USING ERRCODE = 'P0404';
  END IF;

  -- No evidence exists, so numeric positions can be rebuilt from the durable
  -- transition order without relabelling a payment.
  UPDATE public.tournament_players tp
     SET position = NULL
   WHERE tp.tournament_id = p_tournament_id
     AND tp.status::text = 'eliminated';
  WITH ranked AS (
    SELECT tp.id,
           row_number() OVER (
             ORDER BY COALESCE(public.fn_ca_tournament_bust_at(tp.tournament_id, tp.user_id), tp.eliminated_at) DESC NULLS LAST, tp.elimination_sequence DESC, tp.id ASC
           )::integer + 1 AS final_position
      FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.status::text = 'eliminated'
  )
  UPDATE public.tournament_players tp
     SET position = ranked.final_position
    FROM ranked
   WHERE tp.id = ranked.id;

  SELECT count(*), count(DISTINCT tp.position)
    INTO v_rows, v_distinct_sequence_count
    FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id
     AND tp.position BETWEEN 1 AND v_field_size;
  IF v_rows <> v_field_size OR v_distinct_sequence_count <> v_field_size THEN
    RAISE EXCEPTION 'satellite % could not prove contiguous final standings',
      p_tournament_id USING ERRCODE = 'P0404';
  END IF;

  v_ticket_award_count := floor(v_pool / v_ticket_cost)::integer;
  v_remainder := round(v_pool - v_ticket_award_count * v_ticket_cost, 2);
  -- DIAMOND PHASE 9: WHERE THE UNIT DIVIDES - NOWHERE. The prize bank is a
  -- sum of whole ledger parts and the ticket is the target's whole buy-in
  -- plus its whole fee, so seats times ticket and the remainder are whole
  -- Diamonds and the flooring residue (the remainder less its floor at the
  -- unit) is exactly zero. It lands nowhere: a pool, ticket or remainder
  -- that is not its own floor at the unit is refused by name, before any
  -- Diamond moves.
  IF v_diamond THEN
    v_unit_cents := public.fn_ca_tournament_unit_cents(p_tournament_id);
    IF public.fn_ca_unit_floor_cents(round(v_pool * 100)::bigint, v_unit_cents)
         <> round(v_pool * 100)::bigint
       OR public.fn_ca_unit_floor_cents(round(v_ticket_cost * 100)::bigint, v_unit_cents)
         <> round(v_ticket_cost * 100)::bigint
       OR public.fn_ca_unit_floor_cents(round(v_remainder * 100)::bigint, v_unit_cents)
         <> round(v_remainder * 100)::bigint THEN
      RAISE EXCEPTION
        'diamond_satellite_does_not_divide_into_whole_diamonds: satellite % pool % ticket % remainder %',
        p_tournament_id, v_pool, v_ticket_cost, v_remainder USING ERRCODE = '23514';
    END IF;
  END IF;
  IF v_remainder < 0 OR v_remainder >= v_ticket_cost THEN
    RAISE EXCEPTION 'satellite % derived invalid residual % below ticket %',
      p_tournament_id, v_remainder, v_ticket_cost USING ERRCODE = '23514';
  END IF;
  IF (v_ticket_award_count
      + CASE WHEN v_remainder > 0 THEN 1 ELSE 0 END) > v_field_size THEN
    RAISE EXCEPTION
      'satellite % pool needs % ticket/remainder finishers but field has %',
      p_tournament_id,
      v_ticket_award_count + CASE WHEN v_remainder > 0 THEN 1 ELSE 0 END,
      v_field_size USING ERRCODE = '23514';
  END IF;
  IF v_remainder > 0 THEN
    v_bubble_position := v_ticket_award_count + 1;
    SELECT tp.user_id INTO v_bubble_user_id
      FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.position = v_bubble_position;
    IF NOT FOUND OR v_bubble_user_id IS NULL THEN
      RAISE EXCEPTION 'satellite % has no single bubble at place %',
        p_tournament_id, v_bubble_position USING ERRCODE = 'P0404';
    END IF;
  END IF;

  -- Decide a complete immutable delivery plan while target and roster locks are
  -- held. Only explicit terminal or full states become cash. Any other
  -- unknown lifecycle state refuses the whole settlement.
  IF (NOT public.fn_ca_tournament_is_unlimited(v_target_id)
      AND COALESCE(v_target.max_players, 0) < 0)
     OR v_target.late_reg_levels < 0
     OR v_target.rebuy_levels < 0 THEN
    RAISE EXCEPTION
      'satellite % target % has invalid admission bounds',
      p_tournament_id, v_target_id USING ERRCODE = '22003';
  END IF;
  IF NOT public.fn_ca_tournament_is_unlimited(v_target_id)
     AND v_target.max_players IS NOT NULL AND v_target.max_players > 0
     AND v_target_count >= v_target.max_players THEN
    v_target_open := false;
  ELSIF COALESCE(v_target.prize_pool_finalized, false) THEN
    v_target_open := false;
  ELSIF upper(COALESCE(v_target.status, '')) IN ('ANNOUNCED','REGISTERING') THEN
    v_target_open := true;
  ELSIF upper(COALESCE(v_target.status, '')) = 'RUNNING' THEN
    IF v_target.current_level < 0 THEN
      RAISE EXCEPTION
        'satellite % target % has invalid RUNNING admission level',
        p_tournament_id, v_target_id USING ERRCODE = '55000';
    END IF;
    -- The target row and both rosters are already locked. Delegate the actual
    -- RUNNING admission decision to the same canonical authority used by every
    -- other late-registration path, including its minutes-based fallback.
    v_target_open :=
      public.fn_tournament_late_registration_open(v_target_id);
  ELSIF upper(COALESCE(v_target.status, '')) IN
        ('COMPLETING','COMPLETED','CANCELLED','CANCELED') THEN
    v_target_open := false;
  ELSE
    RAISE EXCEPTION
      'satellite % target % admission state % is ambiguous',
      p_tournament_id, v_target_id, v_target.status
      USING ERRCODE = '55000';
  END IF;
  IF v_target_open THEN
    v_target_slots := CASE
      WHEN public.fn_ca_tournament_is_unlimited(v_target_id)
        OR v_target.max_players IS NULL OR v_target.max_players = 0
        THEN v_ticket_award_count
      ELSE GREATEST(v_target.max_players - v_target_count, 0)
    END;
  END IF;

  -- The booking and live-seat triggers serialize every four-table decision on
  -- this same user key. Take all winner keys in UUID order before classifying
  -- anyone, so a concurrent seat cannot race a direct-ticket disposition and
  -- two multi-award satellites cannot deadlock by taking the keys oppositely.
  FOR v_cap_user_id IN
    SELECT tp.user_id
      FROM public.tournament_players tp
     WHERE tp.tournament_id=p_tournament_id
       AND tp.position BETWEEN 1 AND v_ticket_award_count
     ORDER BY tp.user_id
  LOOP
    PERFORM pg_advisory_xact_lock(
      hashtextextended('table_cap:'||v_cap_user_id::text,0));
  END LOOP;

  IF v_ticket_award_count > 0 THEN
    FOR v_place IN 1..v_ticket_award_count LOOP
      SELECT * INTO v_finisher FROM public.tournament_players tp
       WHERE tp.tournament_id = p_tournament_id AND tp.position = v_place;
      IF v_finisher.id IS NULL THEN
        RAISE EXCEPTION 'satellite % has no finisher at ticket place %',
          p_tournament_id, v_place USING ERRCODE = 'P0404';
      END IF;

      v_delivery_kind := 'ticket';
      SELECT * INTO v_existing_target FROM public.tournament_players tp
       WHERE tp.tournament_id = v_target_id
         AND tp.user_id = v_finisher.user_id;
      IF FOUND THEN
        IF COALESCE(v_existing_target.is_satellite_qualifier, false) IS NOT TRUE THEN
          v_delivery_kind := 'ticket';
        ELSIF v_existing_target.source_satellite_id IS NULL THEN
          RAISE EXCEPTION
            'satellite % cannot prove origin of target seat held by place %',
            p_tournament_id, v_place USING ERRCODE = 'P0404';
        ELSIF v_existing_target.source_satellite_id = p_tournament_id THEN
          RAISE EXCEPTION
            'satellite % has an unreceipted target seat already delivered to place %',
            p_tournament_id, v_place USING ERRCODE = 'P0404';
        ELSE
          v_delivery_kind := 'ticket';
        END IF;
      ELSIF v_target_open AND v_seat_count < v_target_slots THEN
        v_cap_load:=public.fn_concurrent_game_load(
          v_finisher.user_id,NULL,NULL,v_target_id)
          -- THE DYING SATELLITE IS NOT A GAME (2026-10-17). This settlement
          -- releases the winner's seats at this satellite in this same
          -- transaction, so those seats cannot be the games that cap the
          -- winner. Counting them held Sunday Deep Stack Satellite 10 RUNNING
          -- and unpaid for two hours on 2026-10-16 while its sole survivor
          -- "sat" at the table this settlement was about to close. The
          -- subtraction mirrors clause (1) of fn_concurrent_game_load exactly,
          -- so it removes only seats that clause counted.
          - (SELECT count(*)::int
               FROM public.table_seats zts
               JOIN public.tables zt ON zt.id = zts.table_id
              WHERE zts.user_id = v_finisher.user_id
                AND zts.left_at IS NULL
                AND zt.status <> 'closed'
                AND zt.tournament_id = p_tournament_id
                AND NOT EXISTS (
                  SELECT 1 FROM public.tournaments ztr
                   WHERE ztr.id = zt.tournament_id
                     AND ztr.status IN ('COMPLETING','COMPLETED','CANCELLED')));
        IF v_cap_load>=4 THEN
          -- Full awards keep their native value at the cap, never wallet cash.
          v_delivery_kind := 'ticket';
        ELSE
          v_delivery_kind := 'seat';
        END IF;
      END IF;

      IF v_delivery_kind = 'seat' THEN
        v_seat_count := v_seat_count + 1;
      ELSIF v_delivery_kind = 'ticket' THEN
        v_entry_ticket_count := v_entry_ticket_count + 1;
      ELSE
        v_cash_ticket_count := v_cash_ticket_count + 1;
      END IF;
      v_plan := v_plan || jsonb_build_array(jsonb_build_object(
        'place', v_place,
        'user_id', v_finisher.user_id,
        'delivery_kind', v_delivery_kind));
    END LOOP;
  END IF;
  IF v_seat_count + v_cash_ticket_count + v_entry_ticket_count
       <> v_ticket_award_count THEN
    RAISE EXCEPTION 'satellite % did not classify every funded ticket',
      p_tournament_id USING ERRCODE = 'P0404';
  END IF;
  -- A new full award is a seat or reusable ticket; cash is bubble-only.
  IF v_cash_ticket_count <> 0 THEN
    RAISE EXCEPTION 'satellite % full award cannot become wallet cash',
      p_tournament_id USING ERRCODE='P0404';
  END IF;
  -- Closed/full/independently-held tickets are noncash awards and do not
  -- touch target aggregates. Validate those mutable target banks only when
  -- this exact plan will add at least one real registration.
  -- DIAMOND PHASE 9: a Diamond target's money is its Diamond ledger and its
  -- custody, not a chip escrow. A satellite does not open its shadow (its own
  -- terminal does); the aggregates it publishes must be exactly its banks
  -- before a seat is added, and its banks exactly its custody.
  IF v_seat_count > 0 AND v_diamond THEN
    SELECT e.prize_balance, e.fee_balance, e.bounty_balance
      INTO v_target_prize_before, v_target_fee_before, v_target_bounty_before
      FROM public.fn_poker_diamond_tournament_escrow(v_target_id) e;
    v_target_custody_before := public.fn_poker_diamond_tournament_custody(v_target_id)::numeric;
    DECLARE
      failed_invariant text;
    BEGIN
      failed_invariant := CASE
        WHEN v_target.current_players IS DISTINCT FROM v_target_counter_before THEN 'players_mismatch'
        WHEN v_target.prize_pool IS DISTINCT FROM v_target_prize_before THEN 'prize_pool_mismatch'
        WHEN v_target.total_rake IS DISTINCT FROM v_target_fee_before THEN 'fee_pool_mismatch'
        WHEN v_target_bounty_before IS DISTINCT FROM 0::numeric THEN 'bounty_nonzero'
        WHEN v_target_prize_before + v_target_fee_before IS DISTINCT FROM v_target_custody_before THEN 'custody_mismatch'
        ELSE NULL
      END;
      IF failed_invariant IS NOT NULL THEN
        RAISE EXCEPTION 'satellite % cannot deliver a Diamond target seat against malformed aggregate or bank state [invariant=%]',
          p_tournament_id, failed_invariant USING ERRCODE = 'P0404';
      END IF;
    END;
  END IF;
  IF v_seat_count > 0 AND NOT v_diamond THEN
    -- Zero-delta reconstruction is a write when the escrow already exists, so
    -- it belongs after seat classification and only on the actual seat path.
    PERFORM public.fn_ca_escrow_apply(
      v_target_id, 'atomic satellite settlement target seat lock');
    SELECT * INTO v_target_escrow FROM public.tournament_escrow e
     WHERE e.tournament_id = v_target_id
     FOR UPDATE;
  END IF;
  IF v_seat_count > 0 AND NOT v_diamond THEN
    DECLARE
      failed_invariant text;
    BEGIN
      failed_invariant := CASE
        WHEN v_target.current_players IS NULL THEN 'players_missing'
        WHEN v_target.current_players < 0 THEN 'players_negative'
        WHEN v_target.current_players IS DISTINCT FROM v_target_counter_before THEN 'players_mismatch'
        WHEN v_target.prize_pool IS NULL THEN 'prize_missing'
        WHEN v_target.prize_pool::text IN ('NaN','Infinity','-Infinity') THEN 'prize_nonfinite'
        WHEN v_target.prize_pool < 0 THEN 'prize_negative'
        WHEN v_target.prize_pool IS DISTINCT FROM round(v_target.prize_pool, 2) THEN 'prize_precision'
        WHEN v_target.total_rake IS NULL THEN 'rake_missing'
        WHEN v_target.total_rake::text IN ('NaN','Infinity','-Infinity') THEN 'rake_nonfinite'
        WHEN v_target.total_rake < 0 THEN 'rake_negative'
        WHEN v_target.total_rake IS DISTINCT FROM round(v_target.total_rake, 2) THEN 'rake_precision'
        WHEN (v_target_fee > 0 AND v_target.club_id IS NULL) THEN 'fee_club_missing'
        WHEN v_target_escrow.tournament_id IS NULL THEN 'escrow_missing'
        WHEN v_target_escrow.enforced IS DISTINCT FROM true THEN 'escrow_unenforced'
        WHEN v_target_escrow.closed_at IS NOT NULL THEN 'escrow_closed'
        WHEN v_target_escrow.close_note IS NOT NULL THEN 'escrow_close_note'
        WHEN v_target_escrow.prize_balance IS NULL THEN 'escrow_prize_missing'
        WHEN v_target_escrow.prize_balance::text IN ('NaN','Infinity','-Infinity') THEN 'escrow_prize_nonfinite'
        WHEN v_target_escrow.prize_balance < 0 THEN 'escrow_prize_negative'
        WHEN v_target_escrow.prize_balance IS DISTINCT FROM
            round(v_target_escrow.prize_balance, 2) THEN 'escrow_prize_precision'
        WHEN v_target.prize_pool IS DISTINCT FROM v_target_escrow.prize_balance THEN 'prize_balance_mismatch'
        WHEN v_target_escrow.bounty_balance IS DISTINCT FROM
            (CASE WHEN v_target_is_bounty
                  THEN round(COALESCE(v_target.bounty_pool, 0)
                             - COALESCE(v_target.bounty_pool_paid, 0), 2)
                  ELSE 0::numeric END) THEN 'bounty_balance_mismatch'
        WHEN v_target_escrow.fee_balance IS NULL THEN 'escrow_fee_missing'
        WHEN v_target_escrow.fee_balance::text IN ('NaN','Infinity','-Infinity') THEN 'escrow_fee_nonfinite'
        WHEN v_target_escrow.fee_balance < 0 THEN 'escrow_fee_negative'
        WHEN v_target_escrow.fee_balance IS DISTINCT FROM
            round(v_target_escrow.fee_balance, 2) THEN 'escrow_fee_precision'
        WHEN v_target.total_rake IS DISTINCT FROM v_target_escrow.fee_balance THEN 'fee_balance_mismatch'
        WHEN EXISTS (
         SELECT 1
           FROM unnest(ARRAY[
             'gross_in','fee_entries_in','satellite_fee_in','bounty_in',
             'overlay_in','satellite_in','prize_out','bounty_out','fee_out',
             'refund_prize','refund_bounty','refund_fee',
             'reserve_out','reserve_in'
           ]::text[]) AS component(name)
           CROSS JOIN LATERAL (
             SELECT (to_jsonb(v_target_escrow)->>component.name)::numeric AS amount
           ) AS persisted
          WHERE persisted.amount IS NULL
             OR CASE
                  WHEN persisted.amount::text IN ('NaN','Infinity','-Infinity')
                    THEN true
                  ELSE persisted.amount < 0
                    OR persisted.amount IS DISTINCT FROM round(persisted.amount,2)
                END
       ) THEN 'component_invalid'
        ELSE NULL
      END;
      IF failed_invariant IS NOT NULL THEN
        RAISE EXCEPTION 'satellite % cannot deliver a target seat against malformed aggregate or escrow state [invariant=%]',
          p_tournament_id, failed_invariant USING ERRCODE = 'P0404';
      END IF;
    END;
  END IF;

  INSERT INTO public.tournament_satellite_settlements
    (tournament_id, target_id, target_was_missing, target_contract_version,
     winner_id, field_size, advertised_seats, pool,
     target_buy_in, target_fee, ticket_cost, ticket_award_count,
     seat_count, cash_ticket_count, entry_ticket_count,
     remainder, bubble_user_id, bubble_position,
     source_table_count, source_table_ids, source_seat_count, source_seat_ids,
     released_seat_count, released_seat_ids, source_closed_at,
     source_escrow_closed_at, source_escrow_close_note, settled_at)
  VALUES
    (p_tournament_id, v_target_id, false, NULL,
     p_observed_winner_id, v_field_size, v_advertised_seats, v_pool,
     v_target_buy_in, v_target_fee, v_ticket_cost, v_ticket_award_count,
     v_seat_count, v_cash_ticket_count, v_entry_ticket_count, v_remainder,
     v_bubble_user_id, v_bubble_position,
     v_source_table_count, v_source_table_ids, v_source_seat_count,
     v_source_seat_ids, v_released_seat_count, v_released_seat_ids,
     v_closeout_at, v_closeout_at, v_source_escrow_close_note, v_closeout_at);

  UPDATE public.tournaments
     SET status = 'COMPLETING', updated_at = now()
   WHERE id = p_tournament_id
     AND upper(COALESCE(status, '')) IN ('RUNNING','COMPLETING')
     AND COALESCE(prize_pool_finalized, false);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'satellite % could not claim its atomic settlement',
      p_tournament_id USING ERRCODE = '55000';
  END IF;

  FOR v_plan_item IN SELECT value FROM jsonb_array_elements(v_plan) LOOP
    v_place := (v_plan_item->>'place')::integer;
    v_delivery_kind := v_plan_item->>'delivery_kind';
    SELECT * INTO v_finisher FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.position = v_place
       AND tp.user_id = (v_plan_item->>'user_id')::uuid;
    IF v_finisher.id IS NULL THEN
      RAISE EXCEPTION 'satellite % delivery plan lost finisher at place %',
        p_tournament_id, v_place USING ERRCODE = 'P0404';
    END IF;

    IF v_delivery_kind = 'seat' THEN
      -- A bounty seat carries its funded head on the row, exactly as the
      -- paid door writes it (flat bounty on the head, mystery value drawn
      -- later from the chest inventory), so trg_seed_bounty_head finds it
      -- already seeded and never raises an unfunded head (2026-10-16).
      IF v_entry_bounty > 0 THEN
        INSERT INTO public.tournament_players
          (tournament_id, user_id, username, chips, status,
           is_satellite_qualifier, source_satellite_id,
           current_bounty, mystery_bounty_value, bounties_collected,
           bounty_winnings)
        VALUES
          (v_target_id, v_finisher.user_id, v_finisher.username, 0, 'registered',
           true, p_tournament_id, v_entry_bounty, 0, 0, 0)
        RETURNING * INTO v_admitted;
      ELSE
      INSERT INTO public.tournament_players
        (tournament_id, user_id, username, chips, status,
         is_satellite_qualifier, source_satellite_id)
      VALUES
        (v_target_id, v_finisher.user_id, v_finisher.username, 0, 'registered',
         true, p_tournament_id)
      RETURNING * INTO v_admitted;
      END IF;
      v_registration_id := v_admitted.id;
      -- The admission trigger selects the member club for a union entrant.
      -- It is the funding/refund identity used by ordinary ticket admission.
      IF v_admitted.club_id IS NULL
         OR v_admitted.tournament_id IS DISTINCT FROM v_target_id
         OR v_admitted.user_id IS DISTINCT FROM v_finisher.user_id
         OR v_admitted.source_satellite_id IS DISTINCT FROM p_tournament_id
         OR v_admitted.is_satellite_qualifier IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'satellite seat returned inconsistent registration identity'
          USING ERRCODE='P0404';
      END IF;
      IF v_registration_id IS NULL THEN
        RAISE EXCEPTION 'satellite % seat % returned no registration receipt',
          p_tournament_id, v_place USING ERRCODE = 'P0404';
      END IF;
      IF v_diamond THEN
        -- DIAMOND PHASE 9: THE SEAT IS A CUSTODY-TO-CUSTODY MOVEMENT. The
        -- whole ticket leaves the satellite's prize bank (a release movement
        -- on each drained entry row) and becomes the winner's funded entry
        -- in the target (a new tournament_entry custody row, its reserve
        -- movement, and the entry ledger row carrying the target's own prize
        -- and fee parts). No wallet moves and the register does not move;
        -- the chip transfer leg and the chip fee row are not written. It is
        -- written before any chair is taken: a Diamond tournament chair is
        -- admitted only against an active funded entry (P0810).
        v_diamond_seat := public.fn_poker_diamond_tournament_seat_transfer(
          p_tournament_id, v_target_id, v_finisher.user_id, v_registration_id,
          v_ticket_cost, v_target_buy_in, v_target_fee,
          'tourney:' || p_tournament_id::text || ':seat:' || v_finisher.user_id::text);
        IF COALESCE((v_diamond_seat->>'success')::boolean, false) IS NOT TRUE
           OR COALESCE((v_diamond_seat->>'idempotent')::boolean, false) THEN
          RAISE EXCEPTION 'satellite % Diamond seat % was not delivered exactly once',
            p_tournament_id, v_place USING ERRCODE = 'P0404';
        END IF;
      END IF;

      IF upper(v_target.status) = 'RUNNING' THEN
        DECLARE chair jsonb;
        BEGIN
          chair := public.fn_seat_late_registrant(v_target_id, v_finisher.user_id);
          IF (chair->>'ok')::boolean IS DISTINCT FROM true OR NOT EXISTS (
            SELECT 1 FROM public.tournament_players p
            JOIN public.tables t ON t.id=p.table_id AND t.tournament_id=p.tournament_id
            JOIN public.table_seats ts ON ts.table_id=t.id AND ts.user_id=p.user_id AND ts.seat_number=p.seat_number
            WHERE p.id=v_registration_id AND p.status='playing' AND ts.left_at IS NULL
          ) THEN
            RAISE EXCEPTION 'satellite % failed to seat running target registration %: %', p_tournament_id, v_registration_id, chair USING ERRCODE='55000';
          END IF;
        END;
      END IF;

      IF NOT v_diamond THEN  -- DIAMOND PHASE 9: the chip transfer and fee legs
      v_promo_nonwallet_prior := current_setting('app.ca_promo_profit_nonwallet_source', true);
      PERFORM set_config(
        'app.ca_promo_profit_nonwallet_source',
        COALESCE(
          public.fn_ca_promo_profit_prepare_nonwallet_earning(
            p_tournament_id,
            v_finisher.user_id,
            v_ticket_cost,
            'tourney:' || p_tournament_id::text || ':seat:' || v_finisher.user_id::text || ':pool_transfer',
            'event',
            v_target_id,
            v_registration_id,
            NULL
          )::text,
          ''
        ),
        true
      );
      v_pool_before := round(v_pool - (v_place - 1) * v_ticket_cost, 2);
      INSERT INTO public.chip_ledger
        (performed_by, from_type, from_entity_id, from_label,
         to_type, to_entity_id, to_label,
         amount, category, club_id, tournament_id, idempotency_key,
         settlement_id, actor_service, description, metadata,
         pre_from_balance, post_from_balance)
      VALUES
        (COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
         'prize_liability', p_tournament_id, 'tournaments.prize_pool',
         'prize_liability', v_target_id, 'tournaments.prize_pool+total_rake',
         v_ticket_cost, 'tournament_buyin', v_admitted.club_id, p_tournament_id,
         'tourney:' || p_tournament_id::text || ':seat:'
            || v_finisher.user_id::text || ':pool_transfer',
         'satellite:' || p_tournament_id::text,
         'fn_settle_satellite_tournament',
         format('Satellite ticket place %s delivered as target seat (%s)',
                v_place, v_ticket_cost),
         jsonb_build_object(
           'kind', 'satellite_seat_pool_transfer',
           'satellite_id', p_tournament_id,
           'satellite_target_id', v_target_id,
           'user_id', v_finisher.user_id,
           'position', v_place,
           'registration_id', v_registration_id,
           'seat_value', v_ticket_cost,
           'moved', v_ticket_cost,
           'unbacked', 0)
         -- A bounty seat's leg names its split (entry_split_version 2), so
         -- fn_ca_escrow_on_seat_transfer_leg books prize plus bounty as gross
         -- and the bounty on the bounty rail, as a paid entry is booked.
         || CASE WHEN v_entry_bounty > 0 THEN jsonb_build_object(
              'entry_split_version', 2,
              'entry_prize', v_entry_prize,
              'entry_bounty', v_entry_bounty,
              'entry_fee', v_target_fee)
            ELSE '{}'::jsonb END,
         v_pool_before, round(v_pool_before - v_ticket_cost, 2));
      PERFORM set_config('app.ca_promo_profit_nonwallet_source', COALESCE(v_promo_nonwallet_prior, ''), true);

      -- The transfer leg puts the complete ticket into target satellite-in.
      -- A positive fee row reclassifies only that fee from target prize to
      -- target fee escrow. A zero-fee target needs no synthetic rake record.
      IF v_target_fee > 0 THEN
        INSERT INTO public.rake_records
          (hand_id, table_id, club_id, rake_amount, pot_size, num_players,
           bbj_contribution, is_tournament, tournament_id, source, metadata)
        VALUES
          (NULL, NULL, v_target.club_id, v_target_fee, v_ticket_cost, 1,
           0, true, v_target_id, 'fn_award_satellite_seat',
           jsonb_build_object(
             'kind', 'satellite_seat_entry_fee',
             'recorded_by', 'fn_settle_satellite_tournament',
             'user_id', v_finisher.user_id,
             'position', v_place,
             'satellite_id', p_tournament_id,
             'registration_id', v_registration_id)
           -- A split leg's gross already excludes the fee, so its fee row
           -- moves only the fee into fee escrow (fn_ca_escrow_on_rake_record).
           || CASE WHEN v_entry_bounty > 0
                   THEN jsonb_build_object('entry_split_version', 2)
                   ELSE '{}'::jsonb END);
      END IF;
      END IF;  -- DIAMOND PHASE 9: the chip transfer and fee legs

      v_payout_key := 'tourney:' || p_tournament_id::text
                      || ':seat:' || v_finisher.user_id::text;
      INSERT INTO public.tournament_payouts
        (tournament_id, user_id, "position", amount, source, idempotency_key,
         paid_at, tournament_type, field_size, prize_pool, payout_structure,
         recorded_by, metadata)
      VALUES
        (p_tournament_id, v_finisher.user_id, v_place, v_ticket_cost,
         'satellite_seat', v_payout_key, now(), v_source.tournament_type,
         v_field_size, v_pool, NULL, 'fn_settle_satellite_tournament',
         jsonb_build_object(
           'satellite_target_id', v_target_id,
           'target_name', v_target.name,
           'registration_id', v_registration_id,
           'target_buy_in', v_target_buy_in,
           'target_fee', v_target_fee,
           'pool_transfer', v_ticket_cost,
           'unbacked', 0))
      RETURNING id INTO v_payout_id;

      INSERT INTO public.tournament_satellite_awards
        (tournament_id, place, user_id, delivery_kind, amount,
         payout_id, payout_source, idempotency_key, registration_id)
      VALUES
        (p_tournament_id, v_place, v_finisher.user_id, 'seat', v_ticket_cost,
         v_payout_id, 'satellite_seat', v_payout_key, v_registration_id);
    ELSIF v_delivery_kind = 'ticket' THEN
      -- A four-table cap is not an economic failure and cannot turn a funded
      -- satellite award into wallet chips. Resolve the exact target club and
      -- escrow the funded award in a same-value, noncash ticket instead.
      v_ticket_club_id := CASE WHEN v_diamond THEN v_target.club_id ELSE public.fn_tournament_club_for_user(
        v_finisher.user_id, v_target_id,
        COALESCE(v_target.club_id, v_source.club_id)) END;
      -- A UNION TICKET IS ISSUED AT THE CLUB THE WINNER PLAYS FROM
      -- (2026-09-10): a union-hosted target accepts a ticket at any member
      -- club of its union, exactly as redemption already does. Demanding the
      -- house club refused every capped winner of a union satellite.
      IF v_ticket_club_id IS NULL
         OR (v_target.club_id IS NOT NULL
             AND v_ticket_club_id IS DISTINCT FROM v_target.club_id
             AND NOT EXISTS (
               SELECT 1 FROM public.tournaments tt
               JOIN public.union_clubs uc ON uc.union_id = tt.union_id
              WHERE tt.id = v_target_id AND uc.club_id = v_ticket_club_id)) THEN
        RAISE EXCEPTION
          'satellite % ticket place % has no exact target club',
          p_tournament_id, v_place USING ERRCODE = 'P0404';
      END IF;

      v_ticket_id := gen_random_uuid();
      v_payout_key := 'tourney:' || p_tournament_id::text
                      || ':satellite_ticket:place:' || v_place::text;
      INSERT INTO public.tournament_payouts
        (tournament_id, user_id, "position", amount, source, idempotency_key,
         paid_at, tournament_type, field_size, prize_pool, payout_structure,
         recorded_by, metadata)
      VALUES
        (p_tournament_id, v_finisher.user_id, v_finisher.position, v_ticket_cost,
         'satellite_ticket', v_payout_key, now(), v_source.tournament_type,
         v_field_size, v_pool, NULL, 'fn_settle_satellite_tournament',
         jsonb_build_object(
           'delivery_kind', 'ticket',
           'ticket_contract', 'same_value_entry_v1',
           'asset', CASE WHEN v_diamond THEN 'diamonds' ELSE 'chips' END,
           'ticket_id', v_ticket_id,
           'satellite_target_id', v_target_id,
           'target_name', v_target.name,
           'target_buy_in', v_target_buy_in,
           'target_fee', v_target_fee,
           'wallet_chips_credited', 0,
           'unbacked', 0))
      RETURNING id INTO v_payout_id;

      INSERT INTO public.tournament_tickets
        (id, club_id, issued_by, holder_id, value, status, note,
         redemption_mode, source_tournament_id, source_satellite_id,
         source_refund_entitlement_id, source_satellite_award_place,
         entry_prize, entry_bounty, entry_fee, created_at)
      VALUES
        (v_ticket_id, v_ticket_club_id,
         '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid,
         v_finisher.user_id, v_ticket_cost, 'issued',
         'Satellite Award: Same-Value Tournament Entry Ticket',
         'tournament_entry_only', v_target_id, p_tournament_id,
         NULL, v_place, v_entry_prize, v_entry_bounty, v_target_fee,
         transaction_timestamp());

      IF v_diamond THEN
        v_diamond_seat:=public.fn_ca_issue_diamond_value_ticket(p_tournament_id,v_ticket_id,v_payout_id);
        IF (v_diamond_seat->>'success')::boolean IS DISTINCT FROM true
           OR (v_diamond_seat->>'idempotent')::boolean IS DISTINCT FROM false THEN
          RAISE EXCEPTION 'Diamond value ticket was not issued exactly once' USING ERRCODE='P0404';
        END IF;
      ELSE
      v_promo_nonwallet_prior := current_setting('app.ca_promo_profit_nonwallet_source', true);
      PERFORM set_config(
        'app.ca_promo_profit_nonwallet_source',
        COALESCE(
          public.fn_ca_promo_profit_prepare_nonwallet_earning(
            p_tournament_id,
            v_finisher.user_id,
            v_ticket_cost,
            v_payout_key || ':ticket_escrow',
            'ticket',
            v_ticket_id,
            NULL,
            v_payout_id
          )::text,
          ''
        ),
        true
      );
      v_pool_before := round(v_pool - (v_place - 1) * v_ticket_cost, 2);
      INSERT INTO public.chip_ledger
        (performed_by, from_type, from_entity_id, from_label,
         to_type, to_entity_id, to_label,
         amount, category, club_id, tournament_id, idempotency_key,
         settlement_id, actor_service, description, metadata,
         pre_from_balance, post_from_balance,
         pre_to_balance, post_to_balance)
      VALUES
        (COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
         'prize_liability', p_tournament_id, 'tournaments.prize_pool',
         'escrow', v_ticket_id, 'satellite tournament entry ticket',
         v_ticket_cost, 'ticket_issue', v_ticket_club_id, p_tournament_id,
         v_payout_key || ':ticket_escrow',
         'satellite-ticket:' || v_ticket_id::text,
         'fn_settle_satellite_tournament',
         format('Satellite ticket award slot %s held as noncash target entry (%s)',
                v_place, v_ticket_cost),
         jsonb_build_object(
           'kind', 'direct_satellite_entry_ticket',
           'delivery_kind', 'ticket',
           'ticket_contract', 'same_value_entry_v1',
           'asset', CASE WHEN v_diamond THEN 'diamonds' ELSE 'chips' END,
           'ticket_id', v_ticket_id,
           'payout_id', v_payout_id,
           'satellite_id', p_tournament_id,
           'satellite_target_id', v_target_id,
           'user_id', v_finisher.user_id,
           'award_slot', v_place,
           'entry_prize', v_entry_prize,
           'entry_bounty', v_entry_bounty,
           'entry_fee', v_target_fee,
           'wallet_chips_credited', 0,
           'unbacked', 0),
         v_pool_before, round(v_pool_before - v_ticket_cost, 2),
         0, v_ticket_cost)
      RETURNING id INTO v_ticket_ledger_id;
      PERFORM set_config('app.ca_promo_profit_nonwallet_source', COALESCE(v_promo_nonwallet_prior, ''), true);

      INSERT INTO public.chip_transactions
        (club_id, from_user_id, to_user_id, amount, transaction_type,
         notes, balance_after, metadata)
      VALUES
        (v_ticket_club_id, NULL, v_finisher.user_id, v_ticket_cost,
         'tournament_ticket_issue',
         'Satellite Award Held As Tournament-Entry Ticket', NULL,
         jsonb_build_object(
           'ticket_id', v_ticket_id,
           'escrow_entity_id', v_ticket_id,
           'holder_id', v_finisher.user_id,
           'value', v_ticket_cost,
           'redemption_mode', 'tournament_entry_only',
           'ticket_contract', 'same_value_entry_v1',
           'source_tournament_id', v_target_id,
           'source_satellite_id', p_tournament_id,
           'source_award_place', v_place,
           'payout_id', v_payout_id,
           'ledger_id', v_ticket_ledger_id,
           'idempotency_key', v_payout_key,
           'wallet_chips_credited', 0))
      RETURNING id INTO v_ticket_transaction_id;

      PERFORM public.fn_ca_escrow_apply(
        p_tournament_id, 'direct satellite entry ticket out',
        p_prize_out => v_ticket_cost);

      END IF; -- Chips and Diamonds retain their own backing rails.
      INSERT INTO public.tournament_satellite_awards
        (tournament_id, place, user_id, delivery_kind, amount,
         payout_id, payout_source, idempotency_key, ticket_id)
      VALUES
        (p_tournament_id, v_place, v_finisher.user_id, 'ticket',
         v_ticket_cost, v_payout_id, 'satellite_ticket', v_payout_key,
         v_ticket_id);
    ELSIF v_delivery_kind = 'cash' THEN
      INSERT INTO public.tournament_obligations
        (tournament_id, kind, place, user_id, amount_owed, amount_paid,
         source, settled_at)
      VALUES
        (p_tournament_id, 'seat', v_place, v_finisher.user_id,
         v_ticket_cost, 0, 'engine.fn_settle_satellite_tournament', NULL)
      RETURNING * INTO v_obligation;

      v_payout_key := 'tourney:' || p_tournament_id::text
                      || ':satellite_ticket:place:' || v_place::text;
      v_credited := public.fn_credit_and_log(
        p_user_id => v_finisher.user_id,
        p_amount => v_ticket_cost,
        p_idempotency_key => v_payout_key,
        p_category => 'prize',
        p_description => 'Satellite ticket paid in cash because target admission was definitively unavailable',
        p_related_entity_id => p_tournament_id,
        p_wallet_type => 'PLAYER',
        p_table_id => NULL,
        p_hand_id => NULL,
        p_payout_position => v_place,
        p_payout_source => 'satellite_ticket');
      IF v_credited IS NOT TRUE THEN
        RAISE EXCEPTION 'satellite % cash ticket % was not a new exact credit',
          p_tournament_id, v_place USING ERRCODE = 'P0404';
      END IF;

      UPDATE public.tournament_obligations o
         SET amount_paid = v_ticket_cost, settled_at = now(), updated_at = now()
       WHERE o.id = v_obligation.id
         AND o.amount_owed = v_ticket_cost AND o.amount_paid = 0;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows <> 1 THEN
        RAISE EXCEPTION 'satellite % could not close cash ticket debt %',
          p_tournament_id, v_place USING ERRCODE = 'P0404';
      END IF;

      SELECT p.id INTO v_payout_id FROM public.tournament_payouts p
       WHERE p.idempotency_key = v_payout_key
         AND p.tournament_id = p_tournament_id
         AND p.user_id = v_finisher.user_id
         AND p."position" = v_place
         AND p.amount = v_ticket_cost
         AND p.source = 'satellite_ticket';
      IF v_payout_id IS NULL THEN
        RAISE EXCEPTION 'satellite % cash ticket % has no payout row',
          p_tournament_id, v_place USING ERRCODE = 'P0404';
      END IF;

      INSERT INTO public.tournament_satellite_awards
        (tournament_id, place, user_id, delivery_kind, amount,
         payout_id, payout_source, idempotency_key,
         obligation_id, obligation_kind)
      VALUES
        (p_tournament_id, v_place, v_finisher.user_id, 'cash', v_ticket_cost,
         v_payout_id, 'satellite_ticket', v_payout_key,
         v_obligation.id, 'seat');
    ELSE
      RAISE EXCEPTION 'satellite % has unknown delivery kind % at place %',
        p_tournament_id, v_delivery_kind, v_place USING ERRCODE = 'P0404';
    END IF;
  END LOOP;

  IF v_seat_count > 0 THEN
    SELECT count(*),
           count(*) FILTER (
             WHERE tp.status::text IN ('registered','playing'))
      INTO v_target_count, v_target_live_count
      FROM public.tournament_players tp
     WHERE tp.tournament_id = v_target_id;
    v_target_counter_after := CASE
      WHEN upper(COALESCE(v_target.status, '')) IN ('ANNOUNCED','REGISTERING')
      OR (upper(COALESCE(v_target.status, '')) = 'RUNNING'
          AND NOT public.fn_ca_tournament_recorded_seat_first(v_target_id, true))
        THEN v_target_live_count
      ELSE v_target_count
    END;
    IF v_target_count IS DISTINCT FROM v_target_count_before + v_seat_count
       OR v_target_live_count IS DISTINCT FROM
            v_target_live_count_before + v_seat_count
       OR v_target_counter_after IS DISTINCT FROM
            v_target_counter_before + v_seat_count THEN
      RAISE EXCEPTION
        'satellite % target roster changed outside its locked delivery plan',
        p_tournament_id USING ERRCODE = '55000';
    END IF;
    UPDATE public.tournaments
       SET current_players = v_target.current_players + v_seat_count,
           prize_pool = round(COALESCE(prize_pool, 0)
                              + v_seat_count * v_entry_prize, 2),
           bounty_pool = CASE WHEN v_entry_bounty > 0
                              THEN round(COALESCE(bounty_pool, 0)
                                         + v_seat_count * v_entry_bounty, 2)
                              ELSE bounty_pool END,
           total_rake = round(COALESCE(total_rake, 0)
                             + v_seat_count * v_target_fee, 2),
           updated_at = now()
     WHERE id = v_target_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'satellite % could not update target aggregate receipt',
        p_tournament_id USING ERRCODE = 'P0404';
    END IF;

    SELECT t.id, t.current_players, t.prize_pool, t.total_rake, t.bounty_pool
      INTO v_target_after
      FROM public.tournaments t
     WHERE t.id = v_target_id;
    SELECT * INTO v_target_escrow_after
      FROM public.tournament_escrow e
     WHERE e.tournament_id = v_target_id
     FOR UPDATE;
    IF v_target_after.id IS NULL
       OR v_target_after.current_players IS DISTINCT FROM
            v_target.current_players + v_seat_count
       OR v_target_after.current_players IS DISTINCT FROM v_target_counter_after
       OR v_target_after.prize_pool IS DISTINCT FROM
            round(v_target.prize_pool + v_seat_count * v_entry_prize, 2)
       OR v_target_after.bounty_pool IS DISTINCT FROM
            (CASE WHEN v_entry_bounty > 0
                  THEN round(COALESCE(v_target.bounty_pool, 0)
                             + v_seat_count * v_entry_bounty, 2)
                  ELSE v_target.bounty_pool END)
       OR v_target_after.total_rake IS DISTINCT FROM
            round(v_target.total_rake + v_seat_count * v_target_fee, 2)
       OR (NOT v_diamond AND (v_target_escrow_after.tournament_id IS DISTINCT FROM v_target_id
       OR v_target_escrow_after.enforced IS DISTINCT FROM v_target_escrow.enforced
       OR v_target_escrow_after.gross_in IS DISTINCT FROM
            round(v_target_escrow.gross_in
                  + CASE WHEN v_entry_bounty > 0
                         THEN v_seat_count * (v_entry_prize + v_entry_bounty)
                         ELSE 0 END, 2)
       OR v_target_escrow_after.fee_entries_in IS DISTINCT FROM v_target_escrow.fee_entries_in
       OR v_target_escrow_after.satellite_fee_in IS DISTINCT FROM
            round(v_target_escrow.satellite_fee_in
                  + v_seat_count * v_target_fee, 2)
       OR v_target_escrow_after.bounty_in IS DISTINCT FROM
            round(v_target_escrow.bounty_in + v_seat_count * v_entry_bounty, 2)
       OR v_target_escrow_after.overlay_in IS DISTINCT FROM v_target_escrow.overlay_in
       OR v_target_escrow_after.satellite_in IS DISTINCT FROM
            round(v_target_escrow.satellite_in
                  + CASE WHEN v_entry_bounty > 0 THEN 0
                         ELSE v_seat_count * v_target_buy_in END, 2)
       OR v_target_escrow_after.prize_out IS DISTINCT FROM v_target_escrow.prize_out
       OR v_target_escrow_after.bounty_out IS DISTINCT FROM v_target_escrow.bounty_out
       OR v_target_escrow_after.fee_out IS DISTINCT FROM v_target_escrow.fee_out
       OR v_target_escrow_after.refund_prize IS DISTINCT FROM v_target_escrow.refund_prize
       OR v_target_escrow_after.refund_bounty IS DISTINCT FROM v_target_escrow.refund_bounty
       OR v_target_escrow_after.refund_fee IS DISTINCT FROM v_target_escrow.refund_fee
       OR v_target_escrow_after.reserve_out IS DISTINCT FROM v_target_escrow.reserve_out
       OR v_target_escrow_after.reserve_in IS DISTINCT FROM v_target_escrow.reserve_in
       OR v_target_escrow_after.prize_balance IS DISTINCT FROM
            round(v_target_escrow.prize_balance
                  + v_seat_count * v_entry_prize, 2)
       OR v_target_escrow_after.bounty_balance IS DISTINCT FROM
            round(v_target_escrow.bounty_balance + v_seat_count * v_entry_bounty, 2)
       OR v_target_escrow_after.fee_balance IS DISTINCT FROM
            round(v_target_escrow.fee_balance
                  + v_seat_count * v_target_fee, 2)
       OR v_target_escrow_after.opened_at IS DISTINCT FROM v_target_escrow.opened_at
       OR v_target_escrow_after.opened_from IS DISTINCT FROM v_target_escrow.opened_from
       OR v_target_escrow_after.closed_at IS DISTINCT FROM v_target_escrow.closed_at
       OR v_target_escrow_after.close_note IS DISTINCT FROM v_target_escrow.close_note))
       -- DIAMOND PHASE 9: a Diamond target proves the delta on its own banks:
       -- each seat added exactly its buy-in to the prize bank, its fee to the
       -- fee bank and its ticket to custody, and the aggregates follow them.
       OR (v_diamond AND (
            (SELECT e.prize_balance FROM public.fn_poker_diamond_tournament_escrow(v_target_id) e)
              IS DISTINCT FROM v_target_prize_before + v_seat_count * v_target_buy_in
         OR (SELECT e.fee_balance FROM public.fn_poker_diamond_tournament_escrow(v_target_id) e)
              IS DISTINCT FROM v_target_fee_before + v_seat_count * v_target_fee
         OR (SELECT e.bounty_balance FROM public.fn_poker_diamond_tournament_escrow(v_target_id) e)
              IS DISTINCT FROM 0::numeric
         OR public.fn_poker_diamond_tournament_custody(v_target_id)::numeric
              IS DISTINCT FROM v_target_custody_before + v_seat_count * v_ticket_cost
         OR v_target_after.prize_pool IS DISTINCT FROM
              (SELECT e.prize_balance FROM public.fn_poker_diamond_tournament_escrow(v_target_id) e)
         OR v_target_after.total_rake IS DISTINCT FROM
              (SELECT e.fee_balance FROM public.fn_poker_diamond_tournament_escrow(v_target_id) e))) THEN
      RAISE EXCEPTION
        'satellite % target aggregate or escrow delta is not the exact delivered seat value',
        p_tournament_id USING ERRCODE = 'P0404';
    END IF;
  END IF;

  IF v_remainder > 0 THEN
    -- A_SATELLITE_PAYS_AT_THE_BUST & Promo Play Through parity (2026-12-27):
    -- delegate to fn_ca_satellite_pay_left_over_locked so both fresh single-bubble /
    -- zero-ticket remainders (binding app.ca_promo_profit_earning_source) and
    -- bust-time prepaid 2nd-place remainders settle idempotently once.
    v_left_over := public.fn_ca_satellite_pay_left_over_locked(
      p_tournament_id, v_bubble_user_id, v_bubble_position, v_remainder);
    v_payout_key := v_left_over->>'idempotency_key';
    v_payout_id := (v_left_over->>'payout_id')::uuid;
    SELECT * INTO v_obligation FROM public.tournament_obligations o
     WHERE o.id = (v_left_over->>'obligation_id')::uuid;

    INSERT INTO public.tournament_satellite_remainders
      (tournament_id, user_id, place, amount,
       payout_id, payout_source, payout_position, idempotency_key,
       obligation_id, obligation_kind, obligation_place, evidence_kind)
    VALUES
      (p_tournament_id, v_bubble_user_id, v_bubble_position, v_remainder,
       v_payout_id, 'satellite_remainder', v_bubble_position, v_payout_key,
       v_obligation.id, 'satellite_remainder', v_bubble_position, 'atomic');
  END IF;

  UPDATE public.tournament_players SET prize = 0
   WHERE tournament_id = p_tournament_id;
  UPDATE public.tournament_players SET prize = v_ticket_cost
   WHERE tournament_id = p_tournament_id
     AND position BETWEEN 1 AND v_ticket_award_count;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> v_ticket_award_count THEN
    RAISE EXCEPTION 'satellite % stamped % ticket caches, expected %',
      p_tournament_id, v_rows, v_ticket_award_count USING ERRCODE = 'P0404';
  END IF;
  IF v_remainder > 0 THEN
    UPDATE public.tournament_players SET prize = v_remainder
     WHERE tournament_id = p_tournament_id
       AND user_id = v_bubble_user_id AND position = v_bubble_position;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'satellite % could not stamp the single bubble cache',
        p_tournament_id USING ERRCODE = 'P0404';
    END IF;
  END IF;

  SELECT count(*), round(COALESCE(sum(p.amount), 0), 2)
    INTO v_payout_count, v_paid
    FROM public.tournament_payouts p
   WHERE p.tournament_id = p_tournament_id;
  IF v_payout_count <> (v_ticket_award_count
                        + CASE WHEN v_remainder > 0 THEN 1 ELSE 0 END)
     OR v_paid IS DISTINCT FROM v_pool THEN
    RAISE EXCEPTION 'satellite % paid % of locked pool % across % rows',
      p_tournament_id, v_paid, v_pool, v_payout_count
      USING ERRCODE = 'P0404';
  END IF;

  v_rake_result := public.fn_settle_tournament_rake(
    p_tournament_id, 'engine.fn_settle_satellite_tournament');
  v_accounting:=public.fn_accounting_tournament_terminal_fee_receipt(p_tournament_id);
  v_deferred:=COALESCE(v_accounting->>'status'='banked_accrual_deferred',false);
  IF COALESCE((v_rake_result->>'ok')::boolean, false) IS NOT TRUE
     OR (COALESCE((v_rake_result->>'amount')::numeric, 0) > 0
         AND COALESCE((v_rake_result->>'attributed')::boolean, false) IS NOT TRUE AND NOT v_deferred) THEN
    RAISE EXCEPTION 'satellite % rake did not settle and attribute exactly: %',
      p_tournament_id, v_rake_result USING ERRCODE = 'P0404';
  END IF;

  SELECT * INTO v_source_escrow FROM public.tournament_escrow e
   WHERE e.tournament_id = p_tournament_id FOR UPDATE;
  IF v_source_escrow.prize_balance IS DISTINCT FROM 0::numeric
     OR v_source_escrow.bounty_balance IS DISTINCT FROM 0::numeric
     OR v_source_escrow.fee_balance IS DISTINCT FROM 0::numeric THEN
    RAISE EXCEPTION
      'satellite % settlement leaves escrow prize %, bounty %, fee %',
      p_tournament_id, v_source_escrow.prize_balance,
      v_source_escrow.bounty_balance, v_source_escrow.fee_balance
      USING ERRCODE = 'P0404';
  END IF;

  -- The atomic authority, not the legacy lifecycle observer, owns the escrow
  -- close. Stamp the exact zero proof before publishing COMPLETED so the
  -- receipt remains valid after that observer is retired by the terminal
  -- cutover migration.
  UPDATE public.tournament_escrow
     SET closed_at = v_closeout_at,
         close_note = v_source_escrow_close_note,
         updated_at = now()
   WHERE tournament_id = p_tournament_id
     AND closed_at IS NULL
     AND close_note IS NULL
     AND prize_balance = 0
     AND bounty_balance = 0
     AND fee_balance = 0;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'satellite % could not commit its exact escrow close',
      p_tournament_id USING ERRCODE = '55000';
  END IF;

  -- Source felt closure is part of the money commit. This runs after tickets,
  -- the single Bubble remainder, rake and escrow so any table/seat refusal
  -- rolls all of those effects back. The pre-payer identity arrays prevent a
  -- concurrent table or seat from appearing outside the receipt.
  UPDATE public.table_seats ts
     SET left_at = v_closeout_at,
         status = 'left',
         leave_pending = false,
         is_sitting_out = false,
         is_away = false,
         sit_out_at = NULL,
         scheduled_leave_hands = NULL
   WHERE ts.id = ANY(v_released_seat_ids)
     AND ts.left_at IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows IS DISTINCT FROM v_released_seat_count THEN
    RAISE EXCEPTION 'satellite % released % source seats, expected %',
      p_tournament_id, v_rows, v_released_seat_count USING ERRCODE = '55000';
  END IF;

  -- Elimination already gave predeparted seats a durable departure time. Close
  -- only their mutable occupancy flags here; never rewrite that historical time
  -- or fire left_at-specific effects a second time.
  UPDATE public.table_seats ts
     SET status = 'left', leave_pending = false, is_sitting_out = false,
         is_away = false, sit_out_at = NULL, scheduled_leave_hands = NULL
   WHERE ts.id = ANY(v_source_seat_ids)
     AND ts.left_at IS NOT NULL
     AND (ts.status IS DISTINCT FROM 'left'
       OR ts.leave_pending IS DISTINCT FROM false
       OR ts.is_sitting_out IS DISTINCT FROM false
       OR ts.is_away IS DISTINCT FROM false
       OR ts.sit_out_at IS NOT NULL
       OR ts.scheduled_leave_hands IS NOT NULL);

  -- Mark the game terminal only after its seats are released, but before its
  -- tables close. The existing table-status trigger treats a close under a
  -- COMPLETING tournament as an accidental live-game close and files an
  -- incident. COMPLETED is therefore the canonical parent-before-child order.
  -- A later table-close refusal still rolls this status and all money back.
  UPDATE public.tournaments
     SET status = 'COMPLETED', ended_at = now(), prize_pool_finalized = true,
         current_players = 0, on_break = false,
         break_started_at = NULL, break_ends_at = NULL, updated_at = now()
   WHERE id = p_tournament_id AND upper(COALESCE(status, '')) = 'COMPLETING';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'satellite % could not commit COMPLETING to COMPLETED',
      p_tournament_id USING ERRCODE = '55000';
  END IF;

  UPDATE public.tables tb
     SET status = 'closed',
         lifecycle = 'closed',
         current_players = 0,
         terminal_closed_at = v_closeout_at,
         updated_at = now()
   WHERE tb.id = ANY(v_source_table_ids)
     AND tb.tournament_id = p_tournament_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows IS DISTINCT FROM v_source_table_count
     OR EXISTS (
       SELECT 1 FROM public.tables tb
        WHERE tb.tournament_id = p_tournament_id
          AND (lower(COALESCE(tb.status::text, '')) <> 'closed'
            OR lower(COALESCE(tb.lifecycle, '')) <> 'closed'
            OR tb.current_players IS DISTINCT FROM 0)
     ) OR EXISTS (
       SELECT 1
        FROM public.table_seats ts
         JOIN public.tables tb ON tb.id = ts.table_id
        WHERE tb.tournament_id = p_tournament_id
          AND (ts.left_at IS NULL
            OR ts.status IS DISTINCT FROM 'left'
            OR ts.leave_pending IS DISTINCT FROM false
            OR ts.is_sitting_out IS DISTINCT FROM false
            OR ts.is_away IS DISTINCT FROM false
            OR ts.sit_out_at IS NOT NULL
            OR ts.scheduled_leave_hands IS NOT NULL)
     ) THEN
    RAISE EXCEPTION
      'satellite % did not durably release every source seat and close every source table',
      p_tournament_id USING ERRCODE = '55000';
  END IF;

  RETURN public.fn_ca_satellite_settlement_receipt(
    p_tournament_id, p_observed_winner_id);
END;
$function$;

ALTER FUNCTION public.fn_settle_satellite_tournament_pre_money_path_gate(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_settle_satellite_tournament_pre_money_path_gate(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_settle_satellite_tournament_pre_money_path_gate(uuid,uuid) TO service_role;

-- @probe-for: public.fn_settle_satellite_tournament_pre_money_path_gate
DO $probe$
DECLARE
  v_tid uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('ca.finish_lane_tournament', v_tid::text, true);
  BEGIN
    PERFORM public.fn_settle_satellite_tournament_pre_money_path_gate(v_tid, gen_random_uuid());
  EXCEPTION
    WHEN SQLSTATE 'P0002' OR SQLSTATE '55000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 2. public.fn_ca_bounty_only_pko_final_two(uuid)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_bounty_only_pko_final_two(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_done public.ca_bounty_only_final_two%ROWTYPE;
  v_live integer;
  v_first record;
  v_second record;
  v_head numeric(15,2);
  v_prior numeric(15,2);
  v_settle jsonb;
  v_rows integer;
  v_receipt jsonb;
  v_holder_id uuid;
  v_holder_user uuid;
  v_free_place integer;
  v_seat_ids uuid[];
  v_released_tables uuid[];
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'closing a bounty only PKO at two requires engine authority'
      USING ERRCODE = '28000';
  END IF;
  IF p_tournament_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'missing_tournament');
  END IF;

  -- The same first lock as every bounty payer and the terminal finish.
  PERFORM public.fn_ca_lock_settlement_lane_for_event(p_tournament_id);

  SELECT * INTO v_done FROM public.ca_bounty_only_final_two
   WHERE tournament_id = p_tournament_id;
  IF FOUND THEN
    RETURN v_done.receipt || jsonb_build_object('replayed', true);
  END IF;

  -- @lifecycle-exclusive-lock: bounty-only PKO final-two closeout locks event lifecycle row under fn_ca_lock_settlement_lane_for_event
  SELECT * INTO v_t FROM public.tournaments
   WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF NOT (COALESCE(v_t.is_pko, false)
          AND NOT COALESCE(v_t.is_mystery_bounty, false)
          AND COALESCE(v_t.buy_in_amount, 0) <= 0
          AND COALESCE(v_t.guaranteed_prize, 0) <= 0
          AND COALESCE(v_t.prize_pool, 0) <= 0
          AND COALESCE(v_t.bounty_pool, 0) > 0) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_a_bounty_only_pko');
  END IF;
  IF upper(COALESCE(v_t.status::text, '')) = 'RUNNING'
     AND COALESCE(v_t.prize_pool_finalized, false) IS NOT TRUE
     AND public.fn_ca_guarantee_entry_period_ended(p_tournament_id) THEN
    PERFORM public.fn_finalize_tournament_entry_pool_locked(
      p_tournament_id, 'engine.fn_ca_bounty_only_pko_final_two', 'if_closed');
    SELECT * INTO v_t FROM public.tournaments WHERE id = p_tournament_id;
  END IF;
  IF upper(COALESCE(v_t.status::text, '')) <> 'RUNNING'
     OR COALESCE(v_t.prize_pool_finalized, false) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_running_with_a_final_field');
  END IF;

  -- The terminal authority's roster order, before any row is read for a decision.
  PERFORM 1 FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id
   ORDER BY tp.user_id, tp.id FOR UPDATE;

  -- Every bust that brought the field to two is settled first: its head is
  -- on the winner's head before the order and the heads are read.
  IF EXISTS (SELECT 1 FROM public.tournament_knockout_candidates c
              WHERE c.tournament_id = p_tournament_id AND c.state = 'pending')
     OR public.fn_tournament_has_unsettled_bounties(p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'busts_not_settled');
  END IF;

  SELECT count(*) INTO v_live FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id AND tp.status = 'playing';
  IF v_live <> 2 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'field_is_not_two', 'live', v_live);
  END IF;

  SELECT tp.id, tp.user_id, COALESCE(tp.chips, 0) AS chips,
         round(COALESCE(tp.current_bounty, 0), 2) AS head
    INTO v_first
    FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id AND tp.status = 'playing'
   ORDER BY COALESCE(tp.chips, 0) DESC, COALESCE(tp.current_bounty, 0) DESC,
            tp.registered_at ASC NULLS LAST, tp.user_id ASC
   LIMIT 1;
  SELECT tp.id, tp.user_id, COALESCE(tp.chips, 0) AS chips,
         round(COALESCE(tp.current_bounty, 0), 2) AS head
    INTO v_second
    FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id AND tp.status = 'playing'
     AND tp.id <> v_first.id;

  IF v_first.chips <= 0 OR v_second.chips <= 0 THEN
    -- A zero stack is a bust the knockout door has not recorded yet.
    RETURN jsonb_build_object('ok', false, 'reason', 'a_live_stack_is_empty');
  END IF;
  v_head := v_second.head;
  IF v_head <= 0 OR v_first.head <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'a_live_head_is_empty');
  END IF;
  IF round(COALESCE(v_t.bounty_pool, 0) - COALESCE(v_t.bounty_pool_paid, 0), 2)
       IS DISTINCT FROM round(v_first.head + v_second.head, 2) THEN
    -- The two live heads are the whole unpaid bounty pool, or something else
    -- is open and this close would not conserve.
    RETURN jsonb_build_object('ok', false, 'reason', 'heads_do_not_match_the_open_pool',
      'open_pool', round(COALESCE(v_t.bounty_pool, 0) - COALESCE(v_t.bounty_pool_paid, 0), 2),
      'heads', round(v_first.head + v_second.head, 2));
  END IF;

  -- A PROVISIONAL PLACE 2 MOVES ASIDE (2026-11-08; replaces the
  -- finishing_place_two_is_held answer of 2026-11-07, which no retry could
  -- clear). Places stamped at bust are provisional: the ladder runs low while
  -- late registration grows the field, so the true third or fourth finisher
  -- can hold place 2 while the real final two are still playing (Midnight
  -- Free Buy 7f473b6a, Midday Free Buy 72e9b116). The roster is locked FOR
  -- UPDATE above, so what is read here is a committed provisional stamp. It is
  -- moved to the lowest free place at 3 or above - the engine's own
  -- exhausted-ladder semantics - and the terminal finish re-ranks every bust
  -- by time regardless. A bounty only PKO pays no place, so nothing is paid.
  SELECT tp.id, tp.user_id INTO v_holder_id, v_holder_user
    FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id
     AND tp.position = 2
     AND tp.user_id <> v_second.user_id
   LIMIT 1;
  IF v_holder_id IS NOT NULL THEN
    SELECT min(candidate.place) INTO v_free_place
      FROM generate_series(3, (SELECT count(*)::integer + 2
                                 FROM public.tournament_players t1
                                WHERE t1.tournament_id = p_tournament_id)) AS candidate(place)
     WHERE NOT EXISTS (SELECT 1 FROM public.tournament_players t2
                        WHERE t2.tournament_id = p_tournament_id
                          AND t2.position = candidate.place);
    IF v_free_place IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'no_free_provisional_place');
    END IF;
    UPDATE public.tournament_players
       SET position = v_free_place
     WHERE id = v_holder_id AND position = 2;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'fn_ca_bounty_only_pko_final_two: provisional place 2 of % in % did not move',
        v_holder_user, p_tournament_id USING ERRCODE = '55000';
    END IF;
  END IF;

  v_prior := COALESCE((
    SELECT o.amount_paid FROM public.tournament_obligations o
     WHERE o.tournament_id = p_tournament_id AND o.kind = 'bounty_residual'
       AND o.place IS NULL AND o.user_id = v_second.user_id), 0);
  v_settle := public.fn_settle_tournament_obligation(
    p_tournament_id, 'bounty_residual', NULL, v_second.user_id,
    round(v_prior + v_head, 2), 'fn_ca_bounty_only_pko_final_two',
    'Final two: own bounty head kept');
  IF NOT COALESCE((v_settle->>'ok')::boolean, false)
     OR round(COALESCE((v_settle->>'paid')::numeric, 0), 2) IS DISTINCT FROM v_head THEN
    RAISE EXCEPTION 'fn_ca_bounty_only_pko_final_two: own head % to % in tournament % refused: %',
      v_head, v_second.user_id, p_tournament_id, v_settle
      USING ERRCODE = 'P0404';
  END IF;

  UPDATE public.tournaments
     SET bounty_pool_paid = round(COALESCE(bounty_pool_paid, 0) + v_head, 2)
   WHERE id = p_tournament_id;

  UPDATE public.tournament_players
     SET bounty_winnings = round(COALESCE(bounty_winnings, 0) + v_head, 2),
         current_bounty = 0,
         status = 'eliminated',
         position = 2,
         eliminated_at = clock_timestamp()
   WHERE id = v_second.id AND status = 'playing';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'fn_ca_bounty_only_pko_final_two: second place % was not live in %',
      v_second.user_id, p_tournament_id USING ERRCODE = '55000';
  END IF;

  -- THE RUNNER-UP LEAVES HIS CHAIR IN THE SAME TRANSACTION (2026-11-08).
  -- Recording him eliminated while his chair stays live is refused at commit
  -- by the deferred tournament_roster_update_cannot_orphan_live_seat
  -- (trg_assert_live_tournament_seat_has_roster: a live seat in a RUNNING
  -- event needs a registered or playing roster row), so the whole close rolled
  -- back with TOURNAMENT_SEAT_ROSTER_REQUIRED on every try (Midday Free Buy
  -- 36fc2465, velvet9, 11 tries in 66 s, 2026-11-08 20:48:14). The knockout
  -- door closes the busted chair in the same transaction as the roster write;
  -- this close is the second player's finish and does the same. The engine has
  -- parked every table untilResumed before asking, so no hand is in flight on
  -- this chair, and the terminal finish that follows records the chips still
  -- on it as nothing: a tournament stack is play money and credits no wallet.
  -- The engine holds no seat-exit authority here; this authority holds G and B
  -- exclusively (fn_ca_lock_settlement_lane_global above), which is exactly
  -- what every seat guard below accepts as terminal authority.
  -- @lifecycle-exclusive-lock: runner-up chair release under event settlement lane before terminal close
  PERFORM 1
    FROM public.table_seats s
    JOIN public.tables tb ON tb.id = s.table_id
   WHERE tb.tournament_id = p_tournament_id
     AND s.user_id = v_second.user_id AND s.left_at IS NULL
   ORDER BY s.id FOR UPDATE OF s;
  WITH released AS (
    UPDATE public.table_seats s
       SET left_at = clock_timestamp()
      FROM public.tables tb
     WHERE tb.id = s.table_id AND tb.tournament_id = p_tournament_id
       AND s.user_id = v_second.user_id AND s.left_at IS NULL
    RETURNING s.id, s.table_id
  ) SELECT COALESCE(array_agg(r.id ORDER BY r.id), ARRAY[]::uuid[]),
           COALESCE(array_agg(DISTINCT r.table_id), ARRAY[]::uuid[])
      INTO v_seat_ids, v_released_tables FROM released r;
  IF EXISTS (SELECT 1 FROM public.table_seats s
               JOIN public.tables tb ON tb.id = s.table_id
              WHERE tb.tournament_id = p_tournament_id
                AND s.user_id = v_second.user_id AND s.left_at IS NULL) THEN
    RAISE EXCEPTION 'fn_ca_bounty_only_pko_final_two: second place % still holds a live seat in %',
      v_second.user_id, p_tournament_id USING ERRCODE = '55000';
  END IF;
  UPDATE public.tables tb SET current_players = (
    SELECT count(*) FROM public.table_seats s WHERE s.table_id = tb.id AND s.left_at IS NULL)
   WHERE tb.id = ANY(v_released_tables);

  v_receipt := jsonb_build_object(
    'ok', true, 'tournament_id', p_tournament_id,
    'winner_user_id', v_first.user_id, 'runner_up_user_id', v_second.user_id,
    'winner_chips', v_first.chips, 'runner_up_chips', v_second.chips,
    'winner_head', v_first.head, 'runner_up_head', v_head,
    'obligation', v_settle,
    'runner_up_seats_vacated', to_jsonb(v_seat_ids));
  IF v_holder_id IS NOT NULL THEN
    v_receipt := v_receipt || jsonb_build_object(
      'relocated_provisional_place_2', v_holder_user,
      'relocated_to', v_free_place);
  END IF;
  INSERT INTO public.ca_bounty_only_final_two
    (tournament_id, winner_user_id, runner_up_user_id, winner_chips, runner_up_chips,
     winner_head, runner_up_head, receipt)
  VALUES (p_tournament_id, v_first.user_id, v_second.user_id, v_first.chips, v_second.chips,
          v_first.head, v_head, v_receipt);
  RETURN v_receipt;
END;
$function$;

ALTER FUNCTION public.fn_ca_bounty_only_pko_final_two(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_bounty_only_pko_final_two(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_bounty_only_pko_final_two(uuid) TO service_role;

-- @probe-for: public.fn_ca_bounty_only_pko_final_two
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_res := public.fn_ca_bounty_only_pko_final_two(NULL);
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'unexpected fn_ca_bounty_only_pko_final_two probe output: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 3. public.trg_capture_satellite_economics_on_start()
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_capture_satellite_economics_on_start()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_start boolean;
  v_is_satellite boolean;
  v_target public.tournaments%ROWTYPE;
  v_target_id uuid;
  v_seats integer;
  v_ticket numeric;
  v_required numeric;
  v_funded_at_close boolean;
  v_funded_pool numeric;
  v_source_hash text;
  v_target_hash text;
  v_existing public.tournament_satellite_economic_snapshots%ROWTYPE;
BEGIN
  v_is_start := CASE
    WHEN TG_OP='INSERT' THEN upper(COALESCE(NEW.status,'')) IN
      ('RUNNING','COMPLETING','COMPLETED')
    ELSE upper(COALESCE(NEW.status,'')) IN ('RUNNING','COMPLETING','COMPLETED')
      AND upper(COALESCE(OLD.status,'')) NOT IN ('RUNNING','COMPLETING','COMPLETED')
  END;
  IF NOT v_is_start THEN RETURN NEW; END IF;
  v_is_satellite := lower(COALESCE(NEW.variant,''))='satellite'
    OR upper(COALESCE(NEW.tournament_type,''))='SATELLITE'
    OR NEW.satellite_target_id IS NOT NULL
    OR NEW.satellite_target IS NOT NULL;
  IF NOT v_is_satellite THEN RETURN NEW; END IF;

  IF NEW.satellite_target_id IS NOT NULL AND NEW.satellite_target IS NOT NULL
     AND NEW.satellite_target_id <> NEW.satellite_target THEN
    RAISE EXCEPTION 'satellite has conflicting target columns' USING ERRCODE='check_violation';
  END IF;
  v_target_id:=COALESCE(NEW.satellite_target_id, NEW.satellite_target);
  IF NEW.satellite_target_id IS NULL AND v_target_id IS NOT NULL THEN
    NEW.satellite_target_id := v_target_id;
  END IF;
  v_seats:=GREATEST(COALESCE(NEW.satellite_seats,0),0);
  IF v_target_id=NEW.id THEN
    RAISE EXCEPTION 'a satellite cannot target itself' USING ERRCODE='check_violation';
  END IF;
  IF v_target_id IS NULL THEN
    IF v_seats>0 THEN
      RAISE EXCEPTION 'a satellite cannot guarantee seats without a target'
        USING ERRCODE='check_violation';
    END IF;
    v_ticket:=0;
    v_target_hash:=NULL;
  ELSE
    -- Deliberately no target row lock. Every BEFORE trigger in this source
    -- start statement sees the same command snapshot, including the guarantee
    -- overlay that priced/funded the seat. Avoiding a target lock also prevents
    -- a source->target lock inversion with finish's target->source order.
    SELECT * INTO v_target FROM public.tournaments WHERE id=v_target_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'satellite target is missing' USING ERRCODE='foreign_key_violation';
    END IF;
    v_ticket:=round(GREATEST(COALESCE(v_target.buy_in_amount,0),0)
                    +GREATEST(COALESCE(v_target.buy_in_fee,0),0),2);
    IF v_ticket<=0 THEN
      RAISE EXCEPTION 'satellite target ticket value must be positive'
        USING ERRCODE='check_violation';
    END IF;
    v_target_hash:=public.fn_managed_game_contract_hash(
      public.fn_managed_game_contract_document('tournament',to_jsonb(v_target)));
  END IF;
  v_required:=round(v_seats*v_ticket,2);
  v_funded_pool:=round(COALESCE(NEW.prize_pool,0),2);
  -- NO OVERLAY CHIPS BEFORE THE ENTRY PERIOD ENDS (20261114161610). A satellite
  -- with late registration, rebuys, re-entry or an add-on has its guaranteed
  -- seats funded at the close (fn_ca_fund_satellite_seats_at_close_locked), not
  -- here; this is the same predicate fn_ca_fund_overlay_on_lock defers on. Its
  -- start is not refused for a pool the close will top up, and its snapshot
  -- records no funded figure. A satellite whose entry closes at the start was
  -- funded by fn_ca_fund_overlay_on_lock earlier in this statement and is
  -- still refused if that left it short.
  v_funded_at_close := COALESCE(NEW.late_reg_levels, NEW.rebuy_levels, 0) > 0
     OR COALESCE(NEW.late_reg_mins, 0) > 0
     OR COALESCE(NEW.is_rebuy, false) OR COALESCE(NEW.is_reentry, false)
     OR COALESCE(NEW.add_on_available, false);
  IF v_funded_pool<v_required THEN
    IF NOT v_funded_at_close THEN
      RAISE EXCEPTION
        'satellite cannot start: funded pool % is below advertised seat promise %',
        v_funded_pool,v_required
        USING ERRCODE='check_violation';
    END IF;
    v_funded_pool:=NULL;
  END IF;
  v_source_hash:=public.fn_managed_game_contract_hash(
    public.fn_managed_game_contract_document('tournament',to_jsonb(NEW)));

  INSERT INTO public.tournament_satellite_economic_snapshots(
    tournament_id,target_tournament_id,configured_seats,ticket_value,
    promised_seat_value,funded_source_pool,source_contract_hash,
    target_contract_hash,source_started_at,capture_source)
  VALUES (
    NEW.id,v_target_id,v_seats,v_ticket,v_required,
    v_funded_pool,v_source_hash,v_target_hash,
    NEW.started_at,'start_trigger')
  ON CONFLICT (tournament_id) DO NOTHING;
  SELECT * INTO v_existing
    FROM public.tournament_satellite_economic_snapshots
   WHERE tournament_id=NEW.id;
  IF ROW(v_existing.target_tournament_id,v_existing.configured_seats,
         v_existing.ticket_value,v_existing.promised_seat_value,
         v_existing.source_contract_hash,v_existing.target_contract_hash)
     IS DISTINCT FROM
     ROW(v_target_id,v_seats,v_ticket,v_required,v_source_hash,v_target_hash) THEN
    RAISE EXCEPTION 'satellite start conflicts with its frozen economic promise'
      USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.trg_capture_satellite_economics_on_start() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.trg_capture_satellite_economics_on_start()
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. public.fn_ca_fund_satellite_seats_at_close_locked(uuid)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_fund_satellite_seats_at_close_locked(p_tournament_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  t public.tournaments%ROWTYPE;
  v_target uuid; v_seat numeric; v_pool numeric; v_short numeric;
  v_union uuid; v_bank numeric; v_fallback numeric; v_from text;
  k text;
BEGIN
  -- @lifecycle-exclusive-lock: the entry period closes here; the finalizer already holds this row FOR UPDATE
  SELECT * INTO t FROM public.tournaments WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND OR COALESCE(t.prize_pool_finalized, false) THEN RETURN 0; END IF;
  IF COALESCE(t.satellite_seats, 0) <= 0
     OR NOT (t.variant = 'satellite' OR upper(COALESCE(t.tournament_type, '')) = 'SATELLITE'
             OR t.satellite_target_id IS NOT NULL OR t.satellite_target IS NOT NULL) THEN
    RETURN 0;
  END IF;
  IF t.satellite_target_id IS NOT NULL AND t.satellite_target IS NOT NULL
     AND t.satellite_target_id <> t.satellite_target THEN
    RAISE EXCEPTION 'satellite % has conflicting target columns', p_tournament_id
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = t.club_id AND c.asset = 'diamonds') THEN
    RETURN 0;
  END IF;
  IF COALESCE(current_setting('ca.guarantee_entry_period_ended', true), '') IS DISTINCT FROM p_tournament_id::text THEN
    IF NOT public.fn_ca_guarantee_entry_period_ended(p_tournament_id) THEN
      RAISE EXCEPTION 'GUARANTEE_CHIPS_BEFORE_ENTRY_CLOSE: satellite % seats cannot be funded before its entry period ends',
        p_tournament_id USING ERRCODE = '55000';
    END IF;
  END IF;
  k := 'tourney:' || p_tournament_id::text || ':satellite_seat_overlay';
  IF EXISTS (SELECT 1 FROM public.chip_ledger WHERE idempotency_key = k) THEN RETURN 0; END IF;
  v_target := COALESCE(t.satellite_target_id, t.satellite_target);
  IF v_target IS NULL THEN RETURN 0; END IF;
  SELECT round((COALESCE(t2.buy_in_amount, 0) + COALESCE(t2.buy_in_fee, 0)) * t.satellite_seats, 2)
    INTO v_seat FROM public.tournaments t2 WHERE t2.id = v_target;
  v_pool := round(COALESCE(t.prize_pool, 0), 2);
  v_short := round(GREATEST(0, COALESCE(v_seat, 0) - v_pool), 2);
  IF v_short <= 0 THEN RETURN 0; END IF;

  -- The same banks, order and alerts as the start funding it replaces.
  v_union := CASE WHEN COALESCE(t.is_private, false) THEN NULL ELSE t.union_id END;
  IF v_union IS NOT NULL THEN
    SELECT chip_balance INTO v_bank FROM public.union_wallets WHERE union_id = v_union FOR NO KEY UPDATE;
    v_from := 'union_bank';
    IF COALESCE(v_bank, 0) < v_short THEN
      SELECT chip_treasury INTO v_fallback FROM public.clubs WHERE id = t.club_id FOR NO KEY UPDATE;
      IF COALESCE(v_fallback, 0) >= v_short THEN
        v_from := 'club_treasury';
        PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
        UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) - v_short, updated_at = now()
         WHERE id = t.club_id;
        PERFORM set_config('app.ledger_autoskip_clubs', '0', true);
        PERFORM public.fn_raise_server_financial_alert(
          'warning', 'fn_ca_fund_satellite_seats_at_close_locked',
          format('%s took its %s chip seat overlay from the club treasury: the union bank held only %s. The seats WERE funded. Refill the union bank.',
                 COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0)),
          jsonb_build_object('kind', 'overlay_funded_from_fallback', 'tournament_id', t.id,
            'shortfall', v_short, 'union_bank', COALESCE(v_bank, 0), 'club_treasury', COALESCE(v_fallback, 0)),
          t.id::text);
        v_union := NULL;
      ELSE
        -- Finalizing a short pool would lock it: no later refill could fund the
        -- seats and the settlement would refuse for ever. The close waits.
        RAISE EXCEPTION '% needs % chips to fund its guaranteed seats. The union bank holds % and the club treasury holds %',
          COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0), COALESCE(v_fallback, 0)
          USING ERRCODE = 'P0407';
      END IF;
    ELSE
      PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);
      UPDATE public.union_wallets SET chip_balance = chip_balance - v_short, updated_at = now()
       WHERE union_id = v_union;
      PERFORM set_config('app.ledger_autoskip_union_wallets', '0', true);
    END IF;
  ELSE
    SELECT chip_treasury INTO v_bank FROM public.clubs WHERE id = t.club_id FOR NO KEY UPDATE;
    v_from := 'club_treasury';
    IF COALESCE(v_bank, 0) < v_short THEN
      RAISE EXCEPTION '% needs % chips to fund its guaranteed seats and the club treasury holds %',
        COALESCE(t.name, t.id::text), v_short, COALESCE(v_bank, 0)
        USING ERRCODE = 'P0407';
    END IF;
    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) - v_short, updated_at = now()
     WHERE id = t.club_id;
    PERFORM set_config('app.ledger_autoskip_clubs', '0', true);
  END IF;

  -- The explicit leg; zz_ca_escrow_overlay_leg credits the event's escrow.
  INSERT INTO public.chip_ledger (
    performed_by, from_type, from_entity_id, to_type, to_entity_id,
    amount, category, club_id, tournament_id, idempotency_key, description)
  VALUES (
    COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
    v_from, COALESCE(v_union, t.club_id), 'prize_liability', t.id,
    v_short, 'overlay', t.club_id, t.id, k,
    format('Satellite Seat Guarantee Funded At Entry Close: %s (%s) was %s short of %s seats worth %s',
           COALESCE(t.name, 'tournament'), t.id::text, v_short, t.satellite_seats, v_seat));
  UPDATE public.tournaments SET prize_pool = round(COALESCE(prize_pool, 0) + v_short, 2)
   WHERE id = t.id;
  RETURN v_short;
END;
$function$;

ALTER FUNCTION public.fn_ca_fund_satellite_seats_at_close_locked(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_fund_satellite_seats_at_close_locked(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_fund_satellite_seats_at_close_locked
DO $probe$
DECLARE
  v_amt numeric;
BEGIN
  v_amt := public.fn_ca_fund_satellite_seats_at_close_locked(gen_random_uuid());
  IF v_amt IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'unexpected fn_ca_fund_satellite_seats_at_close_locked probe result: %', v_amt;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 5. public.fn_ca_satellite_target_accepts_new_feeder(uuid)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_satellite_target_accepts_new_feeder(p_target_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- A chip bounty, PKO or mystery-bounty MTT accepts a feeder (2026-10-16):
 -- its seat is booked exactly like a paid entry. Flags must be known; a
 -- Spin or a satellite is never a target.
 SELECT COALESCE((SELECT t.format_contract IN ('mtt-v1','mtt-v2')
   AND t.is_bounty IS NOT NULL AND t.is_pko IS NOT NULL AND t.is_mystery_bounty IS NOT NULL
   AND t.is_premium_spin IS FALSE
   AND lower(btrim(COALESCE(t.variant,''))) NOT IN ('satellite','spin')
   AND lower(btrim(COALESCE(t.tournament_type,''))) NOT IN ('satellite','spin')
   AND t.satellite_target_id IS NULL AND t.satellite_target IS NULL
   AND COALESCE(t.free_buy, false) IS FALSE
   AND round(GREATEST(COALESCE(t.buy_in_amount, 0), 0) + GREATEST(COALESCE(t.buy_in_fee, 0), 0), 2) > 0
   AND public.fn_poker_diamond_tournament(t.id) IS FALSE
   FROM public.tournaments t WHERE t.id=p_target_id),false);
$function$;

ALTER FUNCTION public.fn_ca_satellite_target_accepts_new_feeder(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_satellite_target_accepts_new_feeder(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. public.trg_lock_tournament_start_time_during_launch()
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_lock_tournament_start_time_during_launch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_target_id uuid;
  v_target_start timestamptz;
BEGIN
  IF NEW.start_time IS DISTINCT FROM OLD.start_time THEN
    IF EXISTS (
      SELECT 1
        FROM public.tournament_launch_receipts r
       WHERE r.tournament_id = OLD.id
         AND r.completed_at IS NULL
    ) THEN
      RAISE EXCEPTION
        'TOURNAMENT_LAUNCH_START_TIME_LOCKED: an incomplete launch receipt owns the advertised start'
        USING ERRCODE = '55000';
    END IF;

    IF upper(COALESCE(NEW.status, '')) IN ('ANNOUNCED', 'REGISTERING', 'SCHEDULED') THEN
      v_target_id := COALESCE(NEW.satellite_target_id, NEW.satellite_target);
      IF v_target_id IS NOT NULL THEN
        SELECT t.start_time INTO v_target_start
          FROM public.tournaments t
         WHERE t.id = v_target_id;
        IF NEW.start_time IS NULL OR NOT isfinite(NEW.start_time)
           OR v_target_start IS NULL OR NOT isfinite(v_target_start)
           OR NEW.start_time >= v_target_start THEN
          RAISE EXCEPTION 'SATELLITE_NEW_TARGET_SCHEDULE_UNAVAILABLE'
            USING ERRCODE = '22023';
        END IF;
      END IF;

      IF EXISTS (
        SELECT 1
          FROM public.tournaments s
         WHERE COALESCE(s.satellite_target_id, s.satellite_target) = NEW.id
           AND s.id <> NEW.id
           AND upper(COALESCE(s.status, '')) NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED')
           AND (NEW.start_time IS NULL OR NOT isfinite(NEW.start_time)
                OR (s.start_time IS NOT NULL AND NEW.start_time <= s.start_time))
      ) THEN
        RAISE EXCEPTION 'SATELLITE_LIVE_TARGET_SCHEDULE_CONFLICT'
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.trg_lock_tournament_start_time_during_launch() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.trg_lock_tournament_start_time_during_launch()
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 7. public.fn_tournament_management_readiness_for_row(jsonb)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_tournament_management_readiness_for_row(p_row jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- Owner November 7: net prize coverage excludes rake; satellite seat prices stay unchanged.
DECLARE
  v_id uuid := NULLIF(p_row ->> 'id', '')::uuid;
  v_club uuid := NULLIF(p_row ->> 'club_id', '')::uuid;
  v_row_union uuid := NULLIF(p_row ->> 'union_id', '')::uuid;
  v_union uuid;
  v_private boolean := COALESCE((p_row ->> 'is_private')::boolean, false);
  v_enforce boolean;
  v_floor numeric;
  v_bank numeric;
  v_bank_type text;
  v_exposure numeric;
  v_guaranteed numeric := COALESCE(NULLIF(p_row ->> 'guaranteed_prize', '')::numeric, 0);
  v_pool numeric := COALESCE(NULLIF(p_row ->> 'prize_pool', '')::numeric, 0);
  -- A BUY-IN GUARANTEE COUNTS THE WHOLE PLAYER PAYMENT (Dan, 2026-11-05):
  -- places + bounties + rake is what the field has credited toward the
  -- guarantee, so the overlay this event needs, and the exposure every
  -- other open event carries, is the guarantee less that credit. Never the
  -- guarantee less the place pool alone, which charged the bank the bounty
  -- pool and the rake twice over (1,304 against a true 660 on the 2.5K GTD
  -- 40 Chip Bounty Freezeout at 46 entries) and could refuse a start the
  -- bank covered. The same credit fn_ca_guarantee_funding reads from the
  -- ledger at close; here it is read from the row the guards are given.
  v_bounty numeric := COALESCE(NULLIF(p_row ->> 'bounty_pool', '')::numeric, 0);
  v_rake numeric := COALESCE(NULLIF(p_row ->> 'total_rake', '')::numeric, 0);
  v_credit numeric := v_pool + v_bounty;
  v_effective_guarantee numeric;
  v_seat_guarantee numeric := 0;
  v_required numeric;
  v_short numeric;
  v_portfolio_short numeric;
  v_locked boolean;
  v_complete boolean;
  v_status text := upper(COALESCE(p_row ->> 'status', ''));
  v_variant text := lower(COALESCE(p_row ->> 'variant', ''));
  v_tournament_type text := upper(COALESCE(p_row ->> 'tournament_type', ''));
  v_target_id_raw uuid := NULLIF(p_row ->> 'satellite_target_id', '')::uuid;
  v_target_legacy_raw uuid := NULLIF(p_row ->> 'satellite_target', '')::uuid;
  v_target_conflict boolean := v_target_id_raw IS NOT NULL
    AND v_target_legacy_raw IS NOT NULL
    AND v_target_id_raw IS DISTINCT FROM v_target_legacy_raw;
  v_target uuid := COALESCE(v_target_id_raw, v_target_legacy_raw);
  v_satellite_seats integer := COALESCE(
    NULLIF(p_row ->> 'satellite_seats', '')::integer,
    0
  );
  v_is_satellite boolean := v_variant = 'satellite'
    OR v_tournament_type = 'SATELLITE'
    OR v_target IS NOT NULL;
  v_target_found boolean := false;
  v_target_ticket numeric := 0;
  v_club_floor numeric := 0;
  v_satellite_complete boolean := true;
  v_blinds jsonb;
  v_payouts jsonb;
BEGIN
  IF v_id IS NULL OR v_club IS NULL THEN
    RETURN jsonb_build_object('state', 'missing', 'can_start', false);
  END IF;

  SELECT COALESCE(c.guarantee_enforcement_enabled, true),
         COALESCE(c.guarantee_treasury_floor, 0)
    INTO v_enforce, v_floor
    FROM public.clubs c
   WHERE c.id = v_club;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'missing', 'can_start', false);
  END IF;
  v_club_floor := COALESCE(v_floor, 0);

  v_union := CASE WHEN v_private THEN NULL ELSE v_row_union END;

  IF v_is_satellite AND v_target IS NOT NULL AND NOT v_target_conflict AND v_target <> v_id THEN
    SELECT round(
             GREATEST(COALESCE(t.buy_in_amount, 0), 0) + GREATEST(COALESCE(t.buy_in_fee, 0), 0),
             2
           )
      INTO v_target_ticket
      FROM public.tournaments t
     WHERE t.id = v_target;
    v_target_found := FOUND AND COALESCE(v_target_ticket, 0) > 0;
    IF v_target_found AND v_satellite_seats > 0 THEN
      v_seat_guarantee := round(v_target_ticket * v_satellite_seats, 2);
    END IF;
  END IF;

  v_effective_guarantee := greatest(v_guaranteed, v_seat_guarantee);

  IF v_union IS NOT NULL THEN
    v_bank_type := 'union';
    v_floor := 0;
    SELECT COALESCE(uw.chip_balance, 0)
      INTO v_bank
      FROM public.union_wallets uw
     WHERE uw.union_id = v_union;
    v_bank := COALESCE(v_bank, 0);

    SELECT COALESCE(sum(greatest(
             greatest(
               COALESCE(t.guaranteed_prize, 0) - (COALESCE(t.prize_pool, 0) + COALESCE(t.bounty_pool, 0) ),
               CASE
                 WHEN COALESCE(t.satellite_seats, 0) > 0
                      AND (
                        lower(COALESCE(t.variant, '')) = 'satellite'
                        OR upper(COALESCE(t.tournament_type, '')) = 'SATELLITE'
                        OR COALESCE(t.satellite_target_id, t.satellite_target) IS NOT NULL
                      )
                 THEN COALESCE(
                   (COALESCE(target.buy_in_amount, 0) + COALESCE(target.buy_in_fee, 0))
                   * t.satellite_seats,
                   0
                 ) - COALESCE(t.prize_pool, 0)
                 ELSE 0
               END
             ),
             0
           )), 0)
      INTO v_exposure
      FROM public.tournaments t
      LEFT JOIN public.tournaments target
        ON target.id = COALESCE(t.satellite_target_id, t.satellite_target)
     WHERE t.union_id = v_union
       AND NOT COALESCE(t.is_private, false)
       AND t.id <> v_id
       AND NOT COALESCE(t.prize_pool_finalized, false)
       AND upper(t.status::text) IN ('ANNOUNCED', 'REGISTERING', 'RUNNING');
  ELSE
    v_bank_type := 'club';
    SELECT COALESCE(c.chip_treasury, 0)
      INTO v_bank
      FROM public.clubs c
     WHERE c.id = v_club;
    v_bank := COALESCE(v_bank, 0);

    SELECT COALESCE(sum(greatest(
             greatest(
               COALESCE(t.guaranteed_prize, 0) - (COALESCE(t.prize_pool, 0) + COALESCE(t.bounty_pool, 0) ),
               CASE
                 WHEN COALESCE(t.satellite_seats, 0) > 0
                      AND (
                        lower(COALESCE(t.variant, '')) = 'satellite'
                        OR upper(COALESCE(t.tournament_type, '')) = 'SATELLITE'
                        OR COALESCE(t.satellite_target_id, t.satellite_target) IS NOT NULL
                      )
                 THEN COALESCE(
                   (COALESCE(target.buy_in_amount, 0) + COALESCE(target.buy_in_fee, 0))
                   * t.satellite_seats,
                   0
                 ) - COALESCE(t.prize_pool, 0)
                 ELSE 0
               END
             ),
             0
           )), 0)
      INTO v_exposure
      FROM public.tournaments t
      LEFT JOIN public.tournaments target
        ON target.id = COALESCE(t.satellite_target_id, t.satellite_target)
     WHERE t.club_id = v_club
       AND (COALESCE(t.is_private, false) OR t.union_id IS NULL)
       AND t.id <> v_id
       AND NOT COALESCE(t.prize_pool_finalized, false)
       AND upper(t.status::text) IN ('ANNOUNCED', 'REGISTERING', 'RUNNING');
  END IF;

  -- A GUARANTEED SEAT IS PAID FROM PLACES ONLY (2026-11-07). The buy-in
  -- guarantee is credited with the whole payment (places + bounties + rake);
  -- a satellite's seats are bought from the places alone, exactly as
  -- fn_ca_fund_overlay_on_lock funds them, so each is measured on its own.
  v_required := greatest(greatest(v_guaranteed - v_credit, v_seat_guarantee - v_pool), 0);
  -- AN EVENT IS REFUSED ONLY FOR ITS OWN UNCOVERED OVERLAY (2026-10-02).
  -- The bank's coverage of OTHER events' guarantees is not this event's
  -- promise: a Spin, a Sit & Go, a heads-up satellite or a freezeout with no
  -- guarantee needs no overlay and is never refused for the bank, and an
  -- event with a guarantee is refused only when the bank (above the club's
  -- floor) cannot pay its own overlay. The bank-wide position is still
  -- reported, as portfolio_short_by, for the owners' bank warnings.
  v_portfolio_short := greatest(
    COALESCE(v_floor, 0) + COALESCE(v_exposure, 0) + v_required - v_bank,
    0
  );
  v_short := CASE
    WHEN v_required > 0 THEN greatest(COALESCE(v_floor, 0) + v_required - v_bank, 0)
    ELSE 0
  END;
  -- Union seat-only guarantees fall back to the host club treasury when the
  -- union bank is short (fn_ca_fund_overlay_on_lock and
  -- fn_ca_fund_satellite_seats_at_close_locked).
  IF v_union IS NOT NULL AND v_short > 0 AND v_guaranteed <= 0 AND v_seat_guarantee > 0 THEN
    IF COALESCE((SELECT c.chip_treasury FROM public.clubs c WHERE c.id = v_club), 0)
         >= v_club_floor + v_required THEN
      v_short := 0;
    END IF;
  END IF;
  -- 2026-10-06 (20261007000010): A DIAMOND EVENT'S BANK IS ITS EARMARK. The
  -- Diamond Arena holds no chips; its guarantee is set aside on the house at
  -- creation under 'guarantee:<id>', so that earmark, and nothing else, is
  -- what covers this event's own overlay.
  IF v_row_union IS NULL AND EXISTS (SELECT 1 FROM public.clubs c
                                      WHERE c.id = v_club AND c.asset = 'diamonds'
                                        AND c.is_platform IS TRUE AND c.union_id IS NULL) THEN
    v_bank_type := 'diamond_house_earmark';
    -- A DIAMOND EVENT KEEPS ITS RECORDED PLACE-BASED GUARANTEE (20261007000010):
    -- its overlay is measured against the places, never the rake.
    v_required := greatest(v_effective_guarantee - v_pool, 0);
    v_bank := public.fn_ca_diamond_earmark_open('guarantee:' || v_id::text);
    v_floor := 0;
    v_exposure := 0;
    v_portfolio_short := greatest(v_required - v_bank, 0);
    v_short := CASE WHEN v_required > 0 THEN greatest(v_required - v_bank, 0) ELSE 0 END;
  END IF;
  v_locked := EXISTS (
    SELECT 1
      FROM public.tournament_players tp
     WHERE tp.tournament_id = v_id
  );

  v_blinds := CASE
    WHEN jsonb_typeof(p_row -> 'blind_structure') = 'array'
      THEN p_row -> 'blind_structure'
    ELSE public.fn_safe_jsonb_array(p_row ->> 'blind_structure')
  END;
  v_payouts := CASE
    WHEN jsonb_typeof(p_row -> 'payout_structure') = 'array'
      THEN p_row -> 'payout_structure'
    ELSE public.fn_safe_jsonb_array(p_row ->> 'payout_structure')
  END;

  v_complete := NULLIF(trim(COALESCE(p_row ->> 'name', '')), '') IS NOT NULL
    AND (
      NULLIF(p_row ->> 'start_time', '') IS NOT NULL
      OR v_tournament_type IN ('SNG', 'SPIN')
      OR v_variant IN ('sng', 'spin')
    )
    AND COALESCE(NULLIF(p_row ->> 'starting_chips', '')::numeric, 0) > 0
    AND ((p_row->>'format_contract' IS NOT DISTINCT FROM 'mtt-v2' AND p_row->>'max_players' IS NULL
          AND COALESCE(NULLIF(p_row->>'min_players','')::integer,0)>=3)
      OR COALESCE(NULLIF(p_row ->> 'max_players', '')::integer, 0) >= 2)
    AND COALESCE(NULLIF(p_row ->> 'buy_in_amount', '')::numeric, 0) >= 0
    AND jsonb_array_length(v_blinds) > 0
    AND (
      jsonb_array_length(v_payouts) > 0
      OR v_tournament_type = 'SPIN'
      OR v_variant = 'spin'
    )
    AND (
      NOT v_is_satellite
      OR (v_satellite_seats > 0 AND v_target IS NOT NULL AND v_target_found)
      -- DIAMOND PHASE 9: a Diamond satellite promises no seat. A seat count
      -- promised in advance is a guarantee; a Diamond guarantee is funded only
      -- from an authorised Diamond house budget, which is not built and whose
      -- size is the owner's, and the creation door refuses one by name. The
      -- satellite's own prize bank buys whole seats in its Diamond target at
      -- settlement, so its contract is complete with none promised. The test
      -- is fn_poker_diamond_tournament's, read from the row.
      OR (v_satellite_seats = 0 AND v_target IS NOT NULL AND v_target_found AND v_row_union IS NULL
          AND EXISTS (SELECT 1 FROM public.clubs c
                       WHERE c.id = v_club AND c.asset = 'diamonds'
                         AND c.is_platform IS TRUE AND c.union_id IS NULL)
          AND public.fn_poker_diamond_tournament(v_target))
    );
  v_satellite_complete := NOT v_is_satellite
    OR (v_satellite_seats > 0 AND v_target IS NOT NULL AND v_target_found)
    OR (v_satellite_seats = 0 AND v_target IS NOT NULL AND v_target_found AND v_row_union IS NULL
        AND EXISTS (SELECT 1 FROM public.clubs c
                     WHERE c.id = v_club AND c.asset = 'diamonds'
                       AND c.is_platform IS TRUE AND c.union_id IS NULL)
        AND public.fn_poker_diamond_tournament(v_target));

  RETURN jsonb_build_object(
    'state', CASE
      WHEN v_status IN ('COMPLETED', 'CANCELLED', 'CANCELED') THEN 'closed'
      WHEN NOT v_complete THEN 'incomplete'
      WHEN v_enforce AND v_short > 0 THEN 'funding_blocked'
      ELSE 'ready'
    END,
    'can_start', v_status NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED')
      AND v_complete
      AND (NOT v_enforce OR v_short = 0),
    'contract_locked', v_locked,
    'guarantee_enforced', v_enforce,
    'guaranteed_prize', v_guaranteed,
    'satellite_seat_guarantee', v_seat_guarantee,
    'effective_guarantee', v_effective_guarantee,
    'current_prize_pool', v_pool + v_bounty,
    'current_place_pool', v_pool,
    'current_bounty_pool', v_bounty,
    'guarantee_credit', v_credit,
    'overlay_required', v_required,
    'bank_type', v_bank_type,
    'bank_balance', v_bank,
    'bank_floor', COALESCE(v_floor, 0),
    'other_live_exposure', COALESCE(v_exposure, 0),
    'short_by', v_short,
    'portfolio_short_by', v_portfolio_short,
    'satellite_contract_complete', v_satellite_complete
  );
END;
$function$;

ALTER FUNCTION public.fn_tournament_management_readiness_for_row(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_tournament_management_readiness_for_row(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_tournament_management_readiness_for_row(jsonb) TO service_role;

-- @probe-for: public.fn_tournament_management_readiness_for_row
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_tournament_management_readiness_for_row('{}'::jsonb);
  IF v_res->>'state' IS DISTINCT FROM 'missing' THEN
    RAISE EXCEPTION 'unexpected readiness probe state: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 8. public.fn_guard_tournament_publish_readiness()
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_guard_tournament_publish_readiness()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_readiness jsonb := public.fn_tournament_management_readiness_for_row(to_jsonb(NEW));
BEGIN
  IF v_readiness ->> 'state' = 'funding_blocked' THEN
    RAISE EXCEPTION 'Tournament cannot be published because its guarantee is short by % chips',
      v_readiness ->> 'short_by' USING ERRCODE = '55000';
  END IF;
  IF COALESCE((v_readiness ->> 'satellite_contract_complete')::boolean, true) IS FALSE
     AND upper(COALESCE(NEW.status::text, '')) IN ('ANNOUNCED', 'REGISTERING', 'SCHEDULED') THEN
    RAISE EXCEPTION 'Tournament cannot be published because its satellite contract is incomplete'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.fn_guard_tournament_publish_readiness() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_guard_tournament_publish_readiness()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_guard_tournament_publish_readiness() TO service_role;

-- ---------------------------------------------------------------------------
-- 9. public.fn_overlay_at_risk(uuid)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_overlay_at_risk(p_union uuid DEFAULT NULL::uuid)
 RETURNS TABLE(tournament_id uuid, name text, club_id uuid, status text, start_time timestamp with time zone, buy_in numeric, guaranteed_prize numeric, entries_needed integer, current_players integer, shortfall integer, max_players integer, minutes_to_start numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH admission AS MATERIALIZED (SELECT public.fn_ca_read_mtt_admission_contract() AS abi)
  select t.id, t.name, t.club_id, t.status, t.start_time,
         t.buy_in_amount,
         GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) AS guaranteed_prize,
         coalesce(att.attendance_floor, ceil(GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) / nullif(t.buy_in_amount, 0))::int),
         coalesce(t.current_players, 0),
         greatest(
           least(
             coalesce(att.attendance_floor, ceil(GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) / nullif(t.buy_in_amount, 0))::int)
               - coalesce(t.current_players, 0),
             CASE WHEN a.abi='unlimited-mtt-v2' AND t.format_contract IN ('mtt-v1','mtt-v2') THEN NULL
               ELSE coalesce(t.max_players, 0) - coalesce(t.current_players, 0) END
           ), 0)::int,
         CASE WHEN a.abi='unlimited-mtt-v2' AND t.format_contract IN ('mtt-v1','mtt-v2') THEN NULL ELSE coalesce(t.max_players, 0) END,
         round(extract(epoch from (t.start_time - now())) / 60.0, 1)
  from tournaments t CROSS JOIN admission a
  CROSS JOIN LATERAL public.fn_tournament_entry_split(
    t.buy_in_amount, t.buy_in_fee, t.bounty_amount,
    COALESCE(t.is_bounty,false) OR COALESCE(t.is_pko,false)
      OR COALESCE(t.is_mystery_bounty,false)) funding
  LEFT JOIN LATERAL (
    SELECT round((GREATEST(COALESCE(t2.buy_in_amount, 0), 0) + GREATEST(COALESCE(t2.buy_in_fee, 0), 0)) * t.satellite_seats, 2) AS seat_promise
      FROM public.tournaments t2
     WHERE t2.id = COALESCE(t.satellite_target_id, t.satellite_target)
       AND COALESCE(t.satellite_seats, 0) > 0
       AND t.format_contract IN ('mtt-v1', 'mtt-v2')
       AND (lower(COALESCE(t.variant, '')) = 'satellite'
            OR upper(COALESCE(t.tournament_type, '')) = 'SATELLITE'
            OR t.satellite_target_id IS NOT NULL
            OR t.satellite_target IS NOT NULL)
  ) sat ON true
  LEFT JOIN smarter_private.nov3_tournament_attendance att ON att.tournament_id=t.id
    AND (t.start_time AT TIME ZONE 'America/Chicago')::date=DATE '2026-11-03'
  left join clubs c on c.id = t.club_id
  where (t.guaranteed_prize > 0 OR COALESCE(sat.seat_promise, 0) > 0 OR att.attendance_floor > 0)
    and t.buy_in_amount > 0
    and not coalesce(t.prize_pool_finalized, false)
    and upper(t.status) in ('SCHEDULED', 'REGISTERING', 'ANNOUNCED', 'RUNNING')
    and (upper(t.status) = 'RUNNING' or t.start_time > now() - interval '30 minutes')
    and t.start_time < now() + interval '3 hours'
    and (p_union is null or (not coalesce(t.is_private, false) and coalesce(t.union_id, c.union_id) = p_union) or c.id = p_union)
    and coalesce(att.attendance_floor, ceil(GREATEST(COALESCE(t.guaranteed_prize, 0), COALESCE(sat.seat_promise, 0)) / nullif(t.buy_in_amount, 0))::int) > coalesce(t.current_players, 0)
  order by t.start_time asc;
$function$;

ALTER FUNCTION public.fn_overlay_at_risk(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_overlay_at_risk(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_overlay_at_risk(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 10. public.fn_credit_maintenance_thaw_targets(timestamp with time zone,numeric)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_credit_maintenance_thaw_targets(p_freeze_started timestamp with time zone, p_target_seconds numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_budget CONSTANT interval := INTERVAL '4 seconds';
  c_steps CONSTANT text[] := ARRAY[
    'sit_out_at','hold_expires_at','addon_period_ends_at','reversible_until',
    'reveal_deadline_at','rebuy_prompt_until','bomb_pot_next_due_at',
    'cash_stay_last_tick_at','cash_rejoin_expires_at','level_started_at',
    'cluster_break_eligible_since','cluster_move_expires_at',
    'reconnect_presence','reconnect_snapshots','lightning_drain_deadline_at','promo_expires_at'
  ];
  v_started timestamptz := clock_timestamp();
  v_counts jsonb;
  v_step text;
  v_batch integer;
  v_moved integer;
  v_marked integer;
  v_done text[] := '{}';
  v_complete boolean;
BEGIN
  IF p_target_seconds IS NULL OR p_target_seconds <= 0 THEN
    RETURN jsonb_build_object(
      'ok', false, 'complete', false, 'reason', 'invalid_credit_target'
    );
  END IF;

  SELECT COALESCE(t.shifted, '{}'::jsonb) INTO v_counts
    FROM public.engine_maintenance_thaws t
   WHERE t.freeze_started_at = p_freeze_started
   FOR UPDATE;
  IF NOT FOUND OR COALESCE((v_counts->>'_targets_snapshotted')::boolean, false) = false THEN
    RETURN jsonb_build_object(
      'ok', false, 'complete', false, 'reason', 'thaw_targets_not_snapshotted'
    );
  END IF;

  PERFORM set_config('app.freeze_bypass', 'on', true);

  FOREACH v_step IN ARRAY c_steps LOOP
    EXIT WHEN clock_timestamp() - v_started > c_budget;
    v_batch := CASE v_step WHEN 'level_started_at' THEN 40 WHEN 'promo_expires_at' THEN 3000 ELSE 200 END;
    v_moved := 0;
    v_marked := 0;

    IF v_step = 'sit_out_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id, x.credited_seconds
          FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at = p_freeze_started AND x.step = v_step
           AND x.credited_seconds < p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.table_seats r
           SET sit_out_at = r.sit_out_at
             + make_interval(secs => p_target_seconds - d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id = r.table_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id = d.target_id AND r.sit_out_at IS NOT NULL
        RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x
           SET credited_seconds = p_target_seconds
          FROM due d
         WHERE x.freeze_started_at = p_freeze_started AND x.step = v_step
           AND x.target_id = d.target_id
        RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved), (SELECT count(*) FROM marked)
          INTO v_moved, v_marked;
    ELSIF v_step = 'hold_expires_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id, x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.table_waitlist r SET hold_expires_at=r.hold_expires_at
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id = r.table_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id AND r.hold_expires_at IS NOT NULL RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'addon_period_ends_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.tournaments r SET addon_period_ends_at=r.addon_period_ends_at
          + make_interval(secs=>p_target_seconds-d.credited_seconds),
          addon_period_started_at=CASE
            WHEN COALESCE(r.addon_from_start, false)
             AND r.addon_period_started_at IS NOT NULL
             AND r.addon_period_ends_at - r.addon_period_started_at <= interval '90 seconds'
            THEN r.addon_period_started_at + make_interval(secs=>p_target_seconds-d.credited_seconds)
            ELSE r.addon_period_started_at
          END
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = r.club_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id AND r.addon_period_ends_at IS NOT NULL RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'reversible_until' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.chip_transactions r SET reversible_until=r.reversible_until
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = r.club_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id AND r.reversible_until IS NOT NULL RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'reveal_deadline_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.tournament_bounty_awards r SET reveal_deadline_at=r.reveal_deadline_at
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.tournaments thaw_event JOIN public.clubs thaw_club ON thaw_club.id = thaw_event.club_id WHERE thaw_event.id = r.tournament_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id AND r.reveal_deadline_at IS NOT NULL RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'rebuy_prompt_until' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.tournament_players r SET rebuy_prompt_until=r.rebuy_prompt_until
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.tournaments thaw_event JOIN public.clubs thaw_club ON thaw_club.id = thaw_event.club_id WHERE thaw_event.id = r.tournament_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id AND r.rebuy_prompt_until IS NOT NULL RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'bomb_pot_next_due_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.tables r SET bomb_pot_next_due_at=r.bomb_pot_next_due_at
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = r.club_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id AND r.bomb_pot_next_due_at IS NOT NULL RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'cash_stay_last_tick_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.cash_player_session r SET stay_last_tick_at=r.stay_last_tick_at
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = r.club_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'cash_rejoin_expires_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.cash_rejoin_constraints r SET expires_at=r.expires_at
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = r.club_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'level_started_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.tournaments r SET level_started_at=r.level_started_at
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = r.club_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id AND r.level_started_at IS NOT NULL RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'cluster_break_eligible_since' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.tables r SET break_eligible_since=r.break_eligible_since
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = r.club_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id AND r.break_eligible_since IS NOT NULL RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'cluster_move_expires_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.cash_seat_moves r SET expires_at=r.expires_at
          + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.cash_games thaw_game JOIN public.clubs thaw_club ON thaw_club.id = thaw_game.club_id WHERE thaw_game.id = r.game_id AND thaw_club.lifecycle_status = 'retired') AND NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id IN (r.from_table_id, r.to_table_id) AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'promo_expires_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.ca_promo_play_through_grants r
           SET expires_at=CASE WHEN r.closed_at IS NULL THEN r.expires_at
             + make_interval(secs=>p_target_seconds-d.credited_seconds) ELSE r.expires_at END
          FROM due d WHERE r.id=d.target_id
           AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id=r.club_id AND c.lifecycle_status='retired')
        RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.credited_seconds<p_target_seconds
            AND x.target_id<=(SELECT d.target_id FROM due d ORDER BY d.target_id DESC LIMIT 1) RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'lightning_drain_deadline_at' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.lightning_cluster_drain r
           SET deadline_at=r.deadline_at
             + make_interval(secs=>p_target_seconds-d.credited_seconds)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.cash_games thaw_game JOIN public.clubs thaw_club ON thaw_club.id = thaw_game.club_id WHERE thaw_game.id = r.cluster_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id AND r.completed_at IS NULL
        RETURNING r.id,r.cluster_id,r.request_id,r.deadline_at
      ), emitted AS (
        INSERT INTO public.cash_cluster_events(game_id,kind,payload,request_id)
        SELECT cluster_id,'lightning_drain_deadline_thawed',
               jsonb_build_object('drain_id',id,'deadline_at',deadline_at,
                                  'freeze_started_at',p_freeze_started),request_id FROM moved
        RETURNING id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM emitted),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'reconnect_presence' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.engine_presence_parked r
           SET disconnect_states=public.fn_thaw_reconnect_states(
             r.disconnect_states, EXTRACT(EPOCH FROM p_freeze_started)*1000,
             EXTRACT(EPOCH FROM p_freeze_started+make_interval(secs=>p_target_seconds))*1000)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id = r.table_id AND thaw_club.lifecycle_status = 'retired')
       AND r.table_id=d.target_id RETURNING r.table_id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    ELSIF v_step = 'reconnect_snapshots' THEN
      WITH due AS MATERIALIZED (
        SELECT x.target_id,x.credited_seconds FROM public.engine_maintenance_thaw_targets x
         WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
           AND x.credited_seconds<p_target_seconds
         ORDER BY x.target_id LIMIT v_batch FOR UPDATE -- @lifecycle-exclusive-lock: maintenance thaw target batch lock
      ), moved AS (
        UPDATE public.hand_state_snapshots r
           SET disconnect_states=public.fn_thaw_reconnect_states(
             r.disconnect_states, EXTRACT(EPOCH FROM p_freeze_started)*1000,
             EXTRACT(EPOCH FROM p_freeze_started+make_interval(secs=>p_target_seconds))*1000)
          FROM due d WHERE NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id = r.table_id AND thaw_club.lifecycle_status = 'retired')
       AND r.id=d.target_id RETURNING r.id
      ), marked AS (
        UPDATE public.engine_maintenance_thaw_targets x SET credited_seconds=p_target_seconds
          FROM due d WHERE x.freeze_started_at=p_freeze_started AND x.step=v_step
            AND x.target_id=d.target_id RETURNING x.target_id
      ) SELECT (SELECT count(*) FROM moved),(SELECT count(*) FROM marked) INTO v_moved,v_marked;
    END IF;

    IF v_moved <> v_marked THEN
      RAISE EXCEPTION 'MAINTENANCE_THAW_TARGET_CHANGED: % moved %, receipted %',
        v_step, v_moved, v_marked
        USING ERRCODE = '55000';
    END IF;
    IF v_marked > 0 THEN
      v_done := array_append(v_done, v_step || ':' || v_marked::text);
    END IF;
  END LOOP;

  SELECT NOT EXISTS (
    SELECT 1 FROM public.engine_maintenance_thaw_targets x
     WHERE x.freeze_started_at=p_freeze_started
       AND x.credited_seconds<p_target_seconds
  ) INTO v_complete;
  IF v_complete THEN
    v_counts := (v_counts - 'level_started_at_cursor' - 'level_started_at_so_far')
      || COALESCE(v_counts->'_target_counts', '{}'::jsonb)
      || jsonb_build_object('complete', true);
  ELSE
    v_counts := v_counts - 'complete';
  END IF;
  UPDATE public.engine_maintenance_thaws t
     SET shifted=v_counts, thawed_at=clock_timestamp()
   WHERE t.freeze_started_at=p_freeze_started;
  RETURN jsonb_build_object(
    'ok', true, 'complete', v_complete, 'steps_this_call', to_jsonb(v_done),
    'elapsed_ms', round(EXTRACT(EPOCH FROM clock_timestamp()-v_started)*1000),
    'shifted', v_counts
  );
END;
$function$;

ALTER FUNCTION public.fn_credit_maintenance_thaw_targets(timestamp with time zone,numeric) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_credit_maintenance_thaw_targets(timestamp with time zone,numeric)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_credit_maintenance_thaw_targets
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_credit_maintenance_thaw_targets(clock_timestamp(), 0);
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'unexpected fn_credit_maintenance_thaw_targets probe output: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 11. public.fn_thaw_platform_checkpointed(timestamp with time zone,numeric,text)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_thaw_platform_checkpointed(p_freeze_started timestamp with time zone, p_frozen_seconds numeric, p_thawed_by text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- Stop starting new steps once this much of our own wall clock is spent.
  -- PostgREST's service_role statement_timeout is 8s; the remainder is head
  -- room for the step in flight and for the FOR UPDATE wait.
  c_budget      CONSTANT INTERVAL := interval '4 seconds';
  -- tournaments.level_started_at rows per call (~20ms each through triggers).
  c_level_batch CONSTANT INTEGER  := 40;

  v_started  TIMESTAMPTZ := clock_timestamp();
  v_row      public.engine_maintenance_thaws%ROWTYPE;
  v_shift    INTERVAL;
  v_counts   JSONB;
  v_n        INTEGER;
  v_done     TEXT[] := '{}';
  v_cursor   UUID;
  v_last     UUID;
  v_batch_n  INTEGER;
  v_total    INTEGER;
BEGIN
  -- Sanity: a thaw claiming more than fifteen frozen minutes is a bug or a
  -- clock skew, and shifting every deadline on the platform by a wrong number
  -- is strictly worse than shifting by nothing.
  IF p_frozen_seconds IS NULL OR p_frozen_seconds <= 0 OR p_frozen_seconds > 900 THEN
    RETURN jsonb_build_object('ok', false, 'complete', false, 'reason', 'implausible_frozen_seconds');
  END IF;

  -- Claim this freeze (or find it already claimed). The ledger row is the
  -- checkpoint file for every call that follows.
  INSERT INTO public.engine_maintenance_thaws (freeze_started_at, frozen_seconds, shifted, thawed_by)
  VALUES (p_freeze_started, p_frozen_seconds, '{}'::jsonb, p_thawed_by)
  ON CONFLICT (freeze_started_at) DO NOTHING;

  SELECT * INTO v_row
    FROM public.engine_maintenance_thaws
   WHERE freeze_started_at = p_freeze_started
     FOR UPDATE;

  v_counts := COALESCE(v_row.shifted, '{}'::jsonb);
  IF COALESCE((v_counts->>'complete')::boolean, false) THEN
    RETURN jsonb_build_object('ok', true, 'complete', true, 'reason', 'already_thawed', 'shifted', v_counts);
  END IF;

  -- One shift for the whole platform: the number the claim recorded.
  v_shift := make_interval(secs => v_row.frozen_seconds);

  -- The thaw's own writes must pass the freeze guard even if it is called a
  -- moment before break_ends_at, and trg_stamp_sit_out_at lets the sit-out
  -- shift through only under this GUC. LOCAL: dies with this transaction.
  PERFORM set_config('app.freeze_bypass', 'on', TRUE);

  -- ── Step: sit-out clocks on live seats ─────────────────────────────────
  -- The whole reason a player can sit out at :53 and still own their seat
  -- at :00. Cheap (index on status; a handful of rows).
  IF NOT (v_counts ? 'sit_out_at') THEN
    UPDATE public.table_seats
       SET sit_out_at = sit_out_at + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id = table_seats.table_id AND thaw_club.lifecycle_status = 'retired')
       AND left_at IS NULL AND sit_out_at IS NOT NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('sit_out_at', v_n);
    v_done := array_append(v_done, 'sit_out_at');
  END IF;

  -- ── Step: waitlist seat holds ──────────────────────────────────────────
  -- Holds alive when the freeze began (including any that "expired" during
  -- it - the shift resurrects exactly the time they were owed and no more).
  IF NOT (v_counts ? 'hold_expires_at') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.table_waitlist
       SET hold_expires_at = hold_expires_at + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id = table_waitlist.table_id AND thaw_club.lifecycle_status = 'retired')
       AND hold_expires_at > p_freeze_started;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('hold_expires_at', v_n);
    v_done := array_append(v_done, 'hold_expires_at');
  END IF;

  -- ── Step: tournament add-on windows ────────────────────────────────────
  IF NOT (v_counts ? 'addon_period_ends_at') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.tournaments
       SET addon_period_ends_at = addon_period_ends_at + v_shift,
           addon_period_started_at = CASE
             WHEN COALESCE(addon_from_start, false)
              AND addon_period_started_at IS NOT NULL
              AND addon_period_ends_at - addon_period_started_at <= interval '90 seconds'
             THEN addon_period_started_at + v_shift
             ELSE addon_period_started_at
           END
     WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = tournaments.club_id AND thaw_club.lifecycle_status = 'retired')
       AND addon_period_ends_at > p_freeze_started;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('addon_period_ends_at', v_n);
    v_done := array_append(v_done, 'addon_period_ends_at');
  END IF;

  -- ── Step: the cashier claim-back window (10 minutes; a freeze would eat half)
  IF NOT (v_counts ? 'reversible_until') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.chip_transactions
       SET reversible_until = reversible_until + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = chip_transactions.club_id AND thaw_club.lifecycle_status = 'retired')
       AND reversible_until > p_freeze_started;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('reversible_until', v_n);
    v_done := array_append(v_done, 'reversible_until');
  END IF;

  -- ── Step: mystery bounty reveal windows ────────────────────────────────
  IF NOT (v_counts ? 'reveal_deadline_at') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.tournament_bounty_awards
       SET reveal_deadline_at = reveal_deadline_at + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.tournaments thaw_event JOIN public.clubs thaw_club ON thaw_club.id = thaw_event.club_id WHERE thaw_event.id = tournament_bounty_awards.tournament_id AND thaw_club.lifecycle_status = 'retired')
       AND reveal_deadline_at > p_freeze_started;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('reveal_deadline_at', v_n);
    v_done := array_append(v_done, 'reveal_deadline_at');
  END IF;

  -- ── Step: bust-rebuy prompts ───────────────────────────────────────────
  IF NOT (v_counts ? 'rebuy_prompt_until') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.tournament_players
       SET rebuy_prompt_until = rebuy_prompt_until + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.tournaments thaw_event JOIN public.clubs thaw_club ON thaw_club.id = thaw_event.club_id WHERE thaw_event.id = tournament_players.tournament_id AND thaw_club.lifecycle_status = 'retired')
       AND rebuy_prompt_until > p_freeze_started;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('rebuy_prompt_until', v_n);
    v_done := array_append(v_done, 'rebuy_prompt_until');
  END IF;

  -- ── Step: timed bomb pots ──────────────────────────────────────────────
  -- Due exactly as far after the thaw as they were before the freeze.
  IF NOT (v_counts ? 'bomb_pot_next_due_at') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.tables
       SET bomb_pot_next_due_at = bomb_pot_next_due_at + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = tables.club_id AND thaw_club.lifecycle_status = 'retired')
       AND bomb_pot_next_due_at IS NOT NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('bomb_pot_next_due_at', v_n);
    v_done := array_append(v_done, 'bomb_pot_next_due_at');
  END IF;

  -- ── Step: CHIP CONTINUITY stay clocks (2026-09-04) ─────────────────────
  -- A running stay clock is `remaining as of last_tick`; shifting last_tick
  -- forward by the frozen minutes is exactly "the freeze did not count".
  -- Only ticks stamped before the thaw: a row the engine has already
  -- re-settled after the break carries no frozen time to give back.
  IF NOT (v_counts ? 'cash_stay_last_tick_at') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.cash_player_session
       SET stay_last_tick_at = stay_last_tick_at + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = cash_player_session.club_id AND thaw_club.lifecycle_status = 'retired')
       AND closed_at IS NULL AND stay_running AND stay_last_tick_at <= p_freeze_started + v_shift;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('cash_stay_last_tick_at', v_n);
    v_done := array_append(v_done, 'cash_stay_last_tick_at');
  END IF;

  -- ── Step: CHIP CONTINUITY rejoin floors (2026-09-04) ───────────────────
  IF NOT (v_counts ? 'cash_rejoin_expires_at') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.cash_rejoin_constraints
       SET expires_at = expires_at + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = cash_rejoin_constraints.club_id AND thaw_club.lifecycle_status = 'retired')
       AND expires_at > p_freeze_started;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('cash_rejoin_expires_at', v_n);
    v_done := array_append(v_done, 'cash_rejoin_expires_at');
  END IF;

  -- ── Step: CLUSTER CONTROLLER deadlines (Slice 2, 2026-09-05) ────────────
  -- break_eligible_since is the break hysteresis clock: five frozen minutes
  -- must not count as five quiet minutes. A pending seat move expires 60 s
  -- after it was planned; a frozen engine could not execute it in time.
  IF NOT (v_counts ? 'cluster_break_eligible_since') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.tables
       SET break_eligible_since = break_eligible_since + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = tables.club_id AND thaw_club.lifecycle_status = 'retired')
       AND break_eligible_since IS NOT NULL AND break_eligible_since <= p_freeze_started + v_shift
       AND cluster_id IS NOT NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('cluster_break_eligible_since', v_n);
    v_done := array_append(v_done, 'cluster_break_eligible_since');
  END IF;
  IF NOT (v_counts ? 'cluster_move_expires_at') AND clock_timestamp() - v_started <= c_budget THEN
    UPDATE public.cash_seat_moves
       SET expires_at = expires_at + v_shift
     WHERE NOT EXISTS (SELECT 1 FROM public.cash_games thaw_game JOIN public.clubs thaw_club ON thaw_club.id = thaw_game.club_id WHERE thaw_game.id = cash_seat_moves.game_id AND thaw_club.lifecycle_status = 'retired') AND NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id IN (cash_seat_moves.from_table_id, cash_seat_moves.to_table_id) AND thaw_club.lifecycle_status = 'retired')
       AND state = 'pending' AND expires_at > p_freeze_started;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('cluster_move_expires_at', v_n);
    v_done := array_append(v_done, 'cluster_move_expires_at');
  END IF;

  -- ── Step (chunked): blind level clocks ─────────────────────────────────
  -- ONLY for running events NOT on the synchronized break. An MTT on the :55
  -- break has its level clock suspended by pauseForBreak and restored by
  -- resumeFromBreak; shifting it here would give that event the five minutes
  -- twice. Short formats (Spins, Heads-Up) never take the synchronized break,
  -- so their wall-time level clock ran straight through the park - this is
  -- what gives it back (the 2026-08-27 incident class where Spins lost whole
  -- levels to a stop they never asked for).
  --
  -- This is the expensive one (~20ms/row through the table's UPDATE
  -- triggers), so it walks the primary key c_level_batch rows at a time and
  -- checkpoints the cursor after every batch. The shift is additive, so the
  -- cursor is what makes re-entry safe: a row below the cursor is done.
  -- The batch ordering by id is stable because no row's id changes and the
  -- set of RUNNING events cannot grow while the engine is parked.
  WHILE NOT (v_counts ? 'level_started_at') AND clock_timestamp() - v_started <= c_budget LOOP
    v_cursor := NULLIF(v_counts->>'level_started_at_cursor', '')::uuid;
    v_total  := COALESCE((v_counts->>'level_started_at_so_far')::integer, 0);

    WITH batch AS (
      SELECT id
        FROM public.tournaments
       WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = tournaments.club_id AND thaw_club.lifecycle_status = 'retired')
         AND status = 'RUNNING'
         AND COALESCE(on_break, FALSE) = FALSE
         AND level_started_at IS NOT NULL
         AND (v_cursor IS NULL OR id > v_cursor)
       ORDER BY id
       LIMIT c_level_batch
    ),
    shifted AS (
      UPDATE public.tournaments t
         SET level_started_at = t.level_started_at + v_shift
        FROM batch b
       WHERE NOT EXISTS (SELECT 1 FROM public.clubs thaw_club WHERE thaw_club.id = t.club_id AND thaw_club.lifecycle_status = 'retired')
       AND t.id = b.id
      RETURNING t.id
    )
    -- (no max(uuid) in Postgres; uuid order is bytewise, identical to its hex text order)
    SELECT count(*), max(id::text)::uuid INTO v_batch_n, v_last FROM shifted;

    v_total := v_total + COALESCE(v_batch_n, 0);

    IF COALESCE(v_batch_n, 0) < c_level_batch THEN
      -- The last batch. Record the final count and drop the cursor keys.
      v_counts := (v_counts - 'level_started_at_cursor' - 'level_started_at_so_far')
                  || jsonb_build_object('level_started_at', v_total);
      v_done := array_append(v_done, 'level_started_at');
    ELSE
      v_counts := v_counts || jsonb_build_object(
        'level_started_at_cursor', v_last::text,
        'level_started_at_so_far', v_total
      );
    END IF;
  END LOOP;


  -- A reconnect allowance must survive both a normal parked restart and a
  -- crash snapshot restored on the other side of the thaw. The per-entry
  -- marker also prevents double credit when memory already shifted it.
  IF NOT (v_counts ? 'reconnect_presence') AND clock_timestamp() - v_started < c_budget THEN
    UPDATE public.engine_presence_parked
       SET disconnect_states = public.fn_thaw_reconnect_states(disconnect_states,
         extract(epoch FROM p_freeze_started) * 1000,
         extract(epoch FROM p_freeze_started + v_shift) * 1000)
     WHERE NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id = engine_presence_parked.table_id AND thaw_club.lifecycle_status = 'retired')
       AND parked_at >= p_freeze_started - interval '20 minutes'
       AND parked_at <= p_freeze_started + v_shift;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('reconnect_presence', v_n);
    v_done := array_append(v_done, 'reconnect_presence');
  END IF;
  IF NOT (v_counts ? 'reconnect_snapshots') AND clock_timestamp() - v_started < c_budget THEN
    UPDATE public.hand_state_snapshots
       SET disconnect_states = public.fn_thaw_reconnect_states(disconnect_states,
         extract(epoch FROM p_freeze_started) * 1000,
         extract(epoch FROM p_freeze_started + v_shift) * 1000)
     WHERE NOT EXISTS (SELECT 1 FROM public.tables thaw_table JOIN public.clubs thaw_club ON thaw_club.id = thaw_table.club_id WHERE thaw_table.id = hand_state_snapshots.table_id AND thaw_club.lifecycle_status = 'retired')
       AND is_complete = false
       AND updated_at >= p_freeze_started - interval '20 minutes'
       AND updated_at <= p_freeze_started + v_shift;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_counts := v_counts || jsonb_build_object('reconnect_snapshots', v_n);
    v_done := array_append(v_done, 'reconnect_snapshots');
  END IF;

  -- Lightning drains retain the time their undealt reservations were owed.
  -- Use the same ledger lock/checkpoint as every existing thaw step.
  IF NOT (v_counts ? 'lightning_drain_deadline_at') AND clock_timestamp() - v_started <= c_budget THEN
    WITH shifted AS (
      UPDATE public.lightning_cluster_drain d
         SET deadline_at = d.deadline_at + v_shift
       WHERE NOT EXISTS (SELECT 1 FROM public.cash_games thaw_game JOIN public.clubs thaw_club ON thaw_club.id = thaw_game.club_id WHERE thaw_game.id = d.cluster_id AND thaw_club.lifecycle_status = 'retired')
       AND d.completed_at IS NULL AND d.deadline_at > p_freeze_started
      RETURNING d.cluster_id, d.id, d.request_id, d.deadline_at
    ), emitted AS (
      INSERT INTO public.cash_cluster_events (game_id, kind, payload, request_id)
      SELECT cluster_id, 'lightning_drain_deadline_thawed',
             jsonb_build_object('drain_id', id, 'deadline_at', deadline_at,
                               'freeze_started_at', p_freeze_started), request_id
        FROM shifted
      RETURNING id
    ) SELECT count(*)::integer INTO v_n FROM emitted;
    v_counts := v_counts || jsonb_build_object('lightning_drain_deadline_at', v_n);
    v_done := array_append(v_done, 'lightning_drain_deadline_at');
  END IF;

  -- NOT shifted, deliberately:
  --   * tournaments.break_ends_at - the synchronized break owns it and the
  --     engine's resumeFromBreak restores it;
  --   * late_reg (started_at + late_reg_mins) - registration is frozen during
  --     the break, and the hourly tournament break has consumed those same
  --     five minutes of late-reg wall time since it was built. Shifting
  --     started_at would falsify history; parity with the existing break is
  --     the honest behaviour;
  --   * ban/mute/promotion expiries - a punishment or a promotion elapsing
  --     during a break is time genuinely passing, not play being taken away.

  -- Complete when every step has its key.
  IF v_counts ?& ARRAY['sit_out_at','hold_expires_at','addon_period_ends_at','reversible_until',
                       'reveal_deadline_at','rebuy_prompt_until','bomb_pot_next_due_at',
                       'cash_stay_last_tick_at','cash_rejoin_expires_at','level_started_at',
                       'cluster_break_eligible_since','cluster_move_expires_at',
                       'reconnect_presence','reconnect_snapshots','lightning_drain_deadline_at'] THEN
    v_counts := v_counts || jsonb_build_object('complete', true);
  END IF;

  -- Checkpoint. This commit is what a later call resumes from.
  UPDATE public.engine_maintenance_thaws
     SET shifted   = v_counts,
         thawed_at = now()
   WHERE freeze_started_at = p_freeze_started;

  RETURN jsonb_build_object(
    'ok', true,
    'complete', COALESCE((v_counts->>'complete')::boolean, false),
    'steps_this_call', to_jsonb(v_done),
    'elapsed_ms', round(extract(epoch from clock_timestamp() - v_started) * 1000),
    'shifted', v_counts
  );
END;
$function$;

ALTER FUNCTION public.fn_thaw_platform_checkpointed(timestamp with time zone,numeric,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_thaw_platform_checkpointed(timestamp with time zone,numeric,text)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_thaw_platform_checkpointed
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_thaw_platform_checkpointed(clock_timestamp(), 0, 'probe');
  IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'unexpected fn_thaw_platform_checkpointed probe output: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.fn_settle_satellite_tournament_pre_money_path_gate(uuid,uuid)', 'ae149848cf8e6d15fe9ff6c49969cf54', '{postgres=X/postgres,service_role=X/postgres}'),
      ('public.fn_ca_bounty_only_pko_final_two(uuid)', '36c61c9679924da0d23d21d2926d5c9d', '{postgres=X/postgres,service_role=X/postgres}'),
      ('public.trg_capture_satellite_economics_on_start()', '6a3eb5e26884f69407788b6dce5ac1a7', '{postgres=X/postgres}'),
      ('public.fn_ca_fund_satellite_seats_at_close_locked(uuid)', '48623ce7341df5141744fb7cc5f04c55', '{postgres=X/postgres}'),
      ('public.fn_ca_satellite_target_accepts_new_feeder(uuid)', '4fe624c8fd0f25e2c75a93c1d31e550e', '{postgres=X/postgres}'),
      ('public.trg_lock_tournament_start_time_during_launch()', 'f70cee1070c7d6cf739c1546dc8ed43b', '{postgres=X/postgres}'),
      ('public.fn_tournament_management_readiness_for_row(jsonb)', '4cf2214bf24d89453d9b798e7defaced', '{postgres=X/postgres,service_role=X/postgres}'),
      ('public.fn_guard_tournament_publish_readiness()', '1c4fef54e15c1920946e1a8181f34519', '{postgres=X/postgres,service_role=X/postgres}'),
      ('public.fn_overlay_at_risk(uuid)', '8b99a86010de7dd7123dee65c9716603', '{postgres=X/postgres,service_role=X/postgres}'),
      ('public.fn_credit_maintenance_thaw_targets(timestamp with time zone,numeric)', 'bda76075a65d857a0f5bea253dfd9ec8', '{postgres=X/postgres}'),
      ('public.fn_thaw_platform_checkpointed(timestamp with time zone,numeric,text)', '7778f1ca0391010bf2e0c1f201660826', '{postgres=X/postgres}')
    ) AS t(sig, expected_md5, expected_acl)
  LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected_md5 THEN
      RAISE EXCEPTION 'SATELLITE_PROMO_LIFECYCLE_HARDENING_POSTIMAGE_DRIFT: % is % (expected %)',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.expected_md5
        USING ERRCODE = '55000';
    END IF;
    IF NOT EXISTS (
      SELECT 1
        FROM pg_proc p
       WHERE p.oid = r.sig::regprocedure
         AND p.prosecdef
         AND p.proowner = 'postgres'::regrole
         AND COALESCE(p.proacl::text, '') = r.expected_acl
    ) THEN
      RAISE EXCEPTION 'SATELLITE_PROMO_LIFECYCLE_HARDENING_ACL_OR_SECDEF_DRIFT: %', r.sig
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
