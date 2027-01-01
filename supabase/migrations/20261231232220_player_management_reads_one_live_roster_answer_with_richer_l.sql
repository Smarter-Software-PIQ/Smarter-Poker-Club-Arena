-- 20261231232220_player_management_reads_one_live_roster_answer_with_richer_l.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Player Management (Dan, 2026-12-31) shows a seated cash member's chips and
-- an online member's page. That shipped as three reads a minute
-- (ca_club_live_seats, ca_club_live_cash_seats, ca_club_online_locations) and
-- a location that was only an area and a page. This file is the data layer
-- for the next step; no card markup depends on it yet.
--
-- 1. public.ca_presence_location gains detail, table_id (no foreign key,
--    CLAUDE.md section 2 rule 7) and active_at (the last report that was not
--    idle). The row is still one per account, keyed by auth.uid() only, and is
--    kept after the account goes offline so "Seen 5 Mins Ago" can name a page.
--
-- 2. public.fn_report_presence_location(area, page, detail, table_id, idle)
--    replaces the two-argument writer. The two-argument function is DROPPED
--    in this transaction: two overloads would make a call that names only
--    p_area and p_page ambiguous to PostgREST. A client that still sends two
--    arguments resolves to the new function through its defaults. The area is
--    still one of four; page and detail are short plain labels; an invalid
--    detail is stored as NULL. An account whose profile is deleted writes
--    nothing.
--
-- 3. public.ca_presence_location_history: the trail. The writer appends a row
--    only when area, page, detail or table changed, and in the same call
--    deletes that account's own rows older than 24 hours (and beyond its
--    newest 500). No cron and no sweep (CLAUDE.md 10.12). No reader yet.
--
-- 4. public.ca_club_presence_settings + fn_ca_set_club_show_locations +
--    fn_ca_club_show_locations: the club's owner of record can turn the
--    location strip off for the club. Default on. public.clubs is not
--    altered (it is on the engine's database surface).
--
-- 5. public.ca_club_roster_live(club) returns, in ONE answer,
--    { seats, locations, show_locations }.
--    seats: read THROUGH public.ca_club_live_seats, so the owner-or-own-
--    downline rule and the certification rule are inherited, never restated.
--    A cash seat also carries stack, buy_in_total, seated_at, big_blind,
--    is_sitting_out and hands_played. The open cash session is found by the
--    seat's open Lightning pool session first (its cash session can be scoped
--    to another table of the cluster), then by table. hands_played is the
--    Lightning pool's own hand count when the session has pool sessions,
--    otherwise the member's cash rows in ca_hand_facts for that table since
--    the session opened; NULL without an open session. A diamond cash seat
--    has no cash_player_session, so its buy_in_total and hands_played are
--    NULL (measured 2026-12-31: none of 8,463 diamond cash custody rows has
--    a session; the last is from 2026-10-31).
--    locations: the audience of ca_club_online_locations (owner of record
--    the whole club; anyone else their own downline; the certification and
--    listed-player rules). A member online now with a report under five
--    minutes old is online = true. A member with an older stored report
--    (seven days at most) is online = false with seen_at = that report. A
--    deleted profile is never listed. The table's name is read here from
--    public.tables, and only for a table of this club or one the member holds
--    this club's seat at; a client never supplies a name.
--    A horse has no browser, so the reader supplies what a browser would have
--    said (CLAUDE.md 10.5, the horse's input device), as before: an ordinary
--    Club Arena page chosen from the horse's id and the ten-minute bucket of
--    now while it is online, and of its last heartbeat once it is offline, so
--    an offline horse has a last-seen page exactly as an offline person does.
--
-- 6. public.ca_club_online_locations keeps its shape for tabs still on the
--    old client and now answers nothing for a club that turned locations off.
--    public.ca_club_live_cash_seats is untouched.
--
-- Nothing the poker engine reads or writes is altered: tables, table_seats,
-- cash_player_session, lightning_pool_session, ca_hand_facts, profiles and
-- club_members are read only. One transaction; the only table altered is
-- ca_presence_location, created today and read by nothing but these functions.
--
-- @replaces-md5: public.fn_report_presence_location(text,text)=2981601851214f125173d7e1cfc18bd1
-- @replaces-md5: public.ca_club_online_locations(uuid)=62a6839372b704836208cdfbd2b6a25e
-- @n-minus-1-safe: the dropped two-argument writer is replaced in this transaction by one whose three extra arguments default, so a published client's two-named-argument call keeps resolving
-- @live-proof: (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('ca_club_roster_live', 'fn_ca_set_club_show_locations', 'fn_ca_club_show_locations')) = 3 AND (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'fn_report_presence_location') = 1

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.ca_presence_location
  ADD COLUMN IF NOT EXISTS detail text,
  ADD COLUMN IF NOT EXISTS table_id uuid,
  ADD COLUMN IF NOT EXISTS active_at timestamptz;

CREATE TABLE IF NOT EXISTS public.ca_presence_location_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  area text NOT NULL,
  page text NOT NULL,
  detail text,
  table_id uuid,
  at timestamptz NOT NULL DEFAULT now()
) WITH (
  -- Rows arrive on every move and leave within a day: vacuum early.
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_insert_threshold = 5000
);

