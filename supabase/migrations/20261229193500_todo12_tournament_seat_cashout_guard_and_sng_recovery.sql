-- =============================================================================
-- Migration: 20261229193500_todo12_tournament_seat_cashout_guard_and_sng_recovery.sql
-- Purpose:
--   1. Harden public.atomic_seat_cashout_locked(uuid, uuid, integer, text) to
--      refuse vacating or writing a 0-chip cash-out receipt on an active seat
--      of a live tournament (RUNNING, FINAL_TABLE, PAUSED, HAND_FOR_HAND,
--      LATE_REG, BREAK) while the player holds an active playing roster row
--      with positive chips (preventing the 1.39s unhydrated ServerTableEngine
--      startup window from vacating a live tournament participant's seat).
--   2. Harden public.fn_sync_seat_first_player_count(uuid) so seat-count changes
--      update tournaments.current_players only while the tournament is still in
--      ANNOUNCED or REGISTERING, preserving the active roster count once the
--      tournament is RUNNING or terminal while still keeping tables.current_players
--      in sync.
--   3. Idempotently re-seat stranded playing participant Rick0461 on dark SNG
--      3d18c3e7-7a34-454b-a843-0288562f9fdd (table 6cd1f886-07b9-42bb-9704-b9c87e4d78d9,
--      seat 1, 300 chips, 0 hands dealt) through the canonical tournament seat
--      acquisition lock and assignment helpers, restore current_players = 2,
--      and enqueue a tournament_manager_wakes signal if the event is still open.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- -----------------------------------------------------------------------------
-- 1. Harden public.atomic_seat_cashout_locked against active-tournament vacate
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.atomic_seat_cashout_locked(
  p_user_id uuid,
  p_table_id uuid,
  p_seat_number integer DEFAULT NULL::integer,
  p_leave_mode text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '10s'
AS $function$
DECLARE
  v_seat      record;
  v_stack     numeric;
  v_key       text;
  v_credited  boolean := false;
  v_seat_rows integer;
  v_tournament uuid;
  v_tournament_status text;
  v_engine    boolean;
  v_mode      text;
  v_admin_forced boolean;
  v_enforce   boolean;
  v_chk       jsonb;
  v_receipt   jsonb;
BEGIN
  IF EXISTS(SELECT 1 FROM public.tables t JOIN public.clubs c ON c.id=t.club_id
            WHERE t.id=p_table_id AND c.asset='diamonds') THEN
    RETURN public.fn_poker_diamond_cashout(p_user_id,p_table_id,p_seat_number);
  END IF;
  v_engine := coalesce(public.fn_caller_is_engine(),false);
  v_mode := CASE WHEN p_leave_mode IN ('voluntary', 'forced') THEN p_leave_mode
                 WHEN p_leave_mode = 'vpip_evicted' THEN 'forced' ELSE NULL END;
  v_admin_forced := (v_mode = 'forced')
                    AND COALESCE(current_setting('app.cash_exit_authority', true), '') = 'club_admin';

  IF NOT v_engine AND NOT v_admin_forced
     AND (auth.uid() IS NULL OR ( auth.uid() <> p_user_id)) THEN
    RAISE EXCEPTION 'Cannot cash out for another user';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('table_cap:' || p_user_id::text, 0));

  SELECT t.tournament_id INTO v_tournament FROM tables t WHERE t.id = p_table_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CASHOUT_TABLE_NOT_FOUND' USING ERRCODE = '22023';
  END IF;
  IF v_tournament IS NOT NULL THEN
    SELECT upper(COALESCE(tr.status::text, ''))
      INTO v_tournament_status
      FROM tournaments tr
     WHERE tr.id = v_tournament
       FOR NO KEY UPDATE;
  ELSE
    PERFORM 1 FROM tables WHERE id = p_table_id FOR NO KEY UPDATE;
  END IF;

  IF p_seat_number IS NOT NULL THEN
    SELECT id, stack, joined_at, seat_number, occupancy_id INTO v_seat
      FROM table_seats
     WHERE table_id = p_table_id AND user_id = p_user_id
       AND seat_number = p_seat_number AND left_at IS NULL
     FOR UPDATE; -- @lifecycle-exclusive-lock: pre-existing seat cashout occupancy lock on vacating table_seats row
  ELSE
    SELECT id, stack, joined_at, seat_number, occupancy_id INTO v_seat
      FROM table_seats
     WHERE table_id = p_table_id AND user_id = p_user_id AND left_at IS NULL
     ORDER BY joined_at DESC
     LIMIT 1
     FOR UPDATE; -- @lifecycle-exclusive-lock: pre-existing seat cashout occupancy lock on vacating table_seats row
  END IF;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'stack', 0, 'reason', 'no_active_seat');
  END IF;

  -- Active tournament playing participants never cash out or vacate their live
  -- seat via cash-out doors; tournament departures sit out and blind off until
  -- elimination or tournament completion.
  IF v_tournament IS NOT NULL
     AND COALESCE(v_tournament_status, '') IN (
       'RUNNING', 'FINAL_TABLE', 'PAUSED', 'HAND_FOR_HAND', 'LATE_REG', 'BREAK'
     )
     AND EXISTS (
       SELECT 1
         FROM public.tournament_players tp
        WHERE tp.tournament_id = v_tournament
          AND tp.user_id = p_user_id
          AND tp.status::text = 'playing'
          AND COALESCE(tp.chips, 0) > 0
     ) THEN
    RAISE EXCEPTION
      'TOURNAMENT_PLAYER_STILL_ACTIVE: cannot cash out or vacate live seat for playing tournament participant (tournament %, player %, seat %)',
      v_tournament, p_user_id, v_seat.seat_number
      USING ERRCODE = '55000';
  END IF;

  IF v_tournament IS NULL THEN
    PERFORM 1
      FROM public.lightning_pool_session ps
     WHERE ps.anchor_seat_id = v_seat.id
       AND ps.exited_at IS NULL
     ORDER BY ps.id
     FOR UPDATE;

    PERFORM 1
      FROM smarter_private.lightning_top_up_intents tui
     WHERE tui.table_id = p_table_id
       AND tui.user_id = p_user_id
       AND tui.status = 'pending'
     ORDER BY tui.created_at, tui.request_id
     FOR UPDATE;
  END IF;

  IF v_tournament IS NULL AND (
    v_seat.stack IS NULL OR
    v_seat.stack::text IN ('NaN', 'Infinity', '-Infinity') OR
    v_seat.stack < 0 OR v_seat.stack <> trunc(v_seat.stack, 2)
  ) THEN
    RAISE EXCEPTION 'CASHOUT_INVALID_STACK' USING ERRCODE = '22003';
  END IF;
  v_stack := v_seat.stack;

  v_enforce := v_tournament IS NULL
               AND ((NOT v_engine AND NOT v_admin_forced) OR (v_engine AND v_mode = 'voluntary'));
  IF v_enforce THEN
    v_chk := public.fn_cash_leave_check(p_user_id, p_table_id);
    IF NOT COALESCE((v_chk->>'allowed')::boolean, true) THEN
      RAISE EXCEPTION 'LEAVE_LOCKED:%', COALESCE(v_chk->>'stay_remaining_ms', '0')
        USING HINT = 'Leave available when the stay clock reaches zero';
    END IF;
  END IF;

  v_key := 'cashout:occupancy:' || v_seat.occupancy_id::text;

  IF v_tournament IS NOT NULL THEN
    v_stack := 0;
    v_credited := false;
  ELSIF v_stack > 0 THEN
    PERFORM public.atomic_credit_wallet_and_log(
      p_user_id, v_stack, 'cashout', 'Cash-out from table',
      p_table_id, NULL, NULL, v_key
    );
    v_credited := true;
  END IF;

  UPDATE table_seats
     SET left_at = NOW(), leave_pending = false
   WHERE table_id = p_table_id AND user_id = p_user_id
     AND seat_number = v_seat.seat_number AND left_at IS NULL;
  GET DIAGNOSTICS v_seat_rows = ROW_COUNT;

  IF v_seat_rows = 0 THEN
    RAISE EXCEPTION
      'Cash-out could not vacate the locked seat (table %, player %, seat %)',
      p_table_id, p_user_id, v_seat.seat_number;
  END IF;

  IF v_tournament IS NULL THEN
    PERFORM public.fn_cash_session_close(
      p_user_id, p_table_id, v_stack,
      CASE WHEN v_mode = 'voluntary' THEN 'voluntary'
           WHEN p_leave_mode = 'vpip_evicted' THEN 'vpip_evicted'
           WHEN v_admin_forced THEN 'kicked'
           ELSE 'system' END);
  END IF;

  UPDATE tables
     SET current_players = (
       SELECT count(*) FROM table_seats
        WHERE table_id = p_table_id AND left_at IS NULL)
   WHERE id = p_table_id;

  v_receipt := jsonb_build_object(
    'ok', true, 'stack', v_stack, 'credited', v_credited,
    'seat_number', v_seat.seat_number, 'idempotency_key', v_key,
    'tournament_table', v_tournament IS NOT NULL,
    'occupancy_id',v_seat.occupancy_id,'user_id',p_user_id,'table_id',p_table_id);
  INSERT INTO public.seat_cashout_receipts
    (occupancy_id,user_id,table_id,seat_id,seat_number,receipt)
  VALUES(v_seat.occupancy_id,p_user_id,p_table_id,v_seat.id,v_seat.seat_number,v_receipt);
  RETURN v_receipt;
