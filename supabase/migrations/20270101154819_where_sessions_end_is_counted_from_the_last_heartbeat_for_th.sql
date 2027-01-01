-- 20270101154819_where_sessions_end_is_counted_from_the_last_heartbeat_for_th.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- @replaces-md5: public.fn_report_presence_location(text,text,text,uuid,boolean)=8e42a60c2b77f06cb3aa016142a81dde
-- @replaces-md5: public.ca_club_dropoff_report(uuid,integer)=9efb0f7d6f29f75194575f87afb51496
-- @live-proof: to_regclass('public.ca_presence_page_hours') IS NOT NULL AND (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('fn_report_presence_location', 'ca_club_dropoff_report') AND prosrc LIKE '%ca_presence_page_hours%') = 2
--
-- WHAT WAS WRONG. Club Data's Where Sessions End (20270101040442) worked ends
-- out from the trail. The trail records a MOVE, so a member who sat at one
-- table for 31 minutes and then opened the lobby was counted as a session that
-- ended at Poker Table. On 2027-01-01 it gave Poker Table 49 of 193 ends. And
-- the trail keeps 24 hours and 500 rows a member, so nothing longer could be
-- asked of it.
--
-- WHAT THIS CHANGES.
--
-- 1. public.ca_presence_page_hours: one row per account, hour, area and page,
--    with the visits begun and the sessions ended in that hour. Counters, not
--    moves: about 130 accounts a day write some 15 rows each. No foreign key,
--    row level security on, granted to nobody.
-- 2. public.fn_report_presence_location keeps every line it had and counts two
--    things. The browser reports about once a minute while the page is in use,
--    so public.ca_presence_location.reported_at is when the member was last
--    heard. A report that comes more than 30 minutes after it means the earlier
--    session ended THERE, whatever page that was and however long they had been
--    on it. It reads its own row FOR UPDATE, so two windows cannot count one end
--    twice. The account's own hours older than 31 days leave in the same call:
--    no sweep and no cron.
-- 3. public.ca_club_dropoff_report reads those counters for 1 to 30 days, and
--    adds the members who are gone now: last heard over 30 minutes ago and not
--    back. The writer counts such an end only when the member returns, so an
--    end is counted once. Its audience, its clamp, its 25 pages and every key of
--    its answer are unchanged; history_hours is 720 and "since" is added: the
--    later of the window's start and the hour counting began.
-- 4. A closed account leaves no presence (20270101040658). Each closure path
--    already deletes the account's public.ca_presence_location row, so a trigger
--    on that table takes its counters in the same transaction, and no closure
--    function is touched.
--
-- The last 24 hours of visits are carried over from the trail, which recorded
-- them correctly. Its ends are not carried over, because they were the wrong
-- figure: "since" says when counting began.
--
-- Nothing the poker engine reads or writes is altered.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.ca_presence_page_hours (
  user_id uuid NOT NULL,
  hour timestamptz NOT NULL,
  area text NOT NULL,
  page text NOT NULL,
  visits integer NOT NULL DEFAULT 0,
  ended integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, hour, area, page)
);

COMMENT ON TABLE public.ca_presence_page_hours IS
  'Visits begun and sessions ended per account, hour and page, for the club owner''s Where Sessions End report. Written only by fn_report_presence_location; 31 days.';

ALTER TABLE public.ca_presence_page_hours ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_presence_page_hours FROM PUBLIC, anon, authenticated, service_role;

-- The visits the trail already holds, once. Whole hours counted from the same rows.
INSERT INTO public.ca_presence_page_hours (user_id, hour, area, page, visits)
SELECT h.user_id, date_trunc('hour', h.at), h.area, h.page, count(*)
  FROM public.ca_presence_location_history h
 WHERE h.at > now() - interval '24 hours'
 GROUP BY 1, 2, 3, 4
ON CONFLICT (user_id, hour, area, page) DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_ca_presence_hours_leave_with_the_account()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  DELETE FROM public.ca_presence_page_hours c WHERE c.user_id = OLD.user_id;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_presence_hours_leave_with_the_account() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS ca_presence_hours_leave_with_the_account ON public.ca_presence_location;
CREATE TRIGGER ca_presence_hours_leave_with_the_account
  AFTER DELETE ON public.ca_presence_location
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_presence_hours_leave_with_the_account();

