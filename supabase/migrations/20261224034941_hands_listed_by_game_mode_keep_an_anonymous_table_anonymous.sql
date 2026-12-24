-- 20261224034941_hands_listed_by_game_mode_keep_an_anonymous_table_anonymous.sql
--
-- WHAT WAS WRONG. A hand from an anonymous table is read through
-- fn_ca_hand_for_viewer, which replaces every other seat's account id with an
-- alias. ca_own_hand_history_by_club does that since 2026-12-08. Its sibling
-- ca_own_hand_history_separated_by_club, which the cash and tournament tabs
-- call, was missed: it returned the row as stored, with the real ids.
--
-- WHO WAS EXPOSED. None of the last 5,000 hands (read 2026-12-24) came from an
-- anonymous table, so this closes the gap before such a table is dealt.
--
-- WHAT THIS CHANGES. The page of hands is chosen first, exactly as before, then
-- each row is read through fn_ca_hand_for_viewer. A hand from any other table
-- comes back unchanged. Same rows, same order, same rights.
--
-- LOCKS: none on a table. MONEY: none moves.
-- ROLLBACK: a new migration with the pre-image body.
--
-- @replaces-md5: public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text)=d460ee5aaad761050f9a3074a04849d0
-- @live-proof: position('fn_ca_hand_for_viewer' in pg_get_functiondef('public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text)'::regprocedure)) <> 'd460ee5aaad761050f9a3074a04849d0' THEN
    RAISE EXCEPTION 'pre-image moved: public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text)';
  END IF;
END $pin$;

CREATE OR REPLACE FUNCTION public.ca_own_hand_history_separated_by_club(p_club_id uuid, p_table_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_game_mode text DEFAULT 'cash'::text)
 RETURNS TABLE(hand jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE v_user uuid := auth.uid();
BEGIN
  IF p_game_mode IS NULL OR p_game_mode NOT IN ('cash','tournament') THEN
    RAISE EXCEPTION 'invalid stats game mode' USING ERRCODE='22023';
  END IF;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'ca_own_hand_history_by_club requires authentication' USING ERRCODE='42501';
  END IF;
  IF p_club_id IS NULL THEN
    RAISE EXCEPTION 'ca_own_hand_history_by_club requires a club' USING ERRCODE='22023';
  END IF;
  IF COALESCE((public.fn_poker_arena_context(p_club_id::text)->>'member')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'not authorized for hand-history club' USING ERRCODE='42501';
  END IF;

  RETURN QUERY
  SELECT jsonb_build_object(
      'id',h.id,
      'created_at',h.created_at,
      'started_at',h.started_at,
      'table_id',h.table_id,
      'tournament_id',h.tournament_id,
      'hand_number',h.hand_number,
      'pot_size',h.pot_size,
      'community_cards',h.community_cards,
      'community_cards2',h.community_cards2,
      'community_cards3',h.community_cards3,
      'rit_boards',h.rit_boards,
      'players',h.players,
      'actions',h.actions,
      'winners',h.winners,
      'winners_by_board',h.winners_by_board,
      'game_variant',h.game_variant,
      'small_blind',h.small_blind,
      'big_blind',h.big_blind,
      'rake_amount',h.rake_amount,
      'bbj_amount',h.bbj_amount,
      'button_seat',h.button_seat,
      -- This is the same participant-visible showdown-only field selected by
      -- the prior query; private folded cards remain only in own fact rows.
      'hole_cards',h.hole_cards,
      'showdown',h.showdown,
      'pots',h.pots,
      'bomb_pot',h.bomb_pot,
      'kill_pot',h.kill_pot
    ) AS hand
    -- 20261224034941: the page is chosen first, then each row is read through
    -- fn_ca_hand_for_viewer, as ca_own_hand_history_by_club already does.
    FROM (
      SELECT v.*
        FROM (
          SELECT hh AS row, hh.hand_number
            FROM public.hand_history hh
           WHERE (hh.tournament_id IS NULL)=(p_game_mode='cash')
             AND (p_table_id IS NULL OR hh.table_id=p_table_id)
             AND EXISTS (
               SELECT 1
                 FROM public.ca_hand_facts f
                WHERE f.hand_id=hh.id
                  AND f.user_id=v_user
                  AND f.club_id=p_club_id
             )
           ORDER BY hh.hand_number DESC
           LIMIT LEAST(GREATEST(COALESCE(p_limit,50),1),200)
          OFFSET LEAST(GREATEST(COALESCE(p_offset,0),0),1000000)
        ) p
        CROSS JOIN LATERAL public.fn_ca_hand_for_viewer(p.row) v
    ) h
   ORDER BY h.hand_number DESC;
END
$function$;

REVOKE ALL ON FUNCTION public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text) TO authenticated, service_role;

-- @probe-for: public.ca_own_hand_history_separated_by_club
DO $probe$
DECLARE v_sub text := gen_random_uuid()::text;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', v_sub)::text, true);
  BEGIN
    PERFORM * FROM public.ca_own_hand_history_separated_by_club(gen_random_uuid(), NULL, 1, 0, 'cash');
    RAISE EXCEPTION 'a stranger read a club archive';
  EXCEPTION WHEN insufficient_privilege OR invalid_authorization_specification THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.ca_own_hand_history_separated_by_club(uuid,uuid,integer,integer,text)','bbd32ce6974b9d842b584ab598219bb1')
  ) AS installed(signature,post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'Post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;
COMMIT;
