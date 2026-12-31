-- 20261231191743_player_management_reads_live_cash_seats_and_where_an_online_.sql
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Dan, 2026-12-31, Player Management: "THE SAME WAY WE DISPLAY AND SHOW THE
-- TOURNAMENT DATA ... WE SHOULD ALSO SHOW THE CASH GAME INFO. HOW MANY CHIPS
-- THEY HAVE, WHAT THEY ARE IN FOR (TOTAL BUY INS)" and, for a member who is
-- only online, "WHERE THEY ARE AT, LIKE WHAT WORLD HUB PAGE ARE THEY ON".
--
-- 1. public.ca_club_live_cash_seats(club): for every CASH seat the viewer is
--    already listed by public.ca_club_live_seats (it is read THROUGH that
--    door, so the owner-or-own-downline rule, the certification rule and the
--    listed-player rule are inherited, never restated), the seat's stack, the
--    open cash session's baseline (buy-in plus every add-on and rebuy that
--    landed) and when the session opened.
--
-- 2. public.ca_presence_location: one row per account, the area and page its
--    own client last said it was showing. No foreign key (CLAUDE.md section 2
--    rule 7), no policy: it is written and read only through the two
--    functions below.
--
-- 3. public.fn_report_presence_location(area, page): the signed-in account
--    says where it is. The area is one of a fixed list and the page is a
--    short plain label, so nothing free-form is ever stored or shown.
--
-- 4. public.ca_club_online_locations(club): for the club's members who are
--    online now by the one presence definition (flag AND a heartbeat under
--    five minutes old), where they said they were inside the same five
--    minutes. Same audience as the live seats: the owner of record reads the
--    whole club, everyone else their own downline. A horse has no browser, so
--    the reader supplies what a browser would have said (CLAUDE.md 10.5, the
--    horse's input device): an ordinary arena page, steady for ten minutes.
--
-- New objects only. Nothing the poker engine reads or writes is altered;
-- cash_player_session and table_seats are read, never changed. One
-- transaction, no lock on any live table.
--
-- @live-proof: (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('ca_club_live_cash_seats', 'fn_report_presence_location', 'ca_club_online_locations')) = 3

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.ca_club_live_cash_seats(p_club_id uuid)
RETURNS TABLE(
  user_id uuid,
  table_id uuid,
  stack numeric,
  buy_in_total numeric,
  seated_at timestamptz
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT ls.user_id,
         ls.table_id,
         seat.stack,
         session.baseline,
         coalesce(session.opened_at, seat.joined_at, ls.joined_at)
    FROM public.ca_club_live_seats(p_club_id) ls
    JOIN LATERAL (
           SELECT ts.stack, ts.joined_at
             FROM public.table_seats ts
            WHERE ts.table_id = ls.table_id
              AND ts.user_id = ls.user_id
              AND ts.left_at IS NULL
            ORDER BY ts.joined_at DESC NULLS LAST
            LIMIT 1
         ) seat ON true
    LEFT JOIN LATERAL (
           SELECT s.baseline, s.opened_at
             FROM public.cash_player_session s
            WHERE s.player_id = ls.user_id
              AND s.closed_at IS NULL
              AND (s.table_id = ls.table_id
                   OR (s.scope_type = 'table' AND s.scope_id = ls.table_id))
            ORDER BY s.opened_at DESC
            LIMIT 1
         ) session ON true
   WHERE ls.tournament_id IS NULL;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_live_cash_seats(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_club_live_cash_seats(uuid) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.ca_presence_location (
  user_id uuid PRIMARY KEY,
  area text NOT NULL,
  page text NOT NULL,
  reported_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ca_presence_location ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_presence_location FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_report_presence_location(p_area text, p_page text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_area text := btrim(coalesce(p_area, ''));
  v_page text := btrim(coalesce(p_page, ''));
BEGIN
  IF v_actor IS NULL THEN RETURN; END IF;
  -- A fixed list of areas and a short plain label: never free text.
  IF v_area NOT IN ('Club Arena', 'World Hub', 'Poker Arena', 'Club Commander') THEN RETURN; END IF;
  IF v_page !~ '^[A-Za-z0-9][A-Za-z0-9 &.+-]{0,39}$' THEN RETURN; END IF;
  INSERT INTO public.ca_presence_location AS l (user_id, area, page, reported_at)
  VALUES (v_actor, v_area, v_page, now())
  ON CONFLICT (user_id) DO UPDATE
     SET area = excluded.area, page = excluded.page, reported_at = excluded.reported_at
   -- The same page said again inside a minute writes nothing.
   WHERE l.area IS DISTINCT FROM excluded.area
      OR l.page IS DISTINCT FROM excluded.page
      OR l.reported_at < now() - interval '60 seconds';
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_report_presence_location(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_report_presence_location(text, text) TO authenticated;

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

-- Each new PL/pgSQL body runs once inside a subtransaction that is always
-- undone; the reported row and the claims set here unwind with it.
-- @probe-for: public.fn_report_presence_location
DO $probe$
DECLARE
  v_member uuid;
BEGIN
  SELECT m.user_id INTO v_member
    FROM public.club_members m
   WHERE coalesce(m.status, 'approved') IN ('active', 'approved')
   LIMIT 1;
  PERFORM public.fn_report_presence_location('Club Arena', 'Lobby');
  IF v_member IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_member::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM public.fn_report_presence_location('Club Arena', 'Lobby');
    PERFORM public.fn_report_presence_location('Not An Area', 'Lobby');
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Once as the service role (whole club) and once as a member (the
-- own-downline branch).
-- @probe-for: public.ca_club_online_locations
DO $probe$
DECLARE
  v_club uuid;
  v_member uuid;
BEGIN
  SELECT m.club_id, m.user_id INTO v_club, v_member
    FROM public.club_members m
   WHERE coalesce(m.status, 'approved') IN ('active', 'approved')
   LIMIT 1;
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
