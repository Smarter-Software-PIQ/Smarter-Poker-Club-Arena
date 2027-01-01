-- 20261228171800_lift_horse_heads_up_twenty_five_chip_limit.sql
--
-- @replaces-md5: public.fn_seat_horse_in_seat_first_game(uuid,uuid)=5e3c745d9de660475d3e9f2bd9be67c3
-- @live-proof: md5(pg_get_functiondef('public.fn_seat_horse_in_seat_first_game(uuid,uuid)'::regprocedure)) = 'e6e98fc7e819823808dfd7b444627ee1'
--
-- LIFT THE 25-CHIP HEADS-UP HORSE LIMIT (owner order, December 28, 2026).
--
-- Owner order December 28, 2026 11:12 Chicago: "ENABLE HORSES TO PLAY THE 50
-- AND 100 SPINS AND HEADS UP SIT N GO'S AGAIN. WE TURNED THIS OFF YESTERDAY,
-- ALLOW ALL HORSES THE ABILITY TO PLAY THIS AGAIN".
--
-- Removes the temporary horse_heads_up_limit IF block added by
-- 20261227222123_horses_play_heads_up_up_to_twenty_five_chips.sql while
-- preserving the 2-hour reservation budget scope installed by
-- 20261228044513_horse_reservation_budget_scopes_within_two_hours.sql and all
-- existing locks, status/finalization guards, and grants byte-for-byte.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_seat_horse_in_seat_first_game(uuid,uuid)'::regprocedure))
       <> '5e3c745d9de660475d3e9f2bd9be67c3' THEN
    RAISE EXCEPTION 'lift horse heads-up limit: the seat-first horse door changed; read it again'
      USING ERRCODE = '55000';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_seat_horse_in_seat_first_game(p_tournament_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_gate jsonb;
  v_status text;
  v_finalized boolean;
BEGIN
  v_gate:=public.fn_ca_lock_tournament_seat_acquisition(
    p_tournament_id,NULL,p_user_id);
  IF COALESCE((v_gate->>'ok')::boolean,false) IS NOT TRUE THEN
    RETURN v_gate;
  END IF;


  -- A horse's purchase choice, not a human/platform capacity rule. Four
  -- unresolved tournament promises are enough when their duration is unknown.
  -- Paid target entries/chairs are honoured without making another purchase.
  IF EXISTS (SELECT 1 FROM public.profiles h WHERE h.id=p_user_id AND h.is_horse IS TRUE)
     AND NOT EXISTS (
       SELECT 1 FROM public.tournament_players paid
        WHERE paid.user_id=p_user_id AND paid.tournament_id=p_tournament_id
          AND paid.status IN ('registered','playing')
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.table_seats paid_seat
         JOIN public.tables paid_table ON paid_table.id=paid_seat.table_id
        WHERE paid_seat.user_id=p_user_id AND paid_seat.left_at IS NULL
          AND paid_table.tournament_id=p_tournament_id
          AND paid_table.status <> 'closed'
          AND paid_seat.table_id=public.fn_tournament_primary_table(p_tournament_id)
     )
     AND (SELECT count(DISTINCT promise.tournament_id)
            FROM public.tournament_players promise
            JOIN public.tournaments promised ON promised.id=promise.tournament_id
           WHERE promise.user_id=p_user_id
             AND promise.status IN ('registered','playing')
             AND upper(COALESCE(promised.status,'')) NOT IN ('COMPLETING','COMPLETED','CANCELLED')
             AND (promised.start_time IS NULL OR promised.start_time <= clock_timestamp() + interval '2 hours')) >= 4 THEN
    RETURN jsonb_build_object('ok',false,'reason','horse_tournament_reservation_budget');
  END IF;

  -- The canonical parent lock serializes this decision with launch/finalization.
  -- Existing live-chair replay still reaches the original read-only delegate.
  -- Like the human door, only ANNOUNCED/REGISTERING may acquire a fresh chair;
  -- launch need not have finalized the entry pool. NULL/unknown status refuses.
  SELECT t.status,t.prize_pool_finalized INTO v_status,v_finalized
    FROM public.tournaments t WHERE t.id=p_tournament_id;
  IF NOT EXISTS (
       SELECT 1 FROM public.table_seats s
        WHERE s.table_id=public.fn_tournament_primary_table(p_tournament_id)
          AND s.user_id=p_user_id AND s.left_at IS NULL
     ) THEN
    IF (v_status IN ('ANNOUNCED','REGISTERING')) IS NOT TRUE THEN
      RETURN jsonb_build_object('ok',false,'reason','game_already_started');
    END IF;
    IF v_finalized IS TRUE THEN
      RETURN jsonb_build_object('ok',false,'reason','registration_closed');
    END IF;
  END IF;

  RETURN public.fn_seat_horse_in_seat_first_game_before_terminal_seat_gate(
    p_tournament_id,p_user_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_seat_horse_in_seat_first_game(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_seat_horse_in_seat_first_game(uuid,uuid) TO service_role;

-- The restored body runs once and is undone: an open heads-up game over 25
-- is no longer refused with horse_heads_up_limit.
-- @probe-for: public.fn_seat_horse_in_seat_first_game
DO $probe$
DECLARE v_game uuid; v_answer jsonb;
BEGIN
  SELECT t.id INTO v_game FROM public.tournaments t
   WHERE t.status='REGISTERING' AND t.max_players=2
     AND COALESCE(t.buy_in_amount,0)+COALESCE(t.buy_in_fee,0)>25 LIMIT 1;
  IF v_game IS NOT NULL THEN
    BEGIN
      v_answer:=public.fn_seat_horse_in_seat_first_game(v_game,gen_random_uuid());
      IF v_answer->>'reason' = 'horse_heads_up_limit' THEN
        RAISE EXCEPTION 'lift horse heads-up limit: the door still answered %', v_answer;
      END IF;
    EXCEPTION WHEN raise_exception THEN
      -- Reaching fn_lock_daily_mission_user proves the lifted limit no longer refuses >25 HU games.
      IF SQLERRM NOT LIKE 'Daily Missions profile not found%' THEN RAISE; END IF;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE v_def text;
BEGIN
  v_def := pg_get_functiondef('public.fn_seat_horse_in_seat_first_game(uuid,uuid)'::regprocedure);
  IF md5(v_def) <> 'e6e98fc7e819823808dfd7b444627ee1' THEN
    RAISE EXCEPTION 'lift horse heads-up limit: installed post-image md5 % did not match expected', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF position('horse_heads_up_limit' IN v_def) <> 0 THEN
    RAISE EXCEPTION 'lift horse heads-up limit: horse_heads_up_limit is still present'
      USING ERRCODE = '55000';
  END IF;
  IF position('interval ''2 hours''' IN v_def) = 0 THEN
    RAISE EXCEPTION 'lift horse heads-up limit: 2-hour reservation budget clause missing'
      USING ERRCODE = '55000';
  END IF;
END $post$;

COMMIT;