END;
$function$;

ALTER FUNCTION public.atomic_seat_cashout_locked(uuid, uuid, integer, text)
  SET statement_timeout = '10s';

REVOKE ALL ON FUNCTION public.atomic_seat_cashout_locked(uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Harden public.fn_sync_seat_first_player_count against RUNNING overwrites
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_sync_seat_first_player_count(p_tournament_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_table        uuid;
  v_seats        integer := 0;
  v_seat_first   boolean := false;
  v_is_spin      boolean := false;
  v_cap          integer := 0;
  v_variant      text := '';
  v_tourn_status text := '';
  v_book         jsonb;
BEGIN
  SELECT public.fn_ca_tournament_recorded_seat_first(t.id, true),
         t.format_contract = 'spin-v1',
         COALESCE(t.max_players, 0),
         COALESCE(t.variant, ''),
         upper(COALESCE(t.status::text, ''))
    INTO v_seat_first, v_is_spin, v_cap, v_variant, v_tourn_status
    FROM public.tournaments t
   WHERE t.id = p_tournament_id
   FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NOT COALESCE(v_seat_first,false) AND NOT COALESCE(v_is_spin,false)
     AND smarter_private.tournament_rebuy_lane_held(p_tournament_id,NULL) THEN
    RETURN NULL;
  END IF;

  -- @lifecycle-exclusive-lock: pre-existing seat-first table count sync lock on open tournament tables
  PERFORM tb.id
    FROM public.tables tb
   WHERE tb.tournament_id = p_tournament_id
     AND lower(COALESCE(tb.status, '')) <> 'closed'
   ORDER BY tb.id
   FOR UPDATE;

  -- @lifecycle-exclusive-lock: pre-existing seat-first table count sync lock on occupied table_seats
  PERFORM s.id
    FROM public.table_seats s
    JOIN public.tables tb ON tb.id = s.table_id
   WHERE tb.tournament_id = p_tournament_id
     AND lower(COALESCE(tb.status, '')) <> 'closed'
     AND s.left_at IS NULL
   ORDER BY s.table_id, s.seat_number, s.id
   FOR UPDATE OF s;

  v_table := public.fn_tournament_primary_table(p_tournament_id);

  IF v_table IS NULL THEN
    IF COALESCE(v_seat_first, false) THEN
      SELECT count(*) INTO v_seats
        FROM public.table_seats s
        JOIN public.tables tb ON tb.id = s.table_id
       WHERE tb.tournament_id = p_tournament_id
         AND s.left_at IS NULL;
      IF v_tourn_status IN ('ANNOUNCED', 'REGISTERING') THEN
        UPDATE public.tournaments SET current_players = v_seats
         WHERE id = p_tournament_id
           AND current_players IS DISTINCT FROM v_seats;
      END IF;
      RETURN v_seats;
    END IF;
    RETURN NULL;
  END IF;

  SELECT count(*) INTO v_seats
    FROM public.table_seats
   WHERE table_id = v_table AND left_at IS NULL;

  UPDATE public.tables SET current_players = v_seats
   WHERE id = v_table
     AND current_players IS DISTINCT FROM v_seats;

  IF COALESCE(v_seat_first, false) AND v_tourn_status IN ('ANNOUNCED', 'REGISTERING') THEN
    UPDATE public.tournaments SET current_players = v_seats
     WHERE id = p_tournament_id
       AND current_players IS DISTINCT FROM v_seats;
  END IF;

  IF v_is_spin AND v_cap > 0 AND v_seats >= v_cap
     AND NOT public.fn_poker_diamond_tournament(p_tournament_id) THEN
    v_book := public.fn_spin_book_entry(p_tournament_id);
    IF COALESCE((v_book->>'ok')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'paid third seat could not book Spin %: %',
        p_tournament_id,v_book USING ERRCODE = 'P0404';
    END IF;
  END IF;

  IF COALESCE(v_seat_first, false)
     AND v_cap > 0 AND v_seats >= v_cap THEN
    BEGIN
      PERFORM realtime.send(
        jsonb_build_object(
          'tournament_id', p_tournament_id,
          'variant', v_variant,
          'max_players', v_cap,
          'paid_seats', v_seats,
          'filled_at', now()
        ),
        'seat_first_ready',
        'seat_first',
        false
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING
        'fn_sync_seat_first_player_count: realtime.send failed for %: %',
        p_tournament_id, SQLERRM;
    END;
  END IF;

  RETURN v_seats;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_sync_seat_first_player_count(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. Idempotent canonical recovery of dark SNG 3d18c3e7-7a34-454b-a843-0288562f9fdd
-- -----------------------------------------------------------------------------
DO $recover_dark_sng_3d18c3e7$
DECLARE
  v_tourn_id uuid := '3d18c3e7-7a34-454b-a843-0288562f9fdd'::uuid;
  v_table_id uuid := '6cd1f886-07b9-42bb-9704-b9c87e4d78d9'::uuid;
  v_user_id  uuid := 'e55f038b-a62b-432a-857e-91ae61d42217'::uuid;
  v_gate     jsonb;
  v_assign   jsonb;
BEGIN
  IF to_regprocedure('public.fn_ca_lock_tournament_seat_acquisition(uuid,uuid,uuid)') IS NOT NULL
     AND to_regprocedure('public.fn_ca_assign_tournament_player_seat_locked(uuid,uuid,uuid,integer)') IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM public.tournaments t
         JOIN public.tables tb ON tb.tournament_id = t.id AND tb.id = v_table_id
         JOIN public.tournament_players tp ON tp.tournament_id = t.id AND tp.user_id = v_user_id
        WHERE t.id = v_tourn_id
          AND upper(COALESCE(t.status::text, '')) = 'RUNNING'
          AND COALESCE(tb.hands_dealt, 0) = 0
          AND tp.status::text = 'playing'
          AND COALESCE(tp.chips, 0) = 300
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.table_seats s
        WHERE s.table_id = v_table_id
          AND s.user_id = v_user_id
          AND s.left_at IS NULL
     ) THEN
    v_gate := public.fn_ca_lock_tournament_seat_acquisition(v_tourn_id, v_table_id, v_user_id);
    IF COALESCE((v_gate ->> 'ok')::boolean, false) IS TRUE THEN
      v_assign := public.fn_ca_assign_tournament_player_seat_locked(v_tourn_id, v_user_id, v_table_id, 1);
      IF COALESCE((v_assign ->> 'ok')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Dark SNG 3d18c3e7 canonical seat recovery failed: %', v_assign;
      END IF;

      UPDATE public.tournaments
         SET current_players = (
           SELECT count(*)::integer
             FROM public.tournament_players tp
            WHERE tp.tournament_id = v_tourn_id
              AND tp.status::text IN ('registered', 'playing')
         )
       WHERE id = v_tourn_id
         AND upper(COALESCE(status::text, '')) = 'RUNNING';

      IF to_regprocedure('public.fn_emit_tournament_manager_wake(uuid,text)') IS NOT NULL THEN
        PERFORM public.fn_emit_tournament_manager_wake(v_tourn_id, 'late_registration');
      ELSIF to_regclass('public.tournament_manager_wakes') IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock_shared(
          hashtextextended('ca:tournament-manager-wakes:v1:' || v_tourn_id::text, 0)
        );
        INSERT INTO public.tournament_manager_wakes (tournament_id, reason)
        VALUES (v_tourn_id, 'late_registration');
      END IF;
    END IF;
  END IF;
END;
$recover_dark_sng_3d18c3e7$;

-- -----------------------------------------------------------------------------
-- Mandatory in-transaction function probes (unwound via probe-unwind)
-- -----------------------------------------------------------------------------
-- @probe-for: public.atomic_seat_cashout_locked
DO $probe_atomic_seat_cashout$
BEGIN
  BEGIN
    PERFORM public.atomic_seat_cashout_locked(
      '00000000-0000-0000-0000-000000000000'::uuid,
      '00000000-0000-0000-0000-000000000000'::uuid,
      1,
      'voluntary'
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%Cannot cash out for another user%'
       AND SQLERRM NOT LIKE '%CASHOUT_TABLE_NOT_FOUND%' THEN
      RAISE;
    END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_atomic_seat_cashout$;

-- @probe-for: public.fn_sync_seat_first_player_count
DO $probe_sync_seat_first$
BEGIN
  PERFORM public.fn_sync_seat_first_player_count('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe_sync_seat_first$;

-- @live-proof: (pg_get_functiondef('public.atomic_seat_cashout_locked(uuid, uuid, integer, text)'::regprocedure) LIKE '%TOURNAMENT_PLAYER_STILL_ACTIVE%')
-- @live-proof: (pg_get_functiondef('public.fn_sync_seat_first_player_count(uuid)'::regprocedure) LIKE '%ANNOUNCED%')

COMMIT;
