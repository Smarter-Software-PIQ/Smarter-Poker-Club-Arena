-- 20261227222123_horses_sit_out_heads_up_matches_over_ten_chips.sql
--
-- @replaces-md5: public.fn_seat_horse_in_seat_first_game(uuid,uuid)=9d38f6dfaba3c3c04d19fef4358bac06
-- @live-proof: position('horse_heads_up_limit' IN pg_get_functiondef('public.fn_seat_horse_in_seat_first_game(uuid,uuid)'::regprocedure)) > 0
--
-- HORSES SIT OUT HEADS-UP MATCHES OVER 10 CHIPS (owner order, December 27, 2026).
--
-- Dan, 16:15 Chicago: "SHUT OFF ALL HORSES FROM PLAYING ANY HEADS UP MATCHES
-- OVER 10 CHIPS UNTIL THE FIXES FOR RICK ARE IN AND WORKING", then "MAKE THAT
-- HAPPEN NOW! NOT IN AN HOUR, BUT NOW".
--
-- Every horse, a Play Again rematch included, buys a seat in a seat-first game
-- through fn_seat_horse_in_seat_first_game. It now answers horse_heads_up_limit
-- for a two-seat game whose whole price (fee included) is over 10. Nothing else
-- about the door changes, and no money path is added.
--
-- ALREADY LIVE. At the owner's order this door was installed directly at
-- 16:21:38 Chicago with the documented one-transaction override (recorded in
-- ca_break_window_migration_overrides). This file is that change: installing it
-- writes the identical door again and records the version. It therefore accepts
-- the door from before the order or its own.
--
-- TEMPORARY, and not a precedent for CLAUDE.md 10.5. When the heads-up fixes for
-- Rick0461 are live and proven, delete the first IF block of the function and
-- tests/horses-sit-out-heads-up-over-ten.law.test.ts in one pull request.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  -- The door as it stood before this file, or this file's own door (it was
  -- installed at the owner's order before it was merged).
  IF md5(pg_get_functiondef('public.fn_seat_horse_in_seat_first_game(uuid,uuid)'::regprocedure))
       <> '4d1b39d73009691be55fa433b14c435e'
     AND position('horse_heads_up_limit' IN
       pg_get_functiondef('public.fn_seat_horse_in_seat_first_game(uuid,uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'horse heads-up limit: the seat-first horse door changed; read it again'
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
  -- OWNER ORDER December 27, 2026: no horse plays a heads-up match over 10 chips
  -- (fee included) until the heads-up fixes for Rick0461 are in and working.
  -- Read before the platform-wide lock below. A horse already in its chair
  -- still reaches the replay answer. Lifting it: delete this one IF block.
  IF EXISTS (
       SELECT 1 FROM public.tournaments t
        WHERE t.id=p_tournament_id AND t.max_players=2
          AND COALESCE(t.buy_in_amount,0)+COALESCE(t.buy_in_fee,0)>10
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.table_seats s
        WHERE s.table_id=public.fn_tournament_primary_table(p_tournament_id)
          AND s.user_id=p_user_id AND s.left_at IS NULL
     ) THEN
    RETURN jsonb_build_object('ok',false,'reason','horse_heads_up_limit');
  END IF;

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
             AND upper(COALESCE(promised.status,'')) NOT IN ('COMPLETING','COMPLETED','CANCELLED')) >= 4 THEN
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

-- The new body runs once and is undone: an open heads-up game over 10 answers
-- the refusal before any lock. A copy with no such game runs the same body on
-- an id that names nothing.
-- @probe-for: public.fn_seat_horse_in_seat_first_game
DO $probe$
DECLARE v_game uuid; v_answer jsonb;
BEGIN
  SELECT t.id INTO v_game FROM public.tournaments t
   WHERE t.max_players=2 AND t.status='REGISTERING'
     AND COALESCE(t.buy_in_amount,0)+COALESCE(t.buy_in_fee,0)>10 LIMIT 1;
  v_answer:=public.fn_seat_horse_in_seat_first_game(
    COALESCE(v_game,gen_random_uuid()),gen_random_uuid());
  IF v_game IS NOT NULL AND v_answer->>'reason' IS DISTINCT FROM 'horse_heads_up_limit' THEN
    RAISE EXCEPTION 'horse heads-up limit: the door answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_seat_horse_in_seat_first_game(uuid,uuid)'::regprocedure))
       <> '9d38f6dfaba3c3c04d19fef4358bac06' THEN
    RAISE EXCEPTION 'horse heads-up limit: the installed door is not the one in this file'
      USING ERRCODE = '55000';
  END IF;
END $post$;

COMMIT;
