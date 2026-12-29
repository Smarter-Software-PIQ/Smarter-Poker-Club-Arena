-- The hourly player_stats refresh describes a recent slice, never a period rate.
-- Read the same UTC, funding-attributed hand counters as the member record.
-- @live-proof: position('sum(f.vpip_hands)' in pg_get_functiondef('public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid)'::regprocedure)) > 0
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid)','EXECUTE') AND has_function_privilege('authenticated','public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid)','EXECUTE')
-- @live-proof: (SELECT count(DISTINCT proname) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('fn_club_leaderboard_period_v2','fn_club_leaderboard_by_dates','fn_global_leaderboard_period','fn_global_leaderboard_by_dates','fn_union_leaderboard_period_v2','fn_diamond_arena_leaderboard_period','fn_club_tournament_stats','fn_search_players','fn_spin_leaderboards','fn_mystery_bounty_leaderboard','fn_club_leaderboard_period','fn_union_leaderboard_period') AND position('public.fn_ca_listed_player(' in prosrc)>0) = 12
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';

CREATE OR REPLACE FUNCTION public.fn_ca_listed_player(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT EXISTS (
   SELECT 1 FROM public.profiles p JOIN auth.users a ON a.id=p.id
    WHERE p.id=p_id AND p.status IS DISTINCT FROM 'deleted'
      AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until <= now())
      AND NOT EXISTS (
        SELECT 1 FROM unnest(ARRAY[p.username,p.alias,p.display_name]) n
         WHERE btrim(n) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)'
      )
      AND (coalesce(p.is_horse,false) OR (
        NOT public.is_system_user(lower(a.email))
        AND lower(a.email) NOT IN ('reels-qa@smarter.poker','reels-qa-target@smarter.poker',
                                   'system@smarter.poker','developer@smarter.poker')
        AND NOT public.fn_ca_reserved_certification_identity(p.id)
      ))
 );
