-- Leaderboards count tournament hands, shared-table play and every hand dealt.
--
-- WHY. Measured on production 2026-12-30 for Midway Union:
--   * Hands Played counted cash hands only. player_stats.hands_dealt is written for
--     cash hands alone, so Dec 20-26 showed 1,156,370 hands while the same players
--     dealt 2,922,239 more in tournaments and got no credit for them.
--   * Club Dashboard Top Players read rows kept under the club that owns the table.
--     Union games are kept under the union, so the KINGS CLUB list was empty for
--     today, this week and this month.
--   * A union club's finished day ("Previous" on Daily) was empty for the same reason.
--   * All Time took 2.8 s, 2.1 s of it asking the listed-player rule about each
--     player twice through a wrapper that costs four times the rule itself.
--   * Nothing compared a board with the hands dealt, so all of this stood unseen.
--
-- WHAT.
--   1. From the weekly round that opens 2027-01-03, Hands Played is cash hands plus
--      tournament hands on every board, and the prize basis freezes the same number.
--      Earlier play, closed rounds and paid rounds are unchanged. Every other metric
--      stays on cash hands, including the 20-hand minimum for ROI and BB/100.
--   2. Top Players and a finished day count shared-table play for the club it went
--      through. Finished days are read from one small total per player per day.
--   3. The listed-player rule is asked once per ranked player, directly.
--   4. A daily check compares every board with two independent hand records.
--
-- MONEY. None moves here, and the payout functions are untouched. The union's first
-- round opens on the start date, so its rule is set before anyone plays for it.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)'::regprocedure)) = '685e178aba63c9df0dcc8f66cf4fcb3e'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_leaderboard_by_dates(uuid,text,date,date,integer,integer)'::regprocedure)) = '3f6862ef07e202e0a20dd98bd9059803'
-- @live-proof: md5(pg_get_functiondef('public.fn_leaderboard_complete_round_basis(uuid,text,date,date)'::regprocedure)) = 'd448e12b798521a521f8e5df3c001961'
-- @live-proof: md5(pg_get_functiondef('public.fn_global_leaderboard_period(text,text,integer,integer)'::regprocedure)) = 'bac94b85717fcbc0c0c812f7d344fa9a'
-- @live-proof: md5(pg_get_functiondef('public.fn_global_leaderboard_by_dates(text,date,date,integer,integer)'::regprocedure)) = 'a439065073d190f05ce4abebb1616e10'
-- @live-proof: md5(pg_get_functiondef('public.ca_club_top_players(uuid,timestamptz,integer,text)'::regprocedure)) = '7839572c896fd324b27fc03058448766'
-- @live-proof: (SELECT count(*) FROM cron.job WHERE jobname IN ('ca-leaderboard-hands-check-daily','ca-member-play-days-hourly') AND active) = 2
-- @live-proof: public.fn_leaderboard_tournament_hands_from() = '2027-01-03'::date
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

DO $window$
BEGIN
  -- The rule may only start with a round nobody has played in yet.
  IF (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date >= '2027-01-03'::date
     AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname='fn_leaderboard_tournament_hands_from')
     AND EXISTS (SELECT 1 FROM public.leaderboard_reward_program_versions WHERE rewards_enabled
                  AND club_id='fade0000-0000-0000-0000-000000000001') THEN
    RAISE EXCEPTION 'TOURNAMENT_HANDS_START_DATE_HAS_PASSED';
  END IF;
END
$window$;

CREATE FUNCTION public.fn_leaderboard_tournament_hands_from() RETURNS date
LANGUAGE sql IMMUTABLE SET search_path TO 'public','pg_temp'
AS $function$ SELECT '2027-01-03'::date $function$;
REVOKE ALL ON FUNCTION public.fn_leaderboard_tournament_hands_from() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_leaderboard_tournament_hands_from() TO authenticated, service_role;