CREATE OR REPLACE FUNCTION public.fn_report_presence_location(
  p_area text,
  p_page text,
  p_detail text DEFAULT NULL,
  p_table_id uuid DEFAULT NULL,
  p_idle boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_area text := btrim(coalesce(p_area, ''));
  v_page text := btrim(coalesce(p_page, ''));
  v_detail text := nullif(btrim(coalesce(p_detail, '')), '');
  v_idle boolean := coalesce(p_idle, false);
  v_prev public.ca_presence_location%ROWTYPE;
  v_moved boolean;
  v_returned boolean;
BEGIN
  IF v_actor IS NULL THEN RETURN; END IF;
  -- A fixed list of areas and a short plain label: never free text.
  IF v_area NOT IN ('Club Arena', 'World Hub', 'Poker Arena', 'Club Commander') THEN RETURN; END IF;
  IF v_page !~ '^[A-Za-z0-9][A-Za-z0-9 &.+-]{0,39}$' THEN RETURN; END IF;
  -- The detail is optional; one that is not a plain label is dropped, not refused.
  IF v_detail IS NOT NULL AND v_detail !~ '^[A-Za-z0-9][A-Za-z0-9 &.+-]{0,47}$' THEN
    v_detail := NULL;
  END IF;
  -- A closed account says nothing.
  IF EXISTS (
    SELECT 1 FROM public.profiles pr WHERE pr.id = v_actor AND pr.status = 'deleted'
  ) THEN
    RETURN;
  END IF;

  SELECT * INTO v_prev FROM public.ca_presence_location l WHERE l.user_id = v_actor
     FOR UPDATE;
  v_moved := v_prev.user_id IS NULL
    OR v_prev.area IS DISTINCT FROM v_area
    OR v_prev.page IS DISTINCT FROM v_page
    OR v_prev.detail IS DISTINCT FROM v_detail
    OR v_prev.table_id IS DISTINCT FROM p_table_id;
  -- Nothing was heard for half an hour: the session ended where it was last
  -- heard, and this report begins another, on the same page or a new one.
  v_returned := v_prev.user_id IS NOT NULL
    AND v_prev.reported_at < now() - interval '30 minutes';

  -- active_at is the last report that was not idle. A first report that is
  -- already idle dates it three minutes back, the client's idle threshold.
  INSERT INTO public.ca_presence_location AS l
    (user_id, area, page, detail, table_id, reported_at, active_at)
  VALUES
    (v_actor, v_area, v_page, v_detail, p_table_id, now(),
     CASE WHEN v_idle THEN now() - interval '3 minutes' ELSE now() END)
  ON CONFLICT (user_id) DO UPDATE
     SET area = excluded.area,
         page = excluded.page,
         detail = excluded.detail,
         table_id = excluded.table_id,
         reported_at = excluded.reported_at,
         active_at = CASE WHEN v_idle
                          THEN coalesce(l.active_at, l.reported_at)
                          ELSE excluded.reported_at END
   -- The same place said again inside a minute writes nothing, unless the
   -- account just went idle or came back.
   WHERE v_moved
      OR v_idle IS DISTINCT FROM (l.active_at IS NOT NULL AND l.active_at < l.reported_at)
      OR l.reported_at < now() - interval '60 seconds';

  -- The trail: one row per move, at most one a second, and the account's own
  -- old rows leave in the same call.
  IF v_moved AND NOT EXISTS (
    SELECT 1 FROM public.ca_presence_location_history h
     WHERE h.user_id = v_actor AND h.at > now() - interval '1 second'
  ) THEN
    INSERT INTO public.ca_presence_location_history (user_id, area, page, detail, table_id)
    VALUES (v_actor, v_area, v_page, v_detail, p_table_id);
    DELETE FROM public.ca_presence_location_history h
     WHERE h.user_id = v_actor
       AND (h.at < now() - interval '24 hours'
            OR h.id <= (SELECT k.id FROM public.ca_presence_location_history k
                         WHERE k.user_id = v_actor
                         ORDER BY k.at DESC, k.id DESC
                         OFFSET 500 LIMIT 1));
  END IF;

  -- The club's Where Sessions End report: a visit is counted when it begins, an
  -- end in the hour the account was last heard. Thirty days of the account's own
  -- hours are kept, and older ones leave in the same call.
  IF v_returned THEN
    INSERT INTO public.ca_presence_page_hours AS c (user_id, hour, area, page, visits, ended)
    VALUES (v_actor, date_trunc('hour', v_prev.reported_at), v_prev.area, v_prev.page, 0, 1)
    ON CONFLICT (user_id, hour, area, page) DO UPDATE SET ended = c.ended + 1;
  END IF;
  IF v_moved OR v_returned THEN
    INSERT INTO public.ca_presence_page_hours AS c (user_id, hour, area, page, visits, ended)
    VALUES (v_actor, date_trunc('hour', now()), v_area, v_page, 1, 0)
    ON CONFLICT (user_id, hour, area, page) DO UPDATE SET visits = c.visits + 1;
    DELETE FROM public.ca_presence_page_hours c
     WHERE c.user_id = v_actor AND c.hour < now() - interval '31 days';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_report_presence_location(text, text, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_report_presence_location(text, text, text, uuid, boolean) TO authenticated;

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
  -- The first hour ends were counted this way (20270101154819).
  v_counted_from constant timestamptz := '2027-01-01 16:00:00+00';
  v_from timestamptz;
  v_sessions bigint := 0;
  v_pages jsonb := '[]'::jsonb;
BEGIN
  v_from := date_trunc('hour', now() - make_interval(days => v_days));
  IF p_club_id IS NOT NULL AND (v_service OR v_actor IS NOT NULL) THEN
    v_show := public.fn_ca_club_show_locations(p_club_id);
  END IF;
  -- The live roster's own whole-club viewer: the owner of record, or the service role.
  IF NOT v_show OR NOT (v_service OR EXISTS (
       SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_actor)) THEN
    RETURN jsonb_build_object('show_locations', v_show, 'days', v_days, 'history_hours', 720,
                              'since', greatest(v_from, v_counted_from),
                              'sessions', 0, 'pages', '[]'::jsonb);
  END IF;

  WITH members AS MATERIALIZED (
    SELECT DISTINCT pr.id AS uid
      FROM public.club_members m
      JOIN public.profiles pr ON pr.id = m.user_id
     WHERE m.club_id = p_club_id
       AND coalesce(m.status, 'approved') IN ('active', 'approved')
       AND pr.status IS DISTINCT FROM 'deleted'
  ), seen AS MATERIALIZED (
    SELECT c.user_id, c.area, c.page, c.visits::bigint AS visits, c.ended::bigint AS ended
      FROM members o
      JOIN public.ca_presence_page_hours c ON c.user_id = o.uid AND c.hour >= v_from
    UNION ALL
    -- Gone for half an hour and not back: that session ended where it was last
    -- heard. The writer counts it only when the member returns, so never twice.
    SELECT l.user_id, l.area, l.page, 0, 1
      FROM members o
      JOIN public.ca_presence_location l
        ON l.user_id = o.uid
       AND l.reported_at >= v_from
       AND l.reported_at < now() - interval '30 minutes'
  ), counted AS (
    SELECT v.area, v.page, sum(v.visits)::bigint AS visits, sum(v.ended)::bigint AS ended_here
      FROM seen v
     WHERE v.user_id NOT IN (
             SELECT u.user_id FROM (SELECT DISTINCT user_id FROM seen) u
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

  RETURN jsonb_build_object('show_locations', true, 'days', v_days, 'history_hours', 720,
                              'since', greatest(v_from, v_counted_from),
                            'sessions', v_sessions, 'pages', v_pages);
END;
$function$;
REVOKE ALL ON FUNCTION public.ca_club_dropoff_report(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_club_dropoff_report(uuid, integer) TO authenticated, service_role;

-- @probe-for: public.fn_report_presence_location
DO $probe$
DECLARE
  v_member uuid;
  v_table uuid := gen_random_uuid();
  v_row public.ca_presence_location%ROWTYPE;
  v_trail integer;
BEGIN
  SELECT m.user_id INTO v_member
    FROM public.club_members m
    JOIN public.profiles pr ON pr.id = m.user_id
   WHERE coalesce(m.status, 'approved') IN ('active', 'approved')
     AND pr.status IS DISTINCT FROM 'deleted'
   LIMIT 1;
  PERFORM public.fn_report_presence_location('Club Arena', 'Lobby');
  IF v_member IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_member::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    DELETE FROM public.ca_presence_location WHERE user_id = v_member;
    DELETE FROM public.ca_presence_location_history WHERE user_id = v_member;
    PERFORM public.fn_report_presence_location(
      'Club Arena', 'Watching A Table', '<b>not a label</b>', v_table, false);
    SELECT * INTO v_row FROM public.ca_presence_location WHERE user_id = v_member;
    IF v_row.page IS DISTINCT FROM 'Watching A Table' OR v_row.detail IS NOT NULL
       OR v_row.table_id IS DISTINCT FROM v_table OR v_row.active_at IS DISTINCT FROM v_row.reported_at THEN
      RAISE EXCEPTION 'the report was not stored as said';
    END IF;
    PERFORM public.fn_report_presence_location('Not An Area', 'Lobby');
    PERFORM public.fn_report_presence_location('Club Arena', 'Lobby<script>');
    PERFORM public.fn_report_presence_location(
      'Club Arena', 'Watching A Table', NULL, v_table, true);
    SELECT * INTO v_row FROM public.ca_presence_location WHERE user_id = v_member;
    SELECT count(*) INTO v_trail FROM public.ca_presence_location_history WHERE user_id = v_member;
    IF v_row.page IS DISTINCT FROM 'Watching A Table' OR v_trail <> 1 THEN
      RAISE EXCEPTION 'a refused or unchanged report moved the row or the trail (% rows)', v_trail;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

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
