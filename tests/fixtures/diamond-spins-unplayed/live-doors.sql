-- LIVE DOORS OF DIAMOND SPINS, AS PRODUCTION HOLDS THEM.
--
-- pg_get_functiondef of each function below. Every definition was checked
-- against the md5 of production's own pg_get_functiondef (PostgreSQL 17.6) on
-- 2026-12-23 before this file was written, except fn_wheel_plinko_release,
-- which is the body migration 20261223012628 installs (md5 of its definition
-- 275fcca05f8fb601e30df632b094f97b, that migration's own postimage pin).
-- For tests/unit/anUnplayedDiamondSpinsGameSettlesAfterADay.pg.test.ts: these
-- are the real bodies the 24 hour rule (migration 20261223021500) walks
-- through; the test stubs only what lies behind them (schema.sql). The
-- migration pins md5(prosrc) of fn_choice_immutable, fn_wheel_bonus_state,
-- fn_wheel_v2_welcome_spent and fn_ca_horse_club_split_preflight, so a stale
-- copy of any of them fails the test.
-- Do not edit a body: capture it again.

CREATE OR REPLACE FUNCTION public.fn_caller_is_engine()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
  -- The engine and every server-side job authenticate as service_role. A NULL
  -- means there is no PostgREST request context at all - psql, pg_cron, a
  -- migration - which is equally trusted. A browser can never produce NULL:
  -- reaching `authenticated` requires a verified JWT and PostgREST always sets
  -- request.jwt.claims from it.
  --
  -- NOT current_user. Inside a SECURITY DEFINER body current_user is the
  -- function OWNER for the browser and the engine alike, which is what made an
  -- earlier guard on club_members a silent no-op.
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$function$;

CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_claims jsonb;
  v_sid    uuid;
  v_stack  text;
BEGIN
  IF public.fn_caller_is_engine() THEN
    RETURN true;
  END IF;

  -- Engine-only door (fn_horse_diamond_spins) impersonates a verified horse
  -- as role='authenticated' with no browser auth.sessions row. PG_CONTEXT
  -- cannot be forged by anon/authenticated because they have no EXECUTE on
  -- fn_horse_diamond_spins.
  GET DIAGNOSTICS v_stack = PG_CONTEXT;
  IF v_stack ~ 'function (public[.])?fn_horse_diamond_spins[(]'
     AND auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.is_horse IS TRUE
     ) THEN
    RETURN true;
  END IF;

  -- Malformed or absent claims are not a crash, they are a refusal.
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;

  IF v_claims IS NULL THEN
    RETURN false;
  END IF;

  BEGIN
    v_sid := (v_claims ->> 'session_id')::uuid;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;

  IF v_sid IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM auth.sessions s
     WHERE s.id = v_sid
       AND (s.not_after IS NULL OR s.not_after > now())
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_card_values_wide(p_half bigint, p_risk bigint, p_permutation smallint)
 RETURNS bigint[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT CASE p_permutation
  WHEN 0 THEN ARRAY[p_half,2*p_risk,3*p_risk] WHEN 1 THEN ARRAY[p_half,3*p_risk,2*p_risk]
  WHEN 2 THEN ARRAY[2*p_risk,p_half,3*p_risk] WHEN 3 THEN ARRAY[2*p_risk,3*p_risk,p_half]
  WHEN 4 THEN ARRAY[3*p_risk,p_half,2*p_risk] WHEN 5 THEN ARRAY[3*p_risk,2*p_risk,p_half] END
$function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_bonus_guarantee(a wheel_bonus_awards)
 RETURNS jsonb
 LANGUAGE sql
 STABLE STRICT
 SET search_path TO 'public'
AS $function$
 SELECT coalesce((SELECT jsonb_build_object('payout_rules_version',2,
   'wheel_diamonds_per_chip',s.diamonds_per_chip,
   'wheel_minimum_payout_chips',coalesce((s.receipt_v2->>'minimum_bonus_payout_chips')::numeric,
      ceil(a.base_diamonds::numeric*150/s.diamonds_per_chip)/100))
   ||CASE WHEN (s.receipt_v2->>'contract_version')::integer>=6 THEN '{"wheel_contract_version":6}'::jsonb ELSE '{}'::jsonb END
 FROM public.wheel_spins s WHERE s.id=a.spin_id AND
 (a.status='pending' OR a.play_rules_version=2 OR s.receipt_v2->>'payout_rules_version'='2')),'{}'::jsonb)
$function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_earned_prize_floor(p_commit uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE STRICT
 SET search_path TO 'public'
AS $function$
 SELECT (public.fn_wheel_bonus_guarantee(a)->>'wheel_minimum_payout_chips')::numeric
 FROM public.wheel_bonus_awards a WHERE a.commit_id=p_commit
$function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_bonus_unfinished(a wheel_bonus_awards)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 SELECT a.status IN('pending','starting') OR (a.status='redeemed' AND
   CASE WHEN a.game='crash' THEN EXISTS(SELECT 1 FROM public.crash_rounds r WHERE r.commit_id=a.commit_id AND r.status='open')
   WHEN a.game IN('crossing','mines') THEN EXISTS(SELECT 1 FROM public.diamond_choice_rounds r WHERE r.commit_id=a.commit_id AND r.status='open')
   ELSE false END);
$function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_prize_order(p_spin_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 SELECT extract(epoch FROM s.created_at)*1000000+COALESCE((s.receipt_v2#>>'{auto_run,spins_done}')::integer,0) FROM public.wheel_spins s WHERE s.id=p_spin_id
$function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_next_unplayed(p_user uuid, p_club uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 SELECT q.id FROM (
 SELECT a.id,public.fn_wheel_prize_order(a.spin_id) won_order FROM public.wheel_bonus_awards a WHERE a.user_id=p_user AND a.club_id=p_club AND public.fn_wheel_bonus_unfinished(a)
 UNION ALL SELECT c.id,public.fn_wheel_prize_order(c.spin_id) FROM public.wheel_card_awards c WHERE c.user_id=p_user AND c.club_id=p_club AND c.status='pending'
 ) q ORDER BY q.won_order,q.id LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION public.fn_midway_prize_wait(p_detail text, p_decision jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE d jsonb:=p_detail::jsonb; amount_due numeric:=(d->>'prize_chips')::numeric;
BEGIN
 IF d->>'source' IS DISTINCT FROM 'midway_wheel' THEN RAISE EXCEPTION 'Unrecognized prize refusal'; END IF;
 INSERT INTO public.wheel_midway_prize_claims(prize_key,club_id,player_id,category,amount,uncovered,decision)
 VALUES(d->>'prize_key',(d->>'club_id')::uuid,(d->>'player_id')::uuid,d->>'category',amount_due,(d->>'uncovered_chips')::numeric,p_decision)
 ON CONFLICT(prize_key) DO NOTHING;
 RETURN jsonb_build_object('ok',false,'pending_prize',true,'paid',false,'prize_chips',amount_due,
   'error',format('Your %s Chip Prize Is Reserved. Open Diamond Spins And Choose Claim Prize To Retry Payment.',amount_due));
END $function$;

CREATE OR REPLACE FUNCTION public.fn_choice_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND OLD.status='open' THEN
  IF (to_jsonb(NEW)-ARRAY['picked','status','payout_chips','settled_at']) =
     (to_jsonb(OLD)-ARRAY['picked','status','payout_chips','settled_at']) THEN RETURN NEW; END IF;
  IF OLD.game='mines' AND OLD.payout_version>=4 AND OLD.mine_cells='{}' AND OLD.picked='{}' AND cardinality(NEW.picked)=1
   AND NEW.mine_cells=public.fn_choice_board_v4(OLD.server_seed,OLD.client_seed,OLD.nonce,OLD.mode::integer,NEW.picked[1])
   AND (to_jsonb(NEW)-ARRAY['picked','status','payout_chips','settled_at','mine_cells']) =
       (to_jsonb(OLD)-ARRAY['picked','status','payout_chips','settled_at','mine_cells']) THEN RETURN NEW; END IF;
 END IF;
 RAISE EXCEPTION 'A Sealed Game Round Cannot Be Rewritten';
END $function$;

CREATE OR REPLACE FUNCTION public.fn_choice_act(p_round_id uuid, p_action text, p_cell integer, p_expected_step integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE r public.diamond_choice_rounds; n integer; safe boolean; v_pay numeric:=0; v_cents numeric; v_floor numeric; v_roll numeric;
pending public.wheel_midway_prize_claims; reason text;
BEGIN
 IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To Play'); END IF;
 SELECT * INTO r FROM public.diamond_choice_rounds WHERE id=p_round_id AND user_id=auth.uid();
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','That Round Could Not Be Found'); END IF;
 -- Same config, pool, wallet, then round order as admission. The next state
 -- version is a compare-and-swap, so a delayed duplicate cannot reveal twice.
 PERFORM 1 FROM public.diamond_game_configs WHERE host_id=r.host_id AND game=r.game FOR UPDATE;
 PERFORM 1 FROM public.diamond_game_pools WHERE host_id=r.host_id AND game=r.game FOR UPDATE;
 PERFORM public.fn_diamond_game_cover_lock(r.host_id,r.host_kind);
 SELECT * INTO r FROM public.diamond_choice_rounds WHERE id=p_round_id FOR UPDATE;
 IF r.status<>'open' THEN RETURN public.fn_choice_result(r); END IF;
 SELECT * INTO pending FROM public.wheel_midway_prize_claims WHERE prize_key='choice-prize:'||r.id AND paid_at IS NULL;
 IF FOUND THEN
   p_action:=pending.decision->>'action'; p_cell:=(pending.decision->>'cell')::integer;
   p_expected_step:=(pending.decision->>'step')::integer;
 END IF;
 n:=cardinality(r.picked);
 IF p_expected_step IS DISTINCT FROM n THEN RETURN public.fn_choice_result(r); END IF;
 IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('ok',false,'error','The Platform Is In Its Maintenance Break'); END IF;
 IF p_action='pick' THEN
  IF p_cell IS NULL OR p_cell<0 OR p_cell>24 OR p_cell=ANY(r.picked) OR (r.game='crossing' AND p_cell<>n) THEN
   RETURN jsonb_build_object('ok',false,'error','Choose An Unopened Tile'); END IF;
  IF r.game='mines' THEN
   -- A round sealed under contract 4 deals its board here, around the first pick, so that pick is always a gem.
   IF n=0 AND r.payout_version>=4 AND cardinality(r.mine_cells)=0 THEN r.mine_cells:=public.fn_choice_board_v4(r.server_seed,r.client_seed,r.nonce,r.mode::integer,p_cell); END IF;
   safe:=NOT(p_cell=ANY(r.mine_cells));
  ELSIF r.payout_version=8 THEN safe:=public.fn_choice_road_coin_v8(r.server_seed,r.client_seed,r.nonce,n+1); ELSIF r.payout_version=7 THEN safe:=public.fn_choice_road_coin_v7(r.server_seed,r.client_seed,r.nonce,n+1);
  ELSIF r.payout_version=6 THEN safe:=public.fn_choice_road_coin_v6(r.server_seed,r.client_seed,r.nonce,n+1);
  ELSIF r.payout_version=5 THEN safe:=(r.road_roll::numeric+1)<=public.fn_choice_road_probability_v5(r.prizes,n+1,r.minimum_payout_chips)*281474976710656;
  ELSE safe:=(r.road_roll::numeric+1)*(r.prizes[n+1]-r.minimum_payout_chips) <= (r.bet_chips*.8-r.minimum_payout_chips)*281474976710656; END IF;
  r.picked:=array_append(r.picked,p_cell); n:=n+1;
  IF NOT safe THEN r.status:='lost';
  ELSIF n=r.max_steps THEN r.status:='cashed'; END IF;
 ELSIF p_action='cashout' AND n>0 THEN r.status:='cashed';
 ELSE RETURN jsonb_build_object('ok',false,'error','Make Your First Move Before Cashing Out'); END IF;
 IF r.status='lost' THEN v_pay:=CASE WHEN r.payout_version IN (5,6,7,8,9) THEN public.fn_choice_loss_floor_v5(r.prizes,n-1,r.minimum_payout_chips) ELSE r.minimum_payout_chips END; END IF;
 IF r.status='cashed' THEN
  v_cents:=r.prizes[n]*100;
  v_floor:=floor(v_cents);
  -- An independent sealed draw rounds fractions only AFTER the stopping
  -- decision. Always rounding down would silently add another house edge.
  v_roll:=('x'||substr(encode(extensions.hmac(r.client_seed||':'||r.nonce||':rounding:'||n,r.server_seed,'sha256'),'hex'),1,12))::bit(48)::bigint;
  v_pay:=(v_floor+CASE WHEN (v_roll+1)<= (v_cents-v_floor)*281474976710656 THEN 1 ELSE 0 END)/100;
  IF v_pay>r.reserved_chips THEN RAISE EXCEPTION 'Prize Exceeds Its Reservation'; END IF;
 END IF;
 IF r.status<>'open' THEN
  v_pay:=greatest(v_pay,public.fn_wheel_earned_prize_floor(r.commit_id));
  IF v_pay>r.reserved_chips THEN RAISE EXCEPTION 'Prize Exceeds Its Reservation'; END IF;
  BEGIN
  UPDATE public.diamond_game_pools SET reserved_chips=reserved_chips-r.reserved_chips,
   chips_paid=chips_paid+v_pay,updated_at=now() WHERE host_id=r.host_id AND game=r.game;
  IF v_pay>0 THEN
   PERFORM public.fn_diamond_game_pay_chips(r.game||'_prize',r.host_id,r.host_kind,r.club_id,r.user_id,v_pay,'choice-prize:'||r.id,
    'Diamond Game Prize',jsonb_build_object('game',r.game,'round_id',r.id,'host_id',r.host_id,'minimum_payout_chips',r.minimum_payout_chips,'result',r.status));
  END IF;
  EXCEPTION WHEN SQLSTATE 'PMW01' THEN
    GET STACKED DIAGNOSTICS reason=PG_EXCEPTION_DETAIL;
    RETURN public.fn_midway_prize_wait(reason,jsonb_build_object('action',p_action,'cell',p_cell,'step',p_expected_step));
  END;
 END IF;
 UPDATE public.diamond_choice_rounds SET mine_cells=r.mine_cells,picked=r.picked,status=r.status,payout_chips=v_pay,
  settled_at=CASE WHEN r.status<>'open' THEN clock_timestamp() END WHERE id=r.id RETURNING * INTO r;
 RETURN public.fn_choice_result(r);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_plinko_release(p_award_id uuid, p_request_id uuid, p_all boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE s public.wheel_plinko_sessions; prior public.wheel_plinko_releases; a public.wheel_bonus_awards;
 target integer; total integer; amount numeric; result jsonb; pending public.wheel_midway_prize_claims; reason text;
BEGIN
 IF auth.uid() IS NULL OR p_request_id IS NULL OR p_all IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Choose A Drop'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(auth.uid()::text,94615));
 SELECT * INTO s FROM public.wheel_plinko_sessions WHERE award_id=p_award_id AND user_id=auth.uid() FOR UPDATE;
 IF s.sealed_result IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Start This Plinko Award First'); END IF;
 SELECT * INTO prior FROM public.wheel_plinko_releases WHERE award_id=p_award_id AND request_id=p_request_id;
 IF FOUND THEN
  IF prior.drop_all<>p_all THEN RETURN jsonb_build_object('ok',false,'error','This Request Selected Different Drops'); END IF;
  RETURN prior.receipt;
 END IF;
 IF s.complete THEN RETURN public.fn_wheel_plinko_progress(p_award_id,s.club_id)||jsonb_build_object('operation_chips',0); END IF;
 IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('ok',false,'error','The Platform Is In Its Maintenance Break'); END IF;
 SELECT * INTO STRICT a FROM public.wheel_bonus_awards WHERE id=p_award_id;
 SELECT * INTO pending FROM public.wheel_midway_prize_claims
   WHERE prize_key IN ('plinko-drop:'||p_award_id||':'||(s.released_count+1),
     'plinko-drop:'||p_award_id||':'||jsonb_array_length(s.sealed_result->'drops')) AND paid_at IS NULL;
 IF FOUND THEN
   IF p_all IS DISTINCT FROM (pending.decision->>'all')::boolean THEN
     RETURN jsonb_build_object('ok',false,'pending_prize',true,'paid',false,'prize_chips',pending.amount,
       'error',CASE WHEN (pending.decision->>'all')::boolean THEN 'Choose Drop All To Retry Your Reserved Prize'
                    ELSE 'Choose Drop One To Retry Your Reserved Prize' END);
   END IF;
 END IF;
 total:=jsonb_array_length(s.sealed_result->'drops');
 target:=CASE WHEN p_all THEN total ELSE s.released_count+1 END;
 -- The final release also posts any batch-wide guarantee uplift exactly once.
 IF target=total THEN amount:=(s.sealed_result->>'payout_chips')::numeric-s.released_chips;
 ELSE SELECT (s.sealed_result->'drops'->s.released_count->>'payout_chips')::numeric INTO amount; END IF;
 IF amount>0 THEN
  -- Games admit and settle with the pool locked before any paying wallet.
  PERFORM 1 FROM public.diamond_game_pools WHERE host_id=a.host_id AND game='plinko' FOR UPDATE;
  BEGIN
  PERFORM public.fn_diamond_game_pay_chips('plinko_prize',a.host_id,a.host_kind,s.club_id,s.user_id,amount,
    'plinko-drop:'||p_award_id||':'||target,'Diamond Spins Plinko Drop',jsonb_build_object('bonus_id',s.sealed_result->>'id','from_drop',s.released_count+1,'to_drop',target));
  EXCEPTION WHEN SQLSTATE 'PMW01' THEN
    GET STACKED DIAGNOSTICS reason=PG_EXCEPTION_DETAIL;
    RETURN public.fn_midway_prize_wait(reason,jsonb_build_object('request',p_request_id,'all',p_all));
  END;
  UPDATE public.diamond_game_pools SET chips_paid=chips_paid+amount,reserved_chips=reserved_chips-amount,updated_at=now() WHERE host_id=a.host_id AND game='plinko';
 END IF;
 UPDATE public.wheel_plinko_sessions SET released_count=target,released_chips=released_chips+amount,complete=(target=total) WHERE award_id=p_award_id;
 -- PLINKO_ONE_NOTICE_20261223: the last ball ends the game, however it was dropped.
 IF target=total THEN PERFORM public.fn_ca_promo_plinko_notice(p_award_id,'received'); END IF;
 result:=public.fn_wheel_plinko_progress(p_award_id,s.club_id)||jsonb_build_object('operation_chips',amount);
 INSERT INTO public.wheel_plinko_releases VALUES(p_award_id,p_request_id,p_all,result);
 IF pending.prize_key IS NOT NULL AND (pending.decision->>'request')::uuid<>p_request_id THEN
   INSERT INTO public.wheel_plinko_releases VALUES(p_award_id,(pending.decision->>'request')::uuid,p_all,result);
 END IF;
 RETURN result;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_diamond_cards_pick(p_award_id uuid, p_card smallint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE v_user uuid:=auth.uid(); a public.wheel_card_awards; v_values bigint[]; v_paid bigint; v_rules jsonb;
 v_credit jsonb; v_after numeric; v_rate integer:=public.fn_ca_bridge_rate();
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
 IF v_user IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To Spin'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(auth.uid()::text,94615));
 IF p_award_id IS NULL OR p_card IS NULL OR p_card NOT BETWEEN 1 AND 3 THEN
  RETURN jsonb_build_object('ok',false,'error','Choose Card One, Two Or Three'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_award_id::text,94617));
 SELECT * INTO a FROM public.wheel_card_awards WHERE id=p_award_id FOR UPDATE;
 IF a.id IS NULL OR a.user_id IS DISTINCT FROM v_user THEN
  RETURN jsonb_build_object('ok',false,'error','That Card Game Belongs To Another Player'); END IF;
 SELECT CASE WHEN receipt_v2->>'payout_rules_version'='2' THEN '{"payout_rules_version":2}'::jsonb
   ELSE '{}'::jsonb END||CASE WHEN (receipt_v2->>'contract_version')::integer>=6 THEN '{"contract_version":6}'::jsonb ELSE '{}'::jsonb END INTO v_rules FROM public.wheel_spins WHERE id=a.spin_id;
 v_rules:=coalesce(v_rules,'{}'::jsonb);
 v_values:=public.fn_wheel_card_values_wide(a.half_diamonds,a.risk_diamonds,a.permutation);
 IF a.status='picked' THEN
  SELECT COALESCE(p.diamonds,0) INTO v_after FROM public.profiles p WHERE p.id=v_user;
  RETURN v_rules || jsonb_build_object('ok',true,'replayed',true,'award_id',a.id,'spin_id',a.spin_id,
   'picked',a.picked_card,'cards',to_jsonb(v_values),'paid_diamonds',a.paid_diamonds,
   'risk_diamonds',a.risk_diamonds,'balances',jsonb_build_object('diamonds',v_after),
   'fairness',jsonb_build_object('domain','wheel-v4-cards','roll',a.roll,'permutation',a.permutation,
    'server_seed',a.server_seed,'server_seed_hash',a.server_seed_hash,'client_seed',a.client_seed,'nonce',a.nonce));
 END IF;
 IF public.fn_wheel_next_unplayed(auth.uid(),a.club_id) IS DISTINCT FROM a.id THEN RETURN jsonb_build_object('ok',false,'error','Play The Earlier Prize In Your Queue First'); END IF;
 IF public.fn_platform_frozen() THEN
  RETURN jsonb_build_object('ok',false,'error','The Platform Is In Its Maintenance Break. Pick Again In A Few Minutes'); END IF;
 IF EXISTS(SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope='wheel' AND f.cleared_at IS NULL) THEN
  RETURN jsonb_build_object('ok',false,'error','The Diamond Wheel Is Paused'); END IF;
 v_paid:=v_values[p_card];
 -- Same lock order as the spin: both wallets by id, then the pool.
 PERFORM 1 FROM public.profiles WHERE id IN(a.owner_id,v_user) ORDER BY id FOR UPDATE;
 UPDATE public.wheel_card_awards SET status='picked',picked_card=p_card,paid_diamonds=v_paid,
   picked_at=transaction_timestamp() WHERE id=a.id RETURNING * INTO a;
 IF v_paid>0 THEN
  PERFORM public.fn_wheel_finance_prize(a,v_paid);
  IF NOT a.is_welcome THEN
   UPDATE public.wheel_pools SET diamond_float=greatest(diamond_float-v_paid,0),diamonds_paid=diamonds_paid+v_paid,
     updated_at=now() WHERE host_id=a.host_id;
  END IF;
 END IF;
 SELECT COALESCE(p.diamonds,0) INTO v_after FROM public.profiles p WHERE p.id=v_user;
 RETURN v_rules || jsonb_build_object('ok',true,'replayed',false,'award_id',a.id,'spin_id',a.spin_id,
  'picked',a.picked_card,'cards',to_jsonb(v_values),'paid_diamonds',v_paid,
  'risk_diamonds',a.risk_diamonds,'value_chips',v_paid::numeric/v_rate,
  'balances',jsonb_build_object('diamonds',v_after),
  'fairness',jsonb_build_object('domain','wheel-v4-cards','roll',a.roll,'permutation',a.permutation,
   'server_seed',a.server_seed,'server_seed_hash',a.server_seed_hash,'client_seed',a.client_seed,'nonce',a.nonce));
END $function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_bonus_public_award(a wheel_bonus_awards, p_double boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 SELECT jsonb_build_object('id',a.id,'game',a.game,'club_id',a.club_id,'entry_diamonds',a.entry_diamonds,'base_diamonds',a.base_diamonds,'boost_multiplier',a.boost_multiplier,
 'bet_diamonds',a.base_diamonds+CASE WHEN p_double THEN a.entry_diamonds ELSE 0 END,'added_diamonds',CASE WHEN p_double THEN a.entry_diamonds ELSE 0 END,
 'cap_cents',floor(a.cap_cents*a.base_diamonds::numeric/(a.base_diamonds+CASE WHEN p_double THEN a.entry_diamonds ELSE 0 END)),
 'original_cap_cents',a.cap_cents,'reserved_chips',a.reserved_chips,'status',a.status,'commit_id',a.commit_id,'result',public.fn_wheel_bonus_current_result(a),'created_at',a.created_at,'won_order',public.fn_wheel_prize_order(a.spin_id)) || public.fn_wheel_bonus_guarantee(a)
$function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_bonus_state(p_club_id uuid, p_game text, p_double boolean DEFAULT false, p_mode text DEFAULT NULL::text, p_award_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE a public.wheel_bonus_awards;awards jsonb;v_state jsonb;v_award jsonb;total bigint;cap integer;rate integer;prizes numeric[];lim integer:=0;k integer;v_paid bigint;v_floor numeric;
BEGIN
 IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To Play'); END IF;
 IF p_game IS NULL OR p_game NOT IN('plinko','crash','crossing','mines') OR p_double IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Choose A Bonus Game'); END IF;
 SELECT * INTO a FROM public.wheel_bonus_awards WHERE user_id=auth.uid() AND club_id=p_club_id AND game=p_game AND (p_award_id IS NULL OR id=p_award_id)
 ORDER BY (status='pending') DESC,created_at DESC LIMIT 1;
 IF p_award_id IS NOT NULL AND a.id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','This Bonus Award Does Not Match This Game'); END IF;
 SELECT COALESCE(jsonb_agg(public.fn_wheel_bonus_public_award(x,p_double) ORDER BY (x.status='pending') DESC,x.created_at DESC),'[]') INTO awards FROM
  (SELECT * FROM public.wheel_bonus_awards WHERE user_id=auth.uid() AND club_id=p_club_id AND game=p_game ORDER BY (status='pending') DESC,created_at DESC LIMIT 50) x;
 IF p_game IN('crossing','mines') THEN v_state:=public.fn_choice_state(p_club_id,p_game,public.fn_choice_mode(p_game),100);
 ELSE v_state:=public.fn_diamond_game_state(p_club_id,p_game); END IF;
 v_state:=v_state||jsonb_build_object('club_id',p_club_id,'game',p_game);
 IF a.id IS NOT NULL THEN
  v_award:=public.fn_wheel_bonus_public_award(a,p_double);total:=(v_award->>'bet_diamonds')::bigint;cap:=(v_award->>'cap_cents')::integer;rate:=public.fn_ca_bridge_rate();
  v_state:=v_state||jsonb_build_object('cap_cents',cap,'bet_diamonds',total,'bets',jsonb_build_array(jsonb_build_object('bet_diamonds',total,'bet_chips',total::numeric/rate,'cap_cents',cap,'playable',cap>=101)));
  IF v_award->>'payout_rules_version'='2' THEN v_state:=v_state||jsonb_build_object('payout_rules_version',2,'wheel_minimum_payout_chips',v_award->'wheel_minimum_payout_chips','wheel_diamonds_per_chip',v_award->'wheel_diamonds_per_chip')||jsonb_strip_nulls(jsonb_build_object('wheel_contract_version',v_award->'wheel_contract_version')); END IF;
  v_paid:=a.entry_diamonds+(total-a.base_diamonds);
  v_floor:=public.fn_diamond_bonus_floor(total::numeric/rate,a.boost_multiplier,v_paid,rate);
  -- What this award starts with, from the server, so the client can show the guarantee before Start.
  v_state:=v_state||jsonb_build_object('mode',public.fn_choice_mode(p_game),'plinko_table',public.fn_plinko_table_for_floor(total::numeric/rate,v_floor),
   'minimum_payout_chips',v_floor,'guarantee',CASE WHEN a.boost_multiplier=2 THEN 'super' ELSE 'standard' END,
   'payout_version',CASE WHEN p_game='crossing' THEN 8 WHEN p_game='crash' THEN 7 WHEN p_game='mines' AND COALESCE((v_award->>'wheel_minimum_payout_chips')::numeric,0)>0 THEN 9 WHEN p_game='mines' THEN 5 ELSE 4 END,'paid_diamonds',v_paid,'cashout_floor_cents',CASE WHEN p_game='crash' THEN 126 ELSE 111 END,'crash_floor_cents',CASE WHEN p_game='crash' THEN (SELECT div(t.return_cents*100,t.bet_cents) FROM public.fn_crash_v7_terms(total::numeric/rate,v_floor,(v_award->>'wheel_minimum_payout_chips')::numeric) t) ELSE 110 END,
   'crash_return_ppm',CASE WHEN p_game='crash' THEN (SELECT div(t.return_cents*1000000,t.bet_cents)::integer FROM public.fn_crash_v7_terms(total::numeric/rate,v_floor,(v_award->>'wheel_minimum_payout_chips')::numeric) t) END,
   'plinko_denominations',(SELECT COALESCE(jsonb_agg(DISTINCT d ORDER BY d),'[]'::jsonb) FROM unnest(ARRAY[1,2,4,5,10,20,25,50,100,250,500,total]) d WHERE total%d=0 AND total/d BETWEEN 1 AND 100));

  IF p_game IN('crossing','mines') THEN
   IF p_game='crossing' AND v_award->>'wheel_minimum_payout_chips' IS NOT NULL THEN
    v_floor:=greatest(v_floor,(v_award->>'wheel_minimum_payout_chips')::numeric);
   END IF;
   prizes:=public.fn_choice_prizes_v9(p_game,public.fn_choice_mode(p_game),total::numeric/rate,v_floor,COALESCE((v_award->>'wheel_minimum_payout_chips')::numeric,0));
   FOR k IN 1..cardinality(prizes) LOOP EXIT WHEN ceil(prizes[k]*100)/100>total::numeric/rate*cap/100;lim:=k;END LOOP;
   v_state:=v_state||jsonb_build_object('max_steps',lim,'prizes',to_jsonb(COALESCE(prizes[1:lim],'{}'::numeric[])));
  ELSIF p_game='plinko' THEN
   v_state:=jsonb_set(v_state,'{tables}',COALESCE((SELECT jsonb_agg(t||jsonb_build_object('available',(t->>'max_multiplier_cents')::integer<=cap)) FROM jsonb_array_elements(v_state->'tables') t),'[]'::jsonb));
  END IF;
 END IF;
 RETURN jsonb_build_object('ok',true,'contract_version',2,'enabled',public.fn_wheel_v2_enabled(),'award',v_award,'awards',awards,'game_state',v_state);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_wheel_v2_welcome_spent(p_host uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 SELECT COALESCE(sum(CASE WHEN a.id IS NULL THEN s.prize_value_chips
 WHEN a.status<>'redeemed' THEN a.reserved_chips
 WHEN a.game='crash' THEN COALESCE((SELECT CASE WHEN r.status='open' THEN r.reserved_chips ELSE r.payout_chips END FROM public.crash_rounds r WHERE r.commit_id=a.commit_id),a.reserved_chips)
 WHEN a.game IN('crossing','mines') THEN COALESCE((SELECT CASE WHEN r.status='open' THEN r.reserved_chips ELSE r.payout_chips END FROM public.diamond_choice_rounds r WHERE r.commit_id=a.commit_id),a.reserved_chips)
 ELSE COALESCE((a.result->>'payout_chips')::numeric,a.reserved_chips) END),0)
 FROM public.wheel_spins s JOIN public.wheel_configs cfg ON cfg.host_id=s.host_id LEFT JOIN public.wheel_bonus_awards a ON a.spin_id=s.id
 WHERE s.host_id=p_host AND s.is_welcome AND (cfg.welcome_budget_period_days=0 OR s.created_at>=now()-make_interval(days=>cfg.welcome_budget_period_days))
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_assigned_club(p_horse uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT a.club_id FROM public.ca_horse_club_assignments a WHERE a.horse_id = p_horse;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_split_phase()
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce((SELECT s.phase FROM public.ca_horse_club_split_state s WHERE s.singleton), 'inactive');
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_horse_club_split_preflight()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_blockers jsonb := '[]'::jsonb;
  v_week_end timestamptz := '2026-11-02 08:00:00+00';
  v_n bigint;
  v_owed jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;

  -- The week's rakeback must be paid first, and nothing of it still owed.
  IF NOT EXISTS (SELECT 1 FROM public.weekly_accounting_payout_pauses p
                  WHERE p.period_end = v_week_end AND p.phase = 'released'
                    AND coalesce(p.result->>'success','') = 'true') THEN
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','weekly_payout_not_released','period_end',v_week_end));
  END IF;
  BEGIN
    v_owed := smarter_private.weekly_payout_scope_plan(v_week_end, now());
  EXCEPTION WHEN OTHERS THEN
    v_owed := jsonb_build_array(jsonb_build_object('error', SQLERRM));
  END;
  IF jsonb_array_length(coalesce(v_owed,'[]'::jsonb)) > 0 THEN
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','weekly_payout_scopes_still_owed','owed',v_owed));
  END IF;

  IF EXISTS (SELECT 1 FROM public.ca_horse_fleet_policy f WHERE f.scope='global' AND coalesce(f.enabled,true)) THEN
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_fleet_enabled'));
  END IF;

  SELECT count(*) INTO v_n FROM public.table_seats ts JOIN public.profiles p ON p.id=ts.user_id AND p.is_horse
    JOIN public.tables t ON t.id = ts.table_id
   WHERE ts.left_at IS NULL AND t.tournament_id IS NULL;
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_live_cash_seats','count',v_n)); END IF;

  -- Tournament entries no longer block (20261102191900): a membership an open entry is
  -- paid from is swept now and departs when its events finish (stage settling).
  SELECT count(*) INTO v_n FROM public.tournament_players tp JOIN public.profiles p ON p.id=tp.user_id AND p.is_horse
    JOIN public.tournaments t ON t.id=tp.tournament_id
   WHERE lower(coalesce(tp.status::text,'')) IN ('registered','playing')
     AND upper(coalesce(t.status::text,'')) NOT IN ('COMPLETED','CANCELLED');

  SELECT count(*) INTO v_n FROM public.cashout_requests cr JOIN public.profiles p ON p.id=cr.player_id AND p.is_horse
   WHERE cr.status IN ('pending','approved');
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_cashouts','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.chip_escrow_holds h JOIN public.profiles p ON p.id=h.user_id AND p.is_horse
   WHERE h.status='held';
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_escrow','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.tournament_tickets tt JOIN public.profiles p ON p.id=tt.holder_id AND p.is_horse
   WHERE tt.status='issued';
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_tickets','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.club_members cm JOIN public.profiles p ON p.id=cm.user_id AND p.is_horse
   WHERE abs(coalesce(cm.held_chips,0))+abs(coalesce(cm.locked_chips,0))+abs(coalesce(cm.promo_balance,0))
        +abs(coalesce(cm.credit_used,0))+abs(coalesce(cm.diamonds,0)) <> 0;
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_unreconciled_member_balances','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.agents a JOIN public.profiles p ON p.id=a.user_id AND p.is_horse
   WHERE abs(coalesce(a.player_wallet_balance,0))+abs(coalesce(a.player_balance,0))+abs(coalesce(a.promo_balance,0))
        +abs(coalesce(a.credit_used,0)) <> 0;
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_unreconciled_agent_balances','count',v_n)); END IF;

  RETURN jsonb_build_object('ready', jsonb_array_length(v_blockers) = 0, 'blockers', v_blockers,
    'open_horse_tournament_entries', v_n,
    'phase', public.fn_ca_horse_split_phase(), 'checked_at', clock_timestamp());
END $function$;
