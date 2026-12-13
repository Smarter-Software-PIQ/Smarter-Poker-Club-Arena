-- Wave 2 Lightning Audit PG 17 behavioral & planner qualification proof
-- (migrations 20261213111138 and 20261213111353).
-- Run twice by scripts/qualify-lightning-blind-off.mjs:
--   -v mode=before : proves every audit defect reproduces on the live pre-images
--   -v mode=after  : proves every fix completes + partial index scans work
--
-- Note: sim.wave2_reset() MUST run at top-level (autocommit) before each DO
-- block so DEFERRABLE INITIALLY DEFERRED trg_table_seats_lightning_pool_on_insert
-- commits and opens all 6 lightning_pool_session + lightning_pool_slot rows.

SELECT set_config('test.mode', :'mode', false);

-- =============================================================================
-- A1 (F2): fn_lightning_owed_leave_returns_to_pool
-- =============================================================================
SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_seat record;
  v_res  jsonb;
  v_tick timestamptz;
  v_pend integer;
  v_stop timestamptz;
BEGIN
  -- A1a: normal owed player with stale stay_last_tick_at, pending top-up intent,
  -- and stop_requested_at.
  SELECT id, seat_number, occupancy_id INTO v_seat
    FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  UPDATE public.table_seats SET leave_pending = true WHERE id = v_seat.id;
  INSERT INTO public.seat_departure_requests(occupancy_id, user_id, table_id, seat_number, leave_mode, created_at)
  VALUES (v_seat.occupancy_id, sim.h(), sim.t(), v_seat.seat_number, 'voluntary', now());
  UPDATE public.cash_player_session
     SET hr_started_at = now() - interval '30 minutes',
         stay_last_tick_at = now() - interval '2 hours'
   WHERE player_id = sim.h() AND closed_at IS NULL;
  UPDATE public.lightning_pool_session
     SET stop_requested_at = now() - interval '1 minute'
   WHERE player_id = sim.h() AND exited_at IS NULL;
  INSERT INTO smarter_private.lightning_top_up_intents(table_id, user_id, anchor_seat_id, pool_session_id, cluster_id, status)
  SELECT sim.t(), sim.h(), v_seat.id, ps.id, sim.c(), 'pending'
    FROM public.lightning_pool_session ps WHERE ps.player_id = sim.h() AND ps.exited_at IS NULL;

  v_res := public.fn_lightning_owed_leave_returns_to_pool(sim.h(), sim.t(), v_seat.seat_number, v_seat.occupancy_id);
  SELECT stay_last_tick_at INTO v_tick FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL;
  SELECT count(*) INTO v_pend FROM smarter_private.lightning_top_up_intents WHERE table_id = sim.t() AND user_id = sim.h() AND status = 'pending';
  SELECT stop_requested_at INTO v_stop FROM public.lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL;

  IF v_mode = 'before' THEN
    IF v_tick >= now() - interval '1 hour' OR v_pend = 0 OR v_stop IS NULL THEN
      RAISE EXCEPTION 'A1a pre-fix defect did not reproduce: tick=% pend=% stop=%', v_tick, v_pend, v_stop;
    END IF;
  ELSE
    IF coalesce((v_res ->> 'returned')::boolean, false) IS NOT TRUE
       OR coalesce((v_res ->> 'hands_remaining')::integer, 0) <> 7
       OR v_tick < now() - interval '1 minute'
       OR v_pend <> 0
       OR v_stop IS NOT NULL THEN
      RAISE EXCEPTION 'A1a post-fix failed: res=% tick=% pend=% stop=%', v_res, v_tick, v_pend, v_stop;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_seat record;
  v_res  jsonb;
  v_lp   boolean;
  v_req  integer;
  v_left integer;
BEGIN
  -- A1b: RG-excluded owed player with leave_pending=true.
  INSERT INTO public.responsible_gaming_limits(user_id) VALUES (sim.h());
  SELECT id, seat_number, occupancy_id INTO v_seat
    FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  UPDATE public.table_seats SET leave_pending = true WHERE id = v_seat.id;
  INSERT INTO public.seat_departure_requests(occupancy_id, user_id, table_id, seat_number, leave_mode, created_at)
  VALUES (v_seat.occupancy_id, sim.h(), sim.t(), v_seat.seat_number, 'voluntary', now());
  UPDATE public.cash_player_session SET hr_started_at = now() - interval '30 minutes'
   WHERE player_id = sim.h() AND closed_at IS NULL;

  v_res := public.fn_lightning_owed_leave_returns_to_pool(sim.h(), sim.t(), v_seat.seat_number, v_seat.occupancy_id);
  SELECT leave_pending INTO v_lp FROM public.table_seats WHERE id = v_seat.id;
  SELECT count(*) INTO v_req FROM public.seat_departure_requests WHERE occupancy_id = v_seat.occupancy_id;
  v_left := (public.fn_cash_leave_check(sim.h(), sim.t()) ->> 'hands_remaining')::integer;

  IF v_mode = 'before' THEN
    IF coalesce((v_res ->> 'returned')::boolean, false) IS NOT TRUE OR v_left <> 7 OR v_lp THEN
      RAISE EXCEPTION 'A1b RG pre-fix strand did not reproduce: res=% lp=% left=%', v_res, v_lp, v_left;
    END IF;
  ELSE
    IF coalesce((v_res ->> 'returned')::boolean, true) IS NOT FALSE
       OR coalesce((v_res ->> 'waived')::boolean, false) IS NOT TRUE
       OR coalesce((v_res ->> 'hands_remaining')::integer, -1) <> 0
       OR v_res ->> 'reason' IS DISTINCT FROM 'rg_limit'
       OR NOT v_lp OR v_req <> 1 OR v_left <> 0 THEN
      RAISE EXCEPTION 'A1b RG post-fix failed: res=% lp=% req=% left=%', v_res, v_lp, v_req, v_left;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_seat record;
  v_res  jsonb;
  v_lp   boolean;
  v_req  integer;
  v_left integer;
