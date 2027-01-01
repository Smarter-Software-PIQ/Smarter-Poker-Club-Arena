-- 20270101040442_member_location_trail_and_club_drop_off_report_readers.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Migration 20261231232220 began keeping a trail of the pages an account
-- visits (public.ca_presence_location_history) and said "No reader yet".
-- This file adds the two readers. It creates two functions and nothing else:
-- no table, no index, no trigger, no cron, and nothing is replaced.
--
-- 1. public.ca_member_location_trail(club, member) answers
--    { "show_locations": bool,
--      "rows": [ { "area", "page", "detail", "table_id", "table_name",
--                  "at", "seconds" } ] }
--    newest first, the last 24 hours, 50 rows at most. "seconds" is the time
--    until the member's next recorded page, NULL on the newest row.
--    AUDIENCE: the rule public.ca_club_roster_live applies to one location
--    row, line for line and through the same functions: the member is an
--    active or approved member of the club; the profile is not deleted; a
--    reserved certification identity is listed only to a viewer
--    ca_viewer_sees_certification_identities() admits; fn_ca_listed_player;
--    and the caller is the club's owner of record (or the service role) or
--    the member is in the caller's own downline (fn_club_is_in_downline). A
--    caller who is not signed in, a club with locations off, and a member
--    the caller may not see all answer "rows": []. A member does not read
--    their own trail here, exactly as the roster lists no location to them.
--    The table is named as the roster names it: from public.tables, only
--    for a table of this club or one the member holds this club's seat at.
--
--    A HORSE (CLAUDE.md 10.5). A horse has no browser, so it has no trail
--    rows, and the roster reader supplies its page: an ordinary Club Arena
--    page chosen from the horse's id and the ten-minute bucket of now (or of
--    its last heartbeat once offline). This reader supplies the trail a
--    browser would have left by the SAME formula: it walks the ten-minute
--    buckets from 24 hours ago to that same anchor, keeps a row where the
--    page differs from the bucket before (the writer records only a move),
--    and dates each row inside its bucket by an offset taken from the
--    horse's id and the bucket, never later than the anchor. So the newest
--    trail row is always the page the roster shows for that horse at that
--    moment, an offline horse's trail stops at its last heartbeat as a
--    person's does, and a horse offline for more than a day has no rows,
--    like a person. The answer carries no is_horse and no field a person's
--    rows lack.
--
-- 2. public.ca_club_dropoff_report(club, days default 7) answers
--    { "show_locations": bool, "days": n, "history_hours": 24,
--      "sessions": total, "pages": [ { "area", "page", "visits",
--                                       "ended_here", "share" } ] }
--    for the club's owner of record (or the service role) only: the one
--    viewer the roster reader lets read the whole club. Anyone else, a
--    signed-out caller and a club with locations off get sessions 0 and no
--    pages. days is clamped to 1..30.
--    A visit is one trail row of a current member (active or approved, not
--    deleted, not a reserved certification identity, and a listed player by
--    fn_ca_listed_player, as on the roster). A visit ended the
--    session when the member's next row is more than 30 minutes later, or
--    there is none and the row is more than 30 minutes old. share is
--    ended_here / sessions to three decimals; the 25 pages that ended the
--    most sessions are returned. Horses are not filtered; they count
--    whenever they have rows.
--    "history_hours": the writer removes an account's rows older than 24
--    hours on that account's next move, so days beyond the first hold only
--    the rows of members who have not moved since. The answer says so
--    instead of implying seven complete days.
--
-- COST: the trail reads one member's rows by the existing
-- (user_id, at DESC) index. The report reads the club's member list and one
-- index range per member. No index is added: the existing one serves both.
--
-- Nothing the poker engine reads or writes is altered: club_members,
-- profiles, clubs, tables and table_seats are read only, and neither new
-- name is on scripts/ci/engine-database-surface.json.
--
-- @live-proof: (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('ca_member_location_trail', 'ca_club_dropoff_report') AND prosecdef) = 2

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.ca_member_location_trail(p_club_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), 'service_role') = 'service_role';
  v_whole_club boolean := false;
  v_show boolean;
  v_found boolean := false;
  v_horse boolean;
  v_anchor timestamptz;
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL OR (NOT v_service AND v_actor IS NULL) THEN
    RETURN jsonb_build_object('show_locations', false, 'rows', '[]'::jsonb);
  END IF;
  v_show := public.fn_ca_club_show_locations(p_club_id);
  IF NOT v_show THEN
    RETURN jsonb_build_object('show_locations', false, 'rows', '[]'::jsonb);
  END IF;

  IF v_service THEN
    v_whole_club := true;
  ELSE
    -- The live roster's own audience: the owner of record reads the whole club.
    v_whole_club := EXISTS (
      SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_actor
    );
  END IF;

  -- The member, past every line the live roster puts before a location row.
  SELECT true,
         coalesce(pr.is_horse, false),
         CASE WHEN coalesce(pr.is_online, false) AND pr.last_seen > now() - interval '5 minutes'
              THEN now() ELSE pr.last_seen END
    INTO v_found, v_horse, v_anchor
    FROM public.club_members m
    JOIN public.profiles pr ON pr.id = m.user_id
   WHERE m.club_id = p_club_id
     AND m.user_id = p_user_id
     AND coalesce(m.status, 'approved') IN ('active', 'approved')
     AND pr.status IS DISTINCT FROM 'deleted'
     AND (public.ca_viewer_sees_certification_identities()
          OR NOT public.ca_is_reserved_certification_identity(pr.id))
     AND public.fn_ca_listed_player(pr.id)
     AND (v_whole_club OR public.fn_club_is_in_downline(p_club_id, v_actor, pr.id))
   LIMIT 1;
  IF v_found IS NOT TRUE THEN
    RETURN jsonb_build_object('show_locations', true, 'rows', '[]'::jsonb);
  END IF;

  IF v_horse THEN
    -- The trail a browser would have left, by the live roster's own formula.
    WITH buckets AS (
      SELECT b,
             (ARRAY['Lobby', 'Tournament Lobby', 'Cashier', 'Leaderboard',
                    'Promotions', 'Rewards', 'Stats', 'Hand History'])[
               1 + abs(hashtext(p_user_id::text || b::text)) % 8] AS page
        FROM generate_series(
               floor(extract(epoch FROM now() - interval '24 hours') / 600)::bigint,
               floor(extract(epoch FROM v_anchor) / 600)::bigint) AS b
    ), moves AS (
      SELECT b, page, lag(page) OVER (ORDER BY b) AS before
        FROM buckets
    ), stamped AS (
      SELECT page,
             least(v_anchor,
                   to_timestamp(b * 600 + abs(hashtext(p_user_id::text || ':at:' || b::text)) % 600)) AS at
        FROM moves
       WHERE before IS DISTINCT FROM page
    ), trail AS (
      SELECT page, at, lag(at) OVER (ORDER BY at DESC) AS next_at
        FROM stamped
       WHERE at > now() - interval '24 hours'
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'area', 'Club Arena',
             'page', x.page,
             'detail', NULL,
             'table_id', NULL,
             'table_name', NULL,
             'at', x.at,
             'seconds', floor(extract(epoch FROM x.next_at - x.at))::integer
           ) ORDER BY x.at DESC), '[]'::jsonb)
      INTO v_rows
      FROM (SELECT * FROM trail ORDER BY at DESC LIMIT 50) x;
  ELSE
    WITH trail AS (
      SELECT h.id, h.area, h.page, h.detail, h.table_id, h.at,
             lag(h.at) OVER (ORDER BY h.at DESC, h.id DESC) AS next_at
        FROM public.ca_presence_location_history h
       WHERE h.user_id = p_user_id
         AND h.at > now() - interval '24 hours'
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'area', x.area,
             'page', x.page,
             'detail', x.detail,
             'table_id', t.id,
             'table_name', CASE WHEN t.id IS NULL THEN NULL
                                ELSE coalesce(nullif(btrim(t.name), ''), 'Live Table') END,
             'at', x.at,
             'seconds', floor(extract(epoch FROM x.next_at - x.at))::integer
           ) ORDER BY x.at DESC, x.id DESC), '[]'::jsonb)
      INTO v_rows
      FROM (SELECT * FROM trail ORDER BY at DESC, id DESC LIMIT 50) x
      LEFT JOIN public.tables t
             ON t.id = x.table_id
            AND coalesce(t.is_deleted, false) = false
            AND (t.club_id = p_club_id
                 OR EXISTS (SELECT 1 FROM public.table_seats ts
                             WHERE ts.table_id = t.id
                               AND ts.user_id = p_user_id
                               AND ts.left_at IS NULL
                               AND ts.club_id = p_club_id));
  END IF;

  RETURN jsonb_build_object('show_locations', true, 'rows', v_rows);
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_member_location_trail(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_member_location_trail(uuid, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ca_club_dropoff_report(p_club_id uuid, p_days integer DEFAULT 7)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), 'service_role') = 'service_role';
  v_days integer := least(30, greatest(1, coalesce(p_days, 7)));
  v_show boolean := false;
  v_sessions bigint := 0;
  v_pages jsonb := '[]'::jsonb;
