-- A finished Diamond Spins game paid under what it was owed is listed, whatever
-- contract dealt it, and a top-up under that game's own key settles it. Private
-- fixture only; every row rolls back. The first case is the round of 2026-12-23
-- that a person found: contract 4, 0.80 paid by the 24 hour rule, 0.70 topped up.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_financial_epochs WHERE name='Isolated Diamond financial probe' AND is_current) THEN
  RAISE EXCEPTION 'Private accounting fixture required'; END IF; END $$;
SET LOCAL session_replication_role=replica;
CREATE FUNCTION pg_temp.must(ok boolean,what text,seen jsonb DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: % %',what,COALESCE(seen::text,''); END IF; END $$;
-- One finished game: its spin, its award and its round, as the doors leave them.
CREATE FUNCTION pg_temp.game(p_game text,p_contract integer,p_base bigint,p_paid numeric,p_state text DEFAULT 'cashed',p_status text DEFAULT 'redeemed') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE spin uuid:=gen_random_uuid(); award uuid:=gen_random_uuid(); play uuid:=gen_random_uuid(); cm uuid:=gen_random_uuid(); club constant uuid:='d1000000-0000-4000-8000-000000000003'; u constant uuid:='d1000000-0000-4000-8000-000000000005';
BEGIN
 INSERT INTO public.wheel_spins(id,host_id,host_kind,club_id,user_id,segment_version,spin_price_diamonds,multiplier,diamonds_per_chip,commit_id,server_seed_hash,server_seed,client_seed,nonce,roll,weight_total,eligible_ords,outcome_ord,outcome_kind,outcome_amount,prize_value_chips,chips_minted,diamond_accrual,pool_chips_minted_after,pool_chips_paid_after,pool_diamond_float_after,diamonds_after,receipt_v2)
  VALUES(spin,club,'club',club,u,4,p_base,1,100,gen_random_uuid(),'h','s','c',900000+(random()*1e9)::bigint,0,100000,'{1}',7,'bonus',p_base,0,0,0,0,0,0,0,
   jsonb_build_object('contract_version',p_contract)||CASE WHEN p_contract>=5 THEN jsonb_build_object('payout_rules_version',2,'minimum_bonus_payout_chips',floor(p_base*1.5)/100) ELSE '{}' END);
 INSERT INTO public.wheel_bonus_awards(id,spin_id,user_id,club_id,host_id,host_kind,game,entry_diamonds,boost_multiplier,base_diamonds,cap_cents,reserved_chips,status,commit_id,request,result,play_rules_version)
  VALUES(award,spin,u,club,club,'club',p_game,p_base,1,p_base,5000,0,p_status,CASE WHEN p_status='redeemed' THEN cm END,CASE WHEN p_status='redeemed' THEN '{}'::jsonb END,CASE WHEN p_status='redeemed' THEN '{}'::jsonb END,CASE WHEN p_contract>=5 THEN 2 END);
 IF p_status<>'redeemed' THEN RETURN award; END IF;
 IF p_game='crash' THEN
  INSERT INTO public.crash_rounds(id,host_id,host_kind,club_id,user_id,bet_diamonds,bet_chips,diamonds_per_chip,commit_id,server_seed_hash,server_seed,client_seed,nonce,roll,crash_cents,cap_cents,growth_k,reserved_chips,chips_minted,diamonds_after,status,payout_chips)
   VALUES(play,club,'club',club,u,p_base,p_base/100.0,100,cm,'h','s','c',1,0,200,2000,0.05,0,0,0,p_state,CASE WHEN p_state<>'open' THEN p_paid ELSE 0 END);
 ELSIF p_game='plinko' THEN
  INSERT INTO public.diamond_bonus_entries(id,user_id,club_id,host_id,host_kind,game,commit_id,base_diamonds,added_diamonds,request,is_fixture,result) VALUES(play,u,club,club,'club','plinko',cm,p_base,0,'{}',true,jsonb_build_object('payout_chips',p_paid));
  IF p_state='open' THEN INSERT INTO public.wheel_plinko_sessions(award_id,user_id,club_id,commit_id,sealed_result,complete) VALUES(award,u,club,cm,jsonb_build_object('payout_chips',p_paid),false); END IF;
 ELSE
  INSERT INTO public.diamond_choice_rounds(id,host_id,host_kind,club_id,user_id,game,mode,bet_diamonds,bet_chips,diamonds_per_chip,commit_id,server_seed,server_seed_hash,client_seed,nonce,max_steps,prizes,reserved_chips,minimum_payout_chips,status,payout_chips,payout_version)
   VALUES(play,club,'club',club,u,p_game,'road',p_base,p_base/100.0,100,cm,'s','h','c',1,10,'{0.8,1.1}',0,0,p_state,CASE WHEN p_state<>'open' THEN p_paid ELSE 0 END,7);
 END IF;
 RETURN play;
END $$;
CREATE FUNCTION pg_temp.rule(ref uuid,p_kind text,p_outcome text,p_paid numeric) RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.diamond_spins_unplayed_settlements(ref_id,kind,user_id,club_id,game,outcome,paid_chips,won_at) VALUES(ref,p_kind,'d1000000-0000-4000-8000-000000000005','d1000000-0000-4000-8000-000000000003','crossing',p_outcome,p_paid,now()) $$;
CREATE FUNCTION pg_temp.credit(k text,amt numeric,who uuid DEFAULT 'd1000000-0000-4000-8000-000000000005') RETURNS void LANGUAGE sql AS $$
 INSERT INTO public.chip_ledger(performed_by,from_type,to_type,to_entity_id,amount,idempotency_key,category) VALUES(who,'union_wallet','player_wallet',who,amt,k,'crossing_prize') $$;
CREATE FUNCTION pg_temp.short() RETURNS jsonb LANGUAGE sql AS $$ SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY game,contract),'[]') FROM public.fn_diamond_spins_short_payments() x $$;

