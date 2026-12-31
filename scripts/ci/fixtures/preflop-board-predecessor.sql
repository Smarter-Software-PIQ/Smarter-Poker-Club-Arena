CREATE OR REPLACE FUNCTION public.fn_ca_club_preflop_board(p_club_id uuid, p_metric text, p_period text, p_period_offset integer, p_limit integer, p_offset integer, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(user_id uuid, hands_played numeric, vpip numeric, pfr numeric, rank integer, total_ranked integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
$function$;