$$;
REVOKE ALL ON FUNCTION public.fn_ca_listed_player(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_listed_player(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_club_preflop_board(
 p_club_id uuid, p_metric text, p_period text, p_period_offset integer,
 p_limit integer, p_offset integer, p_user_id uuid DEFAULT NULL
) RETURNS TABLE(user_id uuid,hands_played numeric,vpip numeric,pfr numeric,rank integer,total_ranked integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  bounds record;
BEGIN
 IF NOT public.fn_can_read_club_leaderboard(p_club_id) THEN RETURN; END IF;
 IF p_metric IS NULL OR p_metric NOT IN ('vpip','pfr') THEN
   RAISE EXCEPTION 'Unsupported preflop metric' USING ERRCODE='22023';
 END IF;
 SELECT * INTO STRICT bounds FROM public.fn_leaderboard_period_window(p_period,p_period_offset);
 RETURN QUERY
 WITH totals AS (
   SELECT f.user_id uid,sum(f.hands) n,sum(f.vpip_hands) v,sum(f.pfr_hands) r
     FROM public.ca_stats_member_record_daily_facts f
    WHERE f.club_id=p_club_id AND f.played_on>=bounds.start_date AND f.played_on<bounds.end_date
      AND f.accounting_cutoff IS NOT DISTINCT FROM public.fn_ca_launch_accounting_cutoff('club',p_club_id)
    GROUP BY f.user_id
   HAVING sum(f.hands)>=20 AND bool_and(f.pfr_hands BETWEEN 0 AND f.vpip_hands AND f.vpip_hands<=f.hands)
 ), ranked AS (
   SELECT t.*,rank() OVER(ORDER BY (CASE p_metric WHEN 'vpip' THEN v ELSE r END)/n DESC)::integer pos,
          count(*) OVER()::integer players
     FROM totals t WHERE public.fn_ca_listed_player(t.uid)
 )
 SELECT uid,n,100*v/n,100*r/n,pos,players FROM ranked
  WHERE p_user_id IS NULL OR uid=p_user_id
  ORDER BY pos,uid LIMIT least(200,greatest(p_limit,0)) OFFSET greatest(p_offset,0);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_club_preflop_board(uuid,text,text,integer,integer,integer,uuid) TO authenticated, service_role;

-- Replace only the eligibility predicate before ranking, keeping the installed
-- authorization, round certification, scope, score and settlement logic intact.
DO $migration$
DECLARE
 item record;
 original text;
 revised text;
BEGIN
 FOR item IN SELECT name,preimage,array_agg(needle ORDER BY needle) needles,array_agg(replacement ORDER BY needle) replacements FROM (VALUES
  ('fn_club_leaderboard_period_v2', 'ca047110de5e55e7d3179914967a19a7', 'NOT EXISTS (SELECT 1 FROM public.profiles dp WHERE dp.id = s.uid AND dp.status = ''deleted'')', 's.score IS NOT NULL AND public.fn_ca_listed_player(s.uid)'),
  ('fn_club_leaderboard_by_dates', '6a89b55eb16b906643a2ef8433f2e24e', 'NOT EXISTS (SELECT 1 FROM public.profiles dp WHERE dp.id = s.uid AND dp.status = ''deleted'')', 's.score IS NOT NULL AND public.fn_ca_listed_player(s.uid)'),
  ('fn_club_leaderboard_by_dates', '6a89b55eb16b906643a2ef8433f2e24e', 'NOT EXISTS (SELECT 1 FROM public.profiles dp WHERE dp.id = s.user_id AND dp.status = ''deleted'')', 's.score IS NOT NULL AND public.fn_ca_listed_player(s.user_id)'),
  ('fn_global_leaderboard_period', '994e42b923d79f029ea4f71b8f6e1896', 'NOT EXISTS (SELECT 1 FROM public.profiles dp WHERE dp.id = s.uid AND dp.status = ''deleted'')', 's.score IS NOT NULL AND public.fn_ca_listed_player(s.uid)'),
  ('fn_global_leaderboard_by_dates', 'f0b81ed3825c420af0bf3fa76d442731', 'NOT EXISTS (SELECT 1 FROM public.profiles dp WHERE dp.id = s.uid AND dp.status = ''deleted'')', 's.score IS NOT NULL AND public.fn_ca_listed_player(s.uid)'),
  ('fn_union_leaderboard_period_v2', 'b350308d4b2a661b8f295383092985bb', 'NOT EXISTS (SELECT 1 FROM public.profiles dp WHERE dp.id = s.uid AND dp.status = ''deleted'')', 's.score IS NOT NULL AND public.fn_ca_listed_player(s.uid)'),
  ('fn_diamond_arena_leaderboard_period', 'f68b77c47172a5b737542e02f5ffbd7a', 'NOT EXISTS (SELECT 1 FROM public.profiles dp WHERE dp.id = s.uid AND dp.status = ''deleted'')', 's.score IS NOT NULL AND public.fn_ca_listed_player(s.uid)'),
  ('fn_club_tournament_stats', '293e23383210c9ea4e7e4afe7bc8b1f1', 'LEFT JOIN profiles pr ON pr.id = x.user_id', 'JOIN profiles pr ON pr.id = x.user_id WHERE public.fn_ca_listed_player(x.user_id)'),
  ('fn_search_players', 'fe25bf274e260a8e653cae2aa6f7e4b1', 'WHERE p.status IS DISTINCT FROM ''deleted''', 'WHERE public.fn_ca_listed_player(p.id)'),
  ('fn_spin_leaderboards', '7099b6c60ce069e0d764b0c9a9c43eec', 'and tp.user_id is not null', 'and public.fn_ca_listed_player(tp.user_id)'),
  ('fn_mystery_bounty_leaderboard', 'e75dcbca2eb003e0e63b4df2d8b89587', 'WHERE a.tournament_id = p_tournament_id', 'WHERE a.tournament_id = p_tournament_id AND public.fn_ca_listed_player(rc.user_id)'),
  ('fn_club_leaderboard_period', 'fb3d9d5a0393dfa6a9f88f79af46864c', 'WHERE ps.club_id = p_club_id', 'WHERE public.fn_ca_listed_player(ps.user_id) AND ps.club_id = p_club_id'),
  ('fn_union_leaderboard_period', '5bd76f1d8daefb3019e8ac1a1ecbf556', 'WHERE ps.club_id IN', 'WHERE public.fn_ca_listed_player(ps.user_id) AND ps.club_id IN')
 ) AS edits(name,preimage,needle,replacement) GROUP BY name,preimage
 LOOP
   SELECT pg_get_functiondef(oid) INTO STRICT original FROM pg_proc
    WHERE pronamespace='public'::regnamespace AND proname=item.name;
   IF md5(original)<>item.preimage THEN
     RAISE EXCEPTION 'Leaderboard definition changed: %',item.name;
   END IF;
   revised:=original;
   FOR i IN 1..cardinality(item.needles) LOOP
     IF strpos(revised,item.needles[i])=0 THEN RAISE EXCEPTION 'Missing predicate: %',item.name; END IF;
     revised:=replace(revised,item.needles[i],item.replacements[i]);
   END LOOP;
   EXECUTE revised;
 END LOOP;
END;
$migration$;

-- @probe-for: public.fn_ca_club_preflop_board
DO $probe$
BEGIN
  PERFORM public.fn_ca_club_preflop_board(gen_random_uuid(), 'vpip', 'daily', 0, 1, 0, NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
