-- 20261222151911_hub_my_games_and_switches.sql
--
-- AFFECTS: public.hub_feature_switches (new), public.hub_my_games(uuid) (new).
-- No existing table, policy, function or row changes.
--
-- WHY: The World Hub never said whether a game was running, so a player had to
-- open Poker Arena, their club and its lobby to find out. And no newer Hub
-- feature could be turned off without a release.
--
-- HOW: hub_my_games answers for one player's most recent club: the seat they
-- still hold, tables running, open seats by the lobby's own definition
-- (fn_cash_game_open_seats) and the next free buy. Tables are looked up per
-- game; joined the other way the planner walks every table ever opened (262 ms
-- against 14 ms, measured on live data). Both objects are service-only: the Hub
-- passes the account it verified, and no browser can ask about another player.
--
-- @live-proof: to_regclass('public.hub_feature_switches') IS NOT NULL AND to_regprocedure('public.hub_my_games(uuid)') IS NOT NULL

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE public.hub_feature_switches (
  feature    text PRIMARY KEY CHECK (feature ~ '^[a-z-]{2,32}$'),
  enabled    boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
ALTER TABLE public.hub_feature_switches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hub_feature_switches FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.hub_feature_switches TO service_role;

CREATE FUNCTION public.hub_my_games(p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  WITH mine AS MATERIALIZED (
    SELECT c.id, c.name
      FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
     WHERE m.user_id = p_user_id AND m.membership_lifecycle_status = 'active'
       AND m.status IN ('active','approved') AND c.status = 'active'
     ORDER BY m.last_active DESC NULLS LAST, m.joined_at DESC NULLS LAST, c.id
     LIMIT 1
  ), unions AS MATERIALIZED (
    SELECT uc.union_id FROM public.union_clubs uc JOIN mine ON mine.id = uc.club_id
  ), games AS MATERIALIZED (
    SELECT g.id FROM public.cash_games g
     WHERE g.enabled AND g.state = 'live'
       AND (g.club_id IN (SELECT id FROM mine) OR g.union_id IN (SELECT union_id FROM unions))
  ), running AS (
    SELECT count(*) AS tables, coalesce(sum(t.open), 0) AS seats
      FROM games g CROSS JOIN LATERAL (
        SELECT public.fn_cash_game_open_seats(t.id) AS open FROM public.tables t
         WHERE t.cluster_id = g.id AND coalesce(t.is_deleted, false) = false
           AND coalesce(t.lifecycle, '') <> 'closed'
        OFFSET 0
      ) t
  ), seat AS (
    SELECT t.id, t.name FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
     WHERE s.user_id = p_user_id AND s.left_at IS NULL AND NOT coalesce(s.leave_pending, false)
       AND coalesce(t.is_deleted, false) = false AND coalesce(t.lifecycle, '') <> 'closed'
     ORDER BY s.joined_at DESC NULLS LAST LIMIT 1
  ), free_buy AS (
    SELECT t.id, t.name, t.start_time FROM public.tournaments t
     WHERE t.status = 'REGISTERING' AND t.tournament_type = 'MTT' AND t.free_buy
       AND coalesce(t.is_private, false) = false AND coalesce(t.is_vip_only, false) = false
       AND t.start_time BETWEEN statement_timestamp() AND statement_timestamp() + interval '1 day'
       AND (t.club_id IN (SELECT id FROM mine) OR t.union_id IN (SELECT union_id FROM unions))
     ORDER BY t.start_time LIMIT 1
  )
  SELECT jsonb_build_object(
    'club',    (SELECT jsonb_build_object('id', id, 'name', name) FROM mine),
    'tables',  (SELECT tables FROM running),
    'seats',   (SELECT seats FROM running),
    'seat',    (SELECT jsonb_build_object('id', id, 'name', name) FROM seat),
    'freeBuy', (SELECT jsonb_build_object('id', id, 'name', name, 'startsAt', start_time) FROM free_buy));
$fn$;
REVOKE ALL ON FUNCTION public.hub_my_games(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hub_my_games(uuid) TO service_role;

DO $post$
DECLARE
  rpc regprocedure := 'public.hub_my_games(uuid)'::regprocedure;
  tbl regclass := 'public.hub_feature_switches'::regclass;
BEGIN
  IF has_function_privilege('anon', rpc, 'EXECUTE')
     OR has_function_privilege('authenticated', rpc, 'EXECUTE')
     OR NOT has_function_privilege('service_role', rpc, 'EXECUTE')
     OR has_table_privilege('anon', tbl, 'SELECT')
     OR has_table_privilege('authenticated', tbl, 'SELECT')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = tbl)
     OR public.hub_my_games('00000000-0000-0000-0000-000000000000') -> 'club' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'post-apply failed: hub games access';
  END IF;
END $post$;

COMMIT;
