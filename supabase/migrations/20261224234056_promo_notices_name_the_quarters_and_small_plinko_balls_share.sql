-- The notice for new promo chips named the whole bill and never said a quarter
-- unlocks at each quarter of it, the rule 20261224210848 put in force. Plinko
-- balls under one chip now share the day's promo like every other small prize,
-- so a Plinko notice adds up the game's own balls instead of its promos. The
-- unlocked notice no longer tells a player who never deposited to wait for his
-- winnings: chips already unlocked may be cashed out from 50.
-- @replaces-md5: smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)=aaf420fc8cd525b40c63367a93af68e4
-- @replaces-md5: public.fn_ca_promo_plinko_notice(uuid,text)=47c24d6c29913045cae5b197184499ce
-- @replaces-md5: public.fn_ca_promo_play_through_on_ledger()=85150463fd79dae97210be7e0d0e51ee
-- @live-proof: position('QUARTER_WORDS_20261224' in pg_get_functiondef('smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)'::regprocedure)) > 0 AND position('SMALL_BALLS_20261224' in pg_get_functiondef('public.fn_ca_promo_plinko_notice(uuid,text)'::regprocedure)) > 0 AND position('plinko_prize'', ''crash_prize' in pg_get_functiondef('public.fn_ca_promo_play_through_on_ledger()'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.promo_rule_words(p_milestone text, p_club uuid, p_user uuid, p_grants uuid[], p_from text, p_chips numeric, p_fees numeric)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_x numeric := smarter_private.promo_winnings_play_through();
  v_held numeric;
  v_others boolean;
  v_quarter numeric := trunc(p_chips / 4, 2);
BEGIN
  IF p_milestone = 'received' THEN
    -- Another lot still open, or paid off with its winnings still held, is on the same bill.
    SELECT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
      WHERE g.club_id = p_club AND g.user_id = p_user AND NOT g.id = ANY (p_grants)
        AND (g.closed_at IS NULL OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
               WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)))) INTO v_others;
    RETURN 'You Got ' || trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || '.'
      -- QUARTER_WORDS_20261224: a quarter unlocks each time a quarter of the fees is paid.
      || CASE WHEN v_quarter > 0 THEN ' Every ' || trim_scale(round(p_fees / 4, 2))::text || ' In Fees Unlocks ' || trim_scale(v_quarter)::text || '.' ELSE '' END
      || ' Pay ' || trim_scale(p_fees)::text || ' In Fees'
      || CASE WHEN v_others THEN ', On Top Of What You Still Owe On Your Other Promo Chips,' ELSE '' END
      || ' To Cash Them All Out, Then ' || trim_scale(v_x)::text || 'x In Fees On What You Win With Them.';
  END IF;
  -- The winnings the check holds: every locked lot in this club, wherever the chips are now.
  SELECT COALESCE(sum(c.amount), 0) INTO v_held FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  IF p_milestone = 'unlocked' THEN
    RETURN trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || ' Are Now Unlocked.'
      || CASE WHEN v_held > 0 THEN ' The ' || trim_scale(v_held)::text || ' You Won With Your Promo Chips Unlocks After ' || trim_scale(v_x)::text
           || 'x That In Fees, ' || trim_scale(round(v_held * v_x, 2))::text || ' In All.' ELSE '' END;
  END IF;
  RETURN 'Pay ' || trim_scale(p_fees)::text || ' More In Fees To Cash Out The Rest Of Your Free Chips'
    || CASE WHEN v_held > 0 THEN ', Then ' || trim_scale(round(v_held * v_x, 2))::text || ' To Cash Out The ' || trim_scale(v_held)::text || ' You Won With Them' ELSE '' END || '.';
END
$fn$;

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
  title:='Your Free Chips Are Unlocked';
  body:=smarter_private.promo_rule_words('unlocked',s.club_id,s.user_id,NULL,'Plinko',amount,NULL);
 END IF;
 link:='/hub/club-arena/wallet?club='||s.club_id::text;
 INSERT INTO public.notifications(user_id,type,title,message,link,action_url,data)
 VALUES(s.user_id,'promo_play_through',title,body,link,link,
  jsonb_build_object('club_id',s.club_id,'plinko_award_id',p_award,'milestone',p_milestone,'principal',amount,
   'fee_progress',CASE WHEN p_milestone='unlocked' THEN fees ELSE 0 END,'fee_target',fees));
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_AND_CHALLENGE_BONUS_EXEMPT_20261203
  -- SIGNUP_CHIPS_ARE_PROMO_CHIPS_20261217: only the 2,500 bankroll-challenge bonus is
  -- exempt now. The 25 VIP signup chips are promo chips with play-through (Dan).
  -- fn_promo_disburse writes its op id to chip_ledger.correlation_id.
  v_op text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id',
                        NULLIF(current_setting('app.ledger_correlation', true), ''));
BEGIN
  IF v_op IS NOT NULL AND NEW.to_entity_id IS NOT NULL
     AND v_op = md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text THEN
    RETURN NULL;
  END IF;
  IF NEW.amount < 1 AND NEW.category IN ('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize') THEN
    PERFORM public.fn_ca_promo_add_daily_prize(NEW.id);
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_play_through_record_grant(
    NEW.club_id,
    NEW.to_entity_id,
    NEW.amount,
    CASE
      WHEN NEW.category = 'wheel_prize' THEN 'wheel_prize'
      WHEN NEW.category LIKE '%\_prize' THEN 'other_promo'
      WHEN NEW.from_type = 'union_wallet' THEN 'union_promo'
      WHEN NEW.category = 'promo_send'
           AND COALESCE(NEW.metadata ->> 'actor_role', '') IN ('super_agent', 'agent', 'sub_agent')
        THEN 'agent_promo'
      ELSE 'club_promo'
    END,
    'chip_ledger:' || NEW.id::text,
    NEW.id,
    NEW.from_type,
    NEW.from_entity_id,
    NULL);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.promo_rule_words(text, uuid, uuid, uuid[], text, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_plinko_notice(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_on_ledger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_on_ledger() TO service_role;

-- @probe-for: smarter_private.promo_rule_words
-- @probe-for: public.fn_ca_promo_plinko_notice
-- @probe-exempt: public.fn_ca_promo_play_through_on_ledger Trigger function, not callable outside a trigger; played in tests/promo-unlock-rules.law.test.ts.
DO $probe$
BEGIN
  IF smarter_private.promo_rule_words('received', '00000000-0000-0000-0000-000000000000'::uuid, '00000000-0000-0000-0000-000000000000'::uuid, ARRAY[]::uuid[], NULL, 100, 400)
     NOT LIKE '%Every 100 In Fees Unlocks 25.%' THEN RAISE EXCEPTION 'promo_quarter_words_missing'; END IF;
  IF public.fn_ca_promo_plinko_notice('00000000-0000-0000-0000-000000000000'::uuid, 'received') THEN RAISE EXCEPTION 'told_about_an_unknown_game'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
