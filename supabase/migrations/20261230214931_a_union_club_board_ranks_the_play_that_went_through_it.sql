-- A union club's board ranks the play that went through that club.
--
-- WHY. Measured on production 2026-12-30 (KINGS CLUB, a member of Midway Union):
--   * Today, This Week and This Month credited a player's shared-table play to the
--     club they joined FIRST. Horses left the KINGS CLUB on 2026-11-02 and dealt no
--     hand through it in December, yet 581 of the 882 players on its month board
--     were Horses, ranked on hands they played for other clubs.
--   * All Time read only the club's own rows, so play at the union's shared tables
--     was missing: 301 of the month's players were not on the All Time board.
--   * Last Week and Last Month listed the same first-club roster.
-- Owner rule 2026-11-15: each club shows only the hands played through it.
--
-- WHAT. Two display readers. A player's shared-table play belongs to the union
-- club they played most of their hands through in that window, read from the same
-- per-club daily record the VPIP and PFR boards use. All Time adds the union root
-- to the club's own rows. Counters, metrics, ranking and paging are unchanged. No
-- player is dropped by type, and nobody in December played through two clubs.
--
-- MONEY. None moves. The prize basis, settlement and payouts are untouched, and a
-- closed round that paid prizes keeps the exact standings it was settled on.
-- Verified before install on a session-local copy: KINGS CLUB 42 today, 146 this
-- week, 302 this month, 160 last week, every one a real player; no month total
-- above its All Time total; both Deep Stack Society closed rounds row for row equal.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)'::regprocedure)) = 'e26103120058b1d3521598a3ef0b0d35'
-- @live-proof: md5(pg_get_functiondef('public.fn_club_leaderboard_by_dates(uuid,text,date,date,integer,integer)'::regprocedure)) = '988b21c1bfdf0b6ad345f30547c89573'
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
DO $migration$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.fn_club_leaderboard_period_v2(uuid,text,text,integer,integer)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'ceacde1d631960b6fe5a05831b51f43f' THEN RAISE EXCEPTION 'UNION_BOARD_PREIMAGE_PERIOD'; END IF;
  v_old:=$o1$      SELECT DISTINCT ON(cm.user_id) cm.user_id,cm.club_id
        FROM public.club_members cm JOIN public.union_clubs uc
          ON uc.club_id=cm.club_id AND uc.union_id=v_union
       WHERE v_union IS NOT NULL AND NOT v_is_all_time
       ORDER BY cm.user_id,cm.joined_at ASC NULLS LAST,cm.club_id) a$o1$;
  v_new:=$n1$      SELECT DISTINCT ON(f.user_id) f.user_id,f.club_id
        FROM (SELECT r.user_id,r.club_id,sum(r.hands) AS hands
                FROM public.ca_stats_member_record_daily_facts r JOIN public.union_clubs uc
                  ON uc.club_id=r.club_id AND uc.union_id=v_union
               WHERE v_union IS NOT NULL AND r.hands>0
                 AND (v_is_all_time OR r.played_on>=v_period_start)
               GROUP BY r.user_id,r.club_id) f
       ORDER BY f.user_id,f.hands DESC,f.club_id) a$n1$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'UNION_BOARD_SOURCE_1'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  v_old:=$o2$    SELECT hc.club_id,
           COALESCE($o2$;
  v_new:=$n2$    SELECT hc.club_id,
           CASE WHEN NOT v_is_all_time THEN COALESCE($n2$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'UNION_BOARD_SOURCE_2'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  v_old:=$o3$ORDER BY s.snapshot_date ASC LIMIT 1)) AS baseline,$o3$;
  v_new:=$n3$ORDER BY s.snapshot_date ASC LIMIT 1)) END AS baseline,$n3$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'UNION_BOARD_SOURCE_3'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  v_old:=$o4$SELECT v_union AS club_id WHERE v_union IS NOT NULL AND NOT v_is_all_time$o4$;
  v_new:=$n4$SELECT v_union AS club_id WHERE v_union IS NOT NULL$n4$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'UNION_BOARD_SOURCE_4'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  v_old:=$o5$      FROM cur c$o5$;
  v_new:=$n5$      FROM (SELECT g.uid,sum(g.d_hands) AS d_hands,sum(g.d_win) AS d_win,sum(g.d_loss) AS d_loss,
                   sum(g.d_twon) AS d_twon,sum(g.d_rake) AS d_rake,sum(g.d_bb) AS d_bb,
                   sum(g.p_hands) AS p_hands,sum(g.p_win) AS p_win,sum(g.p_loss) AS p_loss,
                   sum(g.p_twon) AS p_twon,sum(g.p_bb) AS p_bb
              FROM cur g GROUP BY g.uid) c$n5$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'UNION_BOARD_SOURCE_5'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  IF md5(v_def)<>'e26103120058b1d3521598a3ef0b0d35' THEN RAISE EXCEPTION 'UNION_BOARD_POSTIMAGE_PERIOD'; END IF;
  EXECUTE v_def;

  SELECT pg_get_functiondef('public.fn_club_leaderboard_by_dates(uuid,text,date,date,integer,integer)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'052935d1dcb1dce84fbb82f8e4a49cfa' THEN RAISE EXCEPTION 'UNION_BOARD_PREIMAGE_DATES'; END IF;
  v_old:=$o6$       WHERE public.fn_ca_stats_counts_in_club(p_club_id, d.user_id)$o6$;
  v_new:=$n6$       WHERE public.fn_ca_stats_counts_in_club(p_club_id, d.user_id)
         -- A union club's closed round lists the players whose play went mostly
         -- through it. A round that paid prizes keeps its settled standings.
         AND (NOT EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id=p_club_id)
           OR EXISTS (SELECT 1 FROM public.leaderboard_payouts lp
                       WHERE lp.club_id=p_club_id AND lp.start_date=v_start)
           OR p_club_id=(SELECT r.club_id
                FROM public.union_clubs own
                JOIN public.union_clubs uc ON uc.union_id=own.union_id
                JOIN public.ca_stats_member_record_daily_facts r ON r.club_id=uc.club_id
               WHERE own.club_id=p_club_id AND r.user_id=d.user_id AND r.hands>0
                 AND r.played_on>=CASE WHEN d.previous THEN v_previous_start ELSE v_start END
                 AND r.played_on<CASE WHEN d.previous THEN v_start ELSE v_end END
               GROUP BY r.club_id ORDER BY sum(r.hands) DESC,r.club_id LIMIT 1))$n6$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'UNION_BOARD_SOURCE_6'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  IF md5(v_def)<>'988b21c1bfdf0b6ad345f30547c89573' THEN RAISE EXCEPTION 'UNION_BOARD_POSTIMAGE_DATES'; END IF;
  EXECUTE v_def;
END
$migration$;

-- @probe-for: public.fn_club_leaderboard_period_v2
DO $probe$
DECLARE v_period text;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  -- Production reads the snapshots by index; a nearly empty copy would scan them.
  PERFORM set_config('enable_seqscan','off',true);
  FOREACH v_period IN ARRAY ARRAY['daily','all_time'] LOOP
    PERFORM public.fn_club_leaderboard_period_v2('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,'profit',v_period,50,0);
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_leaderboard_by_dates
DO $probe$
DECLARE v_week date := date_trunc('week',(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date + 1)::date - 8;
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  -- Production reads the snapshots by index; a nearly empty copy would scan them.
  PERFORM set_config('enable_seqscan','off',true);
  BEGIN
    PERFORM public.fn_club_leaderboard_by_dates('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid,'profit',v_week,v_week+7,50,0);
  EXCEPTION WHEN SQLSTATE '55000' THEN
    -- A copy without captured rounds has no closed standings to read.
    IF SQLERRM NOT LIKE 'LEADERBOARD\_%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