BEGIN
  IF p_club_id IS NOT NULL AND (v_service OR v_actor IS NOT NULL) THEN
    v_show := public.fn_ca_club_show_locations(p_club_id);
  END IF;
  -- The live roster's own whole-club viewer: the owner of record, or the service role.
  IF NOT v_show OR NOT (v_service OR EXISTS (
       SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_actor)) THEN
    RETURN jsonb_build_object('show_locations', v_show, 'days', v_days, 'history_hours', 24,
                              'sessions', 0, 'pages', '[]'::jsonb);
  END IF;

  WITH members AS MATERIALIZED (
    SELECT DISTINCT pr.id AS uid
      FROM public.club_members m
      JOIN public.profiles pr ON pr.id = m.user_id
     WHERE m.club_id = p_club_id
       AND coalesce(m.status, 'approved') IN ('active', 'approved')
       AND pr.status IS DISTINCT FROM 'deleted'
  ), visits AS MATERIALIZED (
    SELECT h.user_id, h.area, h.page, h.at,
           lead(h.at) OVER (PARTITION BY h.user_id ORDER BY h.at, h.id) AS next_at
      FROM members o
      JOIN public.ca_presence_location_history h
        ON h.user_id = o.uid
       AND h.at > now() - make_interval(days => v_days)
  ), counted AS (
    SELECT v.area, v.page,
           count(*) AS visits,
           count(*) FILTER (
             WHERE (v.next_at IS NULL AND v.at < now() - interval '30 minutes')
                OR v.next_at - v.at > interval '30 minutes') AS ended_here
      FROM visits v
     WHERE v.user_id NOT IN (
             SELECT u.user_id FROM (SELECT DISTINCT user_id FROM visits) u
              WHERE public.ca_is_reserved_certification_identity(u.user_id)
                 OR NOT public.fn_ca_listed_player(u.user_id))
     GROUP BY v.area, v.page
  ), total AS (
    SELECT coalesce(sum(ended_here), 0)::bigint AS sessions FROM counted
  )
  SELECT t.sessions,
         coalesce((SELECT jsonb_agg(jsonb_build_object(
                            'area', c.area,
                            'page', c.page,
                            'visits', c.visits,
                            'ended_here', c.ended_here,
                            'share', CASE WHEN t.sessions = 0 THEN 0
                                          ELSE round(c.ended_here::numeric / t.sessions, 3) END
                          ) ORDER BY c.ended_here DESC, c.visits DESC, c.area, c.page)
                     FROM (SELECT * FROM counted
                            ORDER BY ended_here DESC, visits DESC, area, page
                            LIMIT 25) c), '[]'::jsonb)
    INTO v_sessions, v_pages
    FROM total t;

  RETURN jsonb_build_object('show_locations', true, 'days', v_days, 'history_hours', 24,
                            'sessions', v_sessions, 'pages', v_pages);
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_dropoff_report(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_club_dropoff_report(uuid, integer) TO authenticated, service_role;

-- Both readers write nothing. Each body runs inside a subtransaction that is
-- always undone, so the claims set there unwind with it. One member is read.
-- @probe-for: public.ca_member_location_trail
DO $probe$
DECLARE
  v_club uuid;
  v_member uuid;
  v_answer jsonb;
BEGIN
  -- One account that has a trail, and one club it belongs to.
  SELECT h.user_id INTO v_member FROM public.ca_presence_location_history h LIMIT 1;
  SELECT m.club_id INTO v_club FROM public.club_members m WHERE m.user_id = v_member LIMIT 1;
  -- As the service role: the whole-club branch and the trail itself.
  v_answer := public.ca_member_location_trail(
    coalesce(v_club, gen_random_uuid()), coalesce(v_member, gen_random_uuid()));
  IF jsonb_typeof(v_answer -> 'rows') <> 'array' OR (v_answer ->> 'show_locations') IS NULL THEN
    RAISE EXCEPTION 'the trail does not have its two parts: %', v_answer;
  END IF;
  IF jsonb_array_length(v_answer -> 'rows') > 50 THEN
    RAISE EXCEPTION 'the trail answered more than 50 rows';
  END IF;
  IF v_member IS NOT NULL AND v_club IS NOT NULL THEN
    -- As the member: nobody reads their own trail, the downline branch runs.
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_member::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    v_answer := public.ca_member_location_trail(v_club, v_member);
    IF jsonb_array_length(v_answer -> 'rows') <> 0
       AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_club AND c.owner_id = v_member) THEN
      RAISE EXCEPTION 'a member read a trail without being the owner or the upline';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- One small club slice: the smallest club with an active member, so an
