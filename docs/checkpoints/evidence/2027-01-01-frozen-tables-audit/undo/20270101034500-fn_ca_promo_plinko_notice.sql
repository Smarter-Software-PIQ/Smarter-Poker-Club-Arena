CREATE OR REPLACE FUNCTION public.fn_ca_promo_plinko_notice(p_award uuid,p_milestone text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s public.wheel_plinko_sessions%ROWTYPE;amount numeric;fees numeric;title text;body text;link text;
BEGIN
 IF p_award IS NULL OR p_milestone IS NULL OR p_milestone NOT IN('received','unlocked') THEN
  RAISE EXCEPTION 'plinko_notice_needs_a_game_and_a_milestone' USING ERRCODE='22023'; END IF;
 SELECT * INTO s FROM public.wheel_plinko_sessions WHERE award_id=p_award;
 -- The end of the game is the only moment that speaks for all of its balls.
 IF NOT FOUND OR NOT s.complete THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=s.user_id
   AND COALESCE((to_jsonb(p)->>'is_horse')::boolean,false)=false) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.notifications n WHERE n.user_id=s.user_id AND n.type='promo_play_through'
   AND n.data->>'plinko_award_id'=p_award::text AND n.data->>'milestone'=p_milestone) THEN RETURN false; END IF;
 IF p_milestone='received' THEN
  -- SMALL_BALLS_20261224: balls under one chip share the day's promo, so the game adds up its own balls.
  SELECT COALESCE(sum(l.amount),0),COALESCE(sum(l.amount),0)*(SELECT multiplier FROM public.ca_promo_play_through_settings WHERE id)
   INTO amount,fees FROM generate_series(1,100) n
   JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text;
 ELSE
  IF EXISTS(SELECT 1 FROM public.fn_ca_promo_plinko_grants(p_award) g WHERE g.closed_at IS NULL) THEN RETURN false; END IF;
  SELECT COALESCE(sum(m.principal_amount),0),COALESCE(sum(m.fee_target),0) INTO amount,fees
   FROM public.fn_ca_promo_plinko_grants(p_award) g
   JOIN public.ca_promo_notice_milestones m ON m.grant_id=g.id AND m.milestone='unlocked' AND m.notification_id IS NULL;
 END IF;
 IF amount<=0 THEN RETURN false; END IF;
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  body:=smarter_private.promo_rule_words('received',s.club_id,s.user_id,ARRAY(SELECT g.id FROM public.fn_ca_promo_plinko_grants(p_award) g
   -- The day's promo is this game's own only while nothing else is in it.
   UNION SELECT d.grant_id FROM generate_series(1,100) n
    JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text
    JOIN public.ca_promo_daily_prizes d ON d.ledger_id=l.id
    JOIN public.ca_promo_play_through_grants t ON t.id=d.grant_id GROUP BY d.grant_id,t.amount
    HAVING sum(d.amount)=t.amount),'Plinko',amount,fees);
 ELSE
  title:='The Fees On Your Free Chips Are Paid';
  body:=smarter_private.promo_rule_words('unlocked',s.club_id,s.user_id,NULL,'Plinko',amount,NULL);
 END IF;
 link:='/hub/club-arena/wallet?club='||s.club_id::text;
 INSERT INTO public.notifications(user_id,type,title,message,link,action_url,data)
 VALUES(s.user_id,'promo_play_through',title,body,link,link,
  jsonb_build_object('club_id',s.club_id,'plinko_award_id',p_award,'milestone',p_milestone,'principal',amount,
   'fee_progress',CASE WHEN p_milestone='unlocked' THEN fees ELSE 0 END,'fee_target',fees));
 RETURN true;
END $function$;