BEGIN
  -- A1c: RESTRICTED owed player under enforced policy with leave_pending=true.
  INSERT INTO public.ca_player_restrictions(user_id, scope, reason_code) VALUES (sim.h(), 'cash', 'audit_restr');
  SELECT id, seat_number, occupancy_id INTO v_seat
    FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  UPDATE public.table_seats SET leave_pending = true WHERE id = v_seat.id;
  INSERT INTO public.seat_departure_requests(occupancy_id, user_id, table_id, seat_number, leave_mode, created_at)
  VALUES (v_seat.occupancy_id, sim.h(), sim.t(), v_seat.seat_number, 'voluntary', now());
  UPDATE public.cash_player_session SET hr_started_at = now() - interval '30 minutes'
   WHERE player_id = sim.h() AND closed_at IS NULL;

  v_res := public.fn_lightning_owed_leave_returns_to_pool(sim.h(), sim.t(), v_seat.seat_number, v_seat.occupancy_id);
  SELECT leave_pending INTO v_lp FROM public.table_seats WHERE id = v_seat.id;
  SELECT count(*) INTO v_req FROM public.seat_departure_requests WHERE occupancy_id = v_seat.occupancy_id;
  v_left := (public.fn_cash_leave_check(sim.h(), sim.t()) ->> 'hands_remaining')::integer;

  IF v_mode = 'before' THEN
    IF coalesce((v_res ->> 'returned')::boolean, false) IS NOT TRUE OR v_left <> 7 THEN
      RAISE EXCEPTION 'A1c restricted pre-fix strand did not reproduce: res=% left=%', v_res, v_left;
    END IF;
  ELSE
    IF coalesce((v_res ->> 'returned')::boolean, true) IS NOT FALSE
       OR coalesce((v_res ->> 'waived')::boolean, false) IS NOT TRUE
       OR coalesce((v_res ->> 'hands_remaining')::integer, -1) <> 0
       OR v_res ->> 'reason' IS DISTINCT FROM 'restricted'
       OR NOT v_lp OR v_req <> 1 OR v_left <> 0 THEN
      RAISE EXCEPTION 'A1c restricted post-fix failed: res=% lp=% req=% left=%', v_res, v_lp, v_req, v_left;
    END IF;
  END IF;
END $$;
SELECT CASE WHEN sim.mode() = 'before' THEN 'A1 STRAND REPRODUCED' ELSE 'A1 COMPLETES' END;

-- =============================================================================
-- A2 (F5 + F13): Frozen cluster immutability & hr_blind_off=false waiver reset
-- =============================================================================
SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_ret  boolean;
  v_bo   boolean;
  v_done boolean;
  v_left integer;
BEGIN
  -- A2a: fn_cash_session_set_blind_off on frozen cluster with RG player
  UPDATE public.cash_games SET cluster_mode = 'frozen' WHERE id = sim.c();
  INSERT INTO public.responsible_gaming_limits(user_id) VALUES (sim.h());
  v_ret := public.fn_cash_session_set_blind_off(sim.t(), sim.h(), true);
  SELECT hr_blind_off, hr_completed INTO v_bo, v_done
    FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL;
  v_left := (public.fn_cash_leave_check(sim.h(), sim.t()) ->> 'hands_remaining')::integer;

  IF v_mode = 'before' THEN
    IF NOT v_done OR NOT v_bo OR v_left <> 0 THEN
      RAISE EXCEPTION 'A2a frozen set_blind_off defect did not reproduce: ret=% bo=% done=% left=%', v_ret, v_bo, v_done, v_left;
    END IF;
  ELSE
    IF v_ret IS DISTINCT FROM false OR v_bo OR v_done OR v_left <> 7 THEN
      RAISE EXCEPTION 'A2a frozen set_blind_off post-fix failed: ret=% bo=% done=% left=%', v_ret, v_bo, v_done, v_left;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_ret  boolean;
  v_left integer;
BEGIN
  -- A2b: fn_cash_session_set_blind_off on paused cluster must not take Classic Cash waiver path
  UPDATE public.cash_games SET cluster_mode = 'paused' WHERE id = sim.c();
  INSERT INTO public.responsible_gaming_limits(user_id) VALUES (sim.h());
  v_ret := public.fn_cash_session_set_blind_off(sim.t(), sim.h(), true);
  v_left := (public.fn_cash_leave_check(sim.h(), sim.t()) ->> 'hands_remaining')::integer;
  IF v_mode = 'before' THEN
    IF v_left <> 0 THEN
      RAISE EXCEPTION 'A2b paused cluster waiver leak did not reproduce: left=%', v_left;
    END IF;
  ELSE
    IF v_left <> 7 THEN
      RAISE EXCEPTION 'A2b paused cluster should not take Classic Cash waiver: left=%', v_left;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_ret  boolean;
  v_left integer;
BEGIN
  -- A2c: fn_lightning_blind_off_waive on frozen cluster refuses BEFORE updating session
  UPDATE public.cash_games SET cluster_mode = 'frozen' WHERE id = sim.c();
  INSERT INTO public.responsible_gaming_limits(user_id) VALUES (sim.h());
  v_ret := public.fn_lightning_blind_off_waive(sim.h(), sim.t(), sim.c(), 'rg_limit');
  v_left := (public.fn_cash_leave_check(sim.h(), sim.t()) ->> 'hands_remaining')::integer;
  IF v_mode = 'before' THEN
    IF v_ret IS NOT TRUE OR v_left <> 0 THEN
      RAISE EXCEPTION 'A2c frozen waive mutation did not reproduce: ret=% left=%', v_ret, v_left;
    END IF;
  ELSE
    IF v_ret IS DISTINCT FROM false OR v_left <> 7 THEN
      RAISE EXCEPTION 'A2c frozen waive post-fix failed: ret=% left=%', v_ret, v_left;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_ret  boolean;
  v_bo   boolean;
BEGIN
  -- A2d (part 1): fn_lightning_blind_off_waive resets hr_blind_off = false
  UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
  INSERT INTO public.responsible_gaming_limits(user_id) VALUES (sim.h());
  v_ret := public.fn_lightning_blind_off_waive(sim.h(), sim.t(), sim.c(), 'rg_limit');
  SELECT hr_blind_off INTO v_bo FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL;
  IF v_mode = 'before' THEN
    IF NOT v_bo THEN
      RAISE EXCEPTION 'A2d waive stale hr_blind_off did not reproduce';
    END IF;
  ELSE
    IF NOT v_ret OR v_bo THEN
      RAISE EXCEPTION 'A2d waive failed to reset hr_blind_off=false: ret=% bo=%', v_ret, v_bo;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode   text := current_setting('test.mode');
  v_bo     boolean;
  v_ev_res jsonb;
  v_hand   uuid := gen_random_uuid();