-- install never reads a large club to prove the body runs.
-- @probe-for: public.ca_club_dropoff_report
DO $probe$
DECLARE
  v_club uuid;
  v_member uuid;
  v_answer jsonb;
BEGIN
  SELECT small.club_id,
         (SELECT m.user_id FROM public.club_members m
           WHERE m.club_id = small.club_id
             AND coalesce(m.status, 'approved') IN ('active', 'approved')
           LIMIT 1)
    INTO v_club, v_member
    FROM (SELECT m.club_id
            FROM public.club_members m
           WHERE coalesce(m.status, 'approved') IN ('active', 'approved')
           GROUP BY m.club_id
           ORDER BY count(*), m.club_id
           LIMIT 1) small;
  v_answer := public.ca_club_dropoff_report(coalesce(v_club, gen_random_uuid()), 400);
  IF jsonb_typeof(v_answer -> 'pages') <> 'array' OR (v_answer ->> 'days')::integer <> 30
     OR (v_answer ->> 'sessions')::bigint < 0 THEN
    RAISE EXCEPTION 'the report does not have its parts: %', v_answer;
  END IF;
  IF v_member IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_club AND c.owner_id = v_member) THEN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_member::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    v_answer := public.ca_club_dropoff_report(v_club, 7);
    IF (v_answer ->> 'sessions')::bigint <> 0 OR jsonb_array_length(v_answer -> 'pages') <> 0 THEN
      RAISE EXCEPTION 'a caller who is not the owner of record read the report';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
