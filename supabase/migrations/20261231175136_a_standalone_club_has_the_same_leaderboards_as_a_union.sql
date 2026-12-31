-- 20261231175136_a_standalone_club_has_the_same_leaderboards_as_a_union.sql
--
-- A STANDALONE CLUB HAS THE SAME LEADERBOARDS AS A UNION (owner, 2026-12-31: a
-- standalone club is "TRULY A 1:1 CLONE OF WHAT THE CLUBS CAN DO INSIDE THE
-- MIDWAY UNION").
--
-- Tournament Points, New Players and Weekly Play (20261231035032) answered only
-- for a row with clubs.is_union. A player in a Midway club reads them on the
-- union's board; a player or owner in a club of its own read nothing, and the
-- page never offered them.
--
-- The three readers now also answer for a chip club that belongs to no union,
-- from that club's own events, members and hands. A member club still answers
-- nothing itself (its union has the boards), and so does the Diamond Arena. The
-- union's answers are unchanged. Weekly Play for a club is for the people who
-- set its prizes: its owner and co-owners.
--
-- MONEY. None. No table, no write, no prize and no payout code is touched.
--
-- Regression: scripts/ci/test-union-growth-boards.py.
--
-- @replaces-md5: public.fn_union_tournament_points(uuid,text,integer,integer)=34e3279824ab5f0d3f5d9e54676ae9c2
-- @replaces-md5: public.fn_union_new_players(uuid,integer)=c218c31fd5529e4d8d53faaf80d34a37
-- @replaces-md5: public.fn_union_weekly_play(uuid,integer)=dd8e9bb8e40517938658284d24c92a1d
-- @live-proof: md5(pg_get_functiondef('public.fn_union_tournament_points(uuid,text,integer,integer)'::regprocedure)) = '9ddee15490c5858491a846c17caf553d' AND md5(pg_get_functiondef('public.fn_union_new_players(uuid,integer)'::regprocedure)) = '99bd4dd196d526fc5be20892618472ed' AND md5(pg_get_functiondef('public.fn_union_weekly_play(uuid,integer)'::regprocedure)) = 'ee4ff1fd289ea774a759288c61b09ddf'

BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_union_tournament_points(uuid,text,integer,integer)'::regprocedure)) <> '34e3279824ab5f0d3f5d9e54676ae9c2'
     OR md5(pg_get_functiondef('public.fn_union_new_players(uuid,integer)'::regprocedure)) <> 'c218c31fd5529e4d8d53faaf80d34a37'
     OR md5(pg_get_functiondef('public.fn_union_weekly_play(uuid,integer)'::regprocedure)) <> 'dd8e9bb8e40517938658284d24c92a1d' THEN
    RAISE EXCEPTION 'a leaderboard reader changed since it was read';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_union_tournament_points(
  p_union_id uuid, p_period text DEFAULT 'weekly', p_period_offset integer DEFAULT 0, p_limit integer DEFAULT 25)
RETURNS TABLE(user_id uuid, display_name text, avatar_url text, points integer, scoring_finishes integer,
  wins integer, best_place integer, rank integer, is_me boolean, round_start timestamptz, round_end timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_solo boolean;
  v_start timestamptz;
  v_end timestamptz;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
BEGIN
  IF p_period NOT IN ('weekly', 'monthly') OR p_period IS NULL
     OR p_period_offset IS NULL OR p_period_offset > 0 OR p_period_offset < -12 THEN
    RAISE EXCEPTION 'Choose A Weekly Or Monthly Round' USING ERRCODE = '22023';
  END IF;
  -- A chip club outside every union is its own board, like a union (owner, 2026-12-31).
  SELECT NOT coalesce(c.is_union, false) INTO v_solo FROM public.clubs c
   WHERE c.id = p_union_id
     AND (coalesce(c.is_union, false)
          OR (c.union_id IS NULL AND NOT coalesce(c.is_platform, false) AND c.asset IS DISTINCT FROM 'diamonds'
              AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id)));
  IF v_solo IS NULL OR NOT public.fn_can_read_club_leaderboard(p_union_id) THEN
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
     WHERE ((NOT v_solo AND t.union_id = p_union_id)
            OR (v_solo AND t.club_id = p_union_id AND t.union_id IS NULL)) AND t.status = 'COMPLETED'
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

CREATE OR REPLACE FUNCTION public.fn_union_new_players(p_union_id uuid, p_limit integer DEFAULT 25)
RETURNS TABLE(user_id uuid, display_name text, avatar_url text, hands bigint, days_left integer,
  rank integer, is_me boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_solo boolean;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
BEGIN
  -- A chip club outside every union is its own board, like a union (owner, 2026-12-31).
  SELECT NOT coalesce(c.is_union, false) INTO v_solo FROM public.clubs c
   WHERE c.id = p_union_id
     AND (coalesce(c.is_union, false)
          OR (c.union_id IS NULL AND NOT coalesce(c.is_platform, false) AND c.asset IS DISTINCT FROM 'diamonds'
              AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id)));
  IF v_solo IS NULL OR NOT public.fn_can_read_club_leaderboard(p_union_id) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH scope AS MATERIALIZED (
    SELECT uc.club_id FROM public.union_clubs uc WHERE NOT v_solo AND uc.union_id = p_union_id
    UNION ALL SELECT p_union_id WHERE v_solo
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

CREATE OR REPLACE FUNCTION public.fn_union_weekly_play(p_union_id uuid, p_weeks integer DEFAULT 8)
RETURNS TABLE(club_id uuid, club_name text, week_start timestamptz, active_players integer, hands bigint,
  since_prizes boolean, is_current boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_solo boolean;
  v_weeks integer := least(greatest(coalesce(p_weeks, 8), 1), 26);
  v_this date;
  v_prizes date;
BEGIN
  -- A chip club outside every union is its own board, like a union (owner, 2026-12-31).
  SELECT NOT coalesce(c.is_union, false) INTO v_solo FROM public.clubs c
   WHERE c.id = p_union_id
     AND (coalesce(c.is_union, false)
          OR (c.union_id IS NULL AND NOT coalesce(c.is_platform, false) AND c.asset IS DISTINCT FROM 'diamonds'
              AND NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id = c.id)));
  -- The people who set the board's prizes: a union's wallet managers, or a
  -- standalone club's owner and co-owners (fn_leaderboard_reward_contexts).
  IF auth.uid() IS NULL OR v_solo IS NULL OR NOT (CASE WHEN v_solo THEN
       EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_union_id AND c.owner_id = auth.uid())
       OR EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = p_union_id AND m.user_id = auth.uid()
                   AND m.role IN ('owner', 'co_owner') AND coalesce(m.status, 'active') IN ('active', 'approved'))
     ELSE public.fn_union_can_manage_wallets(p_union_id, auth.uid()) END) THEN
    RAISE EXCEPTION 'Only The Owner Or A Manager Can Read Weekly Play' USING ERRCODE = '42501';
  END IF;
  SELECT w.start_date INTO STRICT v_this FROM public.fn_leaderboard_period_window('weekly', 0) w;
  SELECT min(v.weekly_effective_from) INTO v_prizes
    FROM public.leaderboard_reward_program_versions v
   WHERE v.club_id = p_union_id AND v.rewards_enabled AND jsonb_array_length(v.weekly_prizes) > 0;

  RETURN QUERY
  WITH scope AS MATERIALIZED (
    SELECT uc.club_id AS cid, c.name AS cname FROM public.union_clubs uc
      JOIN public.clubs c ON c.id = uc.club_id
     WHERE NOT v_solo AND uc.union_id = p_union_id
    UNION ALL SELECT c.id, c.name FROM public.clubs c WHERE v_solo AND c.id = p_union_id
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

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_union_tournament_points(uuid,text,integer,integer)'::regprocedure)) <> '9ddee15490c5858491a846c17caf553d'
     OR md5(pg_get_functiondef('public.fn_union_new_players(uuid,integer)'::regprocedure)) <> '99bd4dd196d526fc5be20892618472ed'
     OR md5(pg_get_functiondef('public.fn_union_weekly_play(uuid,integer)'::regprocedure)) <> 'ee4ff1fd289ea774a759288c61b09ddf' THEN
    RAISE EXCEPTION 'the leaderboard readers were not installed as reviewed';
  END IF;
END $post$;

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
