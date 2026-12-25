-- 20261225163133_hub_strip_opens_on_the_club_you_play_in.sql
-- IRREVERSIBLE: no
--
-- THE WORLD HUB STRIP OPENS ON THE CLUB YOU PLAY IN (2026-12-25).
--
-- The strip picked a club by club_members.last_active. Nothing writes that
-- column after a player joins: on this day it equalled joined_at on 1,639 of
-- 1,640 active memberships. So the strip always named the newest club joined.
-- The owner had last played from KINGS CLUB twelve hours earlier and was shown
-- Club Savage, joined in October and never played.
--
-- The club is now, in order: the one the player pinned to a blue box on their
-- own Hub (profiles.hub_preferences.shortcuts; the right box counts only when
-- the left one is not automatic, or both would name one club), the one they last left a seat
-- from (ca_seat_stack_exits, read through its (user_id, occurred_at DESC)
-- index and bounded to 200 rows), then the newest joined. A pinned club the
-- player has left is not in the list, so it falls through by itself.
--
-- The answer also carries 'clubs', the player's own live clubs in that order,
-- for the Hub's club picker. Every existing key keeps its meaning.
--
-- ROLLBACK: reinstall the body in 20261223022500.
--
-- @replaces-md5: public.hub_my_games(uuid)=e23d0a90458043493bd4560df4c2c57d
-- @live-proof: SELECT md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure)) = '12dcfd9e0ce84b1b3f8b642391465a13'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure))
     IS DISTINCT FROM 'e23d0a90458043493bd4560df4c2c57d' THEN
    RAISE EXCEPTION 'changed since this was written, re-read first: public.hub_my_games(uuid)';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.hub_my_games(p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  WITH played AS MATERIALIZED (
    SELECT r.club_id, max(r.occurred_at) AS last_played
      FROM (SELECT e.club_id, e.occurred_at FROM public.ca_seat_stack_exits e
             WHERE e.user_id = p_user_id ORDER BY e.occurred_at DESC LIMIT 200) r
     GROUP BY r.club_id
  ), my_clubs AS MATERIALIZED (
    SELECT c.id, c.name, row_number() OVER (ORDER BY
             coalesce(p.hub_preferences -> 'shortcuts' ->> 'left' = 'club:' || c.id, false) DESC,
             coalesce(p.hub_preferences -> 'shortcuts' ->> 'left' <> 'auto'
                      AND p.hub_preferences -> 'shortcuts' ->> 'right' = 'club:' || c.id, false) DESC,
             played.last_played DESC NULLS LAST, m.joined_at DESC NULLS LAST, c.id) AS place
      FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
      LEFT JOIN public.profiles p ON p.id = m.user_id
      LEFT JOIN played ON played.club_id = c.id
     WHERE m.user_id = p_user_id AND m.membership_lifecycle_status = 'active'
       AND m.status IN ('active','approved') AND c.status = 'active'
       AND c.lifecycle_status = 'active' AND c.retired_at IS NULL
  ), mine AS MATERIALIZED (
    SELECT id, name FROM my_clubs WHERE place = 1
  ), unions AS MATERIALIZED (
    SELECT uc.union_id FROM public.union_clubs uc JOIN mine ON mine.id = uc.club_id
  ), games AS MATERIALIZED (
    SELECT g.id FROM public.cash_games g
     WHERE g.enabled AND g.state = 'live'
       AND (g.club_id IN (SELECT id FROM mine) OR g.union_id IN (SELECT union_id FROM unions))
  ), running AS MATERIALIZED (
    SELECT count(*) AS tables, coalesce(sum(t.open), 0) AS seats
      FROM games g CROSS JOIN LATERAL (
        SELECT public.fn_cash_game_open_seats(t.id) AS open FROM public.tables t
         WHERE t.cluster_id = g.id
           AND t.cluster_id IS NOT NULL
           AND coalesce(t.is_deleted, false) = false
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
    'clubs',   (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY place), '[]'::jsonb) FROM my_clubs),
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
  empty jsonb := public.hub_my_games('00000000-0000-0000-0000-000000000000'::uuid);
BEGIN
  IF md5(pg_get_functiondef(rpc)) IS DISTINCT FROM '12dcfd9e0ce84b1b3f8b642391465a13' THEN
    RAISE EXCEPTION 'post-apply failed: unexpected body for public.hub_my_games(uuid)';
  END IF;
  IF empty -> 'club' <> 'null'::jsonb OR empty -> 'clubs' <> '[]'::jsonb THEN
    RAISE EXCEPTION 'post-apply failed: an account with no club was given one';
  END IF;
  IF has_function_privilege('anon', rpc, 'EXECUTE')
     OR has_function_privilege('authenticated', rpc, 'EXECUTE')
     OR NOT has_function_privilege('service_role', rpc, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply failed: access changed';
  END IF;
END $post$;

COMMIT;