-- Tournament hands per player from the per-club daily record. A union's row covers
-- its clubs; a club covers the hands played through it; NULL covers every chip club.
CREATE FUNCTION smarter_private.fn_leaderboard_tournament_hands(p_club_id uuid, p_from date, p_to date)
RETURNS TABLE(user_id uuid, hands numeric)
LANGUAGE sql STABLE SET search_path TO 'public','pg_temp'
AS $function$
  SELECT f.user_id, sum(f.hands)::numeric
    FROM public.member_record_daily_facts f
   WHERE f.is_mtt AND f.hands > 0
     AND f.club_id = ANY (ARRAY(
       SELECT p_club_id WHERE p_club_id IS NOT NULL
       UNION SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id = p_club_id
       UNION SELECT c.id FROM public.clubs c WHERE p_club_id IS NULL AND c.asset = 'chips'))
     AND CASE WHEN p_from IS NULL
              THEN (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date >= public.fn_leaderboard_tournament_hands_from()
              ELSE f.played_on >= greatest(p_from, public.fn_leaderboard_tournament_hands_from()) END
     AND (p_to IS NULL OR f.played_on < p_to)
   GROUP BY f.user_id
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_leaderboard_tournament_hands(uuid,date,date) FROM PUBLIC, anon, authenticated;

-- A player's own tournament hands by day, for their week on the board.
CREATE FUNCTION public.fn_my_tournament_hands_by_day(p_club_id uuid DEFAULT NULL)
RETURNS TABLE(played_on date, hands bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
  SELECT f.played_on, sum(f.hands)::bigint
    FROM public.member_record_daily_facts f
   WHERE auth.uid() IS NOT NULL AND f.user_id = auth.uid() AND f.is_mtt AND f.hands > 0
     AND f.club_id = ANY (ARRAY(
       SELECT p_club_id WHERE p_club_id IS NOT NULL
       UNION SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id = p_club_id
       UNION SELECT c.id FROM public.clubs c WHERE p_club_id IS NULL AND c.asset = 'chips'))
     AND f.played_on >= greatest((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 9, public.fn_leaderboard_tournament_hands_from())
   GROUP BY f.played_on ORDER BY f.played_on
$function$;
REVOKE ALL ON FUNCTION public.fn_my_tournament_hands_by_day(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_tournament_hands_by_day(uuid) TO authenticated, service_role;

-- One total per player, club and finished day. club_member_daily_stats keeps a row per
-- table, 3.9 million of them for the union, too many to add up while a page waits.
CREATE TABLE public.ca_member_play_day_totals (
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  stat_date date NOT NULL,
  hands_played bigint NOT NULL,
  hands_attributed bigint NOT NULL,
  hands_won bigint NOT NULL,
  total_won numeric NOT NULL,
  profit numeric NOT NULL,
  biggest_pot_won numeric NOT NULL,
  PRIMARY KEY (club_id, user_id, stat_date)
);
CREATE TABLE public.ca_member_play_day_rolled (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  through date,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.ca_member_play_day_rolled(through) VALUES (NULL);
CREATE TABLE public.ca_leaderboard_hands_checks (
  checked_day date PRIMARY KEY,
  checked_at timestamptz NOT NULL DEFAULT now(),
  boards integer NOT NULL,
  clean boolean NOT NULL,
  detail jsonb NOT NULL
);
ALTER TABLE public.ca_member_play_day_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ca_member_play_day_rolled ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ca_leaderboard_hands_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_member_play_day_totals, public.ca_member_play_day_rolled, public.ca_leaderboard_hands_checks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_member_play_day_totals, public.ca_member_play_day_rolled, public.ca_leaderboard_hands_checks TO service_role;

-- Adds up finished days, oldest first. The last two days stay on the live rows, so a
-- hand saved late is still counted.
CREATE FUNCTION public.fn_ca_roll_member_play_days(p_days integer DEFAULT 40)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_through date;
  v_last date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 3;
  v_day date;
  v_done integer := 0;
  v_rows bigint := 0;
  v_n bigint;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-member-play-days',0)) THEN
    RETURN jsonb_build_object('ok',true,'skipped','already_running');
  END IF;
  SELECT r.through INTO v_through FROM public.ca_member_play_day_rolled r;
  IF v_through IS NULL THEN
    SELECT min(s.stat_date)-1 INTO v_through FROM public.club_member_daily_stats s;
  END IF;
  IF v_through IS NULL THEN RETURN jsonb_build_object('ok',true,'days',0,'through',NULL); END IF;
  WHILE v_through < v_last AND v_done < greatest(coalesce(p_days,40),1) LOOP
    v_day := v_through + 1;
    INSERT INTO public.ca_member_play_day_totals AS t
      (club_id,user_id,stat_date,hands_played,hands_attributed,hands_won,total_won,profit,biggest_pot_won)
    SELECT s.club_id,s.user_id,s.stat_date,sum(s.hands_played),sum(coalesce(s.hands_attributed,0)),sum(s.hands_won),
           sum(s.total_won),sum(s.profit),max(coalesce(s.biggest_pot_won,0))
      FROM public.club_member_daily_stats s WHERE s.stat_date = v_day
     GROUP BY s.club_id,s.user_id,s.stat_date
    ON CONFLICT (club_id,user_id,stat_date) DO UPDATE SET
      hands_played=EXCLUDED.hands_played,hands_attributed=EXCLUDED.hands_attributed,hands_won=EXCLUDED.hands_won,
      total_won=EXCLUDED.total_won,profit=EXCLUDED.profit,biggest_pot_won=EXCLUDED.biggest_pot_won;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_rows := v_rows + v_n; v_done := v_done + 1; v_through := v_day;
  END LOOP;
  UPDATE public.ca_member_play_day_rolled SET through=v_through, updated_at=now() WHERE singleton;
  RETURN jsonb_build_object('ok',true,'days',v_done,'rows',v_rows,'through',v_through);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_roll_member_play_days(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_roll_member_play_days(integer) TO service_role;

DO $migration$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_functiondef('public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'e26103120058b1d3521598a3ef0b0d35' THEN RAISE EXCEPTION 'BOARD_HANDS_PREIMAGE_fn_club_leaderboard_period_v2'; END IF;
  IF cardinality(string_to_array(v_def,$o1$       AND (v_union IS NULL OR v_is_all_time)
  ),
  scored AS ($o1$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_1'; END IF;
  v_def:=replace(v_def,$o1$       AND (v_union IS NULL OR v_is_all_time)
  ),
  scored AS ($o1$,$n1$       AND (v_union IS NULL OR v_is_all_time)
    UNION ALL
    -- Tournament hands count in Hands Played, and in no other metric.
    SELECT th.user_id,th.hands,0::numeric,0::numeric,0::numeric,0::numeric,0::numeric,
           CASE WHEN v_is_all_time OR v_prev_end>v_baseline THEN pt.hands END,NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric
      FROM smarter_private.fn_leaderboard_tournament_hands(p_club_id,CASE WHEN NOT v_is_all_time THEN v_period_start END,NULL::date) th
      LEFT JOIN smarter_private.fn_leaderboard_tournament_hands(p_club_id,CASE WHEN NOT v_is_all_time THEN v_period_start END,v_prev_end) pt ON pt.user_id=th.user_id
     WHERE p_metric='hands_played'
       AND (v_union IS NULL OR th.user_id IN (SELECT a.user_id FROM att_club a))
  ),
  scored AS MATERIALIZED ($n1$);
  IF cardinality(string_to_array(v_def,$o2$public.fn_ca_listed_player(s.uid)$o2$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_2'; END IF;
  v_def:=replace(v_def,$o2$public.fn_ca_listed_player(s.uid)$o2$,$n2$smarter_private.fn_ca_listed_player(s.uid)$n2$);
  IF md5(v_def)<>'685e178aba63c9df0dcc8f66cf4fcb3e' THEN RAISE EXCEPTION 'BOARD_HANDS_POSTIMAGE_fn_club_leaderboard_period_v2'; END IF;
  EXECUTE v_def;
  SELECT pg_get_functiondef('public.fn_club_leaderboard_by_dates(uuid,text,date,date,integer,integer)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'988b21c1bfdf0b6ad345f30547c89573' THEN RAISE EXCEPTION 'BOARD_HANDS_PREIMAGE_fn_club_leaderboard_by_dates'; END IF;
  IF cardinality(string_to_array(v_def,$o3$  v_previous_start date;
BEGIN$o3$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_3'; END IF;
  v_def:=replace(v_def,$o3$  v_previous_start date;
BEGIN$o3$,$n3$  v_previous_start date;
  v_union uuid;
  v_scope uuid[] := ARRAY[p_club_id];
BEGIN$n3$);
  IF cardinality(string_to_array(v_def,$o4$          tournaments_won numeric,total_rake numeric,sum_big_blind numeric)
        UNION ALL$o4$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_4'; END IF;
  v_def:=replace(v_def,$o4$          tournaments_won numeric,total_rake numeric,sum_big_blind numeric)
        UNION ALL$o4$,$n4$          tournaments_won numeric,total_rake numeric,sum_big_blind numeric,tournament_hands numeric)
        UNION ALL$n4$);
  IF cardinality(string_to_array(v_def,$o5$          tournaments_won numeric,total_rake numeric,sum_big_blind numeric)
      ), scored AS ($o5$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_5'; END IF;
  v_def:=replace(v_def,$o5$          tournaments_won numeric,total_rake numeric,sum_big_blind numeric)
      ), scored AS ($o5$,$n5$          tournaments_won numeric,total_rake numeric,sum_big_blind numeric,tournament_hands numeric)
      ), scored AS MATERIALIZED ($n5$);
  IF cardinality(string_to_array(v_def,$o6$          WHEN 'hands_played' THEN d.hands_played
$o6$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_6'; END IF;
  v_def:=replace(v_def,$o6$          WHEN 'hands_played' THEN d.hands_played
$o6$,$n6$          WHEN 'hands_played' THEN d.hands_played+COALESCE(d.tournament_hands,0)
$n6$);
  IF cardinality(string_to_array(v_def,$o7$AND public.fn_ca_listed_player(s.user_id) AND (s.hands_played>0 OR$o7$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_7'; END IF;
  v_def:=replace(v_def,$o7$AND public.fn_ca_listed_player(s.user_id) AND (s.hands_played>0 OR$o7$,$n7$AND smarter_private.fn_ca_listed_player(s.user_id) AND ((p_metric='hands_played' AND s.tournament_hands>0) OR s.hands_played>0 OR$n7$);
  IF cardinality(string_to_array(v_def,$o8$      SELECT r.user_id,r.hands_played,r.total_winnings$o8$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_8'; END IF;
  v_def:=replace(v_def,$o8$      SELECT r.user_id,r.hands_played,r.total_winnings$o8$,$n8$      SELECT r.user_id,CASE WHEN p_metric='hands_played' THEN r.score ELSE r.hands_played END,r.total_winnings$n8$);
  IF cardinality(string_to_array(v_def,$o9$  v_span := GREATEST(v_end - v_start, 1);
$o9$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_9'; END IF;
  v_def:=replace(v_def,$o9$  v_span := GREATEST(v_end - v_start, 1);
$o9$,$n9$  v_span := GREATEST(v_end - v_start, 1);
  -- A day has no settled round behind it. A union club's day ranks the play
  -- that went through it, across the union's shared tables, as its open boards do.
  IF v_period IS NULL THEN
    SELECT uc.union_id INTO v_union FROM public.union_clubs uc WHERE uc.club_id = p_club_id LIMIT 1;
    IF v_union IS NOT NULL THEN
      SELECT array_agg(DISTINCT s.id) INTO v_scope
        FROM (SELECT v_union AS id UNION SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id = v_union) s;
    END IF;
  END IF;
$n9$);
  IF cardinality(string_to_array(v_def,$o10$  WITH end_s AS (
    SELECT ps.user_id AS uid, ps.hands_dealt::numeric AS h,
           ps.total_winnings AS w, ps.total_losses AS l,
           ps.tournaments_won::numeric AS t, ps.total_rake AS rk,
           ps.sum_big_blind AS bb
      FROM public.ca_stats_player_stats_real ps
     WHERE v_use_live AND ps.club_id = p_club_id
    UNION ALL
    SELECT s.user_id, s.hands_dealt::numeric, s.total_winnings, s.total_losses,
           s.tournaments_won::numeric, s.total_rake, s.sum_big_blind
      FROM public.ca_stats_player_stats_snapshots_real s
     WHERE NOT v_use_live AND s.club_id = p_club_id AND s.snapshot_date = v_end_snap
  ),$o10$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_10'; END IF;
  v_def:=replace(v_def,$o10$  WITH end_s AS (
    SELECT ps.user_id AS uid, ps.hands_dealt::numeric AS h,
           ps.total_winnings AS w, ps.total_losses AS l,
           ps.tournaments_won::numeric AS t, ps.total_rake AS rk,
           ps.sum_big_blind AS bb
      FROM public.ca_stats_player_stats_real ps
     WHERE v_use_live AND ps.club_id = p_club_id
    UNION ALL
    SELECT s.user_id, s.hands_dealt::numeric, s.total_winnings, s.total_losses,
           s.tournaments_won::numeric, s.total_rake, s.sum_big_blind
      FROM public.ca_stats_player_stats_snapshots_real s
     WHERE NOT v_use_live AND s.club_id = p_club_id AND s.snapshot_date = v_end_snap
  ),$o10$,$n10$  WITH att AS MATERIALIZED (
    SELECT f.user_id FROM (
      SELECT DISTINCT ON (q.user_id) q.user_id,q.club_id
        FROM (SELECT r.user_id,r.club_id,sum(r.hands) AS hands
                FROM public.ca_stats_member_record_daily_facts r JOIN public.union_clubs uc
                  ON uc.club_id=r.club_id AND uc.union_id=v_union
               WHERE v_union IS NOT NULL AND r.hands>0 AND r.played_on>=v_start AND r.played_on<v_end
               GROUP BY r.user_id,r.club_id) q
       ORDER BY q.user_id,q.hands DESC,q.club_id) f
     WHERE f.club_id=p_club_id
  ), end_s AS (
    SELECT ps.user_id AS uid, sum(ps.hands_dealt)::numeric AS h,
           sum(ps.total_winnings) AS w, sum(ps.total_losses) AS l,
           sum(ps.tournaments_won)::numeric AS t, sum(ps.total_rake) AS rk,
           sum(ps.sum_big_blind) AS bb
      FROM public.ca_stats_player_stats_real ps
     WHERE ps.club_id = ANY(v_scope)
       AND (v_union IS NULL OR ps.user_id IN (SELECT a.user_id FROM att a))
       AND v_use_live
     GROUP BY ps.user_id
    UNION ALL
    SELECT s.user_id, sum(s.hands_dealt)::numeric, sum(s.total_winnings), sum(s.total_losses),
           sum(s.tournaments_won)::numeric, sum(s.total_rake), sum(s.sum_big_blind)
      FROM public.ca_stats_player_stats_snapshots_real s
     WHERE s.club_id = ANY(v_scope)
       AND (v_union IS NULL OR s.user_id IN (SELECT a.user_id FROM att a))
       AND NOT v_use_live AND s.snapshot_date = v_end_snap
     GROUP BY s.user_id
  ),$n10$);
  IF cardinality(string_to_array(v_def,$o11$    SELECT s.user_id AS uid, s.hands_dealt::numeric AS h,
           s.total_winnings AS w, s.total_losses AS l,
           s.tournaments_won::numeric AS t, s.total_rake AS rk,
           s.sum_big_blind AS bb
      FROM public.ca_stats_player_stats_snapshots_real s
     WHERE s.club_id = p_club_id
       AND v_baseline IS NOT NULL
       AND s.snapshot_date = v_baseline$o11$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_11'; END IF;
  v_def:=replace(v_def,$o11$    SELECT s.user_id AS uid, s.hands_dealt::numeric AS h,
           s.total_winnings AS w, s.total_losses AS l,
           s.tournaments_won::numeric AS t, s.total_rake AS rk,
           s.sum_big_blind AS bb
      FROM public.ca_stats_player_stats_snapshots_real s
     WHERE s.club_id = p_club_id
       AND v_baseline IS NOT NULL
       AND s.snapshot_date = v_baseline$o11$,$n11$    SELECT s.user_id AS uid, sum(s.hands_dealt)::numeric AS h,
           sum(s.total_winnings) AS w, sum(s.total_losses) AS l,
           sum(s.tournaments_won)::numeric AS t, sum(s.total_rake) AS rk,
           sum(s.sum_big_blind) AS bb
      FROM public.ca_stats_player_stats_snapshots_real s
     WHERE s.club_id = ANY(v_scope)
       AND (v_union IS NULL OR s.user_id IN (SELECT a.user_id FROM att a))
       AND v_baseline IS NOT NULL AND s.snapshot_date = v_baseline
     GROUP BY s.user_id$n11$);
  IF cardinality(string_to_array(v_def,$o12$    SELECT s.user_id AS uid, s.hands_dealt::numeric AS h,
           s.total_winnings AS w, s.total_losses AS l,
           s.tournaments_won::numeric AS t, s.sum_big_blind AS bb
      FROM public.ca_stats_player_stats_snapshots_real s
     WHERE s.club_id = p_club_id
       AND v_prev_start IS NOT NULL
       AND s.snapshot_date = v_prev_start$o12$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_12'; END IF;
  v_def:=replace(v_def,$o12$    SELECT s.user_id AS uid, s.hands_dealt::numeric AS h,
           s.total_winnings AS w, s.total_losses AS l,
           s.tournaments_won::numeric AS t, s.sum_big_blind AS bb
      FROM public.ca_stats_player_stats_snapshots_real s
     WHERE s.club_id = p_club_id
       AND v_prev_start IS NOT NULL
       AND s.snapshot_date = v_prev_start$o12$,$n12$    SELECT s.user_id AS uid, sum(s.hands_dealt)::numeric AS h,
           sum(s.total_winnings) AS w, sum(s.total_losses) AS l,
           sum(s.tournaments_won)::numeric AS t, sum(s.sum_big_blind) AS bb
      FROM public.ca_stats_player_stats_snapshots_real s
     WHERE s.club_id = ANY(v_scope)
       AND (v_union IS NULL OR s.user_id IN (SELECT a.user_id FROM att a))
       AND v_prev_start IS NOT NULL AND s.snapshot_date = v_prev_start
     GROUP BY s.user_id$n12$);
  IF cardinality(string_to_array(v_def,$o13$      LEFT JOIN prev_s p ON p.uid = e.uid
  ),
  scored AS ($o13$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_13'; END IF;
  v_def:=replace(v_def,$o13$      LEFT JOIN prev_s p ON p.uid = e.uid
  ),
  scored AS ($o13$,$n13$      LEFT JOIN prev_s p ON p.uid = e.uid
    UNION ALL
    -- Tournament hands count in Hands Played, and in no other metric.
    SELECT th.user_id,th.hands,0::numeric,0::numeric,0::numeric,0::numeric,0::numeric,
           CASE WHEN true THEN pt.hands END,NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric
      FROM smarter_private.fn_leaderboard_tournament_hands(p_club_id,v_start,v_end) th
      LEFT JOIN smarter_private.fn_leaderboard_tournament_hands(p_club_id,v_start - v_span,v_start) pt ON pt.user_id=th.user_id
     WHERE p_metric='hands_played'
       AND (v_union IS NULL OR th.user_id IN (SELECT a.user_id FROM att a))
  ),
  scored AS MATERIALIZED ($n13$);
  IF cardinality(string_to_array(v_def,$o14$      FROM cur c
$o14$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_14'; END IF;
  v_def:=replace(v_def,$o14$      FROM cur c
$o14$,$n14$      FROM (SELECT g.uid,sum(g.d_hands) AS d_hands,sum(g.d_win) AS d_win,sum(g.d_loss) AS d_loss,
                   sum(g.d_twon) AS d_twon,sum(g.d_rake) AS d_rake,sum(g.d_bb) AS d_bb,
                   sum(g.p_hands) AS p_hands,sum(g.p_win) AS p_win,sum(g.p_loss) AS p_loss,
                   sum(g.p_twon) AS p_twon,sum(g.p_bb) AS p_bb
              FROM cur g GROUP BY g.uid) c
$n14$);
  IF cardinality(string_to_array(v_def,$o15$public.fn_ca_listed_player(s.uid)$o15$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_15'; END IF;
  v_def:=replace(v_def,$o15$public.fn_ca_listed_player(s.uid)$o15$,$n15$smarter_private.fn_ca_listed_player(s.uid)$n15$);
  IF md5(v_def)<>'3f6862ef07e202e0a20dd98bd9059803' THEN RAISE EXCEPTION 'BOARD_HANDS_POSTIMAGE_fn_club_leaderboard_by_dates'; END IF;
  EXECUTE v_def;
  SELECT pg_get_functiondef('public.fn_leaderboard_complete_round_basis(uuid,text,date,date)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'363814f81d456a296fe7de83c17b998a' THEN RAISE EXCEPTION 'BOARD_HANDS_PREIMAGE_fn_leaderboard_complete_round_basis'; END IF;
  IF cardinality(string_to_array(v_def,$o16$  v_frozen jsonb;
BEGIN$o16$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_16'; END IF;
  v_def:=replace(v_def,$o16$  v_frozen jsonb;
BEGIN$o16$,$n16$  v_frozen jsonb;
  v_tournament jsonb;
BEGIN$n16$);
  IF cardinality(string_to_array(v_def,$o17$WITH membership AS MATERIALIZED ($o17$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_17'; END IF;
  v_def:=replace(v_def,$o17$WITH membership AS MATERIALIZED ($o17$,$n17$WITH joined_club AS MATERIALIZED ($n17$);
  IF cardinality(string_to_array(v_def,$o18$), home AS MATERIALIZED (
  SELECT * FROM membership WHERE club_id=p_club_id$o18$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_18'; END IF;
  v_def:=replace(v_def,$o18$), home AS MATERIALIZED (
  SELECT * FROM membership WHERE club_id=p_club_id$o18$,$n18$), played_club AS MATERIALIZED (
  -- From the start date a round credits the club the play went through.
  SELECT DISTINCT ON (q.user_id) q.user_id,q.club_id,NULL::timestamptz AS joined_at
    FROM (SELECT r.user_id,r.club_id,sum(r.hands) AS hands FROM public.ca_stats_member_record_daily_facts r
            JOIN public.union_clubs uc ON uc.club_id=r.club_id AND uc.union_id=v_union
           WHERE p_start>=public.fn_leaderboard_tournament_hands_from()
             AND r.hands>0 AND r.played_on>=p_start AND r.played_on<p_end
           GROUP BY r.user_id,r.club_id) q
   ORDER BY q.user_id,q.hands DESC,q.club_id
), membership AS MATERIALIZED (
  SELECT j.* FROM joined_club j WHERE p_start<public.fn_leaderboard_tournament_hands_from()
  UNION ALL SELECT p.* FROM played_club p
), home AS MATERIALIZED (
  SELECT * FROM membership WHERE club_id=p_club_id$n18$);
  IF cardinality(string_to_array(v_def,$o19$  'attribution_contract','union_home_join_order_v1',$o19$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_19'; END IF;
  v_def:=replace(v_def,$o19$  'attribution_contract','union_home_join_order_v1',$o19$,$n19$  'attribution_contract',CASE WHEN p_start<public.fn_leaderboard_tournament_hands_from() THEN 'union_home_join_order_v1' ELSE 'union_play_through_v1' END,$n19$);
  IF cardinality(string_to_array(v_def,$o20$    'rows', v_rows) || COALESCE(v_union_basis-'rows','{}'::jsonb);$o20$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_20'; END IF;
  v_def:=replace(v_def,$o20$    'rows', v_rows) || COALESCE(v_union_basis-'rows','{}'::jsonb);$o20$,$n20$    'rows', v_rows) || COALESCE(v_union_basis-'rows','{}'::jsonb) || COALESCE(v_tournament,'{}'::jsonb);$n20$);
  IF cardinality(string_to_array(v_def,$o21$  RETURN jsonb_build_object('basis_version', 'complete_capture_v2', 'complete', true,$o21$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_21'; END IF;
  v_def:=replace(v_def,$o21$  RETURN jsonb_build_object('basis_version', 'complete_capture_v2', 'complete', true,$o21$,$n21$  -- From the published start date a round's Hands Played counts tournament hands.
  -- They are frozen in this basis with the counters; earlier rounds are unchanged.
  IF p_end > public.fn_leaderboard_tournament_hands_from() THEN
    SELECT COALESCE(jsonb_agg(COALESCE(d.row_data, jsonb_build_object('user_id',COALESCE(d.uid,th.user_id),
        'hands_played',0,'total_winnings',0,'total_losses',0,'tournaments_won',0,'total_rake',0,'sum_big_blind',0))
        || jsonb_build_object('tournament_hands',COALESCE(th.hands,0)) ORDER BY COALESCE(d.uid,th.user_id)),'[]'::jsonb)
      INTO v_rows
    FROM (SELECT (e.value->>'user_id')::uuid AS uid, e.value AS row_data FROM jsonb_array_elements(v_rows) e) d
    FULL JOIN (SELECT t.user_id,t.hands FROM smarter_private.fn_leaderboard_tournament_hands(p_club_id,p_start,p_end) t
       WHERE v_union IS NULL OR t.user_id IN (SELECT (m.value->>'user_id')::uuid
         FROM jsonb_array_elements(v_union_basis->'attribution_roster') m)) th ON th.user_id=d.uid;
    v_tournament := jsonb_build_object('tournament_hands_contract','member_record_daily_facts_v1',
      'tournament_hands_from',public.fn_leaderboard_tournament_hands_from());
  END IF;
  RETURN jsonb_build_object('basis_version', 'complete_capture_v2', 'complete', true,$n21$);
  IF md5(v_def)<>'d448e12b798521a521f8e5df3c001961' THEN RAISE EXCEPTION 'BOARD_HANDS_POSTIMAGE_fn_leaderboard_complete_round_basis'; END IF;
  EXECUTE v_def;
  SELECT pg_get_functiondef('public.fn_global_leaderboard_period(text,text,integer,integer)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'1d3e601aff1ab8380452307dd9ea5df0' THEN RAISE EXCEPTION 'BOARD_HANDS_PREIMAGE_fn_global_leaderboard_period'; END IF;
  IF cardinality(string_to_array(v_def,$o22$      LEFT JOIN snap pe ON pe.uid=c.uid AND pe.d=v_prev_end
  ),
  scored AS ($o22$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_22'; END IF;
  v_def:=replace(v_def,$o22$      LEFT JOIN snap pe ON pe.uid=c.uid AND pe.d=v_prev_end
  ),
  scored AS ($o22$,$n22$      LEFT JOIN snap pe ON pe.uid=c.uid AND pe.d=v_prev_end
    UNION ALL
    -- Tournament hands count in Hands Played, and in no other metric.
    SELECT th.user_id,th.hands,0::numeric,0::numeric,0::numeric,0::numeric,0::numeric,
           CASE WHEN v_is_all_time OR v_prev_end>v_baseline THEN pt.hands END,NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric
      FROM smarter_private.fn_leaderboard_tournament_hands(NULL::uuid,CASE WHEN NOT v_is_all_time THEN v_period_start END,NULL::date) th
      LEFT JOIN smarter_private.fn_leaderboard_tournament_hands(NULL::uuid,CASE WHEN NOT v_is_all_time THEN v_period_start END,v_prev_end) pt ON pt.user_id=th.user_id
     WHERE p_metric='hands_played'
  ),
  scored AS MATERIALIZED ($n22$);
  IF cardinality(string_to_array(v_def,$o23$      FROM cur c
$o23$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_23'; END IF;
  v_def:=replace(v_def,$o23$      FROM cur c
$o23$,$n23$      FROM (SELECT g.uid,sum(g.d_hands) AS d_hands,sum(g.d_win) AS d_win,sum(g.d_loss) AS d_loss,
                   sum(g.d_twon) AS d_twon,sum(g.d_rake) AS d_rake,sum(g.d_bb) AS d_bb,
                   sum(g.p_hands) AS p_hands,sum(g.p_win) AS p_win,sum(g.p_loss) AS p_loss,
                   sum(g.p_twon) AS p_twon,sum(g.p_bb) AS p_bb
              FROM cur g GROUP BY g.uid) c
$n23$);
  IF cardinality(string_to_array(v_def,$o24$public.fn_ca_listed_player(s.uid)$o24$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_24'; END IF;
  v_def:=replace(v_def,$o24$public.fn_ca_listed_player(s.uid)$o24$,$n24$smarter_private.fn_ca_listed_player(s.uid)$n24$);
  IF md5(v_def)<>'bac94b85717fcbc0c0c812f7d344fa9a' THEN RAISE EXCEPTION 'BOARD_HANDS_POSTIMAGE_fn_global_leaderboard_period'; END IF;
  EXECUTE v_def;
  SELECT pg_get_functiondef('public.fn_global_leaderboard_by_dates(text,date,date,integer,integer)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'527c00e62cb1e9d06ecd6b861c462bb2' THEN RAISE EXCEPTION 'BOARD_HANDS_PREIMAGE_fn_global_leaderboard_by_dates'; END IF;
  IF cardinality(string_to_array(v_def,$o25$      LEFT JOIN prev_s p ON p.uid = e.uid
  ),
  scored AS ($o25$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_25'; END IF;
  v_def:=replace(v_def,$o25$      LEFT JOIN prev_s p ON p.uid = e.uid
  ),
  scored AS ($o25$,$n25$      LEFT JOIN prev_s p ON p.uid = e.uid
    UNION ALL
    -- Tournament hands count in Hands Played, and in no other metric.
    SELECT th.user_id,th.hands,0::numeric,0::numeric,0::numeric,0::numeric,0::numeric,
           CASE WHEN true THEN pt.hands END,NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric
      FROM smarter_private.fn_leaderboard_tournament_hands(NULL::uuid,v_start,v_end) th
      LEFT JOIN smarter_private.fn_leaderboard_tournament_hands(NULL::uuid,v_start - v_span,v_start) pt ON pt.user_id=th.user_id
     WHERE p_metric='hands_played'
  ),
  scored AS MATERIALIZED ($n25$);
  IF cardinality(string_to_array(v_def,$o26$      FROM cur c
$o26$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_26'; END IF;
  v_def:=replace(v_def,$o26$      FROM cur c
$o26$,$n26$      FROM (SELECT g.uid,sum(g.d_hands) AS d_hands,sum(g.d_win) AS d_win,sum(g.d_loss) AS d_loss,
                   sum(g.d_twon) AS d_twon,sum(g.d_rake) AS d_rake,sum(g.d_bb) AS d_bb,
                   sum(g.p_hands) AS p_hands,sum(g.p_win) AS p_win,sum(g.p_loss) AS p_loss,
                   sum(g.p_twon) AS p_twon,sum(g.p_bb) AS p_bb
              FROM cur g GROUP BY g.uid) c
$n26$);
  IF cardinality(string_to_array(v_def,$o27$public.fn_ca_listed_player(s.uid)$o27$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_27'; END IF;
  v_def:=replace(v_def,$o27$public.fn_ca_listed_player(s.uid)$o27$,$n27$smarter_private.fn_ca_listed_player(s.uid)$n27$);
  IF md5(v_def)<>'a439065073d190f05ce4abebb1616e10' THEN RAISE EXCEPTION 'BOARD_HANDS_POSTIMAGE_fn_global_leaderboard_by_dates'; END IF;
  EXECUTE v_def;
  SELECT pg_get_functiondef('public.ca_club_top_players(uuid,timestamptz,integer,text)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'165e742315e70904223c33d493c8452b' THEN RAISE EXCEPTION 'BOARD_HANDS_PREIMAGE_ca_club_top_players'; END IF;
  IF cardinality(string_to_array(v_def,$o28$  v_sort text := lower(coalesce(p_sort, 'profit'));
BEGIN$o28$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_28'; END IF;
  v_def:=replace(v_def,$o28$  v_sort text := lower(coalesce(p_sort, 'profit'));
BEGIN$o28$,$n28$  v_sort text := lower(coalesce(p_sort, 'profit'));
  v_since date := (p_since AT TIME ZONE 'UTC')::date;
  v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
  v_union uuid;
  v_through date;
BEGIN$n28$);
  IF cardinality(string_to_array(v_def,$o29$  RETURN QUERY
  WITH agg AS ($o29$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_29'; END IF;
  v_def:=replace(v_def,$o29$  RETURN QUERY
  WITH agg AS ($o29$,$n29$  -- A union club's games are played at the union's shared tables, so its players'
  -- days sit under the union. Count the play of the players whose hands went
  -- through this club, as its leaderboard does. Finished days come from the daily
  -- totals; until those are built, a longer range keeps the club's own rows.
  SELECT uc.union_id INTO v_union FROM public.union_clubs uc WHERE uc.club_id = p_club_id LIMIT 1;
  SELECT r.through INTO v_through FROM public.ca_member_play_day_rolled r;
  IF v_through IS NULL OR v_through < v_today - 5 THEN
    v_through := NULL;
    IF v_since IS NULL OR v_since < v_today - 31 THEN v_union := NULL; END IF;
  END IF;

  RETURN QUERY
  WITH att AS MATERIALIZED (
    SELECT f.user_id FROM (
      SELECT DISTINCT ON (q.user_id) q.user_id, q.club_id
        FROM (SELECT r.user_id, r.club_id, sum(r.hands) AS hands
                FROM public.ca_stats_member_record_daily_facts r
                JOIN public.union_clubs uc ON uc.club_id = r.club_id AND uc.union_id = v_union
               WHERE v_union IS NOT NULL AND r.hands > 0
                 AND (v_since IS NULL OR r.played_on >= v_since)
               GROUP BY r.user_id, r.club_id) q
       ORDER BY q.user_id, q.hands DESC, q.club_id) f
     WHERE f.club_id = p_club_id
  ), days AS (
    SELECT d.user_id, d.hands_played, d.hands_attributed, d.hands_won, d.total_won, d.profit, d.biggest_pot_won
      FROM public.ca_member_play_day_totals d
     WHERE d.club_id = p_club_id AND d.stat_date <= v_through AND (v_since IS NULL OR d.stat_date >= v_since)
    UNION ALL
    SELECT d.user_id, d.hands_played, d.hands_attributed, d.hands_won, d.total_won, d.profit, d.biggest_pot_won
      FROM att a JOIN public.ca_member_play_day_totals d ON d.club_id = v_union AND d.user_id = a.user_id
     WHERE d.stat_date <= v_through AND (v_since IS NULL OR d.stat_date >= v_since)
    UNION ALL
    SELECT c.user_id, c.hands_played, c.hands_attributed, c.hands_won, c.total_won, c.profit, c.biggest_pot_won
      FROM public.ca_stats_club_member_daily_stats c
     WHERE c.club_id = p_club_id
       AND c.stat_date >= greatest(coalesce(v_through + 1, '2000-01-01'::date), coalesce(v_since, '2000-01-01'::date))
    UNION ALL
    SELECT c.user_id, c.hands_played, c.hands_attributed, c.hands_won, c.total_won, c.profit, c.biggest_pot_won
      FROM att a JOIN public.ca_stats_club_member_daily_stats c ON c.club_id = v_union AND c.user_id = a.user_id
     WHERE c.stat_date >= greatest(coalesce(v_through + 1, '2000-01-01'::date), coalesce(v_since, '2000-01-01'::date))
  ), totals AS MATERIALIZED (
    SELECT d.user_id, sum(d.hands_played)::bigint AS hands_played, sum(d.hands_attributed)::bigint AS hands_attributed,
           sum(d.hands_won)::bigint AS hands_won, sum(d.total_won) AS total_won, sum(d.profit) AS profit,
           max(d.biggest_pot_won) AS biggest_pot_won
      FROM days d GROUP BY d.user_id HAVING sum(d.hands_played) > 0
  ), agg AS ($n29$);
  IF cardinality(string_to_array(v_def,$o30$      sum(s.hands_played)::bigint              AS hands_played,
      sum(s.hands_attributed)::bigint          AS hands_attributed,
      sum(s.hands_won)::bigint                 AS hands_won,
      sum(s.total_won)                         AS total_won,
      sum(s.profit)                            AS profit,
      max(s.biggest_pot_won)                   AS biggest_pot_won,
      round(100.0 * sum(s.hands_won) / nullif(sum(s.hands_played), 0), 1) AS win_rate
    FROM public.ca_stats_club_member_daily_stats s
$o30$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_30'; END IF;
  v_def:=replace(v_def,$o30$      sum(s.hands_played)::bigint              AS hands_played,
      sum(s.hands_attributed)::bigint          AS hands_attributed,
      sum(s.hands_won)::bigint                 AS hands_won,
      sum(s.total_won)                         AS total_won,
      sum(s.profit)                            AS profit,
      max(s.biggest_pot_won)                   AS biggest_pot_won,
      round(100.0 * sum(s.hands_won) / nullif(sum(s.hands_played), 0), 1) AS win_rate
    FROM public.ca_stats_club_member_daily_stats s
$o30$,$n30$      s.hands_played,
      s.hands_attributed,
      s.hands_won,
      s.total_won,
      s.profit,
      s.biggest_pot_won,
      round(100.0 * s.hands_won / nullif(s.hands_played, 0), 1) AS win_rate
    FROM totals s
$n30$);
  IF cardinality(string_to_array(v_def,$o31$    WHERE s.club_id = p_club_id
      AND (p_since IS NULL OR s.stat_date >= (p_since AT TIME ZONE 'UTC')::date)
    GROUP BY s.user_id, pr.alias, pr.username, pr.display_name,
             pr.first_name, pr.last_name, pr.full_name, pr.avatar_url, pr.is_horse
    HAVING sum(s.hands_played) > 0 AND public.fn_ca_listed_player(s.user_id)
$o31$))<>2 THEN RAISE EXCEPTION 'BOARD_HANDS_SOURCE_31'; END IF;
  v_def:=replace(v_def,$o31$    WHERE s.club_id = p_club_id
      AND (p_since IS NULL OR s.stat_date >= (p_since AT TIME ZONE 'UTC')::date)
    GROUP BY s.user_id, pr.alias, pr.username, pr.display_name,
             pr.first_name, pr.last_name, pr.full_name, pr.avatar_url, pr.is_horse
    HAVING sum(s.hands_played) > 0 AND public.fn_ca_listed_player(s.user_id)
$o31$,$n31$    WHERE smarter_private.fn_ca_listed_player(s.user_id)
$n31$);
  IF md5(v_def)<>'7839572c896fd324b27fc03058448766' THEN RAISE EXCEPTION 'BOARD_HANDS_POSTIMAGE_ca_club_top_players'; END IF;
  EXECUTE v_def;
END
$migration$;

-- Compares each board of a finished day with the hands dealt that day. Two records are
-- kept apart from the boards: the per-table daily rows and the per-hand daily facts.
CREATE FUNCTION public.fn_ca_leaderboard_hands_check(p_day date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_day date := coalesce(p_day,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 1);
  v_mtt boolean := v_day >= public.fn_leaderboard_tournament_hands_from();
  v_scope record;
  v_r record;
  v_problems jsonb := '[]'::jsonb;
  v_boards jsonb := '[]'::jsonb;
  v_alert uuid;
  v_message text;
BEGIN
  IF v_day >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date THEN
    RAISE EXCEPTION 'Only A Finished Day Can Be Checked' USING ERRCODE='22023';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-leaderboard-hands-check',0)) THEN
    RETURN jsonb_build_object('ok',true,'skipped','already_running');
  END IF;
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);

  -- 1. The two hand records agree, player by player.
  SELECT count(*) AS players, count(*) FILTER (WHERE coalesce(f.h,0)<>coalesce(c.h,0)) AS off,
         coalesce(sum(f.h),0) AS facts, coalesce(sum(c.h),0) AS tables
    INTO v_r
    FROM (SELECT x.user_id,sum(x.hands) AS h FROM public.member_record_daily_facts x
            JOIN public.clubs k ON k.id=x.club_id AND k.asset='chips' WHERE x.played_on=v_day GROUP BY 1) f
    FULL JOIN (SELECT s.user_id,sum(s.hands_played) AS h FROM public.club_member_daily_stats s
            JOIN public.clubs k ON k.id=s.club_id AND k.asset='chips' WHERE s.stat_date=v_day GROUP BY 1) c USING (user_id);
  -- A few hands finish while the day turns over. More than one player in fifty is not that.
  IF v_r.off > greatest(3, v_r.players/50) THEN
    v_problems := v_problems || jsonb_build_object('kind','hand_records_disagree','players_off',v_r.off,'facts',v_r.facts,'tables',v_r.tables);
  END IF;

  -- 2. Every board shows the hands its players dealt.
  FOR v_scope IN
    SELECT k.id, k.name, coalesce(k.is_union,false) AS is_union, uc.union_id
      FROM public.clubs k LEFT JOIN public.union_clubs uc ON uc.club_id=k.id
     WHERE k.asset='chips' AND (
       EXISTS (SELECT 1 FROM public.member_record_daily_facts x WHERE x.club_id=k.id AND x.played_on=v_day AND x.hands>0)
       OR (k.is_union AND EXISTS (SELECT 1 FROM public.union_clubs m JOIN public.member_record_daily_facts x
             ON x.club_id=m.club_id AND x.played_on=v_day AND x.hands>0 WHERE m.union_id=k.id)))
     ORDER BY k.is_union DESC NULLS LAST, k.id
  LOOP
    WITH members AS MATERIALIZED (
      SELECT unnest(CASE WHEN v_scope.is_union OR v_scope.union_id IS NOT NULL
        THEN array_append(ARRAY(SELECT m.club_id FROM public.union_clubs m WHERE m.union_id=coalesce(v_scope.union_id,v_scope.id)),coalesce(v_scope.union_id,v_scope.id))
        ELSE ARRAY[v_scope.id] END) AS id
    ), dealt AS MATERIALIZED (
      SELECT q.user_id,
             coalesce(sum(q.hands) FILTER (WHERE NOT q.is_mtt),0) + CASE WHEN v_mtt THEN coalesce(sum(q.hands) FILTER (WHERE q.is_mtt
               AND (v_scope.union_id IS NULL OR q.club_id=v_scope.id)),0) ELSE 0 END AS hands,
             (array_agg(q.club_id ORDER BY q.club_hands DESC,q.club_id) FILTER (WHERE q.is_member))[1] AS main_club
        FROM (SELECT x.user_id,x.club_id,x.is_mtt,sum(x.hands) AS hands,
                     sum(sum(x.hands)) OVER (PARTITION BY x.user_id,x.club_id) AS club_hands,
                     x.club_id IS DISTINCT FROM v_scope.union_id AS is_member
                FROM public.member_record_daily_facts x JOIN members m ON m.id=x.club_id
               WHERE x.played_on=v_day AND x.hands>0 GROUP BY x.user_id,x.club_id,x.is_mtt) q
       GROUP BY q.user_id
    ), expected AS (
      SELECT d.user_id, d.hands FROM dealt d
       WHERE (v_scope.union_id IS NULL OR d.main_club=v_scope.id)
         AND d.hands>0 AND smarter_private.fn_ca_listed_player(d.user_id)
    ), board AS MATERIALIZED (
      SELECT b.user_id,b.hands_played,b.total_ranked
        FROM public.fn_club_leaderboard_by_dates(v_scope.id,'hands_played',v_day,v_day+1,1000000,0) b
    )
    SELECT (SELECT count(*) FROM board) AS ranked,
           (SELECT count(DISTINCT user_id) FROM board) AS people,
           (SELECT coalesce(sum(hands_played),0) FROM board) AS shown,
           (SELECT count(*) FROM expected) AS wanted,
           (SELECT coalesce(sum(hands),0) FROM expected) AS dealt,
           (SELECT count(*) FROM board b WHERE NOT smarter_private.fn_ca_listed_player(b.user_id)) AS unlisted,
           (SELECT count(*) FROM expected e LEFT JOIN board b USING (user_id)
             WHERE abs(coalesce(b.hands_played,0)-e.hands) > greatest(25, e.hands/20)) AS off,
           (SELECT count(*) FROM board b LEFT JOIN expected e USING (user_id) WHERE e.user_id IS NULL AND b.hands_played>25) AS extra
      INTO v_r;
    v_boards := v_boards || jsonb_build_object('club',v_scope.name,'club_id',v_scope.id,'ranked',v_r.ranked,'shown',v_r.shown,'dealt',v_r.dealt,'off',v_r.off,'extra',v_r.extra);
    IF v_r.unlisted>0 OR v_r.people<>v_r.ranked OR v_r.off>greatest(1,v_r.wanted/50) OR v_r.extra>greatest(1,v_r.wanted/50)
       OR abs(v_r.shown-v_r.dealt)>greatest(200,v_r.dealt/100) THEN
      v_problems := v_problems || jsonb_build_object('kind','board_disagrees','club',v_scope.name,'club_id',v_scope.id,
        'shown',v_r.shown,'dealt',v_r.dealt,'players_off',v_r.off,'extra_players',v_r.extra,'unlisted',v_r.unlisted,'duplicates',v_r.ranked-v_r.people);
    END IF;
  END LOOP;

  INSERT INTO public.ca_leaderboard_hands_checks AS c (checked_day,checked_at,boards,clean,detail)
  VALUES (v_day,now(),jsonb_array_length(v_boards),jsonb_array_length(v_problems)=0,
          jsonb_build_object('problems',v_problems,'boards',v_boards))
  ON CONFLICT (checked_day) DO UPDATE SET checked_at=EXCLUDED.checked_at,boards=EXCLUDED.boards,clean=EXCLUDED.clean,detail=EXCLUDED.detail;

  IF jsonb_array_length(v_problems)>0 THEN
    v_message := format('Leaderboards do not match the hands dealt on %s: %s problem(s) across %s boards.',
      v_day,jsonb_array_length(v_problems),jsonb_array_length(v_boards));
    INSERT INTO public.financial_alerts (severity,source,message,context)
    SELECT 'warning','fn_ca_leaderboard_hands_check',v_message,
           jsonb_build_object('day',v_day,'problems',v_problems)
     WHERE NOT EXISTS (SELECT 1 FROM public.financial_alerts a
        WHERE a.source='fn_ca_leaderboard_hands_check' AND a.resolved IS NOT TRUE AND a.context->>'day'=v_day::text)
    RETURNING id INTO v_alert;
  END IF;
  RETURN jsonb_build_object('ok',jsonb_array_length(v_problems)=0,'day',v_day,'boards',v_boards,'problems',v_problems,'alert_id',v_alert);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_leaderboard_hands_check(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_leaderboard_hands_check(date) TO service_role;

DO $jobs$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN RETURN; END IF;
  -- periodic-work: once a day after the midnight snapshot, one read per board, to catch a board that stops matching the hands dealt
  PERFORM cron.schedule('ca-leaderboard-hands-check-daily','25 1 * * *',
    $cmd$SET statement_timeout='300s'; SELECT public.fn_ca_leaderboard_hands_check();$cmd$);
  -- periodic-work: adds up one finished day per player per day; it is a no-op once the day is in, and hourly so a missed run heals itself
  PERFORM cron.schedule('ca-member-play-days-hourly','54 * * * *',
    $cmd$SET statement_timeout='300s'; SELECT public.fn_ca_roll_member_play_days(60);$cmd$);
END
$jobs$;

-- @probe-for: public.fn_club_leaderboard_period_v2
DO $probe$
DECLARE v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.fn_club_leaderboard_period_v2('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,'hands_played','all_time',50,0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_leaderboard_by_dates
DO $probe$
DECLARE v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.fn_club_leaderboard_by_dates('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,'hands_played',v_today-1,v_today,50,0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_leaderboard_complete_round_basis
DO $probe$
DECLARE v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  BEGIN
    PERFORM public.fn_leaderboard_complete_round_basis('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,'weekly',v_today-extract(dow FROM v_today)::integer-7,v_today-extract(dow FROM v_today)::integer);
  EXCEPTION WHEN SQLSTATE '55000' THEN
    -- A copy without captured rounds has no closed standings to read.
    IF SQLERRM NOT LIKE 'LEADERBOARD\_%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_global_leaderboard_period
DO $probe$
DECLARE v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.fn_global_leaderboard_period('hands_played','daily',50,0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_global_leaderboard_by_dates
DO $probe$
DECLARE v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.fn_global_leaderboard_by_dates('hands_played',v_today-1,v_today,50,0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_club_top_players
DO $probe$
DECLARE v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.ca_club_top_players('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,now(),50,'profit');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_my_tournament_hands_by_day
DO $probe$
DECLARE v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.fn_my_tournament_hands_by_day(NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_roll_member_play_days
DO $probe$
DECLARE v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.fn_ca_roll_member_play_days(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_leaderboard_hands_check
DO $probe$
DECLARE v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.fn_ca_leaderboard_hands_check((SELECT min(played_on)-1 FROM public.member_record_daily_facts));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
