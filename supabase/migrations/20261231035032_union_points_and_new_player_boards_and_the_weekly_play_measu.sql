-- Two unpaid Midway Union boards and the weekly play measure.
--
-- WHY. Dan, 2026-12-30: build the tournament points board, the new player board
-- and the before-and-after measure for the union prize. A count of wins treats a
-- win over two players like a win over two hundred, a new player never catches a
-- heavy one on a lifetime board, and nothing yet shows whether 500 chips a week
-- brings anybody to the tables.
--
-- WHAT. Three read-only functions over records that already exist.
--   * fn_union_tournament_points: for every completed union event with three or
--     more entrants, each player in the top quarter of the field scores
--         10 x square root of (entrants / finishing place) x buy-in factor
--     rounded to a whole point. Buy-in factor, on buy-in plus fee: under 2 chips
--     1, under 10 is 1.5, under 50 is 2, 50 and over is 3. Satellites seat
--     several equal winners with no finishing order, so they do not score.
--   * fn_union_new_players: players in their first 30 days since first joining a
--     club of the union, ranked by hands dealt through its clubs since joining.
--     A second club or a rejoin does not restart the 30 days.
--   * fn_union_weekly_play: hands and active players per club per week, for the
--     union's wallet managers only, marking the weeks since prizes began.
--     Computed from the daily record on every read, so nothing can go stale.
--
-- READ COST. fn_ca_listed_player costs about a millisecond a call, so each reader
-- totals first and asks it only about the players it is about to show.
--
-- MONEY. None. No table, no write, no prize and no payout code is touched.
--
-- @live-proof: (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND prosecdef AND proname IN ('fn_union_tournament_points','fn_union_new_players','fn_union_weekly_play')) = 3
-- @live-proof: NOT has_function_privilege('anon','public.fn_union_tournament_points(uuid,text,integer,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_union_new_players(uuid,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_union_weekly_play(uuid,integer)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

CREATE FUNCTION public.fn_union_tournament_points(
  p_union_id uuid, p_period text DEFAULT 'weekly', p_period_offset integer DEFAULT 0, p_limit integer DEFAULT 25)
RETURNS TABLE(user_id uuid, display_name text, avatar_url text, points integer, scoring_finishes integer,
  wins integer, best_place integer, rank integer, is_me boolean, round_start timestamptz, round_end timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_start timestamptz;
  v_end timestamptz;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
BEGIN
  IF p_period NOT IN ('weekly', 'monthly') OR p_period IS NULL
     OR p_period_offset IS NULL OR p_period_offset > 0 OR p_period_offset < -12 THEN
    RAISE EXCEPTION 'Choose A Weekly Or Monthly Round' USING ERRCODE = '22023';
  END IF;
  IF NOT public.fn_can_read_club_leaderboard(p_union_id)
     OR NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_union_id AND c.is_union) THEN
    RETURN;
  END IF;
  SELECT w.start_at, w.end_at INTO STRICT v_start, v_end
    FROM public.fn_leaderboard_period_window(p_period, p_period_offset) w;

  RETURN QUERY
  WITH events AS MATERIALIZED (
    SELECT t.id,
           CASE WHEN coalesce(t.buy_in_amount, 0) + coalesce(t.buy_in_fee, 0) < 2 THEN 1.0
                WHEN coalesce(t.buy_in_amount, 0) + coalesce(t.buy_in_fee, 0) < 10 THEN 1.5
                WHEN coalesce(t.buy_in_amount, 0) + coalesce(t.buy_in_fee, 0) < 50 THEN 2.0
                ELSE 3.0 END AS factor
      FROM public.tournaments t
     WHERE t.union_id = p_union_id AND t.status = 'COMPLETED'
       AND t.ended_at >= v_start AND t.ended_at < v_end
       AND t.satellite_target_id IS NULL AND NOT coalesce(t.is_private, false)
  ), sized AS MATERIALIZED (
    -- An integer cutoff, so the finishing place index stops at it (0.23s, not 4.1s).
    SELECT e.id, e.factor, f.entrants, ((f.entrants + 3) / 4)::integer AS cutoff
      FROM events e
      CROSS JOIN LATERAL (SELECT count(*) AS entrants FROM public.tournament_players tp
                           WHERE tp.tournament_id = e.id) f
     WHERE f.entrants >= 3
  ), totals AS MATERIALIZED (
    SELECT tp.user_id AS uid,
           sum(round(10 * sqrt(s.entrants::numeric / tp.position) * s.factor))::integer AS pts,
           count(*)::integer AS finishes,
           (count(*) FILTER (WHERE tp.position = 1))::integer AS firsts,
           min(tp.position)::integer AS best
      FROM sized s
      JOIN public.tournament_players tp ON tp.tournament_id = s.id
       AND tp.position >= 1 AND tp.position <= s.cutoff
     GROUP BY tp.user_id
  ), shown AS MATERIALIZED (
    -- Ordered first, checked second: the check stops once the board is full.
    SELECT o.* FROM (SELECT x.* FROM totals x ORDER BY x.pts DESC, x.uid OFFSET 0) o
     WHERE public.fn_ca_listed_player(o.uid)
     LIMIT v_limit
  ), board AS (
    SELECT s.*, (rank() OVER (ORDER BY s.pts DESC))::integer AS place FROM shown s
    UNION ALL
    -- The reader's own points, when they are below the board.
    SELECT x.*, NULL::integer FROM totals x
     WHERE x.uid = auth.uid() AND NOT EXISTS (SELECT 1 FROM shown s WHERE s.uid = x.uid)
       AND public.fn_ca_listed_player(x.uid)
  )
  SELECT b.uid,
         public.fn_arena_name(p.alias, p.username, p.display_name, p.first_name, p.last_name, p.full_name),
         p.avatar_url, b.pts, b.finishes, b.firsts, b.best, b.place,
         coalesce(b.uid = auth.uid(), false), v_start, v_end
    FROM board b JOIN public.profiles p ON p.id = b.uid
   ORDER BY b.place NULLS LAST, b.uid;
END;
$function$;

CREATE FUNCTION public.fn_union_new_players(p_union_id uuid, p_limit integer DEFAULT 25)
RETURNS TABLE(user_id uuid, display_name text, avatar_url text, hands bigint, days_left integer,
  rank integer, is_me boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
BEGIN
  IF NOT public.fn_can_read_club_leaderboard(p_union_id)
     OR NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_union_id AND c.is_union) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH scope AS MATERIALIZED (
    SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id = p_union_id
  ), joined AS MATERIALIZED (
    SELECT m.user_id AS uid, min(m.joined_at) AS first_joined
      FROM scope s JOIN public.club_members m ON m.club_id = s.club_id
     WHERE m.joined_at IS NOT NULL
     GROUP BY m.user_id
    HAVING min(m.joined_at) > now() - interval '30 days'
       AND bool_or(m.status IN ('active', 'approved'))
  ), totals AS MATERIALIZED (
    SELECT j.uid, j.first_joined, sum(r.hands)::bigint AS dealt
      FROM joined j
      JOIN public.profiles p ON p.id = j.uid AND NOT coalesce(p.is_horse, false)
      JOIN scope s ON true
      JOIN public.ca_stats_member_record_daily_facts r ON r.club_id = s.club_id AND r.user_id = j.uid
       AND r.played_on >= (j.first_joined AT TIME ZONE 'UTC')::date
     GROUP BY j.uid, j.first_joined
    HAVING sum(r.hands) > 0
  ), shown AS MATERIALIZED (
    SELECT o.* FROM (SELECT x.* FROM totals x ORDER BY x.dealt DESC, x.uid OFFSET 0) o
     WHERE public.fn_ca_listed_player(o.uid)
     LIMIT v_limit
  ), board AS (
    SELECT s.*, (rank() OVER (ORDER BY s.dealt DESC))::integer AS place FROM shown s
    UNION ALL
    SELECT x.*, NULL::integer FROM totals x
     WHERE x.uid = auth.uid() AND NOT EXISTS (SELECT 1 FROM shown s WHERE s.uid = x.uid)
       AND public.fn_ca_listed_player(x.uid)
  )
  SELECT b.uid,
         public.fn_arena_name(p.alias, p.username, p.display_name, p.first_name, p.last_name, p.full_name),
         p.avatar_url, b.dealt,
         greatest(1, ceil(extract(epoch FROM b.first_joined + interval '30 days' - now()) / 86400))::integer,
         b.place, coalesce(b.uid = auth.uid(), false)
    FROM board b JOIN public.profiles p ON p.id = b.uid
   ORDER BY b.place NULLS LAST, b.uid;
END;
$function$;

CREATE FUNCTION public.fn_union_weekly_play(p_union_id uuid, p_weeks integer DEFAULT 8)
RETURNS TABLE(club_id uuid, club_name text, week_start timestamptz, active_players integer, hands bigint,
  since_prizes boolean, is_current boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_weeks integer := least(greatest(coalesce(p_weeks, 8), 1), 26);
  v_this date;
  v_prizes date;
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_union_can_manage_wallets(p_union_id, auth.uid()) THEN
    RAISE EXCEPTION 'Only Union Managers Can Read Weekly Play' USING ERRCODE = '42501';
  END IF;
  SELECT w.start_date INTO STRICT v_this FROM public.fn_leaderboard_period_window('weekly', 0) w;
  SELECT min(v.weekly_effective_from) INTO v_prizes
    FROM public.leaderboard_reward_program_versions v
   WHERE v.club_id = p_union_id AND v.rewards_enabled AND jsonb_array_length(v.weekly_prizes) > 0;

  RETURN QUERY
  WITH scope AS MATERIALIZED (
    SELECT uc.club_id AS cid, c.name AS cname FROM public.union_clubs uc
      JOIN public.clubs c ON c.id = uc.club_id
     WHERE uc.union_id = p_union_id
  ), weeks AS (
    SELECT v_this - 7 * g AS wk FROM generate_series(0, v_weeks - 1) g
  ), dealt AS MATERIALIZED (
    SELECT r.club_id AS cid, r.user_id AS uid,
           r.played_on - extract(dow FROM r.played_on)::integer AS wk, sum(r.hands) AS h
      FROM scope s
      JOIN public.ca_stats_member_record_daily_facts r ON r.club_id = s.cid
      JOIN public.profiles p ON p.id = r.user_id AND NOT coalesce(p.is_horse, false)
     WHERE r.played_on >= v_this - 7 * (v_weeks - 1) AND r.hands > 0
     GROUP BY 1, 2, 3
  ), players AS MATERIALIZED (
    SELECT d.uid FROM (SELECT DISTINCT x.uid FROM dealt x OFFSET 0) d
     WHERE public.fn_ca_listed_player(d.uid)
  ), totals AS (
    SELECT d.cid, d.wk, count(*)::integer AS n, sum(d.h)::bigint AS h
      FROM dealt d JOIN players p ON p.uid = d.uid
     GROUP BY d.cid, d.wk
  )
  SELECT s.cid, s.cname, w.wk::timestamp AT TIME ZONE 'UTC', coalesce(t.n, 0), coalesce(t.h, 0),
         coalesce(w.wk >= v_prizes, false), w.wk = v_this
    FROM scope s CROSS JOIN weeks w
    LEFT JOIN totals t ON t.cid = s.cid AND t.wk = w.wk
   ORDER BY w.wk DESC, s.cname;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_tournament_points(uuid, text, integer, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_union_new_players(uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_union_weekly_play(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_union_tournament_points(uuid, text, integer, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_union_new_players(uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_union_weekly_play(uuid, integer) TO authenticated, service_role;

-- @probe-for: public.fn_union_tournament_points
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM public.fn_union_tournament_points('fade0000-0000-0000-0000-000000000001'::uuid,'weekly',0,25);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_new_players
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM public.fn_union_new_players('fade0000-0000-0000-0000-000000000001'::uuid,25);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_union_weekly_play
DO $probe$
DECLARE v_owner uuid;
BEGIN
  SELECT c.owner_id INTO v_owner FROM public.clubs c WHERE c.id='fade0000-0000-0000-0000-000000000001';
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated',
    'sub',COALESCE(v_owner,'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  BEGIN
    PERFORM public.fn_union_weekly_play('fade0000-0000-0000-0000-000000000001'::uuid,8);
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a copy whose Midway Union has no manager may be refused.
    IF v_owner IS NOT NULL AND public.fn_union_can_manage_wallets('fade0000-0000-0000-0000-000000000001'::uuid,v_owner) THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