BEGIN
  -- A2d (part 2): Classic Cash fn_cash_session_evaluate compliance waiver clears hr_blind_off
  UPDATE public.cash_games SET cluster_mode = 'must_move', lightning_enabled = false WHERE id = sim.c();
  UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
  INSERT INTO public.responsible_gaming_limits(user_id) VALUES (sim.h());
  v_ev_res := public.fn_cash_session_evaluate(
    sim.t(),
    jsonb_build_array(jsonb_build_object(
      'user_id', sim.h(), 'active', false, 'hit_run', false, 'hand_id', v_hand::text, 'hand_source', 'cash'
    ))
  );
  SELECT hr_blind_off INTO v_bo FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL;
  IF v_mode = 'before' THEN
    IF NOT v_bo OR coalesce((v_ev_res -> 0 ->> 'blind_off')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'A2d classic evaluate stale hr_blind_off did not reproduce: bo=% res=%', v_bo, v_ev_res;
    END IF;
  ELSE
    IF v_bo OR coalesce((v_ev_res -> 0 ->> 'blind_off')::boolean, true) IS NOT FALSE
       OR coalesce((v_ev_res -> 0 ->> 'hands_remaining')::integer, -1) <> 0 THEN
      RAISE EXCEPTION 'A2d classic evaluate failed to reset hr_blind_off=false: bo=% res=%', v_bo, v_ev_res;
    END IF;
  END IF;
END $$;
SELECT CASE WHEN sim.mode() = 'before' THEN 'A2 STRAND REPRODUCED' ELSE 'A2 COMPLETES' END;

-- =============================================================================
-- A3 (F6 + F9): Multi-session binding in fn_lightning_pool_enter,
--   sitting-out confirmed blind-off re-entry, and fn_cash_cluster_commit_lightning
-- =============================================================================
SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode     text := current_setting('test.mode');
  v_t2       uuid := '00000000-0000-4000-8000-000000000022';
  v_s_anchor uuid;
  v_s_other  uuid;
  v_seat_id  uuid;
  v_ps       uuid;
  v_bound    uuid;
BEGIN
  -- A3a: fn_lightning_pool_enter binds exact table session when 2 open sessions exist in cluster
  INSERT INTO public.tables(id, club_id, cluster_id, lifecycle, is_deleted, main_index)
  VALUES (v_t2, (SELECT club_id FROM public.tables WHERE id = sim.t()), sim.c(), 'live', false, 2)
  ON CONFLICT (id) DO NOTHING;

  DELETE FROM public.lightning_pool_slot;
  DELETE FROM public.lightning_pool_session;
  SELECT id INTO v_seat_id FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  SELECT id INTO v_s_anchor FROM public.cash_player_session WHERE player_id = sim.h() AND scope_id = sim.t() AND closed_at IS NULL;
  UPDATE public.cash_player_session SET opened_at = now() - interval '20 minutes' WHERE id = v_s_anchor;

  INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline, opened_at)
  VALUES (sim.h(), 'table', v_t2, v_t2, sim.c(), 25, now() - interval '1 minute')
  RETURNING id INTO v_s_other;

  v_ps := public.fn_lightning_pool_enter(v_seat_id, clock_timestamp());
  SELECT cash_player_session_id INTO v_bound FROM public.lightning_pool_session WHERE id = v_ps;

  IF v_mode = 'before' THEN
    IF v_bound IS DISTINCT FROM v_s_other THEN
      RAISE EXCEPTION 'A3a multi-session misbinding did not reproduce: bound=% other=% anchor=%', v_bound, v_s_other, v_s_anchor;
    END IF;
  ELSE
    IF v_bound IS DISTINCT FROM v_s_anchor THEN
      RAISE EXCEPTION 'A3a multi-session binding failed: bound=% expected=%', v_bound, v_s_anchor;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode    text := current_setting('test.mode');
  v_seat_id uuid;
  v_ps      uuid;
BEGIN
  -- A3b: fn_lightning_pool_enter admits sitting-out confirmed blind-off (hr_blind_off=true, owed>0)
  DELETE FROM public.lightning_pool_slot;
  DELETE FROM public.lightning_pool_session;
  SELECT id INTO v_seat_id FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  UPDATE public.table_seats SET is_sitting_out = true WHERE id = v_seat_id;
  UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
  v_ps := public.fn_lightning_pool_enter(v_seat_id, clock_timestamp());

  IF v_mode = 'before' THEN
    IF v_ps IS NOT NULL THEN
      RAISE EXCEPTION 'A3b sitting-out blind-off strand did not reproduce: ps=%', v_ps;
    END IF;
  ELSE
    IF v_ps IS NULL THEN
      RAISE EXCEPTION 'A3b sitting-out confirmed blind-off was refused by fn_lightning_pool_enter';
    END IF;
    -- Negative checks: plain sit-out (hr_blind_off=false) and 0-owed sit-out must still return NULL.
    DELETE FROM public.lightning_pool_slot;
    DELETE FROM public.lightning_pool_session;
    UPDATE public.cash_player_session SET hr_blind_off = false WHERE player_id = sim.h() AND closed_at IS NULL;
    IF public.fn_lightning_pool_enter(v_seat_id, clock_timestamp()) IS NOT NULL THEN
      RAISE EXCEPTION 'A3b plain sitting-out seat was wrongly admitted';
    END IF;
    UPDATE public.cash_player_session SET hr_blind_off = true, hr_completed = true WHERE player_id = sim.h() AND closed_at IS NULL;
    IF public.fn_lightning_pool_enter(v_seat_id, clock_timestamp()) IS NOT NULL THEN
      RAISE EXCEPTION 'A3b 0-owed sitting-out blind-off seat was wrongly admitted';
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode     text := current_setting('test.mode');
  v_req_id   uuid := gen_random_uuid();
  v_commit   jsonb;
  v_hero_in  boolean;
  v_plain_in boolean;
  v_p_plain  uuid := '10000000-0000-4000-8000-000000000003';
BEGIN
  -- A3c: fn_cash_cluster_commit_lightning admits sitting-out confirmed blind-off seats
  -- Keep seats 1 (Hero: sitting out confirmed blind-off), 2 (active), 3 (plain sitting out).
  DELETE FROM public.table_seats WHERE table_id = sim.t() AND seat_number > 3;
  DELETE FROM public.lightning_pool_slot;
  DELETE FROM public.lightning_pool_session;
  UPDATE public.cash_games SET cluster_mode = 'pending_on', cluster_epoch = 1 WHERE id = sim.c();
  UPDATE public.tables
     SET dealing_halted_at = now() - interval '10 seconds',
         dealing_halted_reason = 'lightning_pending_on',
         dealing_halt_observed_at = now() - interval '5 seconds'
   WHERE id = sim.t();
  INSERT INTO public.cash_cluster_conversion(cluster_id, conversion_request_id, from_mode, to_mode, status)
  VALUES (sim.c(), v_req_id, 'must_move', 'lightning', 'pending');

  -- Seat 1 (Hero): sitting out in confirmed blind-off owing 7 hands
  UPDATE public.table_seats SET is_sitting_out = true WHERE table_id = sim.t() AND user_id = sim.h();
  UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
  -- Seat 3 (plain): sitting out without blind-off
  UPDATE public.table_seats SET is_sitting_out = true WHERE table_id = sim.t() AND user_id = v_p_plain;

  v_commit := public.fn_cash_cluster_commit_lightning(sim.c(), v_req_id);
  v_hero_in := EXISTS (SELECT 1 FROM public.lightning_pool_session WHERE cluster_id = sim.c() AND player_id = sim.h() AND exited_at IS NULL);
  v_plain_in := EXISTS (SELECT 1 FROM public.lightning_pool_session WHERE cluster_id = sim.c() AND player_id = v_p_plain AND exited_at IS NULL);

  IF v_mode = 'before' THEN
    IF coalesce((v_commit ->> 'converted')::boolean, false) IS NOT TRUE OR v_hero_in THEN
      RAISE EXCEPTION 'A3c conversion sit-out blind-off strand did not reproduce: commit=% hero_in=%', v_commit, v_hero_in;
    END IF;
  ELSE
    IF coalesce((v_commit ->> 'converted')::boolean, false) IS NOT TRUE
       OR coalesce((v_commit ->> 'pool_sessions')::integer, 0) <> 2
       OR NOT v_hero_in
       OR v_plain_in THEN
      RAISE EXCEPTION 'A3c conversion post-fix failed: commit=% hero_in=% plain_in=%', v_commit, v_hero_in, v_plain_in;
    END IF;
  END IF;
