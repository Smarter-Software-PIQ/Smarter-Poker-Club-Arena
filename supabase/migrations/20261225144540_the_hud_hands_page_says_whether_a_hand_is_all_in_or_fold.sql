-- 20261225144540_the_hud_hands_page_says_whether_a_hand_is_all_in_or_fold.sql
-- @live-proof: (SELECT pg_get_functiondef('public.fn_opponent_hud_hands_page_v2(timestamp with time zone,uuid,timestamp with time zone,integer)'::regprocedure) LIKE '%''allInOrFold'', a->''publicNode''->''allInOrFold''%' AND pg_get_functiondef('public.fn_opponent_hud_hands_page_v3(timestamp with time zone,uuid,timestamp with time zone,integer,text)'::regprocedure) LIKE '%''allInOrFold'', a->''publicNode''->''allInOrFold''%')
--
-- THE HUD HANDS PAGE SAYS WHETHER A HAND IS ALL-IN-OR-FOLD (PLO lane worker rejam38, lead-26, 2026-12-25).
--
-- ROOT CAUSE (docs/horse-root-causes.d/a-players-own-shown-re-jams-were-kept-nowhere.md). The lifetime profile now
-- keeps each player's SHOWN preflop re-jams in Hold'em tournaments (server/src/engine/opponentHud/ShownJamRecord.ts;
-- record only, nothing reads it to decide). In an All-In-Or-Fold event every raise is all in, so its hands are not
-- re-jams and are kept out. A hand says which it is in ONE place, the public node of each action
-- (actions[].publicNode.allInOrFold), and the hands page the store's catch-up and rebuild read builds each node from
-- four named keys (pot, toCall, currentBet, the actor's own seat row): the flag never reached the store. The live
-- update (the accepted row itself) carried it and the catch-up did not, so the two would have counted differently.
--
-- WHAT THIS CHANGES: fn_opponent_hud_hands_page_v2 and fn_opponent_hud_hands_page_v3 return one more key inside each
-- action's publicNode, 'allInOrFold', copied from the stored node. Each body below is the function AS INSTALLED in
-- production on 2026-12-25 (pg_get_functiondef, read-only, by this lane) with that ONE line added and nothing else
-- changed: same signature, same return type, same rows, same order, same PUBLIC FIELDS ONLY rule (each player is
-- seat, userId and stack; the only cards returned are the holdings an unmucked showdown revealed), same
-- service_role-only EXECUTE. jsonb_strip_nulls (already there) drops the key on a hand whose node does not hold it,
-- so a hand recorded before the node carried the flag is returned exactly as today.
-- fn_opponent_hud_hands_page (the first page: no showdown reveal, read by the player HUD's catch-up) is NOT touched.
--
-- NO HORSE DECISION CHANGES and no reader breaks: every reader of these pages takes pot, toCall, currentBet and the
-- seat row from the node by name and ignores other keys (OpponentHudProfile.handRecordOfFamily). The record's writer
-- counts a hand only when the node says allInOrFold = false; a page without the key (an engine released before this
-- migration is installed, or a rollback of it) adds nothing to the record: it undercounts, it never miscounts.
--
-- COST: two CREATE OR REPLACE of STABLE plpgsql service functions; no table, no index, no row, no lock on
-- hand_history. One more small key per action in a page the store reads at boot catch-up and the nightly rebuild.
-- ROLLBACK: re-create the two functions without the added line (the bodies of 20261207233002 and 20261225070342).
BEGIN;
SET LOCAL lock_timeout = '3s';

-- fn_opponent_hud_hands_page_v2: as installed, 'allInOrFold' added to the node.
CREATE OR REPLACE FUNCTION public.fn_opponent_hud_hands_page_v2(p_after_at timestamp with time zone, p_after_id uuid, p_until timestamp with time zone, p_limit integer)
 RETURNS TABLE(id uuid, created_at timestamp with time zone, ended_at timestamp with time zone, game_variant text, tournament_id uuid, big_blind numeric, button_seat smallint, bomb_pot jsonb, community_cards text[], community_cards2 text[], rit_boards jsonb, showdown jsonb, winners jsonb, players jsonb, actions jsonb, public_memory_domain jsonb, showdown_reveal jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_limit NOT BETWEEN 1 AND 2000 THEN RETURN; END IF;
  RETURN QUERY
  SELECT h.id, h.created_at, h.ended_at, h.game_variant, h.tournament_id, h.big_blind, h.button_seat,
    h.bomb_pot, h.community_cards, h.community_cards2, h.rit_boards, h.showdown, h.winners,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('seat', p->'seat', 'userId', p->'userId', 'stack', p->'stack')),
       '[]'::jsonb) FROM jsonb_array_elements(h.players) p),
    (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'seat', a->'seat', 'userId', a->'userId', 'action', a->'action', 'amount', a->'amount', 'stage', a->'stage',
        'dead', a->'dead',
        'publicNode', CASE WHEN a ? 'publicNode' THEN jsonb_build_object(
            'pot', a->'publicNode'->'pot', 'toCall', a->'publicNode'->'toCall',
            'currentBet', a->'publicNode'->'currentBet',
            'allInOrFold', a->'publicNode'->'allInOrFold',
            'seats', (SELECT coalesce(jsonb_agg(s), '[]'::jsonb) FROM jsonb_array_elements(a->'publicNode'->'seats') s
                       WHERE (s->>0)::int = (a->>'seat')::int)) END)) ORDER BY o), '[]'::jsonb)
       FROM jsonb_array_elements(h.actions) WITH ORDINALITY AS x(a, o)),
    h.public_memory_domain,
    (SELECT jsonb_object_agg(e->>'user_id', h.hole_cards -> (e->>'user_id'))
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.showdown) = 'array' THEN h.showdown ELSE '[]'::jsonb END) e
      WHERE e->>'mucked' = 'false'
        AND jsonb_typeof(h.hole_cards) = 'object'
        AND jsonb_typeof(h.hole_cards -> (e->>'user_id')) = 'array')
  FROM public.hand_history h
  WHERE h.game_variant IN ('plo4','plo5','nlh')
    AND h.created_at >= p_after_at
    AND (h.created_at > p_after_at OR (h.created_at = p_after_at AND h.id > p_after_id))
    AND h.created_at <= p_until
  ORDER BY h.created_at, h.id
  LIMIT p_limit;
