-- No answer a player can get from Diamond Spins carries the wheel's odds, under
-- contract 7, after the written way back to 6, or for a spin of any earlier contract.
-- Private fixture only; everything rolls back.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_financial_epochs WHERE name='Isolated Diamond financial probe' AND is_current) THEN
  RAISE EXCEPTION 'Private accounting fixture required'; END IF; END $$;
CREATE FUNCTION pg_temp.act_as(u uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 PERFORM set_config('test.user','',true),set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','',true),
  set_config('request.jwt.claims',CASE WHEN u IS NULL THEN '' ELSE jsonb_build_object('sub',u,'role','authenticated','session_id',u)::text END,true); END $$;
CREATE FUNCTION pg_temp.must(ok boolean,what text,seen jsonb DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: % %',what,COALESCE(left(seen::text,1500),''); END IF; END $$;
CREATE FUNCTION pg_temp.odds(j jsonb) RETURNS boolean LANGUAGE sql AS $$
 SELECT j::text ~ '"(weight|weights|weight_total|probability|eligible_ords|spec_rtp|realized_rtp|hit_rate|sd_chips|chip_share|diamond_share|house_share|crash_return_ppm)": *[^n ]' $$;
-- Every read a player's pages make.
CREATE FUNCTION pg_temp.reads(club uuid) RETURNS TABLE(door text,answer jsonb) LANGUAGE sql AS $$
 SELECT 'fn_wheel_state',public.fn_wheel_state(club) UNION ALL SELECT 'fn_wheel_state_v2',public.fn_wheel_state_v2(club,100)
 UNION ALL SELECT 'fn_wheel_welcome_state',public.fn_wheel_welcome_state(club) UNION ALL SELECT 'fn_wheel_daily_bonus_state',public.fn_wheel_daily_bonus_state(club)
 UNION ALL SELECT 'fn_wheel_history',public.fn_wheel_history(club,100)
 UNION ALL SELECT 'fn_diamond_game_state '||g,public.fn_diamond_game_state(club,g) FROM unnest(ARRAY['plinko','crash','crossing','mines']) g
 UNION ALL SELECT 'fn_diamond_bonus_replays',to_jsonb(public.fn_diamond_bonus_replays(club,NULL,NULL))
 UNION ALL SELECT 'fn_diamond_bonus_latest '||g,public.fn_diamond_bonus_latest(club,g) FROM unnest(ARRAY['plinko','crash','crossing','mines']) g
 UNION ALL SELECT 'fn_choice_state '||g,public.fn_choice_state(club,g,CASE g WHEN 'mines' THEN '6' ELSE 'road' END,100) FROM unnest(ARRAY['crossing','mines']) g $$;

DO $setup$ DECLARE u constant uuid:='d1000000-0000-4000-8000-000000000005'; club constant uuid:='d1000000-0000-4000-8000-000000000003';
BEGIN
 UPDATE public.wheel_configs SET enabled=true,min_seconds_between_spins=0,max_spins_per_player_per_day=1000000,purchased_only=false,welcome_spin_enabled=true,welcome_budget_chips=100000,exposure_allowance_chips=1000000 WHERE host_id=club;
 INSERT INTO public.diamond_game_configs(host_id,host_kind,game,enabled) SELECT club,'club',y,true FROM unnest(ARRAY['plinko','crash','crossing','mines']) y ON CONFLICT DO NOTHING;
 UPDATE public.diamond_game_configs SET enabled=true,min_seconds_between_rounds=0,exposure_allowance_chips=1000000,max_multiplier_cents=2000 WHERE host_id=club;
 INSERT INTO auth.sessions(id) VALUES(u) ON CONFLICT DO NOTHING;
 PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
 PERFORM public.add_diamonds_to_balance(u,40000000,'adjustment','Private no-odds fixture','wheel-no-odds-float',NULL);
 UPDATE public.diamond_wheel_release SET enabled=true,contract_version=7;
END $setup$;
DO $seven$ DECLARE d record;
BEGIN
 PERFORM pg_temp.act_as('d1000000-0000-4000-8000-000000000005'); SET LOCAL ROLE authenticated;
 FOR d IN SELECT * FROM pg_temp.reads('d1000000-0000-4000-8000-000000000003') LOOP
  PERFORM pg_temp.must(NOT pg_temp.odds(d.answer),d.door||' carries no odds under contract 7',d.answer); END LOOP; RESET ROLE;
END $seven$;

\ir ../../scripts/ops/diamond-spins-contract-seven-rollback.sql
CREATE TEMP TABLE seen(kind text,receipt jsonb) ON COMMIT DROP; GRANT ALL ON seen TO authenticated;
DO $six$
DECLARE u constant uuid:='d1000000-0000-4000-8000-000000000005'; club constant uuid:='d1000000-0000-4000-8000-000000000003'; owner uuid;
 r jsonb; q jsonb; again jsonb; before text; d record; s public.wheel_spins; spin_commit uuid; round uuid; game jsonb; cm uuid; i integer; k text; won jsonb; games text[]:='{}'; n integer; step integer;
BEGIN
 PERFORM pg_temp.must((SELECT contract_version=6 FROM public.diamond_wheel_release),'the way back is taken');
 -- 1. Contract 6 deals, plays and replays for a player, and says nothing of its odds.
 FOR i IN 1..260 LOOP
  spin_commit:=gen_random_uuid(); INSERT INTO public.wheel_seed_commits(id,user_id,server_seed,server_seed_hash) SELECT spin_commit,u,x,encode(extensions.digest(x,'sha256'),'hex') FROM (SELECT md5('odds'||i)||md5(i||'odds') x) y;
  PERFORM pg_temp.act_as(u); SET LOCAL ROLE authenticated; r:=public.fn_wheel_spin_v6(club,spin_commit,'c6',100,'paid',NULL); again:=public.fn_wheel_spin_v6(club,spin_commit,'c6',100,'paid',NULL); RESET ROLE;
  PERFORM pg_temp.must(r->>'ok'='true' AND r->>'contract_version'='6' AND NOT pg_temp.odds(r) AND r#>>'{fairness,checked}'='true' AND r-'replayed'=again-'replayed','a contract 6 spin answers and replays without its odds, checked',r);
  PERFORM pg_temp.must((r->'secondary')='null' OR r->'secondary' IS NULL OR r#>>'{secondary,fairness,checked}'='true','and so does its Upgrade draw',r);
  SELECT w.* INTO s FROM public.wheel_spins w WHERE w.commit_id=spin_commit;
  PERFORM pg_temp.must(s.receipt_v2#>'{fairness,weights}' IS NOT NULL AND pg_temp.odds(s.receipt_v2) AND public.fn_wheel_spin_record(s)=s.receipt_v2,'the stored record keeps everything',s.receipt_v2);
  k:=CASE WHEN r->'secondary'<>'null' THEN 'upgrade-'||(r#>>'{secondary,outcome,kind}') ELSE (r#>>'{outcome,kind}')||COALESCE('-'||(r#>>'{outcome,game}'),'') END;
  INSERT INTO seen SELECT k,r WHERE NOT EXISTS(SELECT 1 FROM seen WHERE kind=k);
  IF r#>>'{outcome,cards,award_id}' IS NOT NULL THEN SET LOCAL ROLE authenticated; q:=public.fn_wheel_diamond_cards_pick((r#>>'{outcome,cards,award_id}')::uuid,1::smallint); RESET ROLE; PERFORM pg_temp.must(NOT pg_temp.odds(q),'a card pick carries no odds',q); END IF;
  IF r#>>'{bonus,id}' IS NOT NULL THEN
   k:=r#>>'{bonus,game}'; cm:=gen_random_uuid();
   INSERT INTO public.diamond_game_commits(id,user_id,game,server_seed,server_seed_hash) SELECT cm,u,k,x,encode(extensions.digest(x,'sha256'),'hex') FROM (SELECT md5('play'||i)||md5(i||'play') x) y;
   SET LOCAL ROLE authenticated;
   q:=public.fn_wheel_bonus_state(club,k,false,CASE k WHEN 'mines' THEN '6' WHEN 'crossing' THEN 'road' END,(r#>>'{bonus,id}')::uuid);
   PERFORM pg_temp.must(q->>'ok'='true' AND NOT pg_temp.odds(q),'a won '||k||' states no odds',q);
   won:=public.fn_wheel_bonus_start((r#>>'{bonus,id}')::uuid,cm,'c6',false,CASE k WHEN 'mines' THEN '6' WHEN 'crossing' THEN 'road' END,CASE WHEN k='plinko' THEN 100 END,NULL,CASE WHEN k='crash' THEN 200 END,CASE WHEN k IN('mines','crossing') THEN (q#>>'{game_state,max_steps}')::integer END);
   PERFORM pg_temp.must(won->>'ok'='true' AND NOT pg_temp.odds(won),'a '||k||' round starts without its odds',won);
   game:=jsonb_build_object('spin',r,'quote',q,'start',won);
   IF k='crash' THEN RESET ROLE; ALTER TABLE public.crash_rounds DISABLE TRIGGER USER; UPDATE public.crash_rounds SET started_at=started_at-interval '10 minutes' WHERE commit_id=cm; ALTER TABLE public.crash_rounds ENABLE TRIGGER USER; SET LOCAL ROLE authenticated;
    won:=public.fn_crash_settle((won->>'round_id')::uuid,false);
   ELSIF k IN('mines','crossing') THEN
    round:=(won->>'id')::uuid; won:=public.fn_choice_act(round,'pick',0,0); PERFORM pg_temp.must(NOT pg_temp.odds(won),'a '||k||' step carries no odds',won);
    IF won->>'status'='open' THEN game:=game||jsonb_build_object('move',won); won:=public.fn_choice_act(round,'cashout',NULL,1); END IF; END IF;
   RESET ROLE; PERFORM pg_temp.must(won->>'ok'='true' AND NOT pg_temp.odds(won) AND (k='plinko' OR won->>'status'<>'open'),'a '||k||' finishes without its odds',won);
   PERFORM pg_temp.must(k NOT IN('mines','crossing') OR won#>>'{proof,checked}'='true','a '||k||' the server checked says so',won);
   -- One whole game of each kind is kept, quote to payment, for the browser's own proof.
   IF NOT k=ANY(games) AND (k NOT IN('mines','crossing') OR game ? 'move') THEN games:=games||k; INSERT INTO seen VALUES('game-'||k,game||jsonb_build_object('end',won)); END IF;
  END IF;
  EXIT WHEN i>=40 AND cardinality(games)=4 AND (SELECT count(*) FROM seen WHERE kind LIKE 'upgrade%')>=1;
 END LOOP;
 PERFORM pg_temp.must(cardinality(games)=4,'every game was won and played after the way back',to_jsonb(games));
 PERFORM pg_temp.act_as(u); SET LOCAL ROLE authenticated;
 FOR d IN SELECT * FROM pg_temp.reads(club) LOOP
  INSERT INTO seen SELECT 'state',d.answer WHERE d.door='fn_wheel_state_v2';
  PERFORM pg_temp.must(NOT pg_temp.odds(d.answer),d.door||' carries no odds after the way back',d.answer); END LOOP;
 q:=public.fn_wheel_history(club,100); RESET ROLE;
 PERFORM pg_temp.must(jsonb_array_length(q)>=40 AND (SELECT bool_and(h#>>'{fairness,checked}'='true') FROM jsonb_array_elements(q) h),'the whole history is read, each spin checked',q);

 -- 2. `checked` is a reading, not a word: a record whose prize its seed does not give fails it.
 SELECT w.* INTO s FROM public.wheel_spins w WHERE w.receipt_v2->>'contract_version'='6' AND w.outcome_kind='chips' LIMIT 1;
 PERFORM pg_temp.must(public.fn_wheel_spin_result(s)#>>'{fairness,checked}'='true','the untouched record checks');
 FOR q IN SELECT * FROM (VALUES(jsonb_set(s.receipt_v2,'{outcome,ord}',to_jsonb(CASE WHEN (s.receipt_v2#>>'{outcome,ord}')::integer=2 THEN 3 ELSE 2 END))),(jsonb_set(s.receipt_v2,'{fairness,server_seed}','"another seed"')),(jsonb_set(s.receipt_v2,'{fairness,roll}','1')),(jsonb_set(s.receipt_v2,'{fairness,nonce}','999999'))) v LOOP
  s.receipt_v2:=q; PERFORM pg_temp.must(public.fn_wheel_spin_result(s)#>>'{fairness,checked}'='false','an altered record does not check',q); END LOOP;

 -- 3. Nothing beside those doors: no table, no function that hands a record out whole.
 PERFORM pg_temp.must(NOT has_table_privilege(ro,'public.'||t,'SELECT'),ro||' cannot read '||t) FROM unnest(ARRAY['anon','authenticated']) ro,unnest(ARRAY['wheel_batch_requests','wheel_spins','wheel_segments','wheel_bonus_awards','crash_rounds','diamond_choice_rounds','diamond_bonus_entries']) t WHERE to_regclass('public.'||t) IS NOT NULL;
 PERFORM pg_temp.must(NOT has_function_privilege(ro,f,'EXECUTE'),ro||' cannot call '||f) FROM unnest(ARRAY['anon','authenticated']) ro,unnest(ARRAY['public.fn_wheel_spin_record(wheel_spins)','public.fn_wheel_draw_checked(jsonb,jsonb,integer)','public.fn_diamond_game_lifetime(uuid)']) f;
 -- 4. An owner still reads the table he answers for.
 SELECT owner_id INTO owner FROM public.clubs WHERE clubs.id=club; INSERT INTO auth.sessions(id) VALUES(owner) ON CONFLICT DO NOTHING;
 PERFORM pg_temp.act_as(owner); SET LOCAL ROLE authenticated; q:=public.fn_wheel_state_v2(club,100); RESET ROLE;
 PERFORM pg_temp.must(pg_temp.odds(q),'the owner''s own state keeps its odds',q);
 RAISE NOTICE 'PASS Diamond Spins send no odds: every player read under 7 and after the way back, % kinds of contract 6 answer, four games played to the end, the record whole, altered records refused, no table or record open to a browser',(SELECT count(*) FROM seen);
END $six$;
\if :{?receipts}
\pset format unaligned
\pset tuples_only on
\o :receipts
SELECT jsonb_pretty(jsonb_object_agg(kind,receipt)) FROM seen;
\o
\endif
ROLLBACK;