END $$;
SELECT CASE WHEN sim.mode() = 'before' THEN 'A3 STRAND REPRODUCED' ELSE 'A3 COMPLETES' END;

-- =============================================================================
-- A4 (F7 + F8 + F12a): Reaper split-brain guard, starvation guard,
--   and compliance exit_reason priority
-- =============================================================================
SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_res  jsonb;
  v_bo   boolean;
  v_stop timestamptz;
BEGIN
  -- A4a (F7): seat with leave_pending=true + owed hands + expired disconnect + stop_requested_at
  UPDATE public.table_seats SET leave_pending = true WHERE table_id = sim.t() AND user_id = sim.h();
  UPDATE public.lightning_pool_session
     SET disconnected_at = clock_timestamp() - interval '10 minutes',
         stop_requested_at = clock_timestamp() - interval '1 minute'
   WHERE player_id = sim.h() AND exited_at IS NULL;
  v_res := public.fn_lightning_reap_expired_disconnects(sim.c(), clock_timestamp(), 200);
  SELECT hr_blind_off INTO v_bo FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL;
  SELECT stop_requested_at INTO v_stop FROM public.lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL;

  IF v_mode = 'before' THEN
    IF NOT v_bo OR v_stop IS NOT NULL THEN
      RAISE EXCEPTION 'A4a split-brain did not reproduce: bo=% stop=% res=%', v_bo, v_stop, v_res;
    END IF;
  ELSE
    IF v_bo OR v_stop IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(v_res -> 'skipped') x
          WHERE x ->> 'reason' = 'leave_pending_in_flight'
       ) THEN
      RAISE EXCEPTION 'A4a split-brain guard failed: bo=% stop=% res=%', v_bo, v_stop, v_res;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode    text := current_setting('test.mode');
  v_cid     uuid := sim.c();
  v_res     jsonb;
  v_p2      uuid := '10000000-0000-4000-8000-000000000002';
  v_p2_ex   text;
  v_hero_ex text;
BEGIN
  -- A4b (F8): already-transitioned blind-off session must not starve newer disconnect under LIMIT 1.
  -- Also run under SET LOCAL ROLE service_role with SELECT/UPDATE revoked on
  -- smarter_private.lightning_top_up_intents (live 20261028172153 posture) to
  -- prove SECURITY INVOKER reaper never hits 42501 under service_role.
  UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
  UPDATE public.lightning_pool_session
     SET disconnected_at = clock_timestamp() - interval '30 minutes'
   WHERE player_id = sim.h() AND exited_at IS NULL;
  -- Seat 2 (already in pool from wave2_reset, 0 owed hands) disconnected more recently (10m ago)
  UPDATE public.lightning_pool_session
     SET disconnected_at = clock_timestamp() - interval '10 minutes'
   WHERE player_id = v_p2 AND exited_at IS NULL;

  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM 1 FROM smarter_private.lightning_top_up_intents LIMIT 1;
    RAISE EXCEPTION 'service_role unexpectedly had SELECT on smarter_private.lightning_top_up_intents';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  v_res := public.fn_lightning_reap_expired_disconnects(v_cid, clock_timestamp(), 1);
  RESET ROLE;
  SELECT exit_reason INTO v_p2_ex FROM public.lightning_pool_session WHERE player_id = v_p2;

  IF v_mode = 'before' THEN
    IF v_p2_ex IS NOT NULL OR coalesce((v_res ->> 'expired')::integer, -1) <> 0 THEN
      RAISE EXCEPTION 'A4b starvation did not reproduce: p2_ex=% res=%', v_p2_ex, v_res;
    END IF;
  ELSE
    IF v_p2_ex IS DISTINCT FROM 'disconnect_expired' OR coalesce((v_res ->> 'expired')::integer, 0) <> 1 THEN
      RAISE EXCEPTION 'A4b starvation fix failed: p2_ex=% res=%', v_p2_ex, v_res;
    END IF;
    -- Once Hero finishes owed hands (0 remaining), the next reaper pass immediately re-picks and closes Hero!
    UPDATE public.cash_player_session SET hr_hands_played = hr_hands_required, hr_completed = true
     WHERE player_id = sim.h() AND closed_at IS NULL;
    SET LOCAL ROLE service_role;
    v_res := public.fn_lightning_reap_expired_disconnects(v_cid, clock_timestamp(), 1);
    RESET ROLE;
    SELECT exit_reason INTO v_hero_ex FROM public.lightning_pool_session WHERE player_id = sim.h();
    IF v_hero_ex IS DISTINCT FROM 'disconnect_expired' THEN
      RAISE EXCEPTION 'A4b hero was not re-picked once owed hands reached 0: hero_ex=% res=%', v_hero_ex, v_res;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode    text := current_setting('test.mode');
  v_res     jsonb;
  v_hero_ex text;
  v_ev_rsn  text;
  v_exp_ct  integer;
