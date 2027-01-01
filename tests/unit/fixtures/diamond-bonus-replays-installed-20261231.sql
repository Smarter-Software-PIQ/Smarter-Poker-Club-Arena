-- Production's two replay readers as installed on 2026-12-31, before 20270101041828.
CREATE OR REPLACE FUNCTION public.fn_diamond_bonus_replay(p_bonus_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE e public.diamond_bonus_entries; c public.crash_rounds; d public.diamond_choice_rounds;
 v_data jsonb; v_payout numeric; v_completed timestamptz; v_road_end integer; v_coins boolean[];
BEGIN
 IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To See Your Replays'); END IF;
 SELECT * INTO e FROM public.diamond_bonus_entries WHERE id=p_bonus_id AND user_id=auth.uid();
 IF e.id IS NULL OR e.result IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Replay Not Found'); END IF;
 IF e.game='plinko' THEN
  v_data:=jsonb_build_object('multipliers_cents',e.result->'multipliers_cents','drops',e.result->'drops',
   'diamonds_per_drop',e.result->'diamonds_per_drop','table_name',e.result->'table_name');
  v_payout:=(e.result->>'payout_chips')::numeric; v_completed:=e.created_at;
 ELSIF e.game='crash' THEN
  SELECT * INTO c FROM public.crash_rounds WHERE commit_id=e.commit_id AND user_id=e.user_id;
  IF c.id IS NULL OR c.status='open' THEN RETURN jsonb_build_object('ok',false,'error','Finish This Bonus Before Replaying It'); END IF;
  v_data:=jsonb_build_object('status',c.status,'growth_k',c.growth_k,'cap_cents',c.cap_cents,
   'elapsed_ms',c.elapsed_ms,'cashout_cents',c.cashout_cents,'crash_cents',c.crash_cents,
   'auto_cashout_cents',c.auto_cashout_cents);
  v_payout:=c.payout_chips; v_completed:=c.settled_at;
 ELSIF e.game IN ('crossing','mines') THEN
  SELECT * INTO d FROM public.diamond_choice_rounds WHERE commit_id=e.commit_id AND user_id=e.user_id;
  IF d.id IS NULL OR d.status='open' THEN RETURN jsonb_build_object('ok',false,'error','Finish This Bonus Before Replaying It'); END IF;
  IF e.game='crossing' AND d.payout_version IN (6,7,8) THEN
   v_coins:=public.fn_choice_road_coins_vn(d.payout_version,d.server_seed,d.client_seed,d.nonce,d.max_steps);
   v_road_end:=public.fn_choice_road_end_v6(v_coins);
  ELSIF e.game='crossing' AND d.payout_version=5 THEN
   SELECT count(*) INTO v_road_end FROM generate_series(1,cardinality(d.prizes)) n
    WHERE (d.road_roll::numeric+1)<=public.fn_choice_road_probability_v5(d.prizes,n,d.minimum_payout_chips)*281474976710656;
  ELSIF e.game='crossing' THEN
   SELECT count(*) INTO v_road_end FROM unnest(d.prizes) p
    WHERE (d.road_roll::numeric+1)*(p-d.minimum_payout_chips)<=(d.bet_chips*.8-d.minimum_payout_chips)*281474976710656;
  END IF;
  v_data:=jsonb_build_object('status',d.status,'mode',d.mode,'picked',to_jsonb(d.picked),
   'prizes',to_jsonb(d.prizes),'mine_cells',to_jsonb(d.mine_cells),'road_end',v_road_end);
  IF v_coins IS NOT NULL THEN
   v_data:=v_data||jsonb_build_object('payout_version',d.payout_version,'coins',to_jsonb(v_coins),
    'street_multipliers',(SELECT jsonb_agg(round(p/d.bet_chips,4) ORDER BY o) FROM unnest(d.prizes) WITH ORDINALITY u(p,o)));
  END IF;
  v_payout:=d.payout_chips; v_completed:=d.settled_at;
 ELSE RETURN jsonb_build_object('ok',false,'error','Replay Not Found'); END IF;
 RETURN jsonb_build_object('ok',true,'replay',jsonb_build_object('version',1,'game',e.game,
  'diamonds',e.total_diamonds,'boost',coalesce((e.result#>>'{bonus,boost_multiplier}')::integer,1),
  'completed_at',v_completed,'payout_chips',v_payout,'data',v_data));
END $function$;

CREATE OR REPLACE FUNCTION public.fn_diamond_bonus_replays(p_club_id uuid, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_rows jsonb;
BEGIN
 IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To See Your Replays'); END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC,r.id DESC),'[]'::jsonb) INTO v_rows FROM (
  SELECT e.id,e.game,e.created_at,e.total_diamonds AS diamonds,
   coalesce((e.result#>>'{bonus,boost_multiplier}')::integer,1) AS boost,
   CASE WHEN e.game='plinko' THEN (e.result->>'payout_chips')::numeric
        WHEN e.game='crash' THEN c.payout_chips ELSE d.payout_chips END AS payout_chips
  FROM public.diamond_bonus_entries e
  LEFT JOIN public.crash_rounds c ON e.game='crash' AND c.commit_id=e.commit_id AND c.user_id=e.user_id
  LEFT JOIN public.diamond_choice_rounds d ON e.game IN ('mines','crossing') AND d.commit_id=e.commit_id AND d.user_id=e.user_id
  WHERE e.user_id=auth.uid() AND e.club_id=p_club_id AND e.result IS NOT NULL
   AND (e.game='plinko' OR c.status IN ('cashed','crashed') OR d.status IN ('cashed','lost'))
   AND (p_before IS NULL OR (e.created_at,e.id)<(p_before,coalesce(p_before_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  ORDER BY e.created_at DESC,e.id DESC LIMIT 25
 ) r;
 RETURN jsonb_build_object('ok',true,'replays',v_rows);
END $function$;
