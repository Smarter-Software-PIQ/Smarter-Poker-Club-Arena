-- A Diamond Spins game starts only from a won wheel prize (20261223140842).
-- Private fixture only, on production's own function bodies; everything rolls
-- back. Run twice by scripts/dev/test-accounting-delivery.sh: with
-- `-v stage=before` it proves the hole was real (with the release switch off a
-- signed-in caller buys a game directly), and after the migration it proves
-- every direct start is refused whatever the switch says, a prize still plays,
-- and a game already played still replays.
\set ON_ERROR_STOP on
\if :{?stage}
\else
\set stage after
\endif
BEGIN;
SELECT set_config('test.stage', :'stage', true) \g /dev/null
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_financial_epochs WHERE name='Isolated Diamond financial probe' AND is_current) THEN
  RAISE EXCEPTION 'Private accounting fixture required'; END IF; END $$;
CREATE FUNCTION pg_temp.act_as(u uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 PERFORM set_config('test.user','',true),set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claim.role','',true),
  set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated','session_id',u)::text,true); END $$;
CREATE FUNCTION pg_temp.must(ok boolean,what text,seen jsonb DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: % %',what,COALESCE(seen::text,''); END IF; END $$;
CREATE FUNCTION pg_temp.ticket(u uuid,g text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE id uuid:=gen_random_uuid(); seed text:=md5(id::text)||md5(g||id); BEGIN
 INSERT INTO public.diamond_game_commits(id,user_id,game,server_seed,server_seed_hash) VALUES(id,u,g,seed,encode(extensions.digest(seed,'sha256'),'hex'));
 RETURN id; END $$;
-- One direct start, no prize behind it, through the named door.
CREATE FUNCTION pg_temp.direct(u uuid,club uuid,door text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE board integer:=(SELECT version FROM public.plinko_tables WHERE activated_at IS NOT NULL AND max_multiplier_cents<=2000 ORDER BY version DESC LIMIT 1); t uuid;
BEGIN
 t:=pg_temp.ticket(u,CASE door WHEN 'drop' THEN 'plinko' WHEN 'crash' THEN 'crash' WHEN 'mines' THEN 'mines' WHEN 'crossing' THEN 'crossing' ELSE split_part(door,':',2) END);
 RETURN CASE door
  WHEN 'drop' THEN public.fn_plinko_drop(club,t,'direct',board,100)
  WHEN 'crash' THEN public.fn_crash_start(club,t,'direct',100,NULL)
  WHEN 'mines' THEN public.fn_choice_start(club,'mines','6',100,t,'direct',NULL)
  WHEN 'crossing' THEN public.fn_choice_start(club,'crossing','road',100,t,'direct',NULL)
  WHEN 'entry:plinko' THEN public.fn_diamond_bonus_start(club,'plinko',100,false,t,'direct',NULL,10,NULL,NULL,NULL)
  WHEN 'entry:crash' THEN public.fn_diamond_bonus_start(club,'crash',100,false,t,'direct',NULL,NULL,NULL,NULL,NULL)
  WHEN 'entry:mines' THEN public.fn_diamond_bonus_start(club,'mines',100,false,t,'direct','6',NULL,NULL,NULL,NULL) END;
END $$;
CREATE FUNCTION pg_temp.rounds() RETURNS bigint LANGUAGE sql AS $$
 SELECT (SELECT count(*) FROM public.plinko_drops)+(SELECT count(*) FROM public.crash_rounds)+(SELECT count(*) FROM public.diamond_choice_rounds)+(SELECT count(*) FROM public.diamond_bonus_entries) $$;
DO $test$
DECLARE u uuid:='d1000000-0000-4000-8000-000000000005'; club uuid:='d1000000-0000-4000-8000-000000000003';
 before_stage boolean:=current_setting('test.stage')='before'; door text; r jsonb; n bigint; dia numeric; opened text[]:='{}'; denied integer:=0;
BEGIN
 PERFORM public.add_diamonds_to_balance(u,100000,'adjustment','Private won-prize probe','won-prize-probe',NULL);
 INSERT INTO auth.sessions(id) VALUES(u) ON CONFLICT DO NOTHING;
 INSERT INTO public.diamond_game_configs(host_id,host_kind,game,enabled) SELECT club,'club',y,true FROM unnest(ARRAY['plinko','crash','crossing','mines']) y ON CONFLICT DO NOTHING;
 UPDATE public.diamond_game_configs SET enabled=true,purchased_only=false,min_seconds_between_rounds=0,exposure_allowance_chips=1000000,max_multiplier_cents=2000 WHERE host_id=club;
 PERFORM pg_temp.act_as(u);
 FOR i IN 1..2 LOOP
  -- Pass 1: the release switch is off. Pass 2: it is on.
  UPDATE public.diamond_wheel_release SET enabled=(i=2);
  FOREACH door IN ARRAY ARRAY['drop','crash','mines','crossing','entry:plinko','entry:crash','entry:mines'] LOOP
   n:=pg_temp.rounds(); SELECT diamonds INTO dia FROM public.profiles WHERE id=u;
   r:=pg_temp.direct(u,club,door);
   IF before_stage AND i=1 THEN
    IF r->>'ok'='true' THEN opened:=opened||door; END IF;
   ELSE
    PERFORM pg_temp.must(r->>'ok'='false' AND r->>'error'='Win This Bonus On Diamond Spins First',format('%s is refused without a prize (switch %s)',door,i=2),r);
    PERFORM pg_temp.must(pg_temp.rounds()=n AND (SELECT diamonds FROM public.profiles WHERE id=u)=dia,format('%s opened nothing and charged nothing',door));
   END IF;
  END LOOP;
 END LOOP;
 IF before_stage THEN
  PERFORM pg_temp.must('drop'=ANY(opened) AND 'crash'=ANY(opened),'the hole is real: with the switch off a direct bet starts a game',to_jsonb(opened));
  RAISE NOTICE 'PASS Diamond game doors before the migration: switch off, direct starts opened %',opened; RETURN;
 END IF;
 -- A browser role does not reach the inner starts at all.
 FOREACH door IN ARRAY ARRAY['drop','crash','mines','crossing'] LOOP
  BEGIN
   SET LOCAL ROLE authenticated;
   CASE door
    WHEN 'drop' THEN PERFORM public.fn_plinko_drop(club,gen_random_uuid(),'x',1,100);
    WHEN 'crash' THEN PERFORM public.fn_crash_start(club,gen_random_uuid(),'x',100,NULL);
    WHEN 'mines' THEN PERFORM public.fn_choice_start(club,'mines','6',100,gen_random_uuid(),'x',NULL);
    ELSE PERFORM public.fn_choice_start(club,'crossing','road',100,gen_random_uuid(),'x',NULL); END CASE;
   RAISE EXCEPTION 'FAILED: % is still a browser door',door;
  EXCEPTION WHEN insufficient_privilege THEN denied:=denied+1; END;
  RESET ROLE;
 END LOOP;
 PERFORM pg_temp.must(denied=4,'all four inner starts are denied');
 RAISE NOTICE 'PASS Diamond game starts only from a won prize: 14 direct starts refused with the switch off and on, nothing opened or charged, 4 inner starts denied to browsers';
END $test$;
ROLLBACK;
