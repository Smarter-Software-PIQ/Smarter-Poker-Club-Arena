-- 20261226145648_a_waiting_list_join_wakes_its_game
--
-- @replaces-md5: public.fn_cash_game_waitlist_broadcast()=19950c283dfc58196a2e03cc967e66c1
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_cash_game_waitlist_broadcast()'::regprocedure)) = 'a30c93a813f788d1577aaccf0a606dcd'
--
-- WHAT WAS WRONG. A player who joined a cash game's waiting list waited for the
-- engine's next pass over every game (5 to 12 seconds apart): a median of 6 to 8
-- seconds to be offered a seat, December 12 to 26. Nothing told the engine. The
-- offer was then written inside that pass, one transaction for every game, so it
-- reached the phone only when the last game was done, 2.7 seconds later.
--
-- WHAT THIS CHANGES. The trigger that already tells browsers the list changed also
-- tells the engine who to look at: one private message, {game_id}, on the
-- engine-only topic it already reads (20261205191347), when a row starts waiting.
-- The engine then ticks that one game (38 ms on average). About 470 rows a day.
-- An engine that does not know the event ignores it and keeps its pass, so either
-- side may ship first. The message is still a courtesy: it never refuses a join.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_cash_game_waitlist_broadcast()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  PERFORM realtime.send(
    jsonb_build_object('game_id', coalesce(NEW.game_id, OLD.game_id)),
    'changed', 'cash-game-waitlist', false);
  -- The engine ticks this game now instead of on its next pass (2026-12-26).
  IF TG_OP <> 'DELETE' AND NEW.status = 'waiting' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'waiting') THEN
    PERFORM realtime.send(jsonb_build_object('game_id', NEW.game_id),
      'ca_cash_game_waitlist_joined', 'engine:change-feed', true);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- A broadcast is a courtesy; it never refuses the list write itself.
  RETURN NULL;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.fn_cash_game_waitlist_broadcast() FROM PUBLIC, anon, authenticated;

DO $check$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_game_waitlist_broadcast()'::regprocedure)) <> 'a30c93a813f788d1577aaccf0a606dcd' THEN
    RAISE EXCEPTION 'fn_cash_game_waitlist_broadcast did not become the expected body' USING ERRCODE = '55000';
  END IF;
END;
$check$;

COMMIT;