BEGIN
  -- A4c (F12a, part 1): rg_limit takes priority over stop_requested_at
  INSERT INTO public.responsible_gaming_limits(user_id) VALUES (sim.h());
  UPDATE public.lightning_pool_session
     SET stop_requested_at = clock_timestamp() - interval '1 minute',
         disconnected_at = clock_timestamp() - interval '10 minutes'
   WHERE player_id = sim.h() AND exited_at IS NULL;
  v_res := public.fn_lightning_reap_expired_disconnects(sim.c(), clock_timestamp(), 200);
  SELECT exit_reason INTO v_hero_ex FROM public.lightning_pool_session WHERE player_id = sim.h();
  SELECT payload ->> 'reason' INTO v_ev_rsn
    FROM public.cash_cluster_events WHERE kind = 'pool_player_left' ORDER BY id DESC LIMIT 1;
  SELECT count(*) INTO v_exp_ct FROM public.cash_cluster_events WHERE kind = 'player_expired';

  IF v_mode = 'before' THEN
    IF v_hero_ex IS DISTINCT FROM 'stop_playing' OR v_ev_rsn IS DISTINCT FROM 'stop_playing' THEN
      RAISE EXCEPTION 'A4c compliance attribution defect did not reproduce: exit=% ev=%', v_hero_ex, v_ev_rsn;
    END IF;
  ELSE
    IF v_hero_ex IS DISTINCT FROM 'rg_limit' OR v_ev_rsn IS DISTINCT FROM 'rg_limit' OR v_exp_ct <> 0 THEN
      RAISE EXCEPTION 'A4c RG attribution failed: exit=% ev=% exp=%', v_hero_ex, v_ev_rsn, v_exp_ct;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode    text := current_setting('test.mode');
  v_res     jsonb;
  v_hero_ex text;
  v_ev_rsn  text;
  v_exp_ct  integer;
BEGIN
  IF v_mode <> 'after' THEN
    RETURN;
  END IF;
  -- A4c (F12a, part 2): restricted takes priority over stop_requested_at
  INSERT INTO public.ca_player_restrictions(user_id, scope, reason_code) VALUES (sim.h(), 'cash', 'audit_r');
  UPDATE public.lightning_pool_session
     SET stop_requested_at = clock_timestamp() - interval '1 minute'
   WHERE player_id = sim.h() AND exited_at IS NULL;
  v_res := public.fn_lightning_reap_expired_disconnects(sim.c(), clock_timestamp(), 200);
  SELECT exit_reason INTO v_hero_ex FROM public.lightning_pool_session WHERE player_id = sim.h();
  SELECT payload ->> 'reason' INTO v_ev_rsn
    FROM public.cash_cluster_events WHERE kind = 'pool_player_left' ORDER BY id DESC LIMIT 1;
  SELECT count(*) INTO v_exp_ct FROM public.cash_cluster_events WHERE kind = 'player_expired';
  IF v_hero_ex IS DISTINCT FROM 'restricted' OR v_ev_rsn IS DISTINCT FROM 'restricted' OR v_exp_ct <> 0 THEN
    RAISE EXCEPTION 'A4c restricted attribution failed: exit=% ev=% exp=%', v_hero_ex, v_ev_rsn, v_exp_ct;
  END IF;
END $$;
SELECT CASE WHEN sim.mode() = 'before' THEN 'A4 STRAND REPRODUCED' ELSE 'A4 COMPLETES' END;

-- =============================================================================
-- A5 (F12b): fn_lightning_request_room_departure compliance fallthrough +
--   fn_cash_seat_sitout waiver parity & restricted return refusal
-- =============================================================================
SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_seat record;
  v_ps   uuid;
  v_res  jsonb;
  v_lp   boolean;
BEGIN
  -- A5a: fn_lightning_request_room_departure(confirm=true) on RG-excluded owed player
  INSERT INTO public.responsible_gaming_limits(user_id) VALUES (sim.h());
  SELECT id, seat_number, occupancy_id INTO v_seat
    FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  SELECT id INTO v_ps FROM public.lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL;

  v_res := public.fn_lightning_request_room_departure(v_ps, sim.h(), sim.t(), v_seat.seat_number, v_seat.occupancy_id, true);
  SELECT leave_pending INTO v_lp FROM public.table_seats WHERE id = v_seat.id;

  IF v_mode = 'before' THEN
    IF coalesce((v_res ->> 'blind_off')::boolean, false) IS NOT TRUE OR v_lp THEN
      RAISE EXCEPTION 'A5a room departure pre-fix defect did not reproduce: res=% lp=%', v_res, v_lp;
    END IF;
  ELSE
    IF coalesce((v_res ->> 'ok')::boolean, false) IS NOT TRUE
       OR coalesce((v_res ->> 'blind_off')::boolean, true) IS NOT FALSE
       OR coalesce((v_res ->> 'hands_remaining')::integer, -1) <> 0
       OR NOT v_lp THEN
      RAISE EXCEPTION 'A5a room departure RG fallthrough failed: res=% lp=%', v_res, v_lp;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode text := current_setting('test.mode');
  v_seat record;
  v_res  jsonb;
  v_so   boolean;
  v_bo   boolean;
BEGIN
  -- A5b: fn_cash_seat_sitout(p_sitting_out=true) on restricted owed player
  INSERT INTO public.ca_player_restrictions(user_id, scope, reason_code) VALUES (sim.h(), 'cash', 'audit_r');
  SELECT id, occupancy_id INTO v_seat FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  v_res := public.fn_cash_seat_sitout(sim.t(), sim.h(), v_seat.occupancy_id, true);
  SELECT is_sitting_out INTO v_so FROM public.table_seats WHERE id = v_seat.id;
  SELECT hr_blind_off INTO v_bo FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL;

  IF v_mode = 'before' THEN
    IF coalesce((v_res ->> 'blind_off')::boolean, false) IS NOT TRUE OR v_so OR NOT v_bo THEN
      RAISE EXCEPTION 'A5b sitout restricted waiver pre-fix defect did not reproduce: res=% so=% bo=%', v_res, v_so, v_bo;
    END IF;
  ELSE
    IF coalesce((v_res ->> 'blind_off')::boolean, true) IS NOT FALSE
       OR coalesce((v_res ->> 'hands_remaining')::integer, -1) <> 0
       OR coalesce((v_res ->> 'sitting_out')::boolean, false) IS NOT TRUE
       OR NOT v_so OR v_bo THEN
      RAISE EXCEPTION 'A5b sitout restricted waiver post-fix failed: res=% so=% bo=%', v_res, v_so, v_bo;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset(25);
DO $$
DECLARE
  v_mode    text := current_setting('test.mode');
  v_seat    record;
  v_so      boolean;
  v_refused boolean := false;
BEGIN
  -- A5c: fn_cash_seat_sitout(p_sitting_out=false) refuses restricted player with P2S01
  INSERT INTO public.ca_player_restrictions(user_id, scope, reason_code) VALUES (sim.h(), 'cash', 'audit_r');
  UPDATE public.table_seats SET is_sitting_out = true WHERE table_id = sim.t() AND user_id = sim.h();
  SELECT id, occupancy_id INTO v_seat FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  BEGIN
    PERFORM public.fn_cash_seat_sitout(sim.t(), sim.h(), v_seat.occupancy_id, false);
  EXCEPTION WHEN SQLSTATE 'P2S01' THEN
    v_refused := true;
  END;
  SELECT is_sitting_out INTO v_so FROM public.table_seats WHERE id = v_seat.id;

  IF v_mode = 'before' THEN
    IF v_refused OR v_so THEN
      RAISE EXCEPTION 'A5c restricted sit-in pre-fix gap did not reproduce: refused=% so=%', v_refused, v_so;
    END IF;
  ELSE
    IF NOT v_refused OR NOT v_so THEN
      RAISE EXCEPTION 'A5c restricted sit-in post-fix failed: refused=% so=%', v_refused, v_so;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
