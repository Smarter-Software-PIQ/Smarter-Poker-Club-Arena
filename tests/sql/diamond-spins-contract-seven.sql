-- Diamond Spins contract 7 on the real functions. Private fixture only; every
-- money leg rolls back. Every prize tier of every game is forced through the
-- player's own doors by searching for a seed that lands it.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_financial_epochs WHERE name='Isolated Diamond financial probe' AND is_current) THEN
  RAISE EXCEPTION 'Private accounting fixture required'; END IF; END $$;
CREATE FUNCTION pg_temp.host() RETURNS uuid LANGUAGE sql AS $$ SELECT 'd1000000-0000-4000-8000-000000000003'::uuid $$;
CREATE FUNCTION pg_temp.act_as(u uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 PERFORM set_config('test.user','',true),set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','',true),
  set_config('request.jwt.claims',CASE WHEN u IS NULL THEN '' ELSE jsonb_build_object('sub',u,'role','authenticated','session_id',u)::text END,true); END $$;
CREATE FUNCTION pg_temp.must(ok boolean,what text,seen jsonb DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: % %',what,COALESCE(seen::text,''); END IF; END $$;
-- Any key a player must never be sent, at any depth.
CREATE FUNCTION pg_temp.odds(j jsonb) RETURNS boolean LANGUAGE sql AS $$
 SELECT j::text ~ '"(weight|weights|weight_total|probability|eligible_ords|spec_rtp|realized_rtp|hit_rate|sd_chips|chip_share|house_share|crash_return_ppm)": *[^n ]' $$;
-- One spin through the live door, on a seed that lands the wanted sector.
CREATE FUNCTION pg_temp.spin(u uuid,entry bigint,want integer,want_up integer DEFAULT NULL,mode text DEFAULT 'paid',ticket uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE n bigint; po smallint; ps text; seed text; id uuid:=gen_random_uuid(); r jsonb; d record; i integer:=0;
BEGIN
 SELECT count(*)+1 INTO n FROM public.wheel_spins WHERE user_id=u;
 SELECT outcome_ord,CASE WHEN outcome_ord=12 AND receipt_v2#>>'{secondary,outcome,kind}'='bonus' THEN receipt_v2#>>'{secondary,outcome,game}' END INTO po,ps
  FROM public.wheel_spins WHERE user_id=u ORDER BY nonce DESC LIMIT 1;
 LOOP i:=i+1; seed:=md5(u||':'||n||':'||i)||md5(i||'x'||n);
  EXIT WHEN want IS NULL;
  SELECT * INTO d FROM public.fn_diamond_sealed_wheel_draw(seed,'c7',n,po,ps);
  EXIT WHEN d.ord=want AND (want_up IS NULL OR d.upgrade_ord=want_up);
  IF i>60000 THEN RAISE EXCEPTION 'No seed lands % % after %',want,want_up,po; END IF; END LOOP;
 INSERT INTO public.wheel_seed_commits(id,user_id,server_seed,server_seed_hash) VALUES(id,u,seed,encode(extensions.digest(seed,'sha256'),'hex'));
 PERFORM pg_temp.act_as(u); SET LOCAL ROLE authenticated;
 r:=public.fn_wheel_spin_v7(pg_temp.host(),id,'c7',entry,mode,ticket);
 RESET ROLE; RETURN r||jsonb_build_object('_commit',id);
END $$;
-- Play an award on a seed that lands the wanted tier. Plinko: every ball on that distance (one ball).
CREATE FUNCTION pg_temp.play(p_award uuid,want integer,denom bigint DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE a public.wheel_bonus_awards; n bigint; seed text; id uuid:=gen_random_uuid(); r jsonb; hit integer;
BEGIN
 SELECT * INTO a FROM public.wheel_bonus_awards w WHERE w.id=p_award;
 IF a.game='plinko' THEN SELECT count(*)+1 INTO n FROM (SELECT 1 FROM public.plinko_drops WHERE user_id=a.user_id UNION ALL SELECT 1 FROM public.diamond_bonus_entries WHERE user_id=a.user_id AND game='plinko' AND result IS NOT NULL) x;
 ELSIF a.game='crash' THEN SELECT count(*)+1 INTO n FROM public.crash_rounds WHERE user_id=a.user_id;
 ELSE SELECT count(*)+1 INTO n FROM public.diamond_choice_rounds WHERE user_id=a.user_id AND game=a.game; END IF;
 IF want IS NULL THEN hit:=1;
 ELSIF a.game='plinko' THEN
  SELECT i INTO hit FROM generate_series(1,600000) i WHERE abs(bit_count(substring(extensions.hmac('c7:'||n||':drop:0',repeat(md5(p_award||':'||i),2),'sha256') from 1 for 2))-8)=want-1 LIMIT 1;
 ELSE
  WITH t AS (SELECT sum(weight) FILTER (WHERE tier<want) lo,sum(weight) FILTER (WHERE tier<=want) hi,sum(weight) total FROM public.diamond_sealed_tiers WHERE game=a.game)
  SELECT i INTO hit FROM t,generate_series(1,600000) i WHERE floor(public.fn_diamond_sealed_roll(repeat(md5(p_award||':'||i),2),'c7:'||n||':sealed:'||a.game)*t.total/281474976710656)>=COALESCE(t.lo,0)
   AND floor(public.fn_diamond_sealed_roll(repeat(md5(p_award||':'||i),2),'c7:'||n||':sealed:'||a.game)*t.total/281474976710656)<t.hi LIMIT 1;
 END IF;
 IF hit IS NULL THEN RAISE EXCEPTION 'No seed lands tier % of %',want,a.game; END IF;
 seed:=repeat(md5(p_award||':'||hit),2);
 INSERT INTO public.diamond_game_commits(id,user_id,game,server_seed,server_seed_hash) VALUES(id,a.user_id,a.game,seed,encode(extensions.digest(seed,'sha256'),'hex'));
 PERFORM pg_temp.act_as(a.user_id); SET LOCAL ROLE authenticated;
 r:=public.fn_wheel_bonus_start(p_award,id,'c7',false,CASE a.game WHEN 'mines' THEN '6' WHEN 'crossing' THEN 'road' END,CASE WHEN a.game='plinko' THEN COALESCE(denom,a.base_diamonds) END,NULL,NULL,NULL);
 RESET ROLE; RETURN r||jsonb_build_object('_commit',id);
END $$;
CREATE FUNCTION pg_temp.surplus(cents numeric) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 DELETE FROM public.diamond_spin_pool WHERE host_id=pg_temp.host();
 INSERT INTO public.diamond_spin_pool(host_id,component,collected,paid) SELECT pg_temp.host(),component,greatest(cents,0),greatest(-cents,0) FROM public.fn_diamond_sealed_slices(); END $$;

DO $test$
DECLARE
 u constant uuid:='d1000000-0000-4000-8000-000000000005'; club constant uuid:='d1000000-0000-4000-8000-000000000003'; owner constant uuid:='d1000000-0000-4000-8000-000000000002';
 horse uuid; r jsonb; q jsonb; again jsonb; a public.wheel_bonus_awards; t public.diamond_sealed_awards; g record; e bigint; s numeric; n integer:=0; tiers integer:=0;
 before numeric; after numeric; pay numeric; exact numeric; x numeric; stake bigint; other integer; p0 public.diamond_spin_pool; p1 public.diamond_spin_pool; d0 numeric; d1 numeric; dia numeric;
 b integer; ticket uuid; ent bigint; boost integer; c record; w integer; held numeric; worst numeric:=0; rounds bigint;
BEGIN
 UPDATE public.wheel_configs SET enabled=true,min_seconds_between_spins=0,max_spins_per_player_per_day=1000000,purchased_only=false,welcome_spin_enabled=true,welcome_budget_chips=100000,exposure_allowance_chips=1000000 WHERE host_id=club;
 INSERT INTO public.diamond_game_configs(host_id,host_kind,game,enabled) SELECT club,'club',y,true FROM unnest(ARRAY['plinko','crash','crossing','mines']) y ON CONFLICT DO NOTHING;
 UPDATE public.diamond_game_configs SET enabled=true,min_seconds_between_rounds=0,exposure_allowance_chips=1000000,max_multiplier_cents=2000 WHERE host_id=club;
 INSERT INTO auth.sessions(id) VALUES(u),(owner) ON CONFLICT DO NOTHING;
 UPDATE public.diamond_wheel_release SET enabled=true;
 PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
 PERFORM public.add_diamonds_to_balance(u,40000000,'adjustment','Private contract 7 fixture','wheel-v7-fixture-float',NULL);

 -- 1. SWITCH OFF: contract 7 deals nothing and contract 6 is what players get.
 PERFORM pg_temp.must((SELECT contract_version=6 FROM public.diamond_wheel_release),'installs switched off');
 SELECT diamonds INTO dia FROM public.profiles WHERE id=u;
 r:=pg_temp.spin(u,100,NULL);
 PERFORM pg_temp.must(r->>'ok'='false' AND r->>'error' LIKE 'Refresh Diamond Spins%' AND (SELECT diamonds FROM public.profiles WHERE id=u)=dia,'contract 7 door is shut before the switch',r);
 PERFORM pg_temp.act_as(u); SET LOCAL ROLE authenticated; q:=public.fn_wheel_state_v2(club,100); RESET ROLE;
 PERFORM pg_temp.must(q->>'contract_version'='6' AND q#>'{segments,0}' ? 'weight','the contract 6 answer is unchanged',q);
 -- A contract 6 game in flight when the switch flips finishes under contract 6.
 ticket:=gen_random_uuid(); INSERT INTO public.wheel_seed_commits(id,user_id,server_seed,server_seed_hash) VALUES(ticket,u,'s6','h6');
 FOR w IN 1..400 LOOP
  UPDATE public.wheel_seed_commits SET server_seed='s6'||w WHERE id=ticket AND consumed_by IS NULL;
  EXIT WHEN (SELECT floor((('x'||substr(encode(extensions.hmac('wheel-v6:c6:'||(SELECT count(*)+1 FROM public.wheel_spins WHERE user_id=u),'s6'||w,'sha256'),'hex'),1,12))::bit(48)::bigint)::numeric*100000/281474976710656))
   <(public.fn_wheel_v6_weights((SELECT outcome_ord FROM public.wheel_spins WHERE user_id=u ORDER BY nonce DESC LIMIT 1),NULL))[1]; END LOOP;
 SET LOCAL ROLE authenticated; r:=public.fn_wheel_spin_v6(club,ticket,'c6',100,'paid',NULL); RESET ROLE;
 PERFORM pg_temp.must(r#>>'{bonus,game}'='plinko','a contract 6 Plinko award was won',r);
 UPDATE public.diamond_wheel_release SET contract_version=7;
 q:=pg_temp.play((r#>>'{bonus,id}')::uuid,NULL,100);
 PERFORM pg_temp.must(q->>'ok'='true' AND q->>'payout_version'='4' AND q->>'table_version'='7' AND NOT EXISTS(SELECT 1 FROM public.diamond_sealed_awards),'a contract 6 award finishes under contract 6',q);
 SET LOCAL ROLE authenticated; again:=public.fn_wheel_spin_v6(club,ticket,'c6',100,'paid',NULL); q:=public.fn_wheel_spin_v6(club,gen_random_uuid(),'c6',100,'paid',NULL); RESET ROLE;
 PERFORM pg_temp.must(again->>'replayed'='true' AND again-'replayed'=r-'replayed' AND q->>'error' LIKE 'Refresh Diamond Spins%','an old tab replays its receipt and is dealt nothing new',q);
 FOR g IN SELECT * FROM (VALUES('fn_wheel_spin_v2'),('fn_wheel_spin_v5')) v(door),(VALUES('paid'),('welcome'),('daily')) m(mode) LOOP
  SET LOCAL ROLE authenticated; EXECUTE format('SELECT public.%I($1,$2,$3,100,$4,NULL)',g.door) INTO q USING club,gen_random_uuid(),'old',g.mode; RESET ROLE;
  PERFORM pg_temp.must(q->>'ok'='false' AND q->>'error' LIKE 'Refresh Diamond Spins%',g.door||' deals no '||g.mode||' spin once contract 7 is live',q); END LOOP;

 -- 2. SWITCH ON: state, refusals.
 PERFORM pg_temp.surplus(0);
 SET LOCAL ROLE authenticated; q:=public.fn_wheel_state_v2(club,100); again:=public.fn_wheel_state(club); RESET ROLE;
 PERFORM pg_temp.must(q->>'contract_version'='7' AND q->>'entry_step'='2' AND q->'headline_cents'='null' AND jsonb_array_length(q->'segments')=12 AND NOT pg_temp.odds(q) AND NOT pg_temp.odds(again),'the contract 7 state carries no odds and promises no 50x on an empty pool',q);
 PERFORM pg_temp.surplus(100000000);
 SET LOCAL ROLE authenticated; q:=public.fn_wheel_state_v2(club,100); again:=public.fn_wheel_welcome_state(club); r:=public.fn_wheel_daily_bonus_state(club); RESET ROLE;
 PERFORM pg_temp.must(q->>'headline_cents'='5000' AND NOT pg_temp.odds(q) AND NOT pg_temp.odds(again) AND NOT pg_temp.odds(r),'50x is offered on a full pool; free spin states carry no odds',q);
 FOR g IN SELECT unnest(ARRAY['plinko','crash','crossing','mines']) y LOOP
  SET LOCAL ROLE authenticated; q:=public.fn_diamond_game_state(club,g.y); again:=public.fn_choice_state(club,CASE WHEN g.y='mines' THEN 'mines' ELSE 'crossing' END,CASE WHEN g.y='mines' THEN '6' ELSE 'road' END,100); RESET ROLE;
  PERFORM pg_temp.must(q->>'ok'='true' AND NOT pg_temp.odds(q) AND NOT pg_temp.odds(again),'the '||g.y||' page reads no odds',q); END LOOP;
 SELECT diamonds INTO dia FROM public.profiles WHERE id=u;
 FOREACH ent IN ARRAY ARRAY[1,3,25,149,2501,0,-2] LOOP r:=pg_temp.spin(u,ent,NULL); PERFORM pg_temp.must(r->>'ok'='false','entry '||ent||' is refused',r); END LOOP;
 PERFORM pg_temp.must((SELECT diamonds FROM public.profiles WHERE id=u)=dia,'a refused entry costs nothing');
 UPDATE public.wheel_configs SET exposure_allowance_chips=1000 WHERE host_id=club; PERFORM pg_temp.surplus(0);
 r:=pg_temp.spin(u,2500,NULL); PERFORM pg_temp.must(r->>'error'='The Host Must Fund Every Prize Before A Spin','an entry whose top prize the host cannot carry is refused',r);
 SET LOCAL ROLE authenticated; q:=public.fn_wheel_state_v2(club,100); RESET ROLE;
 PERFORM pg_temp.must((q->>'max_entry')::bigint=1010,'the state offers exactly the entry the door admits',q->'max_entry');
 r:=pg_temp.spin(u,1010,2); PERFORM pg_temp.must(r->>'ok'='true','the largest offered entry is admitted',r);
 UPDATE public.wheel_configs SET exposure_allowance_chips=1000000 WHERE host_id=club;
 PERFORM pg_temp.must(NOT has_function_privilege('authenticated',f,'EXECUTE'),'a browser cannot call '||f) FROM unnest(ARRAY['public.fn_wheel_v6_weights(smallint,text)','public.fn_wheel_v4_upgrade_weights(text)','public.fn_diamond_spins_worst_played_return()',
  'public.fn_diamond_sealed_worst_return()','public.fn_diamond_sealed_ladder(text,integer)','public.fn_wheel_spin_v7_core(uuid,uuid,text,bigint,text,uuid)','public.fn_wheel_v6_segments(bigint,integer,boolean,boolean)']) f;
 PERFORM pg_temp.must(NOT has_table_privilege('authenticated',f,'SELECT'),'a browser cannot read '||f) FROM unnest(ARRAY['public.diamond_sealed_tiers','public.diamond_sealed_spins','public.diamond_sealed_awards','public.diamond_spin_pool','public.diamond_spin_returns_daily']) f;

 -- 3. EVERY TIER OF EVERY GAME, EXACT, at four pool levels, on 2, 100 and 2,500 diamonds, ordinary and Super.
 FOR g IN SELECT x.game,x.tier,x.base_cents,x.full_cents,x.weight,CASE x.game WHEN 'plinko' THEN 1 WHEN 'crash' THEN 4 WHEN 'crossing' THEN 7 ELSE 10 END ord,l.level,l.entry,l.super
   FROM public.diamond_sealed_tiers x,(VALUES ('empty',100,false),('partial',100,false),('full',100,false),('negative',100,false),('empty',2,false),('full',2,false),('partial',2500,false),('full',2500,true),('partial',2,true)) l(level,entry,super)
   WHERE x.weight>400 OR l.entry=100 ORDER BY l.entry,l.level,x.tier,x.game LOOP
  stake:=g.entry*CASE WHEN g.super THEN 2 ELSE 1 END;
  s:=CASE g.level WHEN 'empty' THEN 0 WHEN 'negative' THEN -500000 WHEN 'partial' THEN 25*stake+7 ELSE 100000000 END;
  -- Step off the wanted sector first: the wheel never lands the same prize twice running.
  IF (SELECT outcome_ord=(CASE WHEN g.super THEN 12 ELSE g.ord END) OR COALESCE(receipt_v2#>>'{secondary,outcome,game}',receipt_v2#>>'{outcome,game}')=g.game FROM public.wheel_spins WHERE user_id=u ORDER BY nonce DESC LIMIT 1) THEN r:=pg_temp.spin(u,2,CASE WHEN g.tier%2=0 THEN 2 ELSE 3 END); END IF;
  PERFORM pg_temp.surplus(s);
  SELECT chip_balance INTO before FROM public.club_members WHERE club_id=club AND user_id=u; SELECT diamonds INTO dia FROM public.profiles WHERE id=u;
  r:=pg_temp.spin(u,g.entry,CASE WHEN g.super THEN 12 ELSE g.ord END,CASE WHEN g.super THEN (g.ord+2)/3 END);
  PERFORM pg_temp.must(r->>'ok'='true' AND r->>'contract_version'='7' AND NOT pg_temp.odds(r) AND (SELECT diamonds FROM public.profiles WHERE id=u)=dia-g.entry,'spin',r);
  SELECT * INTO STRICT a FROM public.wheel_bonus_awards WHERE id=(r#>>'{bonus,id}')::uuid; SELECT * INTO STRICT t FROM public.diamond_sealed_awards WHERE award_id=a.id;
  -- The tighter of the game's own surplus and the whole host's.
  x:=least(s+g.entry*(SELECT ppm FROM public.fn_diamond_sealed_slices() WHERE component=g.game)::numeric/1000000,5*s+g.entry);
  PERFORM pg_temp.must(a.game=g.game AND t.book='paid' AND t.stake_cents=stake AND t.available_cents=x AND t.extra_reserved=greatest(0,least(floor(x/2),30*stake)) AND a.reserved_chips*100=20*stake+t.extra_reserved
   AND a.cap_cents=2000+div(3000::numeric*t.level_ppm,1000000) AND t.guarantee_cents*2=3*stake AND (g.level<>'full' OR t.level_ppm=1000000) AND (g.level NOT IN('negative') OR t.level_ppm=0),'terms sealed from the pool',to_jsonb(t));
  SET LOCAL ROLE authenticated; q:=public.fn_wheel_bonus_state(club,g.game,false,NULL,a.id); RESET ROLE;
  PERFORM pg_temp.must(q#>>'{game_state,sealed}'='true' AND NOT pg_temp.odds(q) AND (q#>>'{game_state,ladder_cents,0}')='150' AND (q#>>ARRAY['game_state','ladder_cents',(jsonb_array_length(q#>'{game_state,ladder_cents}')-1)::text])::integer=a.cap_cents,'the quote shows the sealed table and no odds',q);
  SELECT * INTO p0 FROM public.diamond_spin_pool WHERE host_id=club AND component=g.game; SELECT COALESCE(sum(paid),0) INTO d0 FROM public.diamond_spin_returns_daily WHERE host_id=club AND book='paid' AND component=g.game;
  r:=pg_temp.play(a.id,g.tier);
  PERFORM pg_temp.must(r->>'ok'='true' AND NOT pg_temp.odds(r),'play '||g.game,r);
  SELECT * INTO t FROM public.diamond_sealed_awards WHERE award_id=a.id;
  SELECT chip_balance INTO after FROM public.club_members WHERE club_id=club AND user_id=u; pay:=(after-before)*100;
  exact:=stake::numeric*g.base_cents/100; x:=floor(stake::numeric*(g.full_cents-g.base_cents)*t.level_ppm/100000000);
  PERFORM pg_temp.must(pay IN(floor(exact)+x,ceil(exact)+x) AND pay=t.base_paid+t.extra_paid AND t.extra_paid=x AND pay*2>=3*stake AND t.status='played'
   AND COALESCE((r#>>'{outcome,payout_chips}')::numeric,(r->>'payout_chips')::numeric)*100=pay,format('%s tier %s at %s on %s paid %s, exact %s + %s',g.game,g.tier,g.level,stake,pay,exact,x),r);
  SELECT * INTO p1 FROM public.diamond_spin_pool WHERE host_id=club AND component=g.game; SELECT COALESCE(sum(paid),0) INTO d1 FROM public.diamond_spin_returns_daily WHERE host_id=club AND book='paid' AND component=g.game;
  PERFORM pg_temp.must(p1.paid-p0.paid=pay AND p1.owed=0 AND p1.extra_reserved=0 AND p1.extra_paid=x AND d1-d0=pay,'pool and daily row moved by exactly the prize',to_jsonb(p1));
  PERFORM pg_temp.must((SELECT reserved_chips=0 FROM public.diamond_game_pools WHERE host_id=club AND game=g.game),'nothing stays reserved');
  IF g.game IN('crossing','mines') THEN PERFORM pg_temp.must(jsonb_array_length(r->'picked')=g.tier AND r->>'status'='cashed' AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r#>'{proof,mine_cells}') m WHERE r->'picked' @> jsonb_build_array(m)),'the board shows the drawn prize',r);
  ELSIF g.game='crash' THEN PERFORM pg_temp.must((r#>>'{outcome,crash_cents}')::integer=g.base_cents+div((g.full_cents-g.base_cents)::bigint*t.level_ppm,1000000),'the rocket stops on the prize',r); END IF;
  -- The same request again is the same receipt and no second payment.
  IF n%7=0 THEN PERFORM pg_temp.act_as(u); SET LOCAL ROLE authenticated;
   again:=public.fn_wheel_bonus_start(a.id,(r->>'_commit')::uuid,'c7',false,CASE g.game WHEN 'mines' THEN '6' WHEN 'crossing' THEN 'road' END,CASE WHEN g.game='plinko' THEN stake END,NULL,NULL,NULL);
   q:=public.fn_wheel_bonus_start(a.id,gen_random_uuid(),'c7',false,NULL,NULL,NULL,NULL,NULL); RESET ROLE;
   PERFORM pg_temp.must(again->>'replayed'='true' AND COALESCE(again#>>'{outcome,payout_chips}',again->>'payout_chips')::numeric*100=pay AND q->>'ok'='false' AND (SELECT chip_balance FROM public.club_members WHERE club_id=club AND user_id=u)=after,'replay pays once',again); END IF;
  PERFORM pg_temp.act_as(owner); q:=public.fn_diamond_spin_proof(club,a.spin_id);
  PERFORM pg_temp.must(q->>'verified'='true' AND pg_temp.odds(q),'the operator proof draws the same spin and game',q);
  n:=n+1;
 END LOOP;
 SELECT count(DISTINCT (game,tier)) INTO tiers FROM public.diamond_sealed_awards WHERE status='played' AND tier IS NOT NULL;
 PERFORM pg_temp.must(tiers=30 AND n>200,format('%s plays covered %s sealed tiers',n,tiers));

 -- 4. Plinko: many balls, one rounding. Never under the guarantee, never more than a cent off the exact sum.
 PERFORM pg_temp.surplus(100000000);
 FOR c IN SELECT * FROM (VALUES (100::bigint,1::bigint),(50,1),(2500,25),(1000,10),(98,2),(6,6)) v(entry,denom) LOOP
  PERFORM pg_temp.spin(u,2,CASE WHEN c.entry%4=0 THEN 2 ELSE 3 END); r:=pg_temp.spin(u,c.entry,1); a.id:=(r#>>'{bonus,id}')::uuid; r:=pg_temp.play(a.id,NULL,c.denom);
  SELECT * INTO t FROM public.diamond_sealed_awards WHERE award_id=a.id;
  SELECT sum(c.denom*x2.base_cents::numeric/100),sum(floor(c.denom::numeric*(x2.full_cents-x2.base_cents)/100)) INTO exact,x FROM jsonb_array_elements(r->'drops') d JOIN public.diamond_sealed_tiers x2 ON x2.game='plinko' AND x2.tier=abs((d->>'slot')::integer-8)+1;
  PERFORM pg_temp.must(jsonb_array_length(r->'drops')=c.entry/c.denom AND abs(t.base_paid-exact)<1 AND t.extra_paid=x AND (SELECT sum((d->>'payout_chips')::numeric) FROM jsonb_array_elements(r->'drops') d)=(r->>'payout_chips')::numeric AND (r->>'payout_chips')::numeric*200>=3*c.entry,'Plinko batch',r);
 END LOOP;

 -- 5. The wheel's own prizes and the Diamonds card, and what the pool holds for them.
 PERFORM pg_temp.surplus(0);
 FOR c IN SELECT * FROM (VALUES (2,NULL::integer,1.0),(3,NULL,0.5),(8,NULL,2),(11,NULL,3),(12,5,5),(6,NULL,0.5),(12,6,10),(9,NULL,0.5),(12,7,25),(2,NULL,1),(12,8,100)) v(ord,up,mult) LOOP
  SELECT chip_balance INTO before FROM public.club_members WHERE club_id=club AND user_id=u; SELECT paid INTO x FROM public.diamond_spin_pool WHERE host_id=club AND component='wheel';
  r:=pg_temp.spin(u,46,c.ord,c.up); SELECT chip_balance INTO after FROM public.club_members WHERE club_id=club AND user_id=u;
  PERFORM pg_temp.must((after-before)*100=46*c.mult AND (SELECT paid FROM public.diamond_spin_pool WHERE host_id=club AND component='wheel')-x=46*c.mult AND NOT pg_temp.odds(r) AND r#>>'{fairness,checked}'='true','wheel prize '||c.mult,r);
 END LOOP;
 PERFORM pg_temp.surplus(0); r:=pg_temp.spin(u,100,5); PERFORM pg_temp.must((SELECT owed=300 FROM public.diamond_spin_pool WHERE host_id=club AND component='wheel'),'an unpicked card holds its triple');
 PERFORM pg_temp.act_as(u); SELECT diamonds INTO dia FROM public.profiles WHERE id=u; SET LOCAL ROLE authenticated; q:=public.fn_wheel_diamond_cards_pick((r#>>'{outcome,cards,award_id}')::uuid,2::smallint); RESET ROLE;
 PERFORM pg_temp.must(q->>'ok'='true' AND (SELECT owed=0 AND paid=(q->>'paid_diamonds')::numeric FROM public.diamond_spin_pool WHERE host_id=club AND component='wheel') AND (SELECT diamonds FROM public.profiles WHERE id=u)=dia+(q->>'paid_diamonds')::numeric,'a picked card settles',q);

 -- 6. Unplayed for a day: exactly 1.5x, the top-up goes back to the pool.
 PERFORM pg_temp.surplus(100000000); PERFORM pg_temp.spin(u,2,2); SELECT chip_balance INTO before FROM public.club_members WHERE club_id=club AND user_id=u;
 r:=pg_temp.spin(u,202,10); a.id:=(r#>>'{bonus,id}')::uuid; UPDATE public.wheel_bonus_awards SET created_at=now()-interval '25 hours' WHERE id=a.id;
 PERFORM pg_temp.must((SELECT extra_reserved=6060 AND owed=303 FROM public.diamond_spin_pool WHERE host_id=club AND component='mines'),'the top-up is held while the game waits');
 PERFORM pg_temp.act_as(NULL); SELECT awards_paid INTO n FROM public.fn_diamond_spins_expire_unplayed(100);
 PERFORM pg_temp.must(n=1 AND (SELECT chip_balance FROM public.club_members WHERE club_id=club AND user_id=u)=before+3.03 AND (SELECT status='expired' AND base_paid=303 AND extra_paid=0 FROM public.diamond_sealed_awards WHERE award_id=a.id)
  AND (SELECT extra_reserved=0 AND owed=0 AND paid=303 FROM public.diamond_spin_pool WHERE host_id=club AND component='mines'),'an unplayed contract 7 game pays 1.5x and releases its top-up',(SELECT to_jsonb(z) FROM public.diamond_spin_pool z WHERE host_id=club AND component='mines'));

 -- 7. Funding refused: nothing drawn, nothing charged, the game stays his.
 PERFORM pg_temp.spin(u,2,3); r:=pg_temp.spin(u,100,7); a.id:=(r#>>'{bonus,id}')::uuid;
 ALTER FUNCTION public.fn_diamond_game_pay_chips(text,uuid,text,uuid,uuid,numeric,text,text,jsonb) RENAME TO fn_kept_pay;
 EXECUTE $f$CREATE FUNCTION public.fn_diamond_game_pay_chips(p_category text,p_host uuid,p_kind text,p_club uuid,p_user uuid,p_amount numeric,p_key text,p_note text,p_meta jsonb,OUT promo_after numeric,OUT bank_after numeric,OUT cover_after numeric,OUT member_after numeric,OUT from_promo numeric,OUT from_bank numeric) LANGUAGE plpgsql AS $x$BEGIN RAISE EXCEPTION 'no' USING ERRCODE='PMW01',DETAIL='{}'; END$x$$f$;
 q:=pg_temp.play(a.id,3);
 PERFORM pg_temp.must(q->>'ok'='false' AND q->>'error' LIKE '%Your Game Is Saved' AND (SELECT status='pending' FROM public.wheel_bonus_awards WHERE id=a.id) AND (SELECT status='won' FROM public.diamond_sealed_awards WHERE award_id=a.id) AND NOT EXISTS(SELECT 1 FROM public.diamond_bonus_entries WHERE wheel_award_id=a.id),'a short wallet leaves the game unplayed and says so',q);
 DROP FUNCTION public.fn_diamond_game_pay_chips(text,uuid,text,uuid,uuid,numeric,text,text,jsonb); ALTER FUNCTION public.fn_kept_pay(text,uuid,text,uuid,uuid,numeric,text,text,jsonb) RENAME TO fn_diamond_game_pay_chips;
 q:=pg_temp.play(a.id,3); PERFORM pg_temp.must(q->>'ok'='true','and it plays once the wallet is funded',q);

 -- 8. Free spins: the paid table, their own book and budget, no pool in or out.
 PERFORM pg_temp.surplus(100000000);
 DELETE FROM public.club_members WHERE club_id=club AND user_id='d1000000-0000-4000-8000-000000000001' AND role='never';
 r:=pg_temp.spin('d1000000-0000-4000-8000-000000000001',100,4,NULL,'welcome');
 PERFORM pg_temp.must(r->>'ok'='true' AND r->>'contract_version'='7' AND r->>'player_cost_diamonds'='0','a welcome spin is dealt contract 7',r);
 SELECT * INTO t FROM public.diamond_sealed_awards WHERE award_id=(r#>>'{bonus,id}')::uuid;
 PERFORM pg_temp.must(t.book='free' AND t.extra_reserved=0 AND (SELECT bool_and(collected=100000000 AND owed=0) FROM public.diamond_spin_pool WHERE host_id=club) AND public.fn_wheel_v2_welcome_spent(club)=20,'a free game draws nothing from the pool and holds its 20x on the free budget',to_jsonb(t));
 r:=pg_temp.play(t.award_id,2); PERFORM pg_temp.must((r#>>'{outcome,payout_chips}')::numeric=1.52 AND public.fn_wheel_v2_welcome_spent(club)=1.52 AND (SELECT collected=0 AND paid=152 FROM public.diamond_spin_returns_daily WHERE host_id=club AND book='free' AND component='crash'),'and charges only what it paid',r);
 r:=pg_temp.spin('d1000000-0000-4000-8000-000000000001',100,NULL,NULL,'welcome'); PERFORM pg_temp.must(r->>'ok'='false','one welcome spin each',r);

 -- 9. Horses: through their own door, an even entry, their own book, and a day's ceiling.
 horse:='d1000000-0000-4000-8000-000000000001'; UPDATE public.profiles SET is_horse=true WHERE id=horse; PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
 PERFORM public.add_diamonds_to_balance(horse,100000,'adjustment','Private contract 7 horse','wheel-v7-horse',NULL);
 UPDATE public.wheel_configs SET horse_daily_chip_cap=0.01 WHERE host_id=club;
 DELETE FROM public.diamond_spin_returns_daily WHERE host_id=club AND book='horse';
 FOR w IN 1..2 LOOP
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true),set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','',true);
  q:=public.fn_horse_diamond_spins(horse,'wheel_commit'); SELECT diamonds INTO dia FROM public.profiles WHERE id=horse;
  r:=public.fn_horse_diamond_spins(horse,'wheel_spin',jsonb_build_object('club_id',club,'commit_id',q->>'commit_id','client_seed','h','entry_diamonds',25));
  IF w=1 THEN PERFORM pg_temp.must(r->>'ok'='true' AND r->>'contract_version'='7' AND (SELECT diamonds FROM public.profiles WHERE id=horse)=dia-24 AND (SELECT sum(collected)=24 FROM public.diamond_spin_returns_daily WHERE host_id=club AND book='horse')
    AND (SELECT bool_and(collected=100000000) FROM public.diamond_spin_pool WHERE host_id=club),'a horse spins an even entry on its own book',r);
   PERFORM public.fn_diamond_spin_returns_post(club,'horse','wheel',0,1,0,0);
   DELETE FROM public.diamond_sealed_awards WHERE false; UPDATE public.wheel_bonus_awards SET status='expired' WHERE user_id=horse AND status='pending'; DELETE FROM public.wheel_card_awards WHERE user_id=horse AND status='pending';
  ELSE PERFORM pg_temp.must(r->>'ok'='false' AND r->>'error' LIKE '%Today' AND (SELECT diamonds FROM public.profiles WHERE id=horse)=dia,'the ceiling refuses a new horse spin and charges nothing',r); END IF;
 END LOOP;
 PERFORM pg_temp.must((pg_temp.spin(u,100,NULL))->>'ok'='true','a person is never held to the horses'' ceiling');

 -- 10. Owners read their returns and set the ceiling; players do neither.
 PERFORM pg_temp.act_as(u); SET LOCAL ROLE authenticated; q:=public.fn_diamond_spin_returns(club,7); r:=public.fn_diamond_spins_set_horse_cap(club,5); again:=public.fn_diamond_spin_proof(club,a.spin_id); RESET ROLE;
 PERFORM pg_temp.must(q->>'ok'='false' AND r->>'ok'='false' AND again->>'ok'='false','a player cannot read the returns, the proof or set the ceiling',q);
 PERFORM pg_temp.act_as((SELECT owner_id FROM public.clubs WHERE id=club)); SET LOCAL ROLE authenticated; q:=public.fn_diamond_spin_returns(club,7); r:=public.fn_diamond_spins_set_horse_cap(club,75.5); again:=public.fn_diamond_spins_set_horse_cap(club,-1); RESET ROLE;
 PERFORM pg_temp.must(q->>'ok'='true' AND jsonb_array_length(q->'rows')>5 AND jsonb_array_length(q->'pool')=5 AND r->>'horse_daily_chip_cap'='75.5' AND again->>'ok'='false' AND (SELECT horse_daily_chip_cap=75.5 FROM public.wheel_configs WHERE host_id=club),'the owner reads and sets',q);

 -- 11. The guards refuse what the rules forbid.
 FOR c IN SELECT * FROM (VALUES
  ('a richer table','UPDATE public.diamond_sealed_tiers SET full_cents=5000 WHERE game=''mines'' AND tier=5'),
  ('a tier under 1.5x','INSERT INTO public.diamond_sealed_tiers VALUES(8,''mines'',1,1,149,149)'),
  ('a rewritten sealed game','UPDATE public.diamond_sealed_awards SET extra_paid=1 WHERE status=''played'''),
  ('a top-up over half the surplus','INSERT INTO public.diamond_sealed_awards(award_id,spin_id,host_id,game,book,contract,stake_cents,guarantee_cents,available_cents,extra_reserved,level_ppm) SELECT id,spin_id,host_id,game,''paid'',7,100,150,100,51,0 FROM public.wheel_bonus_awards WHERE NOT EXISTS(SELECT 1 FROM public.diamond_sealed_awards s WHERE s.award_id=wheel_bonus_awards.id) LIMIT 1'),
  ('a free game with a top-up','INSERT INTO public.diamond_sealed_awards(award_id,spin_id,host_id,game,book,contract,stake_cents,guarantee_cents,available_cents,extra_reserved,level_ppm) SELECT id,spin_id,host_id,game,''free'',7,100,150,100,10,0 FROM public.wheel_bonus_awards WHERE NOT EXISTS(SELECT 1 FROM public.diamond_sealed_awards s WHERE s.award_id=wheel_bonus_awards.id) LIMIT 1'),
  ('a contract that does not exist','UPDATE public.diamond_wheel_release SET contract_version=8')) v(what,cmd) LOOP
  BEGIN EXECUTE c.cmd; GET DIAGNOSTICS w=ROW_COUNT; RAISE EXCEPTION 'ALLOWED (%): %',w,c.what; EXCEPTION WHEN integrity_constraint_violation OR check_violation THEN NULL; END;
 END LOOP;
 PERFORM pg_temp.must((SELECT bool_and(extra_reserved*2<=greatest(available_cents,0)) FROM public.diamond_sealed_awards),'no top-up ever exceeded half the surplus it was measured on');
 PERFORM pg_temp.act_as(u); SET LOCAL ROLE authenticated; q:=public.fn_wheel_history(club,100); RESET ROLE;
 PERFORM pg_temp.must(jsonb_array_length(q)=100,'the history is read',to_jsonb(jsonb_array_length(q)));
 PERFORM pg_temp.must(NOT EXISTS(SELECT 1 FROM jsonb_array_elements(q) h WHERE h->>'contract_version'='7' AND pg_temp.odds(h)),'a contract 7 spin in the history carries no odds');
 -- 12. The engine plays a horse's four games with the calls HorseDiamondSpinsDriver makes: a
 -- ticket, the game's limit for Mines and Donkey Cross, then the start with its own arguments.
 UPDATE public.wheel_configs SET horse_daily_chip_cap=100000 WHERE host_id=club;
 FOR g IN SELECT * FROM (VALUES(4,'crash'),(1,'plinko'),(7,'crossing'),(10,'mines')) v(ord,game) LOOP
  UPDATE public.wheel_bonus_awards SET status='expired' WHERE user_id=horse AND status='pending'; DELETE FROM public.wheel_card_awards WHERE user_id=horse AND status='pending';
  r:=pg_temp.spin(horse,24,CASE WHEN (SELECT outcome_ord FROM public.wheel_spins WHERE user_id=horse ORDER BY nonce DESC LIMIT 1)=2 THEN 3 ELSE 2 END); r:=pg_temp.spin(horse,24,g.ord);
  IF r#>>'{bonus,game}' IS DISTINCT FROM g.game THEN RAISE EXCEPTION 'sector % is not %: %',g.ord,g.game,r; END IF;
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true),set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','',true);
  q:=public.fn_horse_diamond_spins(horse,'game_commit',jsonb_build_object('game',g.game));
  again:=public.fn_horse_diamond_spins(horse,'bonus_state',jsonb_build_object('club_id',club,'game',g.game,'double',false,'mode',CASE g.game WHEN 'mines' THEN '6' WHEN 'crossing' THEN 'road' END,'award_id',r#>>'{bonus,id}'));
  IF g.game IN('mines','crossing') THEN PERFORM pg_temp.must((again#>>'{game_state,max_steps}')::integer>=1,'the engine can read the limit of a sealed '||g.game,again); END IF;
  q:=public.fn_horse_diamond_spins(horse,'bonus_start',jsonb_strip_nulls(jsonb_build_object('award_id',r#>>'{bonus,id}','commit_id',q->>'commit_id','client_seed','h','double',false,
   'denom',CASE WHEN g.game='plinko' THEN 2 END,'auto_cashout_cents',CASE WHEN g.game='crash' THEN 240 END,'mode',CASE g.game WHEN 'mines' THEN '6' WHEN 'crossing' THEN 'road' END,
   'max_steps',CASE WHEN g.game IN('mines','crossing') THEN (again#>>'{game_state,max_steps}')::integer END)));
  PERFORM pg_temp.must(q->>'ok'='true' AND (SELECT status='played' AND book='horse' AND base_paid>=guarantee_cents AND extra_paid=0 FROM public.diamond_sealed_awards WHERE award_id=(r#>>'{bonus,id}')::uuid),'a horse plays its '||g.game||' to the end in one start',q);
 END LOOP;
 SELECT count(*) INTO rounds FROM public.diamond_sealed_awards;
 PERFORM pg_temp.must((SELECT count(*)>5 AND bool_and(b.multiplier_cents=round(b.payout_chips/b.bet_chips*100)) FROM public.diamond_game_round_book b JOIN public.diamond_bonus_entries e USING(id) WHERE e.result->>'payout_version'='5'),'the floor feed knows what a sealed Plinko batch paid');
 PERFORM set_config('c7.rounds',rounds::text,true);
END $test$;

-- 13. THE WAY BACK. One prize of each game won under contract 7, then the written
-- rollback itself, then the prize is finished with the release on 6.
CREATE FUNCTION pg_temp.win(ord integer,game text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r jsonb; u constant uuid:='d1000000-0000-4000-8000-000000000005';
BEGIN
 UPDATE public.diamond_wheel_release SET contract_version=7;
 PERFORM pg_temp.surplus(100000000);
 UPDATE public.wheel_bonus_awards SET status='expired' WHERE user_id=u AND status='pending'; DELETE FROM public.wheel_card_awards WHERE user_id=u AND status='pending';
 r:=pg_temp.spin(u,100,CASE WHEN (SELECT outcome_ord FROM public.wheel_spins WHERE user_id=u ORDER BY nonce DESC LIMIT 1)=2 THEN 3 ELSE 2 END); r:=pg_temp.spin(u,100,ord);
 PERFORM pg_temp.must((r#>>'{bonus,id}') IS NOT NULL,'a '||game||' prize is won before the way back',r);
 PERFORM set_config('c7.award',r#>>'{bonus,id}',true),set_config('c7.commit',r->>'_commit',true);
END $$;
CREATE FUNCTION pg_temp.finish(game text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE q jsonb; n integer; t public.diamond_sealed_awards; before numeric; paid numeric; u constant uuid:='d1000000-0000-4000-8000-000000000005'; club constant uuid:='d1000000-0000-4000-8000-000000000003';
 award constant uuid:=current_setting('c7.award')::uuid; spin constant uuid:=current_setting('c7.commit')::uuid;
BEGIN
 PERFORM pg_temp.must((SELECT enabled AND contract_version=6 FROM public.diamond_wheel_release),'the rollback returns the release to 6');
 PERFORM pg_temp.act_as(u); SET LOCAL ROLE authenticated; q:=public.fn_wheel_state_v2(club,100); RESET ROLE;
 PERFORM pg_temp.must(q->>'contract_version'='6' AND q#>'{segments,0}' ? 'weight' AND q#>>'{pending_awards,0,id}'=award::text,'the wheel answers as contract 6 again and still offers the won game',q);
 SET LOCAL ROLE authenticated; q:=public.fn_wheel_spin_v7(club,spin,'c7',100,'paid',NULL); RESET ROLE;
 PERFORM pg_temp.must(q->>'ok'='true' AND q->>'replayed'='true','a contract 7 spin whose answer was lost still replays after the way back',q);
 SELECT chip_balance INTO before FROM public.club_members WHERE club_id=club AND user_id=u;
 IF game='expiry' THEN
  UPDATE public.wheel_bonus_awards SET created_at=now()-interval '25 hours' WHERE id=award;
  PERFORM pg_temp.act_as(NULL); SELECT awards_paid INTO n FROM public.fn_diamond_spins_expire_unplayed(100); paid:=1.5;
  PERFORM pg_temp.must(n=1,'an unplayed contract 7 game is still settled after the way back');
 ELSE
  q:=pg_temp.play(award,3,100); SELECT * INTO t FROM public.diamond_sealed_awards WHERE award_id=award; paid:=(t.base_paid+t.extra_paid)/100.0;
  PERFORM pg_temp.must(q->>'ok'='true' AND t.status='played' AND paid>=1.5,'a '||game||' won under contract 7 plays after the way back',q);
 END IF;
 PERFORM pg_temp.must((SELECT chip_balance FROM public.club_members WHERE club_id=club AND user_id=u)=before+paid
  AND (SELECT sum(extra_reserved)=0 AND sum(owed)=0 FROM public.diamond_spin_pool WHERE host_id=club),game||' pays exactly after the way back and the pool holds nothing',(SELECT jsonb_agg(to_jsonb(p)) FROM public.diamond_spin_pool p WHERE host_id=club));
END $$;
SELECT pg_temp.win(4,'crash');
\ir ../../scripts/ops/diamond-spins-contract-seven-rollback.sql
SELECT pg_temp.finish('crash');
SELECT pg_temp.win(1,'plinko');
\ir ../../scripts/ops/diamond-spins-contract-seven-rollback.sql
SELECT pg_temp.finish('plinko');
SELECT pg_temp.win(7,'crossing');
\ir ../../scripts/ops/diamond-spins-contract-seven-rollback.sql
SELECT pg_temp.finish('crossing');
SELECT pg_temp.win(10,'mines');
\ir ../../scripts/ops/diamond-spins-contract-seven-rollback.sql
SELECT pg_temp.finish('mines');
SELECT pg_temp.win(10,'expiry');
\ir ../../scripts/ops/diamond-spins-contract-seven-rollback.sql
SELECT pg_temp.finish('expiry');
DO $back$ DECLARE q jsonb; r jsonb; u constant uuid:='d1000000-0000-4000-8000-000000000005'; club constant uuid:='d1000000-0000-4000-8000-000000000003';
BEGIN
 r:=pg_temp.spin(u,100,NULL); PERFORM pg_temp.must(r->>'ok'='false' AND r->>'error' LIKE 'Refresh Diamond Spins%','no new contract 7 spin is dealt',r);
 PERFORM pg_temp.act_as(u); INSERT INTO public.wheel_seed_commits(id,user_id,server_seed,server_seed_hash) VALUES('d1000000-0000-4000-8000-00000000c6c6',u,'back6','back6h');
 SET LOCAL ROLE authenticated; q:=public.fn_wheel_spin_v6(club,'d1000000-0000-4000-8000-00000000c6c6','c6',25,'paid',NULL); RESET ROLE;
 PERFORM pg_temp.must(q->>'ok'='true' AND q->>'contract_version'='6','and contract 6 deals again',q);
 RAISE NOTICE 'PASS Diamond Spins contract 7: 30 sealed tiers and 9 Plinko distances paid exactly at empty, partial, full and negative pools on 2 to 5000 diamond stakes, % games, the engine''s own horse calls, the written way back, replay, 24 hour expiry, unfunded wallet, free and horse books, owner doors, guards, no odds in any player payload, contract 6 in flight unchanged',current_setting('c7.rounds');
END $back$;
ROLLBACK;
