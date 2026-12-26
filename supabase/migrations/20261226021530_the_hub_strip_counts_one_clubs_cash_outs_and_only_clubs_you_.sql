-- 20261226021530_the_hub_strip_counts_one_clubs_cash_outs_and_only_clubs_you_.sql
-- IRREVERSIBLE: no
--
-- THE HUB STRIP COUNTS ONE CLUB'S CASH OUTS, AND PLAY ONLY IN CLUBS STILL JOINED
-- (2026-12-25, third pass over 20261225193731).
--
--   requests  added up every club and then linked to one of them, so "2 Waiting"
--             could open a page listing 1, on the screen of the wrong role. The
--             count, the link and `staff` are now one club's.
--   club      took the single newest tournament entry before asking whether the
--             player is still in the club that paid for it. An entry from a club
--             since left hid the club they do play in.
--
-- ROLLBACK: reinstall the body in 20261225193731.
--
-- @replaces-md5: public.hub_my_games(uuid)=ebd42af7082b1a66bca743aba520f9ae
-- @live-proof: SELECT md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure)) = '95b80b28bdd85705fa538f89c33e77bc'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.hub_my_games(uuid)'::regprocedure))
     IS DISTINCT FROM 'ebd42af7082b1a66bca743aba520f9ae' THEN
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
  ), plays AS MATERIALIZED (
    SELECT r.club_id, max(r.occurred_at) AS last_played
      FROM (SELECT e.club_id, e.occurred_at FROM public.ca_seat_stack_exits e
             WHERE e.user_id = p_user_id ORDER BY e.occurred_at DESC LIMIT 200) r
     GROUP BY r.club_id
    UNION ALL
    -- A seat is written down only when it ends with chips. The seat held now, and
    -- the last tournament entered from each club still joined, are play too.
    SELECT s.club_id, statement_timestamp() FROM public.table_seats s
     WHERE s.user_id = p_user_id AND s.left_at IS NULL
    UNION ALL
    SELECT tp.club_id, max(tp.registered_at)
      FROM public.tournament_players tp
     WHERE tp.user_id = p_user_id
       AND tp.club_id IN (SELECT m.club_id FROM public.club_members m
                           WHERE m.user_id = p_user_id AND m.membership_lifecycle_status = 'active')
     GROUP BY tp.club_id
  ), played AS MATERIALIZED (
    SELECT club_id, max(last_played) AS last_played FROM plays GROUP BY club_id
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
    -- The tournament the player is in: being played, then the next to start, then
    -- one bagged for another day. Late entry keeps an event at REGISTERING while
    -- it is already being played, so the player's own state says which it is.
    SELECT t.id, t.name, t.start_time,
           t.status <> 'BAGGED' AND (t.status = 'RUNNING' OR tp.status = 'playing') AS live,
           t.status = 'BAGGED' AS bagged
      FROM public.tournament_players tp JOIN public.tournaments t ON t.id = tp.tournament_id
     WHERE tp.user_id = p_user_id AND tp.status IN ('registered','playing')
       AND (t.status IN ('RUNNING','BAGGED')
         OR (t.status = 'REGISTERING' AND (tp.status = 'playing'
           OR t.start_time BETWEEN statement_timestamp() - interval '1 hour' AND statement_timestamp() + interval '1 day')))
     ORDER BY live DESC, bagged, CASE WHEN tp.status = 'playing' THEN t.start_time END DESC NULLS LAST, t.start_time LIMIT 1
  ), pending AS MATERIALIZED (
    -- Pending cash outs this player may decide, by the same rule as the server's
    -- own decision card: once sent up, or for promo-only chips, management only.
    SELECT cr.club_id, cr.created_at, cr.agent_id IS NOT DISTINCT FROM p_user_id AS mine
      FROM my_clubs c JOIN public.cashout_requests cr ON cr.club_id = c.id AND cr.status = 'pending'
     WHERE c.role IN ('owner','co_owner','admin','super_agent','agent','sub_agent')
       AND cr.player_id <> p_user_id
       AND (c.role IN ('owner','co_owner','admin') OR (
         public.fn_club_cashier_can_transact(cr.club_id, p_user_id, cr.player_id)
         AND NOT EXISTS (SELECT 1 FROM public.club_cashout_escalations x WHERE x.cashout_id = cr.id)
         AND NOT public.fn_ca_is_promo_only_player(cr.club_id, cr.player_id)))
  ), requests AS (
    -- One club's requests, because the box opens one club: first where some are
    -- this player's to answer, then where one has waited longest.
    SELECT club_id, count(*) FILTER (WHERE mine) AS to_me, count(*) AS waiting
      FROM pending GROUP BY club_id
     ORDER BY bool_or(mine) DESC, min(created_at) LIMIT 1
  ), requests_club AS (
    SELECT c.id, c.role IN ('owner','co_owner','admin') AS staff FROM my_clubs c
     WHERE c.role IN ('owner','co_owner','admin','super_agent','agent','sub_agent')
     ORDER BY c.id IS NOT DISTINCT FROM (SELECT club_id FROM requests) DESC, c.place LIMIT 1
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
    'entered', (SELECT jsonb_build_object('id', id, 'name', name, 'startsAt', start_time, 'live', live, 'bagged', bagged) FROM entered),
    'requests', (SELECT jsonb_build_object('toMe', coalesce(r.to_me, 0), 'waiting', coalesce(r.waiting, 0), 'clubId', c.id, 'staff', c.staff) FROM requests_club c LEFT JOIN requests r ON r.club_id = c.id),
    'freeBuy', (SELECT jsonb_build_object('id', id, 'name', name, 'startsAt', start_time) FROM free_buy));
$fn$;

REVOKE ALL ON FUNCTION public.hub_my_games(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.hub_my_games(uuid) TO service_role;

DO $post$
DECLARE
  rpc regprocedure := 'public.hub_my_games(uuid)'::regprocedure;
  empty jsonb := public.hub_my_games('00000000-0000-0000-0000-000000000000'::uuid);
BEGIN
  IF md5(pg_get_functiondef(rpc)) IS DISTINCT FROM '95b80b28bdd85705fa538f89c33e77bc' THEN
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
