-- A HORSE WITH A WAY IN LEAVES THE SATELLITE TO OTHERS (owner order, 2027-01-01).
--
-- WHAT WAS WRONG. In the eight days to January 1, 498 satellite wins were paid as
-- a spare ticket instead of a seat. 477 of them went to a Horse that already had a
-- way into that event: 375 held a seat or ticket when they entered, and 102 gained
-- one while playing two satellites into the same event at once. By January 1, 149
-- Horses held 210 unused tickets for the Sunday 200 Deep Stack, one of them six.
--
-- CAUSE. fn_register_horse_for_tournament holds the rules for what a Horse chooses
-- to buy (not too early, at most four promises). None of them asked what winning
-- this satellite would be worth to a Horse that is already in its event.
--
-- FIX, at that door, so every caller gets it. A Horse does not enter a satellite
-- while it holds a seat in the event, an unused ticket of its price, or a place in
-- another unfinished satellite into it. The engine offers the next Horse, as it
-- does for the door's other refusals. A person may enter as many as they like:
-- this is a Horse's own choice, not a rule about the game.
--
-- WHAT IT COSTS. 1,520 of the 8,679 entries in those eight days would have gone to
-- a different Horse. The union has 1,062 Horses and a satellite field is about 40.
--
-- periodic-work: none added.
-- @live-proof: (SELECT prosrc LIKE '%fn_ca_horse_has_a_way_in%' FROM pg_proc WHERE oid = 'public.fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_ca_horse_has_a_way_in(p_satellite_id uuid, p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.tournaments s
      JOIN public.tournaments target ON target.id = s.satellite_target_id
     WHERE s.id = p_satellite_id
       AND (EXISTS (
              SELECT 1 FROM public.tournament_players seat
               WHERE seat.tournament_id = target.id AND seat.user_id = p_user_id
                 AND seat.status IN ('registered', 'playing'))
         OR EXISTS (
              SELECT 1 FROM public.tournament_tickets tk
               WHERE tk.holder_id = p_user_id AND tk.status = 'issued'
                 AND tk.redemption_mode = 'tournament_entry_only'
                 AND tk.value = round(COALESCE(target.buy_in_amount, 0) + COALESCE(target.buy_in_fee, 0), 2)
                 AND COALESCE(public.fn_poker_diamond_tournament(tk.source_satellite_id), false)
                     = COALESCE(public.fn_poker_diamond_tournament(target.id), false))
         OR EXISTS (
              SELECT 1 FROM public.tournament_players other
                JOIN public.tournaments o ON o.id = other.tournament_id
               WHERE other.user_id = p_user_id AND other.status IN ('registered', 'playing')
                 AND o.satellite_target_id = target.id AND o.id <> s.id
                 AND upper(COALESCE(o.status, '')) NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED'))));
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_horse_has_a_way_in(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_has_a_way_in(uuid, uuid) TO service_role;

DO $patch$
DECLARE
  v_fn constant regprocedure := 'public.fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure;
  v_anchor constant text := $a$  -- A horse's purchase choice, not a human/platform capacity rule. Four$a$;
  v_rule constant text := $r$  -- A horse's purchase choice too (owner 2027-01-01): it leaves a satellite to
  -- others while it already has a way into that satellite's event.
  IF EXISTS (SELECT 1 FROM public.profiles h WHERE h.id=p_user_id AND h.is_horse IS TRUE)
     AND NOT EXISTS (
       SELECT 1 FROM public.tournament_players paid
        WHERE paid.user_id=p_user_id AND paid.tournament_id=p_tournament_id
          AND paid.status IN ('registered','playing')
     )
     AND public.fn_ca_horse_has_a_way_in(p_tournament_id,p_user_id) THEN
    RETURN jsonb_build_object('ok',false,'reason','horse_already_has_a_way_in');
  END IF;

$r$;
  v_src text;
  v_meta text;
BEGIN
  SELECT p.prosrc, format('%s|%s|%s|%s|%s', p.proowner::regrole, p.proacl, p.proconfig, p.prosecdef, p.provolatile)
    INTO v_src, v_meta FROM pg_proc p WHERE p.oid = v_fn;
  IF (length(v_src) - length(replace(v_src, v_anchor, ''))) / length(v_anchor) <> 1
     OR v_src LIKE '%fn_ca_horse_has_a_way_in%' THEN
    RAISE EXCEPTION 'HORSE_ENTRY_DOOR_CHANGED: read it again';
  END IF;
  EXECUTE replace(pg_get_functiondef(v_fn), v_anchor, v_rule || v_anchor);
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p WHERE p.oid = v_fn AND p.prosrc = replace(v_src, v_anchor, v_rule || v_anchor)
       AND format('%s|%s|%s|%s|%s', p.proowner::regrole, p.proacl, p.proconfig, p.prosecdef, p.provolatile) = v_meta
  ) THEN
    RAISE EXCEPTION 'HORSE_ENTRY_RULE_DID_NOT_LAND';
  END IF;
END
$patch$;

COMMIT;
