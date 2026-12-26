-- 20261225174258_hub_strip_shows_your_tournament_live_counts_and_requests.sql
-- IRREVERSIBLE: no
--
-- THE WORLD HUB STRIP KNOWS YOUR TOURNAMENT, BOTH CLUBS AND WAITING REQUESTS
-- (2026-12-25, owner request).
--
--   entered   the tournament the player is in: one being played, else the next
--             to start inside a day. The strip knew a held cash seat but not an
--             entry, so a registered player was shown somebody else's Free Buy.
--   live      tables, open seats and union tables for each club the strip can
--             show: the automatic one and at most two pinned ones. Every table
--             is asked for its seats once, however many of those clubs share it.
--   requests  cash outs waiting on the player as the agent (toMe), and in the
--             clubs they own or administer (waiting). A count only.
--   clubs     now carries each club's picture.
--
-- The automatic club is only ever the one last played. A pinned club no longer
-- changes it, because each pinned club now has its own counts. Keys that were
-- there before keep their meaning. All clubs come from the player's own live
-- memberships, so a saved choice can never name a club they do not belong to.
--
-- ROLLBACK: reinstall the body in 20261225163133.
--
-- @replaces-md5: public.hub_my_games(uuid)=12dcfd9e0ce84b1b3f8b642391465a13
-- @live-proof: SELECT md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure)) = 'e7c37fa397ec9ad2ad03e177dc7327f5'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure))
     IS DISTINCT FROM '12dcfd9e0ce84b1b3f8b642391465a13' THEN
    RAISE EXCEPTION 'changed since this was written, re-read first: public.hub_my_games(uuid)';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.hub_my_games(p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  WITH pref AS MATERIALIZED (
    SELECT p.hub_preferences -> 'shortcuts' ->> 'left' AS left_box,
           p.hub_preferences -> 'shortcuts' ->> 'right' AS right_box
      FROM public.profiles p WHERE p.id = p_user_id
  ), played AS MATERIALIZED (
    SELECT r.club_id, max(r.occurred_at) AS last_played
      FROM (SELECT e.club_id, e.occurred_at FROM public.ca_seat_stack_exits e
             WHERE e.user_id = p_user_id ORDER BY e.occurred_at DESC LIMIT 200) r
     GROUP BY r.club_id
  ), my_clubs AS MATERIALIZED (
    SELECT c.id, c.name, m.role, coalesce(c.logo_url, c.avatar_url) AS image,
           row_number() OVER (ORDER BY
             played.last_played DESC NULLS LAST, m.joined_at DESC NULLS LAST, c.id) AS place
      FROM public.club_members m JOIN public.clubs c ON c.id = m.club_id
      LEFT JOIN played ON played.club_id = c.id
     WHERE m.user_id = p_user_id AND m.membership_lifecycle_status = 'active'
       AND m.status IN ('active','approved') AND c.status = 'active'
       AND c.lifecycle_status = 'active' AND c.retired_at IS NULL
  ), mine AS MATERIALIZED (
    SELECT id, name FROM my_clubs WHERE place = 1
  ), shown AS MATERIALIZED (
    -- The automatic club and at most two pinned ones: never every club joined.
    SELECT c.id FROM my_clubs c LEFT JOIN pref ON true
     WHERE c.place = 1 OR coalesce('club:' || c.id IN (pref.left_box, pref.right_box), false)
  ), unions AS MATERIALIZED (
    SELECT uc.club_id, uc.union_id FROM public.union_clubs uc JOIN shown ON shown.id = uc.club_id
  ), games AS MATERIALIZED (
    SELECT g.id, s.id AS club_id, g.union_id IS NOT NULL AS of_union
      FROM shown s JOIN public.cash_games g ON g.club_id = s.id
     WHERE g.enabled AND g.state = 'live'
    UNION
    SELECT g.id, u.club_id, true
      FROM unions u JOIN public.cash_games g ON g.union_id = u.union_id
     WHERE g.enabled AND g.state = 'live'
  ), open_tables AS MATERIALIZED (
    SELECT g.id AS game_id, t.open
      FROM (SELECT DISTINCT id FROM games) g CROSS JOIN LATERAL (
        SELECT public.fn_cash_game_open_seats(t.id) AS open FROM public.tables t
         WHERE t.cluster_id = g.id
           AND t.cluster_id IS NOT NULL
           AND coalesce(t.is_deleted, false) = false
           AND coalesce(t.lifecycle, '') <> 'closed'
        OFFSET 0
      ) t
  ), running AS MATERIALIZED (
    SELECT g.club_id, count(*) AS tables, sum(o.open) AS seats,
           count(*) FILTER (WHERE g.of_union) AS union_tables
      FROM games g JOIN open_tables o ON o.game_id = g.id
     GROUP BY g.club_id
  ), seat AS (
    SELECT t.id, t.name FROM public.table_seats s JOIN public.tables t ON t.id = s.table_id
     WHERE s.user_id = p_user_id AND s.left_at IS NULL AND NOT coalesce(s.leave_pending, false)
       AND coalesce(t.is_deleted, false) = false AND coalesce(t.lifecycle, '') <> 'closed'
     ORDER BY s.joined_at DESC NULLS LAST LIMIT 1
  ), entered AS (
    -- The tournament the player is in: one being played, else the next to start.
    SELECT t.id, t.name, t.start_time, t.status = 'RUNNING' AS live
      FROM public.tournament_players tp JOIN public.tournaments t ON t.id = tp.tournament_id
     WHERE tp.user_id = p_user_id AND tp.status IN ('registered','playing')
       AND t.status IN ('REGISTERING','RUNNING')
       AND t.start_time BETWEEN statement_timestamp() - interval '1 day' AND statement_timestamp() + interval '1 day'
     ORDER BY t.status = 'RUNNING' DESC, t.start_time LIMIT 1
  ), requests AS (
    -- Cash outs waiting on this player as the agent, and in clubs they manage.
    SELECT count(*) FILTER (WHERE cr.agent_id = p_user_id) AS to_me, count(*) AS waiting,
           (array_agg(cr.club_id ORDER BY cr.agent_id = p_user_id DESC NULLS LAST, cr.created_at))[1] AS club_id
      FROM my_clubs c JOIN public.cashout_requests cr ON cr.club_id = c.id AND cr.status = 'pending'
     WHERE cr.agent_id = p_user_id OR c.role IN ('owner','co_owner','admin')
  ), free_buy AS (
    SELECT t.id, t.name, t.start_time FROM public.tournaments t
     WHERE t.status = 'REGISTERING' AND t.tournament_type = 'MTT' AND t.free_buy
       AND coalesce(t.is_private, false) = false AND coalesce(t.is_vip_only, false) = false
       AND t.start_time BETWEEN statement_timestamp() AND statement_timestamp() + interval '1 day'
       AND (t.club_id IN (SELECT id FROM mine)
         OR t.union_id IN (SELECT u.union_id FROM unions u JOIN mine ON mine.id = u.club_id))
     ORDER BY t.start_time LIMIT 1
  )
  SELECT jsonb_build_object(
    'club',    (SELECT jsonb_build_object('id', id, 'name', name) FROM mine),
    'clubs',   (SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'image', image) ORDER BY place), '[]'::jsonb) FROM my_clubs),
    'tables',  (SELECT coalesce(sum(r.tables), 0) FROM running r JOIN mine ON mine.id = r.club_id),
    'seats',   (SELECT coalesce(sum(r.seats), 0) FROM running r JOIN mine ON mine.id = r.club_id),
    'live',    (SELECT coalesce(jsonb_object_agg(club_id, jsonb_build_object('tables', tables, 'seats', seats, 'unionTables', union_tables)), '{}'::jsonb) FROM running),
    'seat',    (SELECT jsonb_build_object('id', id, 'name', name) FROM seat),
    'entered', (SELECT jsonb_build_object('id', id, 'name', name, 'startsAt', start_time, 'live', live) FROM entered),
    'requests', (SELECT CASE WHEN EXISTS (SELECT 1 FROM my_clubs WHERE role IN ('owner','co_owner','admin','super_agent','agent','sub_agent'))
                   THEN jsonb_build_object('toMe', r.to_me, 'waiting', r.waiting, 'clubId', coalesce(r.club_id,
                     (SELECT id FROM my_clubs WHERE role IN ('owner','co_owner','admin','super_agent','agent','sub_agent') ORDER BY place LIMIT 1))) END FROM requests r),
    'freeBuy', (SELECT jsonb_build_object('id', id, 'name', name, 'startsAt', start_time) FROM free_buy));
$fn$;

REVOKE ALL ON FUNCTION public.hub_my_games(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hub_my_games(uuid) TO service_role;

DO $post$
DECLARE
  rpc regprocedure := 'public.hub_my_games(uuid)'::regprocedure;
  empty jsonb := public.hub_my_games('00000000-0000-0000-0000-000000000000'::uuid);
BEGIN
  IF md5(pg_get_functiondef(rpc)) IS DISTINCT FROM 'e7c37fa397ec9ad2ad03e177dc7327f5' THEN
    RAISE EXCEPTION 'post-apply failed: unexpected body for public.hub_my_games(uuid)';
  END IF;
  IF empty -> 'club' <> 'null'::jsonb OR empty -> 'clubs' <> '[]'::jsonb OR empty -> 'live' <> '{}'::jsonb
     OR empty -> 'entered' <> 'null'::jsonb OR empty -> 'requests' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'post-apply failed: an account with nothing was given something: %', empty;
  END IF;
  IF has_function_privilege('anon', rpc, 'EXECUTE')
     OR has_function_privilege('authenticated', rpc, 'EXECUTE')
     OR NOT has_function_privilege('service_role', rpc, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply failed: access changed';
  END IF;
END $post$;

COMMIT;
