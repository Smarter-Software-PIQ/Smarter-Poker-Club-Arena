-- A player's tournament statistics are read from that player's entries.
--
-- WHY. In the 24 hours to 2026-12-31 11:18Z, 18 of 760 reads of the Stats page
-- ran for 20 seconds and failed, from 13 of 92 addresses, and one in ten took
-- over 5.5 seconds. No person has more than 342 tournament entries. The read
-- joined entries, events and clubs, and PostgreSQL expected one club to match
-- the asset (151 do), so it began with the clubs and read every tournament they
-- ever ran: about 290,000 pages to answer 342 rows.
-- WHAT. The player's entries are read first and each one's event is looked up by
-- id. Every number, row and order stays as it is, and who may call it is
-- unchanged. Measured on production, read only: 3,037 pages and 186 ms.
-- @replaces-md5: public.ca_player_stats_overview_separated(uuid,integer,text,text,text)=1f8417ff7fc884b04750b3390e9237a9
-- @live-proof: md5(pg_get_functiondef('public.ca_player_stats_overview_separated(uuid,integer,text,text,text)'::regprocedure)) = '047366a2d145378eb648681a7fa0c1c6'
-- @live-proof: NOT has_function_privilege('anon','public.ca_player_stats_overview_separated(uuid,integer,text,text,text)','EXECUTE') AND has_function_privilege('authenticated','public.ca_player_stats_overview_separated(uuid,integer,text,text,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.ca_player_stats_overview_separated(uuid,integer,text,text,text)'::regprocedure)) <> '1f8417ff7fc884b04750b3390e9237a9' THEN
    RAISE EXCEPTION 'TOURNAMENT_STATS_PREIMAGE_MISMATCH';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.ca_player_stats_overview_separated(
  p_user uuid,
  p_days integer DEFAULT NULL::integer,
  p_tz text DEFAULT 'UTC'::text,
  p_asset text DEFAULT 'chips'::text,
  p_game_mode text DEFAULT 'cash'::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET statement_timeout TO '20s'
 SET work_mem TO '64MB'
 SET search_path TO 'public'
AS $function$
DECLARE
  -- SINGLE_SCAN_OVERVIEW_20261227: single materialized scan for overall/daily/analysis,
  -- no redundant ca_player_stats_full(...) call, 64MB work_mem, 20s timeout.
  v_days integer; v_tz text; v_from timestamptz; v_to timestamptz;
  v_tournaments jsonb; v_recent jsonb;
  v_payload jsonb;
BEGIN
  IF p_game_mode IS NULL OR p_game_mode NOT IN ('cash','tournament') THEN
    RAISE EXCEPTION 'invalid stats game mode' USING ERRCODE='22023';
  END IF;
  PERFORM public.ca_assert_self(p_user);
  IF p_asset IS NULL OR p_asset NOT IN ('chips','diamonds') THEN
    RAISE EXCEPTION 'unknown stats asset: %',p_asset USING ERRCODE='22023';
  END IF;
  SELECT b.range_days,b.range_tz,b.from_at,b.to_at
    INTO v_days,v_tz,v_from,v_to FROM public.ca_stats_calendar_bounds(p_days,p_tz) b;

  WITH tournament_rows AS MATERIALIZED (
    SELECT tp.tournament_id,t.name,t.start_time,t.ended_at,t.variant,
      coalesce(t.is_mystery_bounty,false) AS is_mystery_bounty,
      tp.position,tp.status,
      coalesce(tp.prize,0) AS prize,
      coalesce(tp.bounty_winnings,0) AS bounty_winnings,
      coalesce(tp.bounties_collected,0) AS bounties_collected,
      coalesce(t.buy_in_amount,0)+coalesce(t.buy_in_fee,0)
        +coalesce(tp.rebuys,0)*coalesce(t.rebuy_cost,0)
        +CASE WHEN tp.add_on THEN coalesce(t.addon_cost,0) ELSE 0 END AS buyin
    -- The player's own entries, then each one's event, then that event's club. Written as
    -- joins, PostgreSQL expected one club to match, began there and read every club's events.
    FROM (SELECT x.* FROM public.tournament_players x
           WHERE p_game_mode='tournament' AND x.user_id=p_user OFFSET 0) tp
    CROSS JOIN LATERAL (
      SELECT e.name,e.start_time,e.ended_at,e.variant,e.status,e.is_mystery_bounty,
        e.buy_in_amount,e.buy_in_fee,e.rebuy_cost,e.addon_cost,
        (SELECT coalesce(c.asset,'chips') FROM public.clubs c WHERE c.id=e.club_id) AS asset
      FROM public.tournaments e WHERE e.id=tp.tournament_id OFFSET 0) t
    WHERE t.asset=p_asset
      AND upper(coalesce(t.status,''))='COMPLETED' AND t.ended_at IS NOT NULL
      AND (v_from IS NULL OR t.ended_at>=v_from) AND (v_to IS NULL OR t.ended_at<v_to)
  ), totals AS (
    SELECT count(*)::integer entries,
      count(*) FILTER(WHERE prize>0)::integer cashes,
      count(*) FILTER(WHERE position=1 OR status='winner')::integer wins,
      min(position) FILTER(WHERE position IS NOT NULL) best_finish,
      coalesce(sum(bounties_collected),0)::integer total_bounties,
      coalesce(sum(buyin),0) buyins,
      coalesce(sum(prize),0) prizes,
      coalesce(sum(bounty_winnings),0) bounties
    FROM tournament_rows
  ), recent AS (
    SELECT tournament_id,name,start_time,ended_at,variant,is_mystery_bounty,
      position AS finish_rank,status,prize,bounty_winnings,
      bounties_collected AS bounties,
      prize+bounty_winnings AS total_won,
      buyin
    FROM tournament_rows
    ORDER BY ended_at DESC LIMIT 25
  )
  SELECT
    (SELECT jsonb_build_object(
      'entries',entries,'cashes',cashes,'wins',wins,'best_finish',best_finish,
      'itm_percent',coalesce(round(cashes::numeric/nullif(entries,0),4),0),
      'total_buyins',round(buyins,2),
      'total_winnings',round(prizes+bounties,2),
      'total_prizes',round(prizes,2),
      'total_bounty_winnings',round(bounties,2),
      'total_bounties',total_bounties,
      'net_profit',round(prizes+bounties-buyins,2),
      'roi',coalesce(round((prizes+bounties-buyins)/nullif(buyins,0),4),0)) FROM totals),
    coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY ended_at DESC) FROM recent r),'[]'::jsonb)
  INTO v_tournaments, v_recent;

  WITH source_rows AS MATERIALIZED (
    SELECT s.hand_id,s.created_at,s.is_cash,s.tournament_id,s.game_variant,s.big_blind,
      s.seat_position AS position,
      coalesce(f.returned>0,s.is_winner) AS is_winner,
      coalesce(f.vpip,s.vpip) AS vpip,
      coalesce(f.pfr,s.pfr) AS pfr,
      f.three_bet AS fact_three_bet,f.three_bet_opportunity,
      f.cbet_flop,f.cbet_flop_opportunity,
      f.faced_three_bet,f.folded_to_three_bet,
      f.saw_flop,f.went_to_showdown,f.won_at_showdown,
      f.af_bet_raise_actions,f.af_call_actions,
      coalesce(f.net,s.profit) AS net,
      coalesce(f.returned,s.won_amt) AS returned,
      coalesce(f.invested,s.invested_actions+s.my_blind) AS invested,
      coalesce(f.net_bb,s.profit/nullif(s.big_blind,0)) AS net_bb,
      (f.hand_id IS NOT NULL) AS exact
    FROM public.ca_hand_player_stat s
    LEFT JOIN public.ca_hand_facts f ON f.hand_id=s.hand_id AND f.user_id=s.user_id
    WHERE s.user_id=p_user AND s.asset=p_asset AND s.is_cash=(p_game_mode='cash')
      AND (v_from IS NULL OR s.created_at>=v_from) AND (v_to IS NULL OR s.created_at<v_to)
    UNION ALL
    SELECT f.hand_id,f.played_at,(f.tournament_id IS NULL),f.tournament_id,f.game_variant,f.big_blind,
      f.position,
      (f.returned>0),f.vpip,f.pfr,
      f.three_bet,f.three_bet_opportunity,
      f.cbet_flop,f.cbet_flop_opportunity,
      f.faced_three_bet,f.folded_to_three_bet,
      f.saw_flop,f.went_to_showdown,f.won_at_showdown,
      f.af_bet_raise_actions,f.af_call_actions,
      f.net,f.returned,f.invested,f.net_bb,true
    FROM public.ca_hand_facts f JOIN public.clubs c ON c.id=f.club_id
    WHERE f.user_id=p_user AND coalesce(c.asset,'chips')=p_asset AND (f.tournament_id IS NULL)=(p_game_mode='cash')
      AND (v_from IS NULL OR f.played_at>=v_from) AND (v_to IS NULL OR f.played_at<v_to)
      AND NOT EXISTS (SELECT 1 FROM public.ca_hand_player_stat s WHERE s.user_id=f.user_id AND s.hand_id=f.hand_id)
  ), recorded_coverage AS MATERIALIZED (
    SELECT public.ca_player_recorded_hand_coverage(
      p_user,
      coalesce(jsonb_agg(jsonb_build_object(
        'hand_id',hand_id,'is_cash',is_cash,
        'bets',af_bet_raise_actions,'calls',af_call_actions
      )),'[]'::jsonb),
      v_from,v_to
    ) AS m FROM source_rows
  ), agg AS (
    SELECT
      count(*)::integer AS v_total,
      count(*) FILTER(WHERE is_cash)::integer AS v_cash,
      count(*) FILTER(WHERE NOT is_cash)::integer AS v_tourney,
      count(*) FILTER(WHERE is_winner)::integer AS v_won,
      count(*) FILTER(WHERE vpip)::integer AS v_vpip,
      count(*) FILTER(WHERE pfr)::integer AS v_pfr,
      coalesce(sum(net) FILTER(WHERE is_cash),0) AS v_profit,
      coalesce(sum(returned) FILTER(WHERE is_cash),0) AS v_returned,
      coalesce(sum(invested) FILTER(WHERE is_cash),0) AS v_invested,
      coalesce(sum(net_bb) FILTER(WHERE is_cash),0) AS v_net_bb,
      coalesce(max(returned) FILTER(WHERE is_cash),0) AS v_biggest,
      coalesce(min(net) FILTER(WHERE is_cash),0) AS v_loss,
      min(created_at) AS v_first,
      max(created_at) AS v_last,
      count(*) FILTER(WHERE is_cash AND exact)::integer AS v_exact_cash,
      coalesce(round(count(*) FILTER(WHERE fact_three_bet AND three_bet_opportunity)::numeric/nullif(count(*) FILTER(WHERE three_bet_opportunity),0),4),0) AS three_bet_percent,
      coalesce(round(count(*) FILTER(WHERE cbet_flop AND cbet_flop_opportunity)::numeric/nullif(count(*) FILTER(WHERE cbet_flop_opportunity),0),4),0) AS cbet_flop,
      coalesce(round(count(*) FILTER(WHERE folded_to_three_bet)::numeric/nullif(count(*) FILTER(WHERE faced_three_bet),0),4),0) AS fold_to_three_bet,
      coalesce(round(count(*) FILTER(WHERE went_to_showdown)::numeric/nullif(count(*) FILTER(WHERE saw_flop),0),4),0) AS wtsd,
      count(*) FILTER(WHERE went_to_showdown) AS showdowns_total,
      count(*) FILTER(WHERE won_at_showdown) AS showdowns_won,
      count(DISTINCT tournament_id) AS tournaments_with_hands,
      count(*) FILTER(WHERE three_bet_opportunity) AS three_bet_opps,
      count(*) FILTER(WHERE fact_three_bet AND three_bet_opportunity) AS three_bet_num,
      count(*) FILTER(WHERE cbet_flop_opportunity) AS cbet_opps,
      count(*) FILTER(WHERE faced_three_bet) AS f3b_opps,
      count(*) FILTER(WHERE saw_flop) AS wtsd_opps
    FROM source_rows
  ), daily AS (
    SELECT date(created_at AT TIME ZONE v_tz) AS d,
      count(*)::integer AS hands,
      round(sum(net),2) AS profit
    FROM source_rows
    WHERE p_game_mode='cash' AND is_cash
    GROUP BY 1
  ), scored AS MATERIALIZED (
    SELECT created_at,is_cash,net,invested FROM source_rows ORDER BY created_at DESC LIMIT 750
  ), positions AS (
    SELECT position,count(*)::integer hands_played,count(*) FILTER(WHERE vpip)::integer vpip_count,
      count(*) FILTER(WHERE pfr)::integer pfr_count,count(*) FILTER(WHERE is_winner)::integer hands_won,
      round(coalesce(sum(net) FILTER(WHERE is_cash),0),2) total_profit,
      coalesce(round(sum(net_bb) FILTER(WHERE is_cash)/nullif(count(*) FILTER(WHERE is_cash),0)*100,2),0) bb100
    FROM source_rows GROUP BY position
  ), variants AS (
    SELECT game_variant variant,count(*)::integer hands,count(*) FILTER(WHERE is_winner)::integer hands_won,
      round(coalesce(sum(net) FILTER(WHERE is_cash),0),2) profit,
      coalesce(round(sum(net_bb) FILTER(WHERE is_cash)/nullif(count(*) FILTER(WHERE is_cash),0)*100,2),0) bb100
    FROM source_rows GROUP BY game_variant
  ), stakes AS (
    SELECT big_blind,count(*)::integer hands,count(*) FILTER(WHERE is_winner)::integer hands_won,
      round(sum(net),2) profit,coalesce(round(sum(net_bb)/nullif(count(*),0)*100,2),0) bb100
    FROM source_rows WHERE is_cash AND big_blind>0 GROUP BY big_blind
  ), marked AS (
    SELECT *,CASE WHEN created_at-lag(created_at) OVER(ORDER BY created_at)>interval '45 minutes'
      OR lag(created_at) OVER(ORDER BY created_at) IS NULL THEN 1 ELSE 0 END new_session
    FROM scored WHERE is_cash
  ), grouped AS (
    SELECT *,sum(new_session) OVER(ORDER BY created_at) session_no FROM marked
  ), sessions AS (
    SELECT session_no,min(created_at) started,max(created_at) ended,count(*)::integer hands,
      round(sum(net),2) profit,round(sum(invested),2) invested
    FROM grouped GROUP BY session_no ORDER BY session_no DESC LIMIT 50
  )
  SELECT jsonb_build_object(
    'contract_version',2,'generated_at',now(),'window_days',v_days,'window_tz',v_tz,
    'user_id',p_user,'asset',p_asset,
    'scope',jsonb_build_object('target_user_id',p_user,'club_id',NULL,
      'asset',p_asset,'game_mode',p_game_mode,'range_days',v_days,'range_tz',v_tz,'visibility','owner'),
    'lifetime',jsonb_build_object('hands',(SELECT count(*) FROM (
      SELECT s.hand_id FROM public.ca_hand_player_stat s
       WHERE s.user_id=p_user AND s.asset=p_asset AND s.is_cash=(p_game_mode='cash')
      UNION SELECT f.hand_id FROM public.ca_hand_facts f JOIN public.clubs c ON c.id=f.club_id
       WHERE f.user_id=p_user AND coalesce(c.asset,'chips')=p_asset
        AND (f.tournament_id IS NULL)=(p_game_mode='cash')
    ) known_mode_hands),'first_hand_at',NULL,'last_hand_at',NULL,'indexed_complete',false),
    'overall',jsonb_build_object(
      'hand_cap',750,
      'total_hands',a.v_total,'cash_hands',a.v_cash,'exact_cash_hands',a.v_exact_cash,
      'tourney_hands',a.v_tourney,'hands_won',a.v_won,'hands_lost',a.v_total-a.v_won,
      'vpip',coalesce(round(a.v_vpip::numeric/nullif(a.v_total,0),4),0),
      'pfr',coalesce(round(a.v_pfr::numeric/nullif(a.v_total,0),4),0),
      'total_profit',round(a.v_profit,2),'total_winnings',round(a.v_returned,2),
      'total_invested',round(a.v_invested,2),'biggest_pot_won',round(a.v_biggest,2),
      'biggest_hand_loss',round(a.v_loss,2),
      'bb_per_100',coalesce(round(a.v_net_bb/nullif(a.v_cash,0)*100,2),0),
      'hands_capped',false,'first_hand_at',a.v_first,'last_hand_at',a.v_last,
      'three_bet_percent',a.three_bet_percent,'cbet_flop',a.cbet_flop,
      'fold_to_three_bet',a.fold_to_three_bet,'wtsd',a.wtsd,
      'showdowns_total',a.showdowns_total,'showdowns_won',a.showdowns_won,
      'tournaments_with_hands',a.tournaments_with_hands,
      'cash_hours_played',(rc.m->>'cash_hours_played')::numeric,
      'hours_played',(rc.m->>'hours_played')::numeric,
      'aggression_factor',(rc.m->>'aggression_factor')::numeric
    ),
    'daily',coalesce((SELECT jsonb_agg(jsonb_build_object('date',d,'hands',hands,'profit',profit) ORDER BY d) FROM daily),'[]'::jsonb),
    'positions',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY position) FROM positions p),'[]'::jsonb),
    'variants',coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY hands DESC) FROM variants v),'[]'::jsonb),
    'stakes',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY big_blind DESC) FROM stakes s),'[]'::jsonb),
    'sessions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',session_no,'date',started,'ended',ended,
      'duration_minutes',greatest(1,round(extract(epoch FROM (ended-started))/60)::integer),
      'hands_played',hands,'buy_in',invested,'cash_out',round(invested+profit,2),'profit_loss',profit)
      ORDER BY session_no DESC) FROM sessions),'[]'::jsonb),
    'tournaments',v_tournaments,
    'recent_tournaments',v_recent,
    'coverage',jsonb_build_object(
      'lifetime_index_complete',false,
      'analysis_hand_cap',750,'analysis_sample_hands',least(a.v_total,750),
      'analysis_sampled_sections',jsonb_build_array('sessions'),'analysis_hands_capped',a.v_total>750),
    'quality',jsonb_build_object(
      'cash_money_source',CASE WHEN a.v_cash=0 OR a.v_exact_cash=a.v_cash THEN 'exact_settlement'
        WHEN a.v_exact_cash=0 THEN 'reconstructed_actions' ELSE 'mixed' END,
      'cash_money_exact',(a.v_cash=0 OR a.v_exact_cash=a.v_cash),'exact_cash_hands',a.v_exact_cash,
      'advanced_facts_source','ca_hand_facts',
      'recorded_hand_coverage',rc.m->'recorded_coverage',
      'metric_availability',jsonb_build_object(
        'three_bet_percent',a.three_bet_opps>0,
        'three_bet_numerator',a.three_bet_num,
        'three_bet_opportunities',a.three_bet_opps,
        'cbet_flop',a.cbet_opps>0,
        'cbet_flop_opportunities',a.cbet_opps,
        'fold_to_three_bet',a.f3b_opps>0,
        'fold_to_three_bet_opportunities',a.f3b_opps,
        'wtsd',a.wtsd_opps>0,
        'wtsd_opportunities',a.wtsd_opps,
        'aggression_factor',(rc.m#>>'{metric_availability,aggression_factor}')::boolean,
        'aggression_factor_denominator',(rc.m#>>'{metric_availability,aggression_factor_denominator}')::numeric,
        'cash_hours_played',(rc.m#>>'{metric_availability,cash_hours_played}')::boolean,
        'hours_played',(rc.m#>>'{metric_availability,hours_played}')::boolean))
  )
  INTO v_payload
  FROM agg a CROSS JOIN recorded_coverage rc;

  RETURN public.fn_player_stats_for_caller(p_user, v_payload);
END;
$function$;

-- As production has it today: signed-in players and the server, never a visitor.
REVOKE ALL ON FUNCTION public.ca_player_stats_overview_separated(uuid,integer,text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_player_stats_overview_separated(uuid,integer,text,text,text) TO authenticated, service_role;

-- @probe-for: public.ca_player_stats_overview_separated
DO $probe$
BEGIN
  -- A signed-in player with no games reads the changed tournament part and gets zeros.
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
  PERFORM public.ca_player_stats_overview_separated(
    '00000000-0000-0000-0000-000000000001'::uuid, 30, 'UTC', 'chips', 'tournament');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