DO $test$
DECLARE g uuid; a uuid; q jsonb; h record; n integer:=0;
BEGIN
 PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
 PERFORM pg_temp.must(pg_temp.short()='[]','nothing is short before the test',pg_temp.short());

 -- 1. The round a person found. Its own contract promised no 1.5x; the 24 hour rule does.
 g:=pg_temp.game('crossing',4,100,0.80);
 PERFORM pg_temp.must(pg_temp.short()='[]','a contract 4 game its owner finished for 0.80 was paid its own terms',pg_temp.short());
 PERFORM pg_temp.rule(g,'round','finished',0.80); q:=pg_temp.short();
 PERFORM pg_temp.must(jsonb_array_length(q)=1 AND (q#>>'{0,game_id}')::uuid=g AND (q#>>'{0,owed}')::numeric=1.50 AND (q#>>'{0,paid}')::numeric=0.80 AND (q#>>'{0,topped_up}')::numeric=0 AND q#>>'{0,contract}'='4','the same game ended by the rule is 0.70 short',q);
 SELECT * INTO h FROM public.fn_ca_diamond_health() x WHERE x.area='diamond spins prizes';
 PERFORM pg_temp.must(h.status='critical' AND h.detail LIKE '%0.70 chips short%' AND h.detail LIKE '%'||g||'%','the hourly report turns critical and names the game',to_jsonb(h));
 -- Credits that are not this game's top-up do not hide it.
 PERFORM pg_temp.credit('unplayed-topup:'||gen_random_uuid(),0.70),pg_temp.credit('crossing-prize:'||g,0.70),pg_temp.credit('unplayed-topup:'||g||':bank',0.70,'d1000000-0000-4000-8000-000000000002');
 PERFORM pg_temp.must(jsonb_array_length(pg_temp.short())=1,'another game''s top-up, or another player''s, does not settle it',pg_temp.short());
 PERFORM pg_temp.credit('unplayed-topup:'||g||':union',0.30); q:=pg_temp.short();
 PERFORM pg_temp.must(jsonb_array_length(q)=1 AND (q#>>'{0,topped_up}')::numeric=0.30,'a part top-up leaves it short by the rest',q);
 PERFORM pg_temp.credit('unplayed-topup:'||g,0.40);
 PERFORM pg_temp.must(pg_temp.short()='[]','0.70 topped up under its key settles it for good',pg_temp.short());
 SELECT * INTO h FROM public.fn_ca_diamond_health() x WHERE x.area='diamond spins prizes';
 PERFORM pg_temp.must(h.status='ok','and the report reads ok again',to_jsonb(h));

 -- 2. Every game of every contract that states a guarantee: exact is fine, a cent under is found.
 FOR h IN SELECT * FROM (VALUES('crash'),('plinko'),('crossing'),('mines')) x(game),(VALUES(5),(6),(7)) y(contract) LOOP
  PERFORM pg_temp.game(h.game,h.contract,100,1.50),pg_temp.game(h.game,h.contract,100,31.00);
  PERFORM pg_temp.must(jsonb_array_length(pg_temp.short())=n,h.game||' contract '||h.contract||' paid in full is not listed',pg_temp.short());
  PERFORM pg_temp.game(h.game,h.contract,100,1.49); n:=n+1;
  PERFORM pg_temp.must(jsonb_array_length(pg_temp.short())=n,h.game||' contract '||h.contract||' a cent short is listed',pg_temp.short());
 END LOOP;

 -- 3. Not finished, not owed, and paid by the rule itself.
 PERFORM pg_temp.game('crash',6,100,0,'open'),pg_temp.game('mines',6,100,0,'open'),pg_temp.game('plinko',6,100,0.10,'open'),pg_temp.game('crossing',6,7,0.10);
 PERFORM pg_temp.must(jsonb_array_length(pg_temp.short())=n,'an open game is not judged, and contract 6 rounds a small guarantee down as it promised',pg_temp.short());
 a:=pg_temp.game('mines',4,100,0,'cashed','expired'); PERFORM pg_temp.rule(a,'award','voided',0);
 a:=pg_temp.game('plinko',4,100,0,'cashed','expired'); PERFORM pg_temp.rule(a,'award','paid',1.50);
 PERFORM pg_temp.must(jsonb_array_length(pg_temp.short())=n,'a voided game is owed nothing and an unplayed one was paid 1.5x',pg_temp.short());
 a:=pg_temp.game('crash',6,200,0,'cashed','expired'); PERFORM pg_temp.rule(a,'award','paid',2.00); q:=pg_temp.short();
 PERFORM pg_temp.must(jsonb_array_length(q)=n+1,'an unplayed game the rule paid under 1.5x is listed',q);
 PERFORM pg_temp.must(NOT has_function_privilege('authenticated','public.fn_diamond_spins_short_payments()','EXECUTE') AND NOT has_function_privilege('anon','public.fn_diamond_spins_short_payments()','EXECUTE'),'no browser can read the list');
 RAISE NOTICE 'PASS Diamond Spins short payments: the 0.80 round and its 0.70 top-up, 4 games of contracts 5 to 7 to the cent, open, voided and expired games, the hourly report';
END $test$;
ROLLBACK;