END $function$;
REVOKE ALL ON FUNCTION public.fn_opponent_hud_hands_page_v2(timestamp with time zone, uuid, timestamp with time zone, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_opponent_hud_hands_page_v2(timestamp with time zone, uuid, timestamp with time zone, integer) TO service_role;

-- @probe-for: public.fn_opponent_hud_hands_page_v2
-- Runs the new body once (the last five minutes' hands, at most 5, by the created_at index), always undone.
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_opponent_hud_hands_page_v2(now() - interval '5 minutes', '00000000-0000-0000-0000-000000000000'::uuid, now(), 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- fn_opponent_hud_hands_page_v3: as installed, 'allInOrFold' added to the node.
CREATE OR REPLACE FUNCTION public.fn_opponent_hud_hands_page_v3(p_after_at timestamp with time zone, p_after_id uuid, p_until timestamp with time zone, p_limit integer, p_family text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, created_at timestamp with time zone, ended_at timestamp with time zone, game_variant text, tournament_id uuid, big_blind numeric, button_seat smallint, bomb_pot jsonb, community_cards text[], community_cards2 text[], rit_boards jsonb, showdown jsonb, winners jsonb, players jsonb, actions jsonb, public_memory_domain jsonb, showdown_reveal jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_limit NOT BETWEEN 1 AND 2000 THEN RETURN; END IF;
  RETURN QUERY
  SELECT h.id, h.created_at, h.ended_at, h.game_variant, h.tournament_id, h.big_blind, h.button_seat,
    h.bomb_pot, h.community_cards, h.community_cards2, h.rit_boards, h.showdown, h.winners,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('seat', p->'seat', 'userId', p->'userId', 'stack', p->'stack')),
       '[]'::jsonb) FROM jsonb_array_elements(h.players) p),
    (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'seat', a->'seat', 'userId', a->'userId', 'action', a->'action', 'amount', a->'amount', 'stage', a->'stage',
        'dead', a->'dead',
        'publicNode', CASE WHEN a ? 'publicNode' THEN jsonb_build_object(
            'pot', a->'publicNode'->'pot', 'toCall', a->'publicNode'->'toCall',
            'currentBet', a->'publicNode'->'currentBet',
            'allInOrFold', a->'publicNode'->'allInOrFold',
            'seats', (SELECT coalesce(jsonb_agg(s), '[]'::jsonb) FROM jsonb_array_elements(a->'publicNode'->'seats') s
                       WHERE (s->>0)::int = (a->>'seat')::int)) END)) ORDER BY o), '[]'::jsonb)
       FROM jsonb_array_elements(h.actions) WITH ORDINALITY AS x(a, o)),
    h.public_memory_domain,
    (SELECT jsonb_object_agg(e->>'user_id', h.hole_cards -> (e->>'user_id'))
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.showdown) = 'array' THEN h.showdown ELSE '[]'::jsonb END) e
      WHERE e->>'mucked' = 'false'
        AND jsonb_typeof(h.hole_cards) = 'object'
        AND jsonb_typeof(h.hole_cards -> (e->>'user_id')) = 'array')
  FROM public.hand_history h
  WHERE h.game_variant IN ('plo4','plo5','nlh','plo6')
    AND (p_family IS NULL OR h.game_variant = p_family)
    AND h.created_at >= p_after_at
    AND (h.created_at > p_after_at OR (h.created_at = p_after_at AND h.id > p_after_id))
    AND h.created_at <= p_until
  ORDER BY h.created_at, h.id
  LIMIT p_limit;
END $function$;
REVOKE ALL ON FUNCTION public.fn_opponent_hud_hands_page_v3(timestamp with time zone, uuid, timestamp with time zone, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_opponent_hud_hands_page_v3(timestamp with time zone, uuid, timestamp with time zone, integer, text) TO service_role;

-- @probe-for: public.fn_opponent_hud_hands_page_v3
-- Runs the new body once (the last five minutes' hands, at most 5, by the created_at index), always undone.
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_opponent_hud_hands_page_v3(now() - interval '5 minutes', '00000000-0000-0000-0000-000000000000'::uuid, now(), 5);
  PERFORM count(*) FROM public.fn_opponent_hud_hands_page_v3(now() - interval '5 minutes', '00000000-0000-0000-0000-000000000000'::uuid, now(), 5, 'nlh');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
