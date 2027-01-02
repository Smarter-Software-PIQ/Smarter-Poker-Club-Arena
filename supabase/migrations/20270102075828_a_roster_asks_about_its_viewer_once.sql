-- 20270102075828_a_roster_asks_about_its_viewer_once.sql
--
-- A ROSTER ASKS ABOUT ITS VIEWER ONCE (2027-01-02).
--
-- Five reads behind the Cashier, the player report and the tournament leaderboard asked one question again for every row.
-- Measured on an invented standalone club of 1,201 members and 1,500 events, with production's schema and settings;
-- production's own pg_stat_statements means are beside them.
--
--   Cashier, sort keys        193 ms to 52    81,007 blocks to 17,370    (production 315 ms, 13,125 calls)
--   Cashier, one page         227 ms to 56    96,199 blocks to 18,590    (production 241 ms, 18,825 calls)
--   Cashier, whole roster     132 ms to 48    47,343 blocks to 17,306    (production 198 ms,  3,373 calls)
--   Tournament leaderboard  1,019 ms to 78   441,994 blocks to 59,296    (production 197 ms,  4,124 calls)
--   Player report             164 ms to 109   41,310 blocks to 7,738
--
-- WHY.
--   fn_can_see_horse_flag(club) is one answer about the viewer and was asked for every member. It is asked once now.
--   fn_cashier_member_is_active was asked of every member twice, once for the lines between agents and players and once for
--   the list. It is asked once and both are read from that answer. The name shown was worked out twice a row, for the
--   column and for the order.
--   The leaderboard checks that a player may be listed after adding up his events. The planner moved that check below the
--   sum, so it ran for every entry of every event: 43,500 times for 1,200 players. The sum is kept whole now.
--
-- Who sees whom, in which order, is unchanged: owner, admin, agent, player, removed member and stranger were compared row
-- by row, old beside new. Read only; no row is written and nothing the poker engine reads is altered.
--
-- @standalone-clubs: one reader for every club, in a union or not.
-- @replaces-md5: public.fn_club_cashier_members(uuid)=10482474e480bb8bed582117f53ae6f4
-- @live-proof: md5(pg_get_functiondef('public.fn_club_cashier_members(uuid)'::regprocedure)) = '3c2dd382d946af198dc13f5f939acd20'
-- @replaces-md5: public.fn_club_cashier_members_v2(uuid)=7b78bc3a93f1c8274e55cb662f8dd613
-- @live-proof: md5(pg_get_functiondef('public.fn_club_cashier_members_v2(uuid)'::regprocedure)) = '059562e96261bd2195f9a0486998cfd9'
-- @replaces-md5: public.fn_club_cashier_members_page_v3(uuid,integer,uuid,integer)=b072ac22fbf78aac0e13dc8160d17d31
-- @live-proof: md5(pg_get_functiondef('public.fn_club_cashier_members_page_v3(uuid,integer,uuid,integer)'::regprocedure)) = 'd06563f5c065a7beebc48b12562dad35'
-- @replaces-md5: public.fn_club_tournament_stats(uuid,integer,integer)=7a8eaf7d5d037d56bf7ea331c4890166
-- @live-proof: md5(pg_get_functiondef('public.fn_club_tournament_stats(uuid,integer,integer)'::regprocedure)) = 'ef49f960ee1a7913df9566346931b65c'
-- @replaces-md5: public.ca_club_player_page_core_20261006_pacific_basis_core(uuid,date,date,text,text,jsonb,integer)=22c8f1879cf1eeaf03c06d6f6550e5d0
-- @live-proof: md5(pg_get_functiondef('public.ca_club_player_page_core_20261006_pacific_basis_core(uuid,date,date,text,text,jsonb,integer)'::regprocedure)) = '617c9107cbdea13dea3fb9a4241e0bed'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_club_cashier_members(uuid)'::regprocedure)) IS DISTINCT FROM '10482474e480bb8bed582117f53ae6f4' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_club_cashier_members';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_cashier_members_v2(uuid)'::regprocedure)) IS DISTINCT FROM '7b78bc3a93f1c8274e55cb662f8dd613' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_club_cashier_members_v2';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_cashier_members_page_v3(uuid,integer,uuid,integer)'::regprocedure)) IS DISTINCT FROM 'b072ac22fbf78aac0e13dc8160d17d31' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_club_cashier_members_page_v3';
  END IF;
  IF md5(pg_get_functiondef('public.fn_club_tournament_stats(uuid,integer,integer)'::regprocedure)) IS DISTINCT FROM '7a8eaf7d5d037d56bf7ea331c4890166' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_club_tournament_stats';
  END IF;
  IF md5(pg_get_functiondef('public.ca_club_player_page_core_20261006_pacific_basis_core(uuid,date,date,text,text,jsonb,integer)'::regprocedure)) IS DISTINCT FROM '22c8f1879cf1eeaf03c06d6f6550e5d0' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.ca_club_player_page_core_20261006_pacific_basis_core';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_club_cashier_members(p_club_id uuid)
 RETURNS TABLE(user_id uuid, role text, role_rank integer, depth integer, chip_balance numeric, name text, username text, player_number text, avatar_url text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_scope text;
  v_outside boolean;
BEGIN
  IF v_actor IS NULL OR p_club_id IS NULL THEN RETURN; END IF;
  v_scope := public.fn_club_cashier_scope(p_club_id, v_actor);
  IF v_scope = 'none' THEN RETURN; END IF;
  -- Asked once: a viewer who is not a listed player (a certification account) sees every member.
  v_outside := NOT public.fn_ca_listed_player(v_actor);

  RETURN QUERY
  WITH RECURSIVE
  -- Who is active is asked once per member, and the lines between agents and players are read from that answer
  -- (the rule of fn_club_active_cashier_edges).
  active AS MATERIALIZED (
    SELECT cm.user_id, cm.agent_id, cm.role, cm.chip_balance
      FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND public.fn_cashier_member_is_active(cm.club_id, cm.user_id)
  ),
  edges AS (
    SELECT a.user_id AS child, a.agent_id AS parent
      FROM active a
     WHERE a.agent_id IS NOT NULL AND a.agent_id <> a.user_id
  ),
  tree AS (
    SELECT e.child, ARRAY[e.child] AS path, 1 AS depth
      FROM edges e WHERE e.parent = v_actor
    UNION ALL
    SELECT e.child, t.path || e.child, t.depth + 1
      FROM tree t JOIN edges e ON e.parent = t.child
     WHERE NOT (e.child = ANY(t.path)) AND t.depth < 20
  ),
  flat AS (
    SELECT t.child AS uid, min(t.depth)::int AS d FROM tree t GROUP BY t.child
  ),
  scoped AS (
    SELECT cm.user_id AS uid,
           coalesce(cm.role, 'player') AS r,
           coalesce(cm.chip_balance, 0)::numeric AS bal,
           coalesce(f.d, 0) AS d
      FROM active cm
      LEFT JOIN flat f ON f.uid = cm.user_id
     WHERE (cm.user_id = v_actor OR v_outside OR public.fn_ca_listed_player(cm.user_id))
       AND (v_scope = 'all' OR f.uid IS NOT NULL OR cm.user_id = v_actor)
  )
  SELECT s.uid, s.r,
         (CASE s.r
           WHEN 'owner' THEN 100 WHEN 'co_owner' THEN 90 WHEN 'admin' THEN 80
           WHEN 'super_agent' THEN 60 WHEN 'agent' THEN 40 WHEN 'sub_agent' THEN 20
           ELSE 0 END)::int,
         s.d, s.bal,
         n.shown::text,
         coalesce(pr.username, '')::text,
         coalesce(pr.player_number, '')::text,
         coalesce(btrim(pr.arena_avatar_url), '')::text
    FROM scoped s
    LEFT JOIN public.profiles pr ON pr.id = s.uid
    -- OFFSET 0 keeps the name one answer, for the column and for the order.
    CROSS JOIN LATERAL (SELECT public.fn_arena_name(pr.alias, pr.username, pr.display_name,
                                                    pr.first_name, pr.last_name, pr.full_name) AS shown OFFSET 0) n
   ORDER BY s.d ASC,
            (CASE s.r
              WHEN 'owner' THEN 100 WHEN 'co_owner' THEN 90 WHEN 'admin' THEN 80
              WHEN 'super_agent' THEN 60 WHEN 'agent' THEN 40 WHEN 'sub_agent' THEN 20
              ELSE 0 END) DESC,
            lower(n.shown);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_club_cashier_members(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_cashier_members(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_club_cashier_members_v2(p_club_id uuid)
 RETURNS TABLE(user_id uuid, role text, role_rank integer, depth integer, chip_balance numeric, name text, username text, player_number text, avatar_url text, is_horse boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select m.user_id, m.role, m.role_rank, m.depth, m.chip_balance,
         m.name, m.username, m.player_number, m.avatar_url,
         -- MASKED: staff get the truth, everyone else gets a uniform false.
         ((SELECT public.fn_can_see_horse_flag(p_club_id)) and coalesce(p.is_horse, false))
    from public.fn_club_cashier_members(p_club_id) m
    left join public.profiles p on p.id=m.user_id
   order by m.role_rank desc, m.user_id
$function$;
REVOKE ALL ON FUNCTION public.fn_club_cashier_members_v2(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_club_cashier_members_v2(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_club_cashier_members_page_v3(p_club_id uuid, p_after_role_rank integer DEFAULT NULL::integer, p_after_user_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 500)
 RETURNS TABLE(user_id uuid, role text, role_rank integer, depth integer, chip_balance numeric, name text, username text, player_number text, avatar_url text, is_horse boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select m.user_id, m.role, m.role_rank, m.depth, m.chip_balance,
         m.name, m.username, m.player_number, m.avatar_url, ((SELECT public.fn_can_see_horse_flag(p_club_id)) AND COALESCE(m.is_horse,false))
    from public.fn_club_cashier_members_v2(p_club_id) m
   where (m.user_id = auth.uid() or not public.fn_ca_reserved_certification_identity(m.user_id))
     and (p_after_role_rank is null
      or m.role_rank < p_after_role_rank
      or (m.role_rank = p_after_role_rank and m.user_id > p_after_user_id))
   order by m.role_rank desc, m.user_id
   limit greatest(1, least(coalesce(p_limit, 500), 500))
$function$;
REVOKE ALL ON FUNCTION public.fn_club_cashier_members_page_v3(uuid,integer,uuid,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_cashier_members_page_v3(uuid,integer,uuid,integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_club_tournament_stats(p_club_id uuid, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE("userId" uuid, username text, avatar text, "tournamentsPlayed" integer, wins integer, "finalTables" integer, "itmFinishes" integer, "totalPrizes" numeric, roi numeric, "biggestWin" numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
    WITH folded AS MATERIALIZED (
        SELECT * FROM public.fn_club_tournament_leaderboard_folded(p_club_id)
    ), boundary AS (
        SELECT COALESCE(max(folded_before), '-infinity'::timestamptz) AS folded_before FROM folded
    ), live AS (
        -- Everything the fold has not taken, read under the caller's own row
        -- security exactly as the full reader did: unfinished, recently
        -- finished, and every private tournament (whose fold key is NULL).
        -- The two halves of the tail are read as two index ranges joined by
        -- UNION ALL, never as one OR: inside this function the plan is
        -- generic, and an OR against the boundary sub-select made it walk
        -- every tournament of the club (Midway Union: 836,174 rows, 1.2 s).
        -- A fold key is NULL or a timestamp, so the halves are disjoint. The
        -- boundary stays a scalar sub-select so it is computed once and both
        -- columns of the index bound the second range.
        SELECT tp.user_id,
               count(*)::integer AS tournaments_played,
               (count(*) FILTER (WHERE tp.position = 1))::integer AS wins,
               (count(*) FILTER (WHERE tp.position IS NOT NULL AND tp.position <= 9))::integer AS final_tables,
               (count(*) FILTER (WHERE COALESCE(tp.prize, 0) > 0))::integer AS itm_finishes,
               COALESCE(sum(tp.prize), 0)::numeric AS total_prizes,
               sum(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0))::numeric AS total_buy_ins,
               COALESCE(max(tp.prize), 0)::numeric AS biggest_win,
               max(tp.username) AS username
          FROM (
                SELECT u.id, u.buy_in_amount, u.buy_in_fee
                  FROM tournaments u
                 WHERE u.club_id = p_club_id
                   AND (CASE WHEN u.is_private IS TRUE THEN NULL::timestamptz ELSE u.ended_at END) IS NULL
                UNION ALL
                SELECT u.id, u.buy_in_amount, u.buy_in_fee
                  FROM tournaments u
                 WHERE u.club_id = p_club_id
                   AND (CASE WHEN u.is_private IS TRUE THEN NULL::timestamptz ELSE u.ended_at END)
                       >= (SELECT b.folded_before FROM boundary b)
               ) t
          JOIN tournament_players tp ON tp.tournament_id = t.id
         WHERE tp.status IN ('eliminated', 'winner')
         GROUP BY tp.user_id
    ), parts AS (
        SELECT user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username
          FROM folded WHERE user_id IS NOT NULL
        UNION ALL
        SELECT user_id, tournaments_played, wins, final_tables, itm_finishes, total_prizes, total_buy_ins, biggest_win, username
          FROM live
    ), totals AS MATERIALIZED (
        -- Kept whole: the list check below was pushed through this sum onto every entry of every event.
        SELECT user_id,
               sum(tournaments_played)::integer AS tournaments_played,
               sum(wins)::integer AS wins,
               sum(final_tables)::integer AS final_tables,
               sum(itm_finishes)::integer AS itm_finishes,
               sum(total_prizes) AS total_prizes,
               sum(total_buy_ins) AS total_buy_ins,
               max(biggest_win) AS biggest_win,
               max(username) AS username
          FROM parts
         GROUP BY user_id
    )
    SELECT
        x.user_id,
        COALESCE(pr.username, x.username)::text,
        pr.arena_avatar_url::text,
        x.tournaments_played,
        x.wins,
        x.final_tables,
        x.itm_finishes,
        x.total_prizes::numeric,
        (CASE WHEN x.total_buy_ins > 0
              THEN ((x.total_prizes - x.total_buy_ins) / x.total_buy_ins) * 100.0
              ELSE 0 END)::numeric,
        x.biggest_win::numeric
    FROM totals x
    JOIN profiles pr ON pr.id = x.user_id WHERE public.fn_ca_listed_player(x.user_id)
    -- user_id breaks ties: without it, two players on equal prizes can swap
    -- between pages and the same row appears twice while another never does.
    ORDER BY 8 DESC, x.user_id
    LIMIT GREATEST(p_limit, 0)
    OFFSET GREATEST(p_offset, 0);
$function$;
REVOKE ALL ON FUNCTION public.fn_club_tournament_stats(uuid,integer,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_tournament_stats(uuid,integer,integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.ca_club_player_page_core_20261006_pacific_basis_core(p_club_id uuid, p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date, p_sort text DEFAULT 'winners'::text, p_search text DEFAULT NULL::text, p_cursor jsonb DEFAULT NULL::jsonb, p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today date := public.fn_ca_club_data_pacific_day(now());
  v_end date := LEAST(COALESCE(p_end,v_today),v_today);
  v_start date := COALESCE(p_start,v_end-13);
  v_sort text := LOWER(COALESCE(NULLIF(p_sort,''),'winners'));
  v_search text := NULLIF(btrim(COALESCE(p_search,'')),'');
  v_limit integer := GREATEST(LEAST(COALESCE(p_limit,100),200),1);
  v_union uuid;
  v_out jsonb;
BEGIN
  IF NOT public.ca_can_view_whole_club_report(p_club_id) THEN
    RAISE EXCEPTION 'not authorized for this club' USING ERRCODE='42501';
  END IF;
  IF v_start < v_end-92 THEN v_start := v_end-92; END IF;
  IF v_start > v_end THEN v_start := v_end; END IF;
  IF v_sort NOT IN ('winners','losers','rake','hands') THEN v_sort := 'winners'; END IF;
  SELECT uc.union_id INTO v_union FROM public.union_clubs uc
   WHERE uc.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) LIMIT 1;

  WITH pac AS MATERIALIZED (
 SELECT f.user_id,SUM(f.winnings) FILTER(WHERE f.kind='CASH') cash_net,
 SUM(f.winnings) FILTER(WHERE f.kind='TOURNAMENT') tournament_net,SUM(f.fee) rake,SUM(f.hands)::bigint hands
 FROM public.ca_club_data_pacific_fact_ct f WHERE f.club_id=ANY(public.fn_ca_club_data_clubs(p_club_id))
 AND f.stat_date BETWEEN v_start AND v_end AND f.user_id<>'00000000-0000-0000-0000-000000000000'::uuid GROUP BY f.user_id
 ),fees AS MATERIALIZED(
 SELECT f.user_id,sum(f.total_fees) rake FROM unnest(public.fn_ca_club_data_clubs(p_club_id)) cc(id)
 CROSS JOIN LATERAL public.fn_ca_club_pacific_member_fee_totals(cc.id,v_start,v_end,NULL) f GROUP BY f.user_id
 ),att_club AS(SELECT user_id FROM pac UNION SELECT user_id FROM fees),wallet_pnl AS(SELECT user_id,cash_net,tournament_net FROM pac),
 rake AS(SELECT user_id,rake FROM fees),hands AS(SELECT user_id,hands FROM pac),merged AS MATERIALIZED (
    SELECT a.user_id,COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name),pr.username,'Player') username,
           pr.avatar_url,((SELECT public.fn_can_see_horse_flag(p_club_id)) AND COALESCE(pr.is_horse,false)) is_horse,
           round(COALESCE(w.cash_net,0),2) cash_net,
           round(COALESCE(w.tournament_net,0),2) tournament_net,
           round(COALESCE(w.cash_net,0)+COALESCE(w.tournament_net,0),2) net,
           round(COALESCE(r.rake,0),2) rake,COALESCE(h.hands,0) hands
      FROM att_club a LEFT JOIN wallet_pnl w ON w.user_id=a.user_id
      LEFT JOIN rake r ON r.user_id=a.user_id LEFT JOIN hands h ON h.user_id=a.user_id
      LEFT JOIN public.profiles pr ON pr.id=a.user_id
     WHERE (COALESCE(w.cash_net,0)<>0 OR COALESCE(w.tournament_net,0)<>0
        OR COALESCE(r.rake,0)<>0 OR COALESCE(h.hands,0)<>0)
        AND NOT EXISTS (SELECT 1 FROM public.profiles dp
                         WHERE dp.id = a.user_id AND dp.status = 'deleted')
  ), filtered AS MATERIALIZED (
    SELECT m.* FROM merged m
     WHERE v_search IS NULL OR m.username ILIKE '%'||v_search||'%'
        OR m.user_id::text ILIKE '%'||v_search||'%'
  ), scored AS MATERIALIZED (
    SELECT f.*,CASE v_sort WHEN 'losers' THEN -f.net
                           WHEN 'rake' THEN f.rake
                           WHEN 'hands' THEN f.hands::numeric
                           ELSE f.net END sort_value
      FROM filtered f
  ), page_plus_one AS MATERIALIZED (
    SELECT s.* FROM scored s
     WHERE p_cursor IS NULL OR ROW(s.sort_value,s.user_id::text) <
       ROW((p_cursor->>'value')::numeric,p_cursor->>'id')
     ORDER BY s.sort_value DESC,s.user_id::text DESC LIMIT v_limit+1
  ), visible AS MATERIALIZED (
    SELECT * FROM page_plus_one
     ORDER BY sort_value DESC,user_id::text DESC LIMIT v_limit
  ), last_row AS (
    SELECT * FROM visible ORDER BY sort_value ASC,user_id::text ASC LIMIT 1
  )
  SELECT jsonb_build_object(
    'sort',v_sort,
    'rows',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'user_id',q.user_id,'username',q.username,'avatar_url',q.avatar_url,
      'is_horse',q.is_horse,'net',q.net,'cash_net',q.cash_net,
      'tournament_net',q.tournament_net,'rake',q.rake,'hands',q.hands)
      ORDER BY q.sort_value DESC,q.user_id::text DESC) FROM visible q),'[]'::jsonb),
    'next_cursor',CASE WHEN (SELECT count(*) FROM page_plus_one)>v_limit THEN
      (SELECT jsonb_build_object('value',l.sort_value,'id',l.user_id) FROM last_row l)
      ELSE NULL END,
    'has_more',(SELECT count(*) FROM page_plus_one)>v_limit,
    'filtered_count',(SELECT count(*) FROM filtered),
    'generated_at',now()) INTO v_out;

  RETURN v_out;
END;
$function$;
REVOKE ALL ON FUNCTION public.ca_club_player_page_core_20261006_pacific_basis_core(uuid,date,date,text,text,jsonb,integer) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_club_cashier_members
-- @probe-for: public.fn_club_cashier_members_v2
-- @probe-for: public.fn_club_cashier_members_page_v3
-- @probe-for: public.fn_club_tournament_stats
-- @probe-for: public.ca_club_player_page_core_20261006_pacific_basis_core
DO $probe$
DECLARE
  v_none uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_none, 'role', 'authenticated')::text, true);
  -- Every read below is keyed by a club that does not exist, so it answers from the indexes production would use.
  PERFORM set_config('enable_seqscan', 'off', true);
  PERFORM count(*) FROM public.fn_club_cashier_members(v_none);
  PERFORM count(*) FROM public.fn_club_cashier_members_v2(v_none);
  PERFORM count(*) FROM public.fn_club_cashier_members_page_v3(v_none, NULL, NULL, 5);
  PERFORM count(*) FROM public.fn_club_tournament_stats(v_none, 5, 0);
  IF EXISTS (SELECT 1 FROM public.fn_club_cashier_members(v_none))
     OR EXISTS (SELECT 1 FROM public.fn_club_cashier_members_v2(v_none))
     OR EXISTS (SELECT 1 FROM public.fn_club_cashier_members_page_v3(v_none, NULL, NULL, 5)) THEN
    RAISE EXCEPTION 'a stranger reads the roster of a club that does not exist';
  END IF;
  IF EXISTS (SELECT 1 FROM public.fn_club_tournament_stats(v_none, 5, 0)) THEN
    RAISE EXCEPTION 'a club that does not exist has a tournament leaderboard';
  END IF;
  IF jsonb_array_length(public.ca_club_player_page_core_20261006_pacific_basis_core(
       v_none, current_date - 1, current_date, 'winners', NULL, NULL, 5) -> 'rows') <> 0 THEN
    RAISE EXCEPTION 'a club that does not exist has players in its report';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