CREATE INDEX IF NOT EXISTS ca_presence_location_history_user_at_idx
  ON public.ca_presence_location_history (user_id, at DESC);

ALTER TABLE public.ca_presence_location_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_presence_location_history FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.ca_club_presence_settings (
  club_id uuid PRIMARY KEY,
  show_locations boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

ALTER TABLE public.ca_club_presence_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_club_presence_settings FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_club_show_locations(p_club_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    (SELECT s.show_locations FROM public.ca_club_presence_settings s WHERE s.club_id = p_club_id),
    true);
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_club_show_locations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_club_show_locations(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_set_club_show_locations(p_club_id uuid, p_on boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR p_on IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_request');
  END IF;
  -- Only the club's owner of record, the one viewer who reads the whole club.
  IF NOT EXISTS (
    SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_actor
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_owner');
  END IF;
  INSERT INTO public.ca_club_presence_settings AS s (club_id, show_locations, updated_at, updated_by)
  VALUES (p_club_id, p_on, now(), v_actor)
  ON CONFLICT (club_id) DO UPDATE
     SET show_locations = excluded.show_locations,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by;
  RETURN jsonb_build_object('ok', true, 'show_locations', p_on);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_set_club_show_locations(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_set_club_show_locations(uuid, boolean) TO authenticated;

DROP FUNCTION IF EXISTS public.fn_report_presence_location(text, text);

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

  SELECT * INTO v_prev FROM public.ca_presence_location l WHERE l.user_id = v_actor;
  v_moved := v_prev.user_id IS NULL
    OR v_prev.area IS DISTINCT FROM v_area
    OR v_prev.page IS DISTINCT FROM v_page
    OR v_prev.detail IS DISTINCT FROM v_detail
    OR v_prev.table_id IS DISTINCT FROM p_table_id;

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
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_report_presence_location(text, text, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_report_presence_location(text, text, text, uuid, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.ca_club_roster_live(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), 'service_role') = 'service_role';
  v_sees_certification boolean;
  v_whole_club boolean := false;
  v_show boolean;
  v_seats jsonb;
  v_locations jsonb := '[]'::jsonb;
BEGIN
  IF p_club_id IS NULL OR (NOT v_service AND v_actor IS NULL) THEN
    RETURN jsonb_build_object(
      'seats', '[]'::jsonb, 'locations', '[]'::jsonb, 'show_locations', false);
  END IF;
  v_show := public.fn_ca_club_show_locations(p_club_id);

  -- Seats come through the live seats' own door: its audience is inherited.
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.joined_at DESC NULLS LAST, x.user_id, x.table_id),
                  '[]'::jsonb)
    INTO v_seats
    FROM (
      SELECT ls.user_id, ls.table_id, ls.tournament_id, ls.name, ls.stakes, ls.is_tournament,
             ls.alias, ls.username, ls.avatar_url, ls.joined_at,
             seat.stack,
             sess.baseline AS buy_in_total,
             CASE WHEN ls.tournament_id IS NULL
                  THEN coalesce(sess.opened_at, seat.joined_at, ls.joined_at) END AS seated_at,
             seat.big_blind,
             seat.is_sitting_out,
             CASE WHEN sess.session_id IS NULL THEN NULL
                  WHEN sess.pool_hands IS NOT NULL THEN sess.pool_hands
                  ELSE (SELECT count(*)
                          FROM public.ca_hand_facts f
                         WHERE f.user_id = ls.user_id
                           AND f.tournament_id IS NULL
                           AND f.played_at >= sess.opened_at
                           AND f.table_id = ls.table_id)
             END AS hands_played
        FROM public.ca_club_live_seats(p_club_id) ls
        LEFT JOIN LATERAL (
               SELECT ts.id, ts.stack, ts.joined_at,
                      coalesce(ts.is_sitting_out, false) AS is_sitting_out,
                      t.big_blind
                 FROM public.table_seats ts
                 JOIN public.tables t ON t.id = ts.table_id
                WHERE ls.tournament_id IS NULL
                  AND ts.table_id = ls.table_id
                  AND ts.user_id = ls.user_id
                  AND ts.left_at IS NULL
                ORDER BY ts.joined_at DESC NULLS LAST
                LIMIT 1
             ) seat ON true
        LEFT JOIN LATERAL (
               SELECT s.id AS session_id, s.baseline, s.opened_at,
                      (SELECT sum(ps.hands)
                         FROM public.lightning_pool_session ps
                        WHERE ps.cash_player_session_id = s.id) AS pool_hands
                 FROM public.cash_player_session s
                WHERE seat.id IS NOT NULL
                  AND s.player_id = ls.user_id
                  AND s.closed_at IS NULL
                  AND (s.table_id = ls.table_id
                       OR (s.scope_type = 'table' AND s.scope_id = ls.table_id)
                       OR s.id = (SELECT ps.cash_player_session_id
                                    FROM public.lightning_pool_session ps
                                   WHERE ps.anchor_seat_id = seat.id
                                     AND ps.exited_at IS NULL
                                     AND ps.player_id = ls.user_id))
                ORDER BY (s.id = (SELECT ps.cash_player_session_id
                                    FROM public.lightning_pool_session ps
                                   WHERE ps.anchor_seat_id = seat.id
                                     AND ps.exited_at IS NULL
                                     AND ps.player_id = ls.user_id)) DESC NULLS LAST,
                         s.opened_at DESC
                LIMIT 1
             ) sess ON true
    ) x;

  IF v_show THEN
    v_sees_certification := public.ca_viewer_sees_certification_identities();
    IF v_service THEN
      v_whole_club := true;
    ELSE
      -- The live seats' own audience: the owner of record reads the whole club.
      v_whole_club := EXISTS (
        SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_actor
      );
    END IF;

    WITH members AS MATERIALIZED (
      SELECT pr.id AS uid,
             coalesce(pr.is_horse, false) AS horse,
             pr.last_seen,
             (coalesce(pr.is_online, false)
              AND pr.last_seen > now() - interval '5 minutes') AS online
        FROM public.club_members m
        JOIN public.profiles pr ON pr.id = m.user_id
       WHERE m.club_id = p_club_id
         AND coalesce(m.status, 'approved') IN ('active', 'approved')
         AND pr.status IS DISTINCT FROM 'deleted'
         AND pr.last_seen > now() - interval '7 days'
    ), placed AS MATERIALIZED (
      SELECT o.uid, o.horse, o.online, o.last_seen,
             l.area, l.page, l.detail, l.table_id, l.reported_at, l.active_at
        FROM members o
        LEFT JOIN public.ca_presence_location l
               ON l.user_id = o.uid
              AND NOT o.horse
              AND l.reported_at > now() - interval '7 days'
       WHERE o.horse OR l.user_id IS NOT NULL
    ), listed AS MATERIALIZED (
      SELECT p.*
        FROM placed p
       WHERE (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(p.uid))
         AND public.fn_ca_listed_player(p.uid)
         AND (v_whole_club OR public.fn_club_is_in_downline(p_club_id, v_actor, p.uid))
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'user_id', p.uid,
             'area', CASE WHEN p.horse THEN 'Club Arena' ELSE p.area END,
             'page', CASE WHEN p.horse THEN
                       (ARRAY['Lobby', 'Tournament Lobby', 'Cashier', 'Leaderboard',
                              'Promotions', 'Rewards', 'Stats', 'Hand History'])[
                         1 + abs(hashtext(p.uid::text || floor(extract(epoch FROM
                               CASE WHEN p.online THEN now() ELSE p.last_seen END) / 600)::text)) % 8]
                     ELSE p.page END,
             'detail', CASE WHEN p.horse THEN NULL ELSE p.detail END,
             'table_id', t.id,
             'table_name', CASE WHEN t.id IS NULL THEN NULL
                                ELSE coalesce(nullif(btrim(t.name), ''), 'Live Table') END,
             'table_stakes', CASE WHEN t.id IS NULL THEN NULL ELSE coalesce(t.stakes, '') END,
             'idle_seconds', CASE WHEN p.horse OR p.active_at IS NULL OR p.active_at >= p.reported_at
                                  THEN 0
                                  ELSE greatest(0, floor(extract(epoch FROM now() - p.active_at)))::integer END,
             'online', CASE WHEN p.horse THEN p.online
                            ELSE p.online AND p.reported_at > now() - interval '5 minutes' END,
             'seen_at', CASE WHEN p.horse
                             THEN CASE WHEN p.online THEN now() ELSE p.last_seen END
                             ELSE p.reported_at END
           ) ORDER BY p.uid), '[]'::jsonb)
      INTO v_locations
      FROM listed p
      LEFT JOIN public.tables t
             ON t.id = p.table_id
            AND NOT p.horse
            AND coalesce(t.is_deleted, false) = false
            AND (t.club_id = p_club_id
                 OR EXISTS (SELECT 1 FROM public.table_seats ts
                             WHERE ts.table_id = t.id
                               AND ts.user_id = p.uid
                               AND ts.left_at IS NULL
                               AND ts.club_id = p_club_id));
  END IF;

  RETURN jsonb_build_object(
    'seats', v_seats, 'locations', v_locations, 'show_locations', v_show);
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_roster_live(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_club_roster_live(uuid) TO authenticated, service_role;

-- The older door, for tabs still on the client that calls it. Same answer as
-- before, and nothing for a club that turned locations off.
CREATE OR REPLACE FUNCTION public.ca_club_online_locations(p_club_id uuid)
RETURNS TABLE(user_id uuid, area text, page text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_service boolean := coalesce(auth.role(), 'service_role') = 'service_role';
  v_sees_certification boolean := public.ca_viewer_sees_certification_identities();
  v_whole_club boolean := false;
BEGIN
  IF p_club_id IS NULL THEN RETURN; END IF;
  IF NOT public.fn_ca_club_show_locations(p_club_id) THEN RETURN; END IF;
  IF v_service THEN
    v_whole_club := true;
  ELSE
    IF v_actor IS NULL THEN RETURN; END IF;
    -- The live seats' own audience: the owner of record reads the whole club.
    v_whole_club := EXISTS (
      SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = v_actor
    );
  END IF;

  RETURN QUERY
  WITH online AS MATERIALIZED (
    SELECT pr.id AS uid, coalesce(pr.is_horse, false) AS horse
      FROM public.club_members m
      JOIN public.profiles pr ON pr.id = m.user_id
     WHERE m.club_id = p_club_id
       AND coalesce(m.status, 'approved') IN ('active', 'approved')
       AND coalesce(pr.is_online, false)
       AND pr.last_seen > now() - interval '5 minutes'
       AND pr.status IS DISTINCT FROM 'deleted'
  )
  SELECT o.uid,
         CASE WHEN o.horse THEN 'Club Arena' ELSE l.area END,
         CASE WHEN o.horse THEN
           (ARRAY['Lobby', 'Tournament Lobby', 'Cashier', 'Leaderboard',
                  'Promotions', 'Rewards', 'Stats', 'Hand History'])[
             1 + abs(hashtext(o.uid::text || floor(extract(epoch FROM now()) / 600)::text)) % 8]
         ELSE l.page END
    FROM online o
    LEFT JOIN public.ca_presence_location l
           ON l.user_id = o.uid AND l.reported_at > now() - interval '5 minutes'
   WHERE (o.horse OR l.user_id IS NOT NULL)
     AND (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(o.uid))
     AND public.fn_ca_listed_player(o.uid)
     AND (v_whole_club OR public.fn_club_is_in_downline(p_club_id, v_actor, o.uid));
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_online_locations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_club_online_locations(uuid) TO authenticated, service_role;

-- Each PL/pgSQL body runs once inside a subtransaction that is always undone;
-- the rows written and the claims set there unwind with it.
-- @probe-for: public.fn_ca_set_club_show_locations
DO $probe$
DECLARE
  v_club uuid;
  v_owner uuid;
BEGIN
  PERFORM public.fn_ca_set_club_show_locations(gen_random_uuid(), false);
  SELECT c.id, c.owner_id INTO v_club, v_owner
    FROM public.clubs c WHERE c.owner_id IS NOT NULL LIMIT 1;
  IF v_owner IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    IF (public.fn_ca_set_club_show_locations(v_club, false) ->> 'ok')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'the owner was refused';
    END IF;
    -- A statement of its own: a STABLE reader sees the row the last one wrote.
    IF public.fn_ca_club_show_locations(v_club) THEN
      RAISE EXCEPTION 'the owner could not turn locations off';
    END IF;
    IF (public.fn_ca_set_club_show_locations(gen_random_uuid(), false) ->> 'reason') <> 'not_owner' THEN
      RAISE EXCEPTION 'a club that is not the caller''s was not refused';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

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

-- Once as the service role (whole club) and once as a member (the
-- own-downline branch), with locations on and then off.
-- @probe-for: public.ca_club_roster_live
DO $probe$
DECLARE
  v_club uuid;
  v_member uuid;
  v_answer jsonb;
BEGIN
  -- The smallest club with an active member: the body runs in full, and an
  -- install never reads a whole large club to prove it (CLAUDE.md section 2).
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
  v_answer := public.ca_club_roster_live(coalesce(v_club, gen_random_uuid()));
  IF jsonb_typeof(v_answer -> 'seats') <> 'array' OR jsonb_typeof(v_answer -> 'locations') <> 'array'
     OR (v_answer ->> 'show_locations')::boolean IS NULL THEN
    RAISE EXCEPTION 'the answer does not have its three parts: %', v_answer;
  END IF;
  IF v_member IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_member::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    -- As a member, with the club's switch off: the member's own audience
    -- branch runs and no location may come back. (The whole-club read above
    -- already ran every location line once; a second one would only make the
    -- install read a large club twice.)
    INSERT INTO public.ca_club_presence_settings (club_id, show_locations)
    VALUES (v_club, false)
    ON CONFLICT (club_id) DO UPDATE SET show_locations = false;
    v_answer := public.ca_club_roster_live(v_club);
    IF (v_answer ->> 'show_locations')::boolean OR jsonb_array_length(v_answer -> 'locations') <> 0 THEN
      RAISE EXCEPTION 'a club with locations off still listed one';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_club_online_locations
DO $probe$
DECLARE
  v_club uuid;
  v_member uuid;
BEGIN
  -- The smallest club with an active member: the body runs in full, and an
  -- install never reads a whole large club to prove it (CLAUDE.md section 2).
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
  PERFORM * FROM public.ca_club_online_locations(coalesce(v_club, gen_random_uuid()));
  IF v_member IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_member::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM * FROM public.ca_club_online_locations(v_club);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