CREATE OR REPLACE FUNCTION sim.freeze_cluster_mid_sitout() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.cash_games SET cluster_mode = 'frozen' WHERE id = sim.c();
  RETURN NEW;
END $$;
CREATE TRIGGER test_freeze_mid_sitout
  BEFORE UPDATE OF is_sitting_out ON public.table_seats
  FOR EACH ROW EXECUTE FUNCTION sim.freeze_cluster_mid_sitout();
DO $$
DECLARE
  v_mode    text := current_setting('test.mode');
  v_seat    record;
  v_so      boolean;
  v_bo      boolean;
  v_done    boolean;
  v_refused boolean := false;
BEGIN
  IF v_mode <> 'after' THEN
    RETURN;
  END IF;
  -- A5d (Blocking #2 fail-closed guard): if a cluster freezes mid-sitout so
  -- fn_cash_session_set_blind_off returns false without waiving,
  -- fn_cash_seat_sitout must check fn_lightning_hands_owed(pool_id, false) so
  -- it raises 'Blind off transition unconfirmed' and rolls back instead of
  -- silently flipping is_sitting_out = true.
  SELECT id, occupancy_id INTO v_seat FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  BEGIN
    PERFORM public.fn_cash_seat_sitout(sim.t(), sim.h(), v_seat.occupancy_id, true);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'Blind off transition unconfirmed' THEN
      v_refused := true;
    ELSE
      RAISE;
    END IF;
  END;
  SELECT is_sitting_out INTO v_so FROM public.table_seats WHERE id = v_seat.id;
  SELECT hr_blind_off, hr_completed INTO v_bo, v_done
    FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL;
  IF NOT v_refused OR v_so OR v_bo OR v_done THEN
    RAISE EXCEPTION 'A5d frozen sit-out fail-closed guard failed: refused=% so=% bo=% done=%', v_refused, v_so, v_bo, v_done;
  END IF;
END $$;
DROP TRIGGER test_freeze_mid_sitout ON public.table_seats;
DROP FUNCTION sim.freeze_cluster_mid_sitout();
SELECT CASE WHEN sim.mode() = 'before' THEN 'A5 STRAND REPRODUCED' ELSE 'A5 COMPLETES' END;

-- =============================================================================
-- A6 (F4 + F10 + Engine #4): Alert escalation, scope_id, entity_id,
--   conversion-epoch clamping, 6-minute sit-out grace, and stalled auto-resolve
-- =============================================================================
SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode   text := current_setting('test.mode');
  v_out1   text;
  v_out2   text;
  v_out3   text;
  v_ent    text;
  v_scope  text;
  v_inc    integer;
  v_sup    integer;
  v_crit   integer;
  v_t_solo uuid := '00000000-0000-4000-8000-000000000091';
BEGIN
  -- A6a: fn_lightning_alert_raise entity_id fallback, scope_id, and warning -> critical escalation
  v_out1 := public.fn_lightning_alert_raise(
    'stalled_blind_off', NULL, 'solo_key_1', 'warning', 'solo classic stall',
    jsonb_build_object('table_id', v_t_solo::text)
  );
  SELECT context ->> 'entity_id', context ->> 'scope_id'
    INTO v_ent, v_scope
    FROM public.financial_alerts
   WHERE context ->> 'dedupe_key' = 'solo_key_1' LIMIT 1;

  v_out2 := public.fn_lightning_alert_raise(
    'stalled_blind_off', NULL, 'solo_key_1', 'critical', 'solo classic stall CRITICAL',
    jsonb_build_object('table_id', v_t_solo::text)
  );
  v_out3 := public.fn_lightning_alert_raise(
    'stalled_blind_off', NULL, 'solo_key_1', 'critical', 'solo classic stall CRITICAL dup',
    jsonb_build_object('table_id', v_t_solo::text)
  );
  SELECT count(*) INTO v_inc FROM public.sim_alert_incidents WHERE dedupe_key = 'solo_key_1';
  SELECT count(*) INTO v_sup FROM public.financial_alerts
   WHERE context ->> 'dedupe_key' = 'solo_key_1' AND resolved IS TRUE
     AND context ->> 'superseded_by' = 'critical_escalation';
  SELECT count(*) INTO v_crit FROM public.financial_alerts
   WHERE context ->> 'dedupe_key' = 'solo_key_1' AND resolved IS NOT TRUE AND severity = 'critical';

  IF v_mode = 'before' THEN
    IF v_ent IS NOT NULL OR v_scope IS NOT NULL OR v_out2 <> 'open' OR v_inc <> 0 THEN
      RAISE EXCEPTION 'A6a alert raise defects did not reproduce: ent=% scope=% out2=% inc=%', v_ent, v_scope, v_out2, v_inc;
    END IF;
  ELSE
    IF v_out1 <> 'raised' OR v_out2 <> 'raised' OR v_out3 <> 'open'
       OR v_ent IS DISTINCT FROM v_t_solo::text
       OR v_scope IS DISTINCT FROM 'solo_key_1'
       OR v_inc <> 1 OR v_sup <> 1 OR v_crit <> 1 THEN
      RAISE EXCEPTION 'A6a alert raise post-fix failed: out=(%,%,%) ent=% scope=% inc=% sup=% crit=%',
        v_out1, v_out2, v_out3, v_ent, v_scope, v_inc, v_sup, v_crit;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode  text := current_setting('test.mode');
  v_al_ct integer;
BEGIN
  -- A6b: B7 conversion-epoch clamp (no false positive right after conversion)
  DELETE FROM public.lightning_pool_slot;
  DELETE FROM public.lightning_pool_session;
  UPDATE public.table_seats SET joined_at = now() - interval '20 minutes' WHERE table_id = sim.t() AND user_id = sim.h();
  UPDATE public.cash_cluster_epoch SET started_at = now() - interval '1 minute' WHERE cluster_id = sim.c() AND ended_at IS NULL;
  PERFORM public.fn_lightning_alert_sweep(now());
  SELECT count(*) INTO v_al_ct FROM public.financial_alerts
   WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stranded_anchor_seat' AND resolved IS NOT TRUE;

  IF v_mode = 'before' THEN
    IF v_al_ct = 0 THEN
      RAISE EXCEPTION 'A6b conversion clamp false positive did not reproduce';
    END IF;
  ELSE
    IF v_al_ct <> 0 THEN
      RAISE EXCEPTION 'A6b conversion clamp failed: false positive alert raised (ct=%)', v_al_ct;
    END IF;
    -- Non-blind-off sit-out within 6-minute grace is also suppressed
    DELETE FROM public.table_seats WHERE table_id = sim.t() AND user_id <> sim.h();
    UPDATE public.cash_cluster_epoch SET started_at = now() - interval '1 hour' WHERE cluster_id = sim.c() AND ended_at IS NULL;
    UPDATE public.table_seats
       SET is_sitting_out = true, sit_out_at = now() - interval '3 minutes'
     WHERE table_id = sim.t() AND user_id = sim.h();
    PERFORM public.fn_lightning_alert_sweep(now());
    SELECT count(*) INTO v_al_ct FROM public.financial_alerts
     WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stranded_anchor_seat' AND resolved IS NOT TRUE;
    IF v_al_ct <> 0 THEN
      RAISE EXCEPTION 'A6b 6-minute sit-out grace failed: ct=%', v_al_ct;
    END IF;
    -- Once past 6 minutes, alert IS raised
    UPDATE public.table_seats SET sit_out_at = now() - interval '7 minutes'
     WHERE table_id = sim.t() AND user_id = sim.h();
    PERFORM public.fn_lightning_alert_sweep(now());
    SELECT count(*) INTO v_al_ct FROM public.financial_alerts
     WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stranded_anchor_seat' AND resolved IS NOT TRUE;
    IF v_al_ct <> 1 THEN
      RAISE EXCEPTION 'A6b post-6m sit-out strand was not alerted: ct=%', v_al_ct;
    END IF;
  END IF;
END $$;

SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode   text := current_setting('test.mode');
  v_al_ct  integer;
  v_res_ct integer;
BEGIN
  -- A6c: Section C stalled_blind_off auto-resolves when table stops dealing
  UPDATE public.cash_games SET cluster_mode = 'must_move', lightning_enabled = false WHERE id = sim.c();
  UPDATE public.cash_player_session
     SET hr_blind_off = true,
         opened_at = now() - interval '30 minutes',
         hr_started_at = now() - interval '30 minutes',
         stay_last_tick_at = now() - interval '30 minutes'
   WHERE player_id = sim.h() AND closed_at IS NULL;
  INSERT INTO public.hand_history(id, table_id, created_at) VALUES (gen_random_uuid(), sim.t(), now() - interval '2 minutes');
  PERFORM public.fn_lightning_alert_sweep(now());
  SELECT count(*) INTO v_al_ct FROM public.financial_alerts
   WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stalled_blind_off' AND resolved IS NOT TRUE;
  IF v_al_ct <> 1 THEN
    RAISE EXCEPTION 'A6c stalled_blind_off did not raise initially: ct=%', v_al_ct;
  END IF;
  -- Table goes quiet (no hands in last 15 min)
  DELETE FROM public.hand_history;
  PERFORM public.fn_lightning_alert_sweep(now());
  SELECT count(*) INTO v_res_ct FROM public.financial_alerts
   WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stalled_blind_off' AND resolved IS TRUE;

  IF v_mode = 'before' THEN
    IF v_res_ct <> 0 THEN
      RAISE EXCEPTION 'A6c stalled_blind_off stuck-open defect did not reproduce: res_ct=%', v_res_ct;
    END IF;
  ELSE
    IF v_res_ct <> 1 THEN
      RAISE EXCEPTION 'A6c stalled_blind_off did not auto-resolve when table stopped dealing: res_ct=%', v_res_ct;
    END IF;
  END IF;
END $$;
SELECT CASE WHEN sim.mode() = 'before' THEN 'A6 STRAND REPRODUCED' ELSE 'A6 COMPLETES' END;

-- =============================================================================
-- A7 (Client C1/C2 SQL half + Union Hub RLS): fn_cash_game_lobby & fn_union_oversees_club
-- =============================================================================
SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode       text := current_setting('test.mode');
  v_union_id   uuid := '30000000-0000-4000-8000-000000000001';
  v_club_id    uuid;
  v_plain_club uuid := '30000000-0000-4000-8000-000000000002';
  v_admin_u    uuid := '30000000-0000-4000-8000-000000000010';
  v_outsider   uuid := '30000000-0000-4000-8000-000000000011';
  v_p2         uuid := '10000000-0000-4000-8000-000000000002';
  v_seat1      record;
  v_lobby      jsonb;
  v_s1_json    jsonb;
  v_s2_json    jsonb;
  v_ov_admin   boolean;
  v_ov_out     boolean;
  v_ov_plain   boolean;
BEGIN
  SELECT club_id INTO v_club_id FROM public.tables WHERE id = sim.t();
  UPDATE public.cash_games SET club_id = v_club_id, union_id = v_union_id WHERE id = sim.c();

  -- Seat 1 (Hero): leave_pending=true with voluntary request created BEFORE hr_started_at,
  -- plus stale hr_blind_off=true -> lobby must show hands_remaining=0 & hr_blind_off=false!
  SELECT id, seat_number, occupancy_id INTO v_seat1
    FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
  UPDATE public.table_seats SET leave_pending = true WHERE id = v_seat1.id;
  UPDATE public.cash_player_session
     SET hr_blind_off = true, hr_started_at = now() - interval '1 minute'
   WHERE player_id = sim.h() AND closed_at IS NULL;
  INSERT INTO public.seat_departure_requests(occupancy_id, user_id, table_id, seat_number, leave_mode, created_at)
  VALUES (v_seat1.occupancy_id, sim.h(), sim.t(), v_seat1.seat_number, 'voluntary', now() - interval '5 minutes');

  -- Seat 2: genuine active blind-off owing 7 hands
  UPDATE public.table_seats SET stack = 40 WHERE table_id = sim.t() AND user_id = v_p2;
  UPDATE public.cash_player_session
     SET baseline = 25, hr_engine_ack = true, hr_hands_required = 10, hr_hands_played = 3,
         hr_reference_stack = 40, hr_started_at = now() - interval '5 minutes', hr_blind_off = true
   WHERE player_id = v_p2 AND closed_at IS NULL;

  v_lobby := public.fn_cash_game_lobby(sim.c());
  SELECT s INTO v_s1_json
    FROM jsonb_array_elements(v_lobby -> 'tables' -> 0 -> 'seats') s
   WHERE s ->> 'user_id' = sim.h()::text;
  SELECT s INTO v_s2_json
    FROM jsonb_array_elements(v_lobby -> 'tables' -> 0 -> 'seats') s
   WHERE s ->> 'user_id' = v_p2::text;

  -- Union Hub RLS setup: pure union_admins member with NO club_members and NO union_clubs row
  INSERT INTO public.clubs(id, is_union) VALUES (v_union_id, true) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.clubs(id, is_union) VALUES (v_plain_club, false) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.unions(id, owner_id) VALUES (v_union_id, gen_random_uuid()) ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.union_admins(union_id, user_id) VALUES (v_union_id, v_admin_u) ON CONFLICT DO NOTHING;

  PERFORM set_config('test.engine', 'false', false);
  PERFORM set_config('test.uid', v_admin_u::text, false);
  v_ov_admin := public.fn_union_oversees_club(v_union_id, v_admin_u);
  v_ov_plain := public.fn_union_oversees_club(v_plain_club, v_admin_u);
  PERFORM set_config('test.uid', v_outsider::text, false);
  v_ov_out := public.fn_union_oversees_club(v_union_id, v_outsider);
  PERFORM set_config('test.engine', 'true', false);
  PERFORM set_config('test.uid', '', false);

  IF v_mode = 'before' THEN
    IF (v_lobby -> 'game' ->> 'club_id') IS NOT NULL
       OR (v_lobby -> 'game' ->> 'union_id') IS NOT NULL
       OR (v_s1_json ->> 'occupancy_id') IS NOT NULL
       OR coalesce((v_s1_json ->> 'hr_hands_remaining')::integer, 0) <> 7
       OR coalesce((v_s1_json ->> 'hr_blind_off')::boolean, false) IS NOT TRUE
       OR v_ov_admin IS NOT FALSE THEN
      RAISE EXCEPTION 'A7 lobby/RLS pre-fix defects did not reproduce: game=% s1=% ov_admin=%',
        v_lobby -> 'game', v_s1_json, v_ov_admin;
    END IF;
  ELSE
    IF (v_lobby -> 'game' ->> 'club_id') IS DISTINCT FROM v_club_id::text
       OR (v_lobby -> 'game' ->> 'union_id') IS DISTINCT FROM v_union_id::text
       OR (v_s1_json ->> 'occupancy_id') IS DISTINCT FROM v_seat1.occupancy_id::text
       OR coalesce((v_s1_json ->> 'hr_hands_remaining')::integer, -1) <> 0
       OR coalesce((v_s1_json ->> 'hr_blind_off')::boolean, true) IS NOT FALSE
       OR coalesce((v_s2_json ->> 'hr_hands_remaining')::integer, -1) <> 7
       OR coalesce((v_s2_json ->> 'hr_blind_off')::boolean, false) IS NOT TRUE
       OR v_ov_admin IS NOT TRUE
       OR v_ov_plain IS NOT FALSE
       OR v_ov_out IS NOT FALSE THEN
      RAISE EXCEPTION 'A7 lobby/RLS post-fix failed: game=% s1=% s2=% ov=(%,%,%)',
        v_lobby -> 'game', v_s1_json, v_s2_json, v_ov_admin, v_ov_plain, v_ov_out;
    END IF;
  END IF;
END $$;
SELECT CASE WHEN sim.mode() = 'before' THEN 'A7 STRAND REPRODUCED' ELSE 'A7 COMPLETES' END;

-- =============================================================================
-- A8 (after-only): Verify all 3 partial indexes from 20261213111353 are valid
--   and selected by the PG 17 planner for B7, B8, and B9 predicates
-- =============================================================================
SELECT sim.wave2_reset();
DO $$
DECLARE
  v_mode   text := current_setting('test.mode');
  v_anchor uuid;
  v_hero   uuid := sim.h();
  v_plan   text;
  v_line   text;
BEGIN
  IF v_mode <> 'after' THEN
    RETURN;
  END IF;

  SELECT id INTO v_anchor FROM public.table_seats WHERE table_id = sim.t() AND user_id = v_hero LIMIT 1;
  -- Seed bulk non-matching rows so the planner has realistic selectivity
  INSERT INTO public.lightning_pool_session(cluster_id, cluster_epoch, player_id, anchor_seat_id, cash_player_session_id, state, entered_at, exited_at)
  SELECT gen_random_uuid(), 1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'closed',
         now() - interval '2 hours', now() - interval '1 hour'
    FROM generate_series(1, 200);
  INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline, closed_at, hr_blind_off)
  SELECT gen_random_uuid(), 'table', sim.t(), sim.t(), sim.c(), 25, now() - interval '1 hour', false
    FROM generate_series(1, 200);
  INSERT INTO public.table_seats(table_id, user_id, seat_number, stack, left_at, leave_pending)
  SELECT sim.t(), gen_random_uuid(), 6, 0, now() - interval '1 hour', false
    FROM generate_series(1, 200);

  ANALYZE public.lightning_pool_session;
  ANALYZE public.cash_player_session;
  ANALYZE public.table_seats;

  PERFORM set_config('enable_seqscan', 'off', true);

  v_plan := '';
  FOR v_line IN
    EXECUTE format(
      'EXPLAIN (ANALYZE, FORMAT TEXT)
       SELECT max(ps.exited_at)
         FROM public.lightning_pool_session ps
        WHERE ps.anchor_seat_id = %L::uuid
          AND ps.player_id = %L::uuid
          AND ps.exited_at IS NOT NULL',
      v_anchor, v_hero)
  LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  IF position('idx_lightning_pool_session_closed_by_anchor_player' IN v_plan) = 0 THEN
    RAISE EXCEPTION 'A8 B7 partial index not used by planner:%', E'\n' || v_plan;
  END IF;

  v_plan := '';
  FOR v_line IN
    EXPLAIN (ANALYZE, FORMAT TEXT)
    SELECT cs.id
      FROM public.cash_player_session cs
     WHERE cs.closed_at IS NULL
       AND cs.hr_blind_off IS TRUE
  LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  IF position('idx_cash_player_session_open_blind_off' IN v_plan) = 0 THEN
    RAISE EXCEPTION 'A8 B8 partial index not used by planner:%', E'\n' || v_plan;
  END IF;

  v_plan := '';
  FOR v_line IN
    EXPLAIN (ANALYZE, FORMAT TEXT)
    SELECT ts.id
      FROM public.table_seats ts
     WHERE ts.left_at IS NULL
       AND ts.leave_pending IS TRUE
  LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  IF position('idx_table_seats_live_leave_pending' IN v_plan) = 0 THEN
    RAISE EXCEPTION 'A8 B9 partial index not used by planner:%', E'\n' || v_plan;
  END IF;
END $$;
SELECT 'A8 PARTIAL_INDEX_PLANS_VERIFIED' WHERE sim.mode() = 'after';

SELECT 'LIGHTNING_WAVE2_AUDIT_POSTGRES_PASS ' || :'mode';
