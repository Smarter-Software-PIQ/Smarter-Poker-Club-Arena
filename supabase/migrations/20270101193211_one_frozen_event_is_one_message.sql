-- 20270101193211_one_frozen_event_is_one_message.sql
--
-- ONE FROZEN EVENT IS ONE MESSAGE (frozen tables lane, 2027-01-01).
--
-- WHAT WAS TRUE. The freeze rehearsal stops a knockout and a hand of one
-- tournament and restarts the engine. The owner then gets TABLE STOPPED DEALING
-- at 8:06 PM and TOURNAMENT IS FROZEN for the same tournament 61 seconds later.
-- Every limit of the owner route counts the pages of one kind. A stopped table
-- is kind 'dealing', an unrecorded knockout 'tournament_frozen' and an unsaved
-- hand 'settlement_blocked', so none of them sees what the others already said.
--
-- WHAT THIS CHANGES (one function, read only; no chips, seats or tournaments).
-- smarter_private.ca_owner_games_may_page is the one place that decides whether
-- a page about a game may go out. It now also reads the other two kinds: a game
-- told about as one of the three in the last 30 minutes is not told about again
-- as another. After 30 minutes an event that is still frozen is said again, as
-- before. Another event, a late start, a stop of the whole floor and the cash
-- tables of a blocked settlement are other problems and page as they did.
-- The alert row itself is always recorded for the agents.
--
-- Messenger: this file sends nothing.
--
-- @replaces-md5: smarter_private.ca_owner_games_may_page(text,text[],timestamp with time zone,interval,interval)=12189cc25d6d33e2225487bf387dd406
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_owner_games_may_page(text,text[],timestamp with time zone,interval,interval)'::regprocedure)) = 'b28f7674fc9888f8e0dba7659ee8a1f0'
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.ca_owner_games_may_page(text,text[],timestamp with time zone,interval,interval)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.ca_owner_games_may_page(text,text[],timestamp with time zone,interval,interval)'::regprocedure))
     IS DISTINCT FROM '12189cc25d6d33e2225487bf387dd406' THEN
    RAISE EXCEPTION 'ONE_FROZEN_EVENT_IS_ONE_MESSAGE_20270101: pre-image drift';
  END IF;
END
$pre$;

-- May a page about these games go out now? Any one game that may is enough.
-- No games: every page of the kind counts. The same game is said again after
-- p_repeat, or sooner once it has raised no alert for p_quiet.
-- ONE_FROZEN_EVENT_IS_ONE_MESSAGE_20270101: a stopped table, a knockout that is
-- not recorded and a hand that is not saved are one frozen event seen three
-- ways. A game told about as one of them is not told about again as another for
-- 30 minutes. A late start, a whole floor and cash tables are other problems.
CREATE OR REPLACE FUNCTION smarter_private.ca_owner_games_may_page(
  p_kind text, p_keys text[], p_now timestamptz, p_repeat interval DEFAULT interval '30 minutes', p_quiet interval DEFAULT NULL)
 RETURNS TABLE(may_page boolean, told_before boolean, pages integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH counted AS (
    SELECT p.subject_keys, p.paged_at, p.all_clear_at
      FROM smarter_private.ca_owner_pages p
     WHERE p.kind = p_kind AND p.paged_at > p_now - interval '24 hours'
       -- A page about a tournament that was already over was false.
       AND NOT EXISTS (SELECT 1 FROM public.tournaments t
                        WHERE t.id = p.tournament_id AND t.status IN ('COMPLETED', 'CANCELLED') AND t.ended_at <= p.paged_at)
  ), games AS (
    SELECT k.key, count(c.paged_at)::integer AS pages, max(c.paged_at) AS last_paged_at,
           (array_agg(c.all_clear_at ORDER BY c.paged_at DESC))[1] AS told_it_ended_at
      FROM unnest(CASE WHEN COALESCE(cardinality(p_keys), 0) = 0 THEN ARRAY[NULL::text] ELSE p_keys END) AS k(key)
      LEFT JOIN counted c ON k.key IS NULL OR k.key = ANY (c.subject_keys)
     GROUP BY k.key
  ), told_another_way AS (
    SELECT DISTINCT split_part(s.key, ':', 2) AS game
      FROM smarter_private.ca_owner_pages p
     CROSS JOIN LATERAL unnest(p.subject_keys || COALESCE(p.games, '{}')) AS s(key)
     WHERE p_kind IN ('tournament_frozen', 'dealing', 'settlement_blocked')
       AND p.kind IN ('tournament_frozen', 'dealing', 'settlement_blocked') AND p.kind <> p_kind
       AND p.paged_at > p_now - interval '30 minutes' AND p.all_clear_at IS NULL
       AND s.key = p.kind || ':' || split_part(s.key, ':', 2)
       AND pg_input_is_valid(split_part(s.key, ':', 2), 'uuid')
  )
  SELECT bool_or(a.game IS NULL
                 AND (g.last_paged_at IS NULL
                      OR ((p_now - g.last_paged_at >= p_repeat OR g.told_it_ended_at IS NOT NULL
                           OR COALESCE(p_now - greatest(g.last_paged_at, f.last_firing_at) >= p_quiet, false))
                          AND NOT (g.pages >= 3 AND p_now - g.last_paged_at < interval '6 hours')))),
         bool_and(g.last_paged_at IS NOT NULL OR a.game IS NOT NULL),
         max(g.pages)
    FROM games g
    LEFT JOIN told_another_way a ON g.key = p_kind || ':' || a.game
    LEFT JOIN smarter_private.ca_owner_game_firings f ON f.kind = p_kind AND f.game = g.key;
$function$;
REVOKE ALL ON FUNCTION smarter_private.ca_owner_games_may_page(text, text[], timestamptz, interval, interval) FROM PUBLIC, anon, authenticated;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.ca_owner_games_may_page(text,text[],timestamp with time zone,interval,interval)'::regprocedure))
     IS DISTINCT FROM 'b28f7674fc9888f8e0dba7659ee8a1f0' THEN
    RAISE EXCEPTION 'ONE_FROZEN_EVENT_IS_ONE_MESSAGE_20270101: post-image drift';
  END IF;
END
$post$;

COMMIT;
