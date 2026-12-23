-- Diamond Spins contract 7: every game has a real spread, and the pool pays for
-- the big prizes (owner rulings 2026-12-22, approved in full 2026-12-23).
--
-- WHY. Under contract 6 an earned game was guaranteed 1.5x and almost always
-- paid exactly that: Plinko never beat it in 51 games, and Crash, Donkey Cross
-- and Mines opened at 1.55x with nothing above it worth more. Four other faults
-- shipped with it: an entry under 100 diamonds could pay LESS than 1.5x (the
-- guarantee rounded down), free spins still ran on the contract 4 table (a game
-- 47.8% of the time), the odds were sent to every browser and callable by any
-- signed-in player, and no owner could see what a game collected and paid.
--
-- WHAT. Installed beside contract 6 with THE SWITCH OFF: diamond_wheel_release
-- stays on 6, and until it reads 7 no player, horse or free spin is dealt a
-- contract 7 result. Nothing a player sees changes with this file.
--  * diamond_sealed_tiers: one prize table per game, 1.50x to 20x with an empty
--    pool and to 50x with a full one. Probabilities are integers that never move.
--  * The pool (diamond_spin_pool, human paid spins only): a top-up is at most half
--    of what that game AND that host have taken in and not paid or promised. It is
--    computed under the row lock when the game is won, reserved, and held by CHECK
--    constraints. An empty or negative pool adds nothing; the table still pays.
--  * The outcome of Crash, Donkey Cross and Mines is sealed and paid in the
--    transaction that starts the game. There is no open round to abandon.
--    Plinko keeps its drops and its staged release.
--  * The guarantee rounds UP to the cent. On an odd entry of 1 to 149 diamonds
--    that alone would return more than 100% (111% at 1 diamond), so contract 7
--    takes even entries, where 1.5x is a whole cent and nothing is rounded.
--  * Horses, free spins and paid spins have separate books. A host's horses stop
--    spinning for the day once they have been paid wheel_configs.horse_daily_chip_cap
--    chips; a prize already won is never withheld.
--  * diamond_spin_returns_daily: collected and paid per host, day, book and game,
--    written by the transaction that moves the money, for contract 6 and 7.
--  * No contract 7 payload to a player carries a weight, a probability or a return,
--    and the odds functions are no longer callable from a browser.
-- Contract 6 and every earlier round, receipt, proof and balance is untouched.
--
-- @live-proof: (SELECT contract_version IN (6,7) FROM public.diamond_wheel_release WHERE singleton) AND public.fn_diamond_sealed_worst_return()<=1 AND public.fn_diamond_spins_worst_played_return()<=1
-- @live-proof: (SELECT count(*)=39 FROM public.diamond_sealed_tiers WHERE contract=7)
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_wheel_v6_weights(smallint,text)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='10s';

-- Every function edited below is the body this file was written against.
DO $preimage$
DECLARE item record; actual text;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  ('public.fn_diamond_game_state(uuid,text)','869e54b9c08c437dd9fb8a54c024fa16'),
  ('public.fn_wheel_spin_v2(uuid,uuid,text,bigint,text,uuid)','4ee3b9d1916ea9546869d9feb34ef2ff'),
  ('public.fn_wheel_spin_v5(uuid,uuid,text,bigint,text,uuid)','4ee3b9d1916ea9546869d9feb34ef2ff'),
  ('public.fn_wheel_spin_v6_core(uuid,uuid,text,bigint,text,uuid)','ea941bf705433043bcda1dc1bedb88b4'),
  ('public.fn_wheel_spin_v6(uuid,uuid,text,bigint,text,uuid)','242abb47b37a8d7c62272159a5c68ed5'),
  ('public.fn_wheel_state_v2(uuid,bigint)','1c1fd7d62db3f92954e89015bedb8d90'),
  ('public.fn_wheel_state(uuid)','2d34dd0eeb1dc614756345b330629642'),
  ('public.fn_wheel_welcome_state(uuid)','c58c9a929e465d3827450fe016414631'),
  ('public.fn_wheel_bonus_start(uuid,uuid,text,boolean,text,bigint,integer,integer,integer)','0d903845fce7e065862172579a5ea8cc'),
  ('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)','2233c22566ba1e46eb1f0841b19bfcb6'),
  ('public.fn_wheel_bonus_guarantee(wheel_bonus_awards)','dd60183b459c4358e58d4f5ff23a4a93'),
  ('public.fn_wheel_diamond_cards_pick(uuid,smallint)','b38a956d2d6be20f24e438410265dbf1'),
  ('public.fn_crash_round_result(crash_rounds)','a84f84363dec324168f42a22c9734bf6'),
  ('public.fn_horse_diamond_spins(uuid,text,jsonb)','9312e3954559ae83892f17bb174f872e'),
  ('public.fn_diamond_spins_refuse_overpaying_release()','ad4f0b44af1d1c6db8d4df66474886bb'),
  ('public.fn_wheel_v6_weights(smallint,text)','99df307f1da53c3a35e783c1264fc1fb'),
  ('public.fn_wheel_v4_upgrade_weights(text)','11d09184762618f459eaf7131413c363')
 ) x(sig,md5) LOOP
  SELECT md5(prosrc) INTO actual FROM pg_proc WHERE oid=to_regprocedure(item.sig);
  IF actual IS DISTINCT FROM item.md5 THEN
   RAISE EXCEPTION 'Diamond Spins contract 7 preimage differs for %: %',item.sig,actual; END IF;
 END LOOP;
END $preimage$;

-- ── 1. The prize tables ─────────────────────────────────────────────────────
CREATE TABLE public.diamond_sealed_tiers (
 contract smallint NOT NULL, game text NOT NULL CHECK (game IN('plinko','crash','crossing','mines')),
 tier smallint NOT NULL CHECK (tier>=1),
 weight integer NOT NULL CHECK (weight>0),
 base_cents integer NOT NULL CHECK (base_cents>=150),
 full_cents integer NOT NULL,
 PRIMARY KEY(contract,game,tier), CHECK (full_cents>=base_cents));
COMMENT ON TABLE public.diamond_sealed_tiers IS
 'Diamond Spins prize tables from contract 7. base_cents: hundredths of the stake paid with an empty pool; full_cents: with a full one. The chance of a tier is weight over the game''s total and never depends on the pool. Internal: never sent to a player.';
ALTER TABLE public.diamond_sealed_tiers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.diamond_sealed_tiers FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.diamond_sealed_tiers TO service_role;

INSERT INTO public.diamond_sealed_tiers(contract,game,tier,weight,base_cents,full_cents) VALUES
 (7,'plinko',1,12870,150,150),
 (7,'plinko',2,22880,150,150),
 (7,'plinko',3,16016,151,151),
 (7,'plinko',4,8736,154,154),
 (7,'plinko',5,3640,160,160),
 (7,'plinko',6,1120,185,185),
 (7,'plinko',7,240,300,450),
 (7,'plinko',8,32,700,1500),
 (7,'plinko',9,2,2000,5000),
 (7,'crash',1,679600,150,150),
 (7,'crash',2,170000,152,152),
 (7,'crash',3,80000,155,155),
 (7,'crash',4,40000,160,160),
 (7,'crash',5,18000,175,175),
 (7,'crash',6,8000,200,200),
 (7,'crash',7,3200,300,300),
 (7,'crash',8,900,500,600),
 (7,'crash',9,240,1000,1500),
 (7,'crash',10,60,2000,5000),
 (7,'crossing',1,32832,150,150),
 (7,'crossing',2,16384,151,151),
 (7,'crossing',3,8192,153,153),
 (7,'crossing',4,4096,156,156),
 (7,'crossing',5,2048,162,162),
 (7,'crossing',6,1024,175,175),
 (7,'crossing',7,512,200,200),
 (7,'crossing',8,256,250,250),
 (7,'crossing',9,128,350,350),
 (7,'crossing',10,48,500,600),
 (7,'crossing',11,12,1000,1500),
 (7,'crossing',12,4,2000,5000),
 (7,'mines',1,798350,150,150),
 (7,'mines',2,130000,155,155),
 (7,'mines',3,50000,170,170),
 (7,'mines',4,18000,200,200),
 (7,'mines',5,3000,300,300),
 (7,'mines',6,500,500,700),
 (7,'mines',7,120,1000,1500),
 (7,'mines',8,30,2000,5000);

-- What each part of the wheel is credited with from every entry, in millionths:
-- its own full-pool cost over the full-pool return, so each is held to the same return.
CREATE FUNCTION public.fn_diamond_sealed_slices() RETURNS TABLE(component text,ppm integer)
LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT * FROM (VALUES ('crash',103883),('crossing',104099),('mines',103943),('plinko',104118),('wheel',583957)) s(component,ppm)
$$;

-- The value of a game with every pool full, in entries.
CREATE FUNCTION public.fn_diamond_sealed_game_value(p_game text) RETURNS numeric
LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT sum(weight::numeric*full_cents)/(sum(weight)*100) FROM public.diamond_sealed_tiers WHERE contract=7 AND game=p_game
$$;

-- The most a contract 7 spin can return from any state, every pool full.
CREATE FUNCTION public.fn_diamond_sealed_worst_return() RETURNS numeric
LANGUAGE plpgsql STABLE SET search_path=public AS $$
DECLARE s record; m record; w integer[]; prev_game text; e numeric; worst numeric:=0; item numeric; upgrade numeric; v jsonb;
BEGIN
 SELECT jsonb_object_agg(g,public.fn_diamond_sealed_game_value(g)) INTO v FROM unnest(ARRAY['plinko','crash','crossing','mines']) g;
 IF EXISTS(SELECT 1 FROM jsonb_each_text(v) WHERE value IS NULL) THEN RAISE EXCEPTION 'A Sealed Game Has No Prize Table'; END IF;
 FOR s IN SELECT NULL::smallint p,NULL::text g UNION ALL SELECT x::smallint,NULL FROM generate_series(1,12) x
  UNION ALL SELECT 12::smallint,y FROM unnest(ARRAY['plinko','crash','crossing','mines']) y LOOP
  w:=public.fn_wheel_v6_weights(s.p,s.g);
  prev_game:=COALESCE(s.g,(SELECT mm.game FROM public.fn_wheel_v4_model() mm WHERE mm.ord=s.p));
  SELECT sum(uw.w::numeric/100000*CASE WHEN um.kind='bonus' THEN um.multiplier*(v->>um.game)::numeric ELSE um.multiplier END) INTO upgrade
   FROM public.fn_wheel_v3_upgrade_model() um JOIN unnest(public.fn_wheel_v4_upgrade_weights(prev_game)) WITH ORDINALITY uw(w,ord) ON uw.ord=um.ord;
  e:=0;
  FOR m IN SELECT * FROM public.fn_wheel_v4_model() LOOP
   item:=CASE m.kind WHEN 'chips' THEN m.multiplier WHEN 'diamonds' THEN m.multiplier*(11::numeric/6+0.000000000000000001)
    WHEN 'bonus' THEN m.multiplier*(v->>m.game)::numeric WHEN 'upgrade' THEN upgrade END;
   IF item IS NULL THEN RAISE EXCEPTION 'The Paid Wheel Has An Unpriced Prize: %',m.label; END IF;
   e:=e+w[m.ord]::numeric/100000*item;
  END LOOP;
  worst:=greatest(worst,e);
 END LOOP;
 RETURN worst;
END $$;

-- Refused where it is written: a table that is incomplete, unordered, off the
-- Plinko board's own binomial, or worth more than the entry in any state.
CREATE FUNCTION public.fn_diamond_sealed_tables_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE worst numeric; c record;
BEGIN
 IF TG_OP<>'INSERT' AND EXISTS(SELECT 1 FROM public.diamond_sealed_spins) THEN
  RAISE EXCEPTION 'A Prize Table That Has Been Dealt Cannot Be Rewritten. Seal A New Contract' USING ERRCODE='check_violation'; END IF;
 FOR c IN SELECT game,sum(weight) total,count(*) n,min(base_cents) lowest,max(base_cents) top,max(full_cents) full_top,max(tier) last
  FROM public.diamond_sealed_tiers WHERE contract=7 GROUP BY game LOOP
  IF c.total<>(CASE WHEN c.game IN('plinko','crossing') THEN 65536 ELSE 1000000 END) OR c.n<>c.last OR c.lowest<>150 OR c.top>2000 OR c.full_top>5000 THEN
   RAISE EXCEPTION 'The % Prize Table Is Invalid',c.game USING ERRCODE='check_violation'; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM (SELECT base_cents-lag(base_cents) OVER w d,full_cents-lag(full_cents) OVER w f FROM public.diamond_sealed_tiers WHERE contract=7
   WINDOW w AS (PARTITION BY game ORDER BY tier)) q WHERE d<0 OR f<0) THEN
  RAISE EXCEPTION 'A Later Prize Cannot Pay Less Than An Earlier One' USING ERRCODE='check_violation'; END IF;
 IF (SELECT array_agg(weight ORDER BY tier) FROM public.diamond_sealed_tiers WHERE contract=7 AND game='plinko')
   IS DISTINCT FROM ARRAY[12870,22880,16016,8736,3640,1120,240,32,2] THEN
  RAISE EXCEPTION 'Plinko Weights Are The Board''s Own Paths' USING ERRCODE='check_violation'; END IF;
 IF (SELECT sum(ppm) FROM public.fn_diamond_sealed_slices())<>1000000 THEN
  RAISE EXCEPTION 'The Pool Shares Do Not Add Up' USING ERRCODE='check_violation'; END IF;
 worst:=public.fn_diamond_sealed_worst_return();
 IF worst>1 THEN RAISE EXCEPTION 'Diamond Spins Contract 7 Would Return % Of An Entry In Some State; The Ceiling Is 1',worst USING ERRCODE='check_violation'; END IF;
 RETURN NULL;
END $$;

-- ── 2. The books ────────────────────────────────────────────────────────────
-- Cents throughout. Only contract 7 human paid spins touch the pool.
CREATE TABLE public.diamond_spin_pool (
 host_id uuid NOT NULL, component text NOT NULL CHECK (component IN('wheel','plinko','crash','crossing','mines')),
 collected numeric NOT NULL DEFAULT 0 CHECK (collected>=0),
 paid numeric NOT NULL DEFAULT 0 CHECK (paid>=0),
 owed numeric NOT NULL DEFAULT 0 CHECK (owed>=0),
 extra_reserved numeric NOT NULL DEFAULT 0 CHECK (extra_reserved>=0),
 extra_paid numeric NOT NULL DEFAULT 0 CHECK (extra_paid>=0),
 rounds bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(host_id,component));
COMMENT ON TABLE public.diamond_spin_pool IS
 'What contract 7 paid spins have taken in, paid and promised, per host and part of the wheel, in cents. owed: the guarantee of a game won and not yet played, or the most an unpicked Diamonds card can pay. extra_reserved: pool top-ups promised to unplayed games.';
CREATE TABLE public.diamond_spin_returns_daily (
 host_id uuid NOT NULL, day date NOT NULL, book text NOT NULL CHECK (book IN('paid','free','horse')),
 component text NOT NULL CHECK (component IN('wheel','plinko','crash','crossing','mines')),
 collected numeric NOT NULL DEFAULT 0, paid numeric NOT NULL DEFAULT 0, extra numeric NOT NULL DEFAULT 0, rounds bigint NOT NULL DEFAULT 0,
 PRIMARY KEY(host_id,day,book,component));
COMMENT ON TABLE public.diamond_spin_returns_daily IS
 'Diamond Spins returns per host, Chicago day, book and part of the wheel, in cents, from wheel contract 6 on. Written by the transaction that takes the entry or pays the prize. The owner returns panel reads it by primary key.';
CREATE TABLE public.diamond_sealed_spins (
 spin_id uuid PRIMARY KEY REFERENCES public.wheel_spins(id), book text NOT NULL CHECK (book IN('paid','free','horse','test')),
 entry_diamonds bigint NOT NULL CHECK (entry_diamonds>0 AND entry_diamonds%2=0),
 previous_ord smallint, previous_super_game text, proof jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT transaction_timestamp());
COMMENT ON TABLE public.diamond_sealed_spins IS
 'The full draw record of each contract 7 spin: state, weights and rolls. Operators read it through fn_diamond_spin_proof; players never do.';
CREATE TABLE public.diamond_sealed_awards (
 award_id uuid PRIMARY KEY REFERENCES public.wheel_bonus_awards(id), spin_id uuid NOT NULL REFERENCES public.wheel_spins(id) DEFERRABLE INITIALLY DEFERRED,
 host_id uuid NOT NULL, game text NOT NULL, book text NOT NULL CHECK (book IN('paid','free','horse','test')),
 contract smallint NOT NULL CHECK (contract=7), stake_cents bigint NOT NULL CHECK (stake_cents>0 AND stake_cents%2=0),
 guarantee_cents bigint NOT NULL, available_cents numeric NOT NULL, extra_reserved bigint NOT NULL CHECK (extra_reserved>=0),
 level_ppm integer NOT NULL CHECK (level_ppm BETWEEN 0 AND 1000000),
 status text NOT NULL DEFAULT 'won' CHECK (status IN('won','played','expired')),
 base_paid bigint, extra_paid bigint, tier smallint, proof jsonb, settled_at timestamptz, created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
 CONSTRAINT sealed_guarantee CHECK (guarantee_cents*2=stake_cents*3),
 CONSTRAINT sealed_top_up_is_half_the_surplus CHECK (extra_reserved*2<=greatest(available_cents,0)),
 CONSTRAINT sealed_top_up_is_paid_spins_only CHECK (book='paid' OR extra_reserved=0),
 CONSTRAINT sealed_top_up_ceiling CHECK (extra_reserved<=30*stake_cents),
 CONSTRAINT sealed_top_up_paid_from_its_reserve CHECK (extra_paid IS NULL OR extra_paid BETWEEN 0 AND extra_reserved),
 CONSTRAINT sealed_floor CHECK (status<>'played' OR base_paid+extra_paid>=guarantee_cents),
 CONSTRAINT sealed_settled CHECK ((status='won')=(settled_at IS NULL)));
COMMENT ON TABLE public.diamond_sealed_awards IS
 'The sealed terms of each contract 7 bonus game: its stake, the surplus it was measured against, the pool level that sets its prize table, and, once played, what was drawn and paid.';
ALTER TABLE public.diamond_spin_pool ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diamond_spin_returns_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diamond_sealed_spins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.diamond_sealed_awards ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX diamond_sealed_awards_spin ON public.diamond_sealed_awards(spin_id);
REVOKE ALL ON public.diamond_spin_pool,public.diamond_spin_returns_daily,public.diamond_sealed_spins,public.diamond_sealed_awards FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.diamond_spin_pool,public.diamond_spin_returns_daily,public.diamond_sealed_spins,public.diamond_sealed_awards TO service_role;

CREATE TRIGGER diamond_sealed_tables_never_overpay AFTER INSERT OR UPDATE OR DELETE ON public.diamond_sealed_tiers
 FOR EACH STATEMENT EXECUTE FUNCTION public.fn_diamond_sealed_tables_guard();
-- The rows above went in before the guard could see its own tables; judge them now.
UPDATE public.diamond_sealed_tiers SET weight=weight WHERE contract=7;

-- A sealed row settles once and nothing it sealed moves.
CREATE FUNCTION public.fn_diamond_sealed_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF TG_TABLE_NAME='diamond_sealed_awards' AND TG_OP='UPDATE' THEN
  IF OLD.status='won' AND NEW.status<>'won'
   AND to_jsonb(NEW)-ARRAY['status','base_paid','extra_paid','tier','proof','settled_at']=to_jsonb(OLD)-ARRAY['status','base_paid','extra_paid','tier','proof','settled_at'] THEN RETURN NEW; END IF;
 END IF;
 RAISE EXCEPTION 'A Sealed Diamond Spins Record Cannot Be Rewritten' USING ERRCODE='integrity_constraint_violation';
END $$;
CREATE TRIGGER diamond_sealed_awards_immutable BEFORE UPDATE OR DELETE ON public.diamond_sealed_awards FOR EACH ROW EXECUTE FUNCTION public.fn_diamond_sealed_immutable();
CREATE TRIGGER diamond_sealed_spins_immutable BEFORE UPDATE OR DELETE ON public.diamond_sealed_spins FOR EACH ROW EXECUTE FUNCTION public.fn_diamond_sealed_immutable();

ALTER TABLE public.wheel_configs ADD COLUMN horse_daily_chip_cap numeric(12,2) NOT NULL DEFAULT 150 CHECK (horse_daily_chip_cap>=0);
COMMENT ON COLUMN public.wheel_configs.horse_daily_chip_cap IS
 'Chips this host''s horses may be paid by Diamond Spins in a Chicago day before a NEW horse spin is refused. A prize already won is always paid. Contract 7.';

-- ── 3. Posting ──────────────────────────────────────────────────────────────
CREATE FUNCTION public.fn_diamond_spin_returns_post(p_host uuid,p_book text,p_component text,p_collected numeric,p_paid numeric,p_extra numeric,p_rounds integer,p_day date DEFAULT NULL)
RETURNS void LANGUAGE sql SET search_path=public AS $$
 INSERT INTO public.diamond_spin_returns_daily AS d(host_id,day,book,component,collected,paid,extra,rounds)
 VALUES(p_host,COALESCE(p_day,(now() AT TIME ZONE 'America/Chicago')::date),p_book,p_component,p_collected,p_paid,p_extra,p_rounds)
 ON CONFLICT(host_id,day,book,component) DO UPDATE SET collected=d.collected+EXCLUDED.collected,paid=d.paid+EXCLUDED.paid,extra=d.extra+EXCLUDED.extra,rounds=d.rounds+EXCLUDED.rounds
$$;
-- The whole entry, split by the fixed shares. Rows are always taken in name order.
CREATE FUNCTION public.fn_diamond_spin_returns_collect(p_host uuid,p_book text,p_entry numeric,p_day date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path=public AS $$
DECLARE s record;
BEGIN
 FOR s IN SELECT * FROM public.fn_diamond_sealed_slices() ORDER BY component LOOP
  PERFORM public.fn_diamond_spin_returns_post(p_host,p_book,s.component,CASE WHEN p_book='free' THEN 0 ELSE p_entry*s.ppm/1000000 END,0,0,CASE WHEN s.component='wheel' THEN 1 ELSE 0 END,p_day);
 END LOOP;
END $$;
-- Which book a spin belongs to; NULL for a certification account, whose play is not a return.
CREATE FUNCTION public.fn_diamond_spin_book_of(p_user uuid,p_welcome boolean,p_ticket uuid,p_fixture boolean)
RETURNS text LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT CASE WHEN COALESCE(p_fixture,false) THEN NULL WHEN COALESCE(p_welcome,false) OR p_ticket IS NOT NULL THEN 'free'
  WHEN EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user AND is_horse) THEN 'horse' ELSE 'paid' END
$$;
CREATE FUNCTION public.fn_diamond_spin_pool_post(p_host uuid,p_component text,p_collected numeric,p_paid numeric,p_owed numeric,p_reserved numeric,p_extra numeric,p_rounds integer)
RETURNS void LANGUAGE sql SET search_path=public AS $$
 INSERT INTO public.diamond_spin_pool AS q(host_id,component,collected,paid,owed,extra_reserved,extra_paid,rounds)
 VALUES(p_host,p_component,p_collected,p_paid,greatest(p_owed,0),greatest(p_reserved,0),p_extra,p_rounds)
 ON CONFLICT(host_id,component) DO UPDATE SET collected=q.collected+p_collected,paid=q.paid+p_paid,owed=q.owed+p_owed,
  extra_reserved=q.extra_reserved+p_reserved,extra_paid=q.extra_paid+p_extra,rounds=q.rounds+p_rounds,updated_at=now()
$$;
-- What a game may still draw on: the smaller of its own surplus and the host's.
CREATE FUNCTION public.fn_diamond_spin_pool_available(p_host uuid,p_game text) RETURNS numeric
LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT least(COALESCE(sum(collected-paid-owed-extra_reserved) FILTER (WHERE component=p_game),0),COALESCE(sum(collected-paid-owed-extra_reserved),0))
 FROM public.diamond_spin_pool WHERE host_id=p_host
$$;

-- One reporting trigger per table money settles in. Contract 6 and 7 alike.
CREATE FUNCTION public.fn_diamond_spin_returns_track() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE s public.wheel_spins; b text; pay numeric; game text; aw public.wheel_bonus_awards; sealed public.diamond_sealed_awards; x numeric:=0;
 -- One function serves seven tables, so the row is read as data: every column named below exists on the table its branch is for.
 r jsonb:=to_jsonb(NEW);
BEGIN
 IF TG_TABLE_NAME='wheel_spins' THEN
  IF COALESCE(((r->'receipt_v2')->>'contract_version')::integer,0)<6 AND NOT(COALESCE((r->>'is_welcome')::boolean,false) OR (r->>'bonus_ticket_id')::uuid IS NOT NULL) THEN RETURN NULL; END IF;
  b:=public.fn_diamond_spin_book_of((r->>'user_id')::uuid,(r->>'is_welcome')::boolean,(r->>'bonus_ticket_id')::uuid,(r->>'is_fixture')::boolean);
  IF b IS NULL THEN RETURN NULL; END IF;
  PERFORM public.fn_diamond_spin_returns_collect((r->>'host_id')::uuid,b,(r->>'spin_price_diamonds')::numeric);
  IF r->>'outcome_kind'='chips' THEN pay:=(r->>'prize_value_chips')::numeric*100;
  ELSIF r->>'outcome_kind'='upgrade' AND (r->'receipt_v2')#>>'{secondary,outcome,kind}'='chips' THEN pay:=((r->'receipt_v2')#>>'{secondary,outcome,amount}')::numeric*100; END IF;
  IF pay>0 THEN PERFORM public.fn_diamond_spin_returns_post((r->>'host_id')::uuid,b,'wheel',0,pay,0,0); END IF;
  RETURN NULL;
 ELSIF TG_TABLE_NAME='wheel_card_awards' THEN
  SELECT * INTO s FROM public.wheel_spins WHERE id=(r->>'spin_id')::uuid; game:='wheel'; pay:=(r->>'paid_diamonds')::numeric;
 ELSIF TG_TABLE_NAME='wheel_plinko_sessions' THEN
  SELECT * INTO aw FROM public.wheel_bonus_awards WHERE id=(r->>'award_id')::uuid; pay:=((r->'sealed_result')->>'payout_chips')::numeric*100;
 ELSIF TG_TABLE_NAME='diamond_spins_unplayed_settlements' THEN
  SELECT * INTO aw FROM public.wheel_bonus_awards WHERE id=(r->>'ref_id')::uuid; pay:=(r->>'paid_chips')::numeric*100;
 ELSIF TG_TABLE_NAME='diamond_bonus_entries' THEN
  -- A staged Plinko batch is counted where it is sealed, never here as well.
  IF EXISTS(SELECT 1 FROM public.wheel_plinko_sessions p WHERE p.commit_id=(r->>'commit_id')::uuid) THEN RETURN NULL; END IF;
  SELECT * INTO aw FROM public.wheel_bonus_awards WHERE id=(r->>'wheel_award_id')::uuid; pay:=((r->'result')->>'payout_chips')::numeric*100;
 ELSE
  SELECT * INTO aw FROM public.wheel_bonus_awards WHERE commit_id=(r->>'commit_id')::uuid; pay:=(r->>'payout_chips')::numeric*100;
 END IF;
 IF aw.id IS NOT NULL THEN SELECT * INTO s FROM public.wheel_spins WHERE id=aw.spin_id; game:=aw.game; END IF;
 IF s.id IS NULL OR (COALESCE((s.receipt_v2->>'contract_version')::integer,0)<6 AND NOT(s.is_welcome OR s.bonus_ticket_id IS NOT NULL)) THEN RETURN NULL; END IF;
 b:=public.fn_diamond_spin_book_of(s.user_id,s.is_welcome,s.bonus_ticket_id,s.is_fixture);
 IF b IS NULL THEN RETURN NULL; END IF;
 IF aw.id IS NOT NULL THEN SELECT * INTO sealed FROM public.diamond_sealed_awards WHERE award_id=aw.id; x:=COALESCE(sealed.extra_paid,0); END IF;
 PERFORM public.fn_diamond_spin_returns_post(s.host_id,b,game,0,COALESCE(pay,0),x,CASE WHEN game='wheel' THEN 0 ELSE 1 END);
 -- The two contract 7 settlements that happen in functions this contract shares.
 IF s.receipt_v2->>'contract_version'='7' AND b='paid' THEN
  IF TG_TABLE_NAME='wheel_card_awards' THEN
   PERFORM public.fn_diamond_spin_pool_post(s.host_id,'wheel',0,pay,-3*(r->>'risk_diamonds')::numeric,0,0,0);
  ELSIF TG_TABLE_NAME='diamond_spins_unplayed_settlements' THEN
   PERFORM public.fn_diamond_spin_pool_post(s.host_id,game,0,pay,-sealed.guarantee_cents,-sealed.extra_reserved,0,1);
  END IF;
 END IF;
 IF TG_TABLE_NAME='diamond_spins_unplayed_settlements' AND sealed.award_id IS NOT NULL THEN
  UPDATE public.diamond_sealed_awards SET status='expired',base_paid=pay::bigint,extra_paid=0,settled_at=now() WHERE award_id=sealed.award_id; END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER diamond_spin_returns AFTER INSERT ON public.wheel_spins FOR EACH ROW EXECUTE FUNCTION public.fn_diamond_spin_returns_track();
CREATE TRIGGER diamond_spin_returns AFTER UPDATE OF status ON public.wheel_card_awards FOR EACH ROW WHEN (OLD.status='pending' AND NEW.status='picked') EXECUTE FUNCTION public.fn_diamond_spin_returns_track();
CREATE TRIGGER diamond_spin_returns_live AFTER UPDATE OF status ON public.crash_rounds FOR EACH ROW WHEN (OLD.status='open' AND NEW.status<>'open') EXECUTE FUNCTION public.fn_diamond_spin_returns_track();
CREATE TRIGGER diamond_spin_returns_sealed AFTER INSERT ON public.crash_rounds FOR EACH ROW WHEN (NEW.status<>'open') EXECUTE FUNCTION public.fn_diamond_spin_returns_track();
CREATE TRIGGER diamond_spin_returns_live AFTER UPDATE OF status ON public.diamond_choice_rounds FOR EACH ROW WHEN (OLD.status='open' AND NEW.status<>'open') EXECUTE FUNCTION public.fn_diamond_spin_returns_track();
CREATE TRIGGER diamond_spin_returns_sealed AFTER INSERT ON public.diamond_choice_rounds FOR EACH ROW WHEN (NEW.status<>'open') EXECUTE FUNCTION public.fn_diamond_spin_returns_track();
CREATE TRIGGER diamond_spin_returns AFTER UPDATE OF sealed_result ON public.wheel_plinko_sessions FOR EACH ROW WHEN (OLD.sealed_result IS NULL AND NEW.sealed_result IS NOT NULL) EXECUTE FUNCTION public.fn_diamond_spin_returns_track();
CREATE TRIGGER diamond_spin_returns AFTER UPDATE OF result ON public.diamond_bonus_entries FOR EACH ROW WHEN (OLD.result IS NULL AND NEW.result IS NOT NULL AND NEW.game='plinko' AND NEW.wheel_award_id IS NOT NULL) EXECUTE FUNCTION public.fn_diamond_spin_returns_track();
CREATE TRIGGER diamond_spin_returns AFTER INSERT ON public.diamond_spins_unplayed_settlements FOR EACH ROW WHEN (NEW.kind='award') EXECUTE FUNCTION public.fn_diamond_spin_returns_track();

-- ── 4. The draw ─────────────────────────────────────────────────────────────
CREATE FUNCTION public.fn_diamond_sealed_roll(p_seed text,p_message text) RETURNS numeric
LANGUAGE sql IMMUTABLE STRICT SET search_path=public,extensions AS $$
 SELECT (('x'||substr(encode(extensions.hmac(p_message,p_seed,'sha256'),'hex'),1,12))::bit(48)::bigint)::numeric
$$;
-- The wheel, drawn again from its seeds: what the server checks every spin against.
CREATE FUNCTION public.fn_diamond_sealed_wheel_draw(p_seed text,p_client text,p_nonce bigint,p_previous smallint,p_previous_super text,OUT ord integer,OUT upgrade_ord integer)
LANGUAGE sql STABLE SET search_path=public AS $$
 WITH m AS (SELECT i,sum(w) OVER (ORDER BY i) hi,w FROM unnest(public.fn_wheel_v6_weights(p_previous,p_previous_super)) WITH ORDINALITY u(w,i)),
 a AS (SELECT min(i)::integer o FROM m WHERE w>0 AND floor(public.fn_diamond_sealed_roll(p_seed,'wheel-v7:'||p_client||':'||p_nonce)*100000/281474976710656)<hi),
 g AS (SELECT COALESCE(p_previous_super,(SELECT game FROM public.fn_wheel_v4_model() WHERE fn_wheel_v4_model.ord=p_previous)) prev),
 n AS (SELECT i,sum(w) OVER (ORDER BY i) hi,w FROM g,unnest(public.fn_wheel_v4_upgrade_weights(g.prev)) WITH ORDINALITY u(w,i))
 SELECT a.o,CASE WHEN a.o=12 THEN (SELECT min(i)::integer FROM n WHERE w>0 AND floor(public.fn_diamond_sealed_roll(p_seed,'wheel-v7-upgrade:'||p_client||':'||p_nonce)*100000/281474976710656)<hi) END FROM a
$$;
-- The tier a roll lands on. The pool is not an input.
CREATE FUNCTION public.fn_diamond_sealed_tier(p_game text,p_roll numeric) RETURNS smallint
LANGUAGE sql STABLE STRICT SET search_path=public AS $$
 WITH t AS (SELECT tier,sum(weight) OVER (ORDER BY tier) hi,sum(weight) OVER () total FROM public.diamond_sealed_tiers WHERE contract=7 AND game=p_game)
 SELECT min(tier) FROM t WHERE floor(p_roll*total/281474976710656)<hi
$$;
-- The prize table of one round, in hundredths of its stake, at its sealed level.
CREATE FUNCTION public.fn_diamond_sealed_ladder(p_game text,p_level integer) RETURNS integer[]
LANGUAGE sql STABLE STRICT SET search_path=public AS $$
 SELECT array_agg((base_cents+div((full_cents-base_cents)::bigint*p_level,1000000))::integer ORDER BY tier) FROM public.diamond_sealed_tiers WHERE contract=7 AND game=p_game
$$;
-- The pool part of a prize, whole cents, always rounded down.
CREATE FUNCTION public.fn_diamond_sealed_extra(p_game text,p_tier smallint,p_stake bigint,p_level integer) RETURNS bigint
LANGUAGE sql STABLE STRICT SET search_path=public AS $$
 SELECT div(p_stake::numeric*(full_cents-base_cents)*p_level,100000000)::bigint FROM public.diamond_sealed_tiers WHERE contract=7 AND game=p_game AND tier=p_tier
$$;

-- ── 5. Playing a sealed game: one transaction draws, pays and closes it ─────
CREATE FUNCTION public.fn_diamond_sealed_play(a public.wheel_bonus_awards,p_commit uuid,p_seed text,p_denom bigint)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,extensions AS $$
DECLARE t public.diamond_sealed_awards; adm record; v_id uuid:=gen_random_uuid(); v_user uuid:=auth.uid(); server text; msg text;
 roll numeric; v_tier smallint; v_base bigint:=0; extra bigint:=0; pay numeric; ladder integer[]; prizes numeric[]; floor_chips numeric;
 board integer[]; i integer; b integer; path integer; slot integer; hash bytea; u numeric; exact numeric:=0; before bigint; e bigint; total_extra bigint:=0; balls jsonb[]:='{}'; drawn jsonb[]:='{}'; n integer;
 staged boolean; receipt record; member numeric; dia numeric; r public.crash_rounds; c public.diamond_choice_rounds; mines integer[]; gems integer[]; v_result jsonb; entry uuid; v_proof jsonb; k numeric;
BEGIN
 SELECT * INTO STRICT t FROM public.diamond_sealed_awards WHERE award_id=a.id FOR UPDATE;
 IF t.status<>'won' THEN RAISE EXCEPTION 'A Sealed Game Plays Once'; END IF;
 IF a.game='plinko' AND (p_denom IS NULL OR (p_denom NOT IN(1,2,4,5,10,20,25,50,100,250,500) AND p_denom<>a.base_diamonds) OR a.base_diamonds%p_denom<>0 OR a.base_diamonds/p_denom NOT BETWEEN 1 AND 100) THEN
  RETURN jsonb_build_object('ok',false,'error','Choose A Drop Value That Plays Every Diamond In One To One Hundred Drops'); END IF;
 SELECT * INTO adm FROM public.fn_diamond_game_admit(a.game,a.club_id,p_commit,p_seed,a.base_diamonds);
 IF adm.err IS NOT NULL THEN RETURN adm.err; END IF;
 server:=(adm.o_commit).server_seed; msg:=p_seed||':'||adm.o_nonce;
 ladder:=public.fn_diamond_sealed_ladder(a.game,t.level_ppm);
 floor_chips:=public.fn_diamond_bonus_floor(adm.o_bet_chips,a.boost_multiplier,a.entry_diamonds,adm.o_rate);
 -- One sealed fraction rounds the whole prize, so splitting it into drops neither adds nor takes a cent.
 u:=public.fn_diamond_sealed_roll(server,msg||':rounding:sealed')/281474976710656;
 IF a.game='plinko' THEN
  SELECT array_agg(ladder[abs(s-8)+1] ORDER BY s) INTO board FROM generate_series(0,16) s;
  n:=a.base_diamonds/p_denom;
  FOR i IN 0..n-1 LOOP
   hash:=extensions.hmac(msg||':drop:'||i,server,'sha256'); path:=0; slot:=0;
   FOR b IN 0..15 LOOP IF get_bit(hash,b)=1 THEN path:=path|(1<<b); slot:=slot+1; END IF; END LOOP;
   v_tier:=abs(slot-8)+1;
   before:=floor(exact+u)::bigint;
   exact:=exact+p_denom::numeric*(SELECT x.base_cents FROM public.diamond_sealed_tiers x WHERE x.contract=7 AND x.game='plinko' AND x.tier=v_tier)/100;
   e:=public.fn_diamond_sealed_extra('plinko',v_tier,p_denom,t.level_ppm); total_extra:=total_extra+e;
   balls:=array_append(balls,jsonb_build_object('index',i,'path_bits',path,'slot',slot,'multiplier_cents',board[slot+1],'payout_chips',(floor(exact+u)::bigint-before+e)::numeric/100));
  END LOOP;
  v_base:=floor(exact+u)::bigint; extra:=total_extra; v_tier:=NULL;
  v_proof:=jsonb_build_object('drops',n,'denomination',p_denom);
 ELSE
  roll:=public.fn_diamond_sealed_roll(server,msg||':sealed:'||a.game); v_tier:=public.fn_diamond_sealed_tier(a.game,roll);
  SELECT floor(t.stake_cents::numeric*x.base_cents/100+u)::bigint INTO STRICT v_base FROM public.diamond_sealed_tiers x WHERE x.contract=7 AND x.game=a.game AND x.tier=v_tier;
  extra:=public.fn_diamond_sealed_extra(a.game,v_tier,t.stake_cents,t.level_ppm);
  v_proof:=jsonb_build_object('roll',roll);
 END IF;
 pay:=(v_base+extra)::numeric/100;
 IF v_base+extra<t.guarantee_cents OR extra>t.extra_reserved OR pay>a.reserved_chips THEN
  RAISE EXCEPTION 'Sealed prize % is outside its guarantee % or its reservation %',pay,t.guarantee_cents,a.reserved_chips; END IF;
 staged:=a.game='plinko' AND EXISTS(SELECT 1 FROM public.wheel_plinko_sessions s WHERE s.commit_id=p_commit AND s.user_id=v_user AND s.sealed_result IS NULL);
 SELECT id INTO entry FROM public.diamond_bonus_entries WHERE commit_id=p_commit AND user_id=v_user AND result IS NULL;
 IF entry IS NULL THEN RAISE EXCEPTION 'A Bonus Entry Is Required'; END IF;
 IF a.game='plinko' THEN v_id:=entry; END IF;
 IF NOT staged THEN
  BEGIN
   SELECT * INTO receipt FROM public.fn_diamond_game_pay_chips(a.game||'_prize',adm.o_host,adm.o_kind,a.club_id,v_user,pay,
    CASE a.game WHEN 'plinko' THEN 'plinko-bonus-prize:' WHEN 'crash' THEN 'crash-prize:' ELSE 'choice-prize:' END||v_id,'Diamond Spins Bonus Prize',
    jsonb_build_object('game',a.game,'round_id',v_id,'host_id',adm.o_host,'award_id',a.id,'contract_version',7));
  EXCEPTION WHEN SQLSTATE 'PMW01' THEN
   -- Nothing was drawn that the player can see and nothing is kept: the game stays his, unplayed.
   RETURN jsonb_build_object('ok',false,'error','The Club Is Topping Up Its Prize Wallet. Your Game Is Saved');
  END;
 END IF;
 UPDATE public.diamond_game_pools SET rounds=rounds+1,chips_paid=chips_paid+CASE WHEN staged THEN 0 ELSE pay END,
  reserved_chips=reserved_chips+CASE WHEN staged THEN pay ELSE 0 END,updated_at=now() WHERE host_id=adm.o_host AND game=a.game;
 UPDATE public.diamond_game_commits SET consumed_by=v_id WHERE id=p_commit;
 -- Settle the terms before the round is written: the returns trigger reads them.
 UPDATE public.diamond_sealed_awards x SET status='played',base_paid=v_base,extra_paid=extra,tier=v_tier,
  proof=v_proof||jsonb_build_object('commit_id',p_commit,'round_id',v_id,'server_seed',server,'client_seed',p_seed,'nonce',adm.o_nonce),settled_at=now() WHERE x.award_id=a.id;
 IF t.book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(t.host_id,a.game,0,v_base+extra,-t.guarantee_cents,-t.extra_reserved,extra,1); END IF;
 SELECT COALESCE(diamonds,0) INTO dia FROM public.profiles WHERE id=v_user;
 SELECT COALESCE(chip_balance,0) INTO member FROM public.club_members WHERE club_id=a.club_id AND user_id=v_user LIMIT 1;
 IF a.game='plinko' THEN
  v_result:=jsonb_build_object('ok',true,'id',v_id,'game','plinko','club_id',a.club_id,'bet_diamonds',a.base_diamonds,'diamonds_per_drop',p_denom,'diamonds_per_chip',adm.o_rate,
   'table_version',8,'table_name','Diamond','multipliers_cents',to_jsonb(board),'drops',to_jsonb(balls),'payout_chips',pay,'minimum_payout_chips',floor_chips,'payout_version',5,
   'paid_diamonds',a.entry_diamonds,'drop_count',n,'server_seed_hash',(adm.o_commit).server_seed_hash,'server_seed',server,'client_seed',p_seed,'nonce',adm.o_nonce,'commit_id',p_commit);
  IF staged THEN
   UPDATE public.wheel_plinko_sessions SET sealed_result=v_result WHERE commit_id=p_commit;
   RETURN public.fn_wheel_plinko_progress(a.id,a.club_id);
  END IF;
  RETURN v_result;
 ELSIF a.game='crash' THEN
  k:=(adm.o_cfg).growth_k;
  INSERT INTO public.crash_rounds(id,host_id,host_kind,club_id,user_id,bet_diamonds,bet_chips,diamonds_per_chip,commit_id,server_seed_hash,server_seed,client_seed,nonce,roll,
   crash_cents,cap_cents,growth_k,reserved_chips,status,started_at,settled_at,settled_by,elapsed_ms,cashout_cents,payout_chips,chips_minted,diamonds_after,member_chips_after,is_fixture,minimum_payout_chips,payout_version)
  VALUES(v_id,adm.o_host,adm.o_kind,a.club_id,v_user,a.base_diamonds,adm.o_bet_chips,adm.o_rate,p_commit,(adm.o_commit).server_seed_hash,server,p_seed,adm.o_nonce,roll,
   ladder[v_tier],a.cap_cents,k,pay,'cashed',clock_timestamp(),clock_timestamp(),'sealed',ceil(ln(ladder[v_tier]::numeric/100)/k*1000)::integer,ladder[v_tier],pay,0,dia,member,adm.o_fixture,floor_chips,8) RETURNING * INTO r;
  RETURN public.fn_crash_round_result(r);
 ELSE
  SELECT array_agg((t.stake_cents::numeric*x.base_cents/100+public.fn_diamond_sealed_extra(a.game,x.tier,t.stake_cents,t.level_ppm))/100 ORDER BY x.tier) INTO prizes
   FROM public.diamond_sealed_tiers x WHERE x.contract=7 AND x.game=a.game;
  IF a.game='mines' THEN
   mines:=public.fn_choice_board(server,p_seed,adm.o_nonce,6);
   SELECT array_agg(cell ORDER BY public.fn_diamond_sealed_roll(server,msg||':gem:'||cell),cell) INTO gems FROM generate_series(0,24) cell WHERE cell<>ALL(mines);
   gems:=gems[1:v_tier];
  ELSE mines:='{}'; SELECT array_agg(s ORDER BY s) INTO gems FROM generate_series(0,v_tier-1) s; END IF;
  INSERT INTO public.diamond_choice_rounds(id,host_id,host_kind,club_id,user_id,game,mode,bet_diamonds,bet_chips,diamonds_per_chip,commit_id,server_seed,server_seed_hash,client_seed,nonce,
   mine_cells,road_roll,picked,max_steps,prizes,reserved_chips,is_fixture,status,payout_chips,settled_at,minimum_payout_chips,payout_version)
  VALUES(v_id,adm.o_host,adm.o_kind,a.club_id,v_user,a.game,public.fn_choice_mode(a.game),a.base_diamonds,adm.o_bet_chips,adm.o_rate,p_commit,server,(adm.o_commit).server_seed_hash,p_seed,adm.o_nonce,
   mines,0,gems,cardinality(prizes),prizes,pay,adm.o_fixture,'cashed',pay,clock_timestamp(),floor_chips,CASE a.game WHEN 'crossing' THEN 10 ELSE 11 END) RETURNING * INTO c;
  RETURN public.fn_choice_result(c);
 END IF;
END $$;

-- What a won game will be played for, before Start. Its prizes, never their chances.
CREATE FUNCTION public.fn_diamond_sealed_quote(a public.wheel_bonus_awards) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT jsonb_build_object('sealed',true,'wheel_contract_version',7,'payout_rules_version',2,
  'payout_version',CASE a.game WHEN 'plinko' THEN 5 WHEN 'crash' THEN 8 WHEN 'crossing' THEN 10 ELSE 11 END,
  'bet_diamonds',a.base_diamonds,'paid_diamonds',a.entry_diamonds,'cap_cents',a.cap_cents,
  'wheel_minimum_payout_chips',t.guarantee_cents::numeric/100,'ladder_cents',to_jsonb(public.fn_diamond_sealed_ladder(a.game,t.level_ppm)),
  'max_steps',cardinality(public.fn_diamond_sealed_ladder(a.game,t.level_ppm)),'plinko_table',8)
  ||CASE WHEN a.game='plinko' THEN jsonb_build_object('tables',jsonb_build_array(jsonb_build_object('version',8,'name','Diamond','board_rows',16,'available',true,'max_multiplier_cents',a.cap_cents,
    'multipliers_cents',(SELECT jsonb_agg((public.fn_diamond_sealed_ladder('plinko',t.level_ppm))[abs(s-8)+1] ORDER BY s) FROM generate_series(0,16) s))),
    'plinko_denominations',(SELECT COALESCE(jsonb_agg(DISTINCT d ORDER BY d),'[]') FROM unnest(ARRAY[1,2,4,5,10,20,25,50,100,250,500,a.base_diamonds]) d WHERE a.base_diamonds%d=0 AND a.base_diamonds/d BETWEEN 1 AND 100)) ELSE '{}'::jsonb END
 FROM public.diamond_sealed_awards t WHERE t.award_id=a.id
$$;

-- ── 6. What a browser is told ───────────────────────────────────────────────
CREATE FUNCTION public.fn_diamond_sealed_live() RETURNS boolean LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT COALESCE((SELECT enabled AND contract_version>=7 FROM public.diamond_wheel_release WHERE singleton),false)
$$;
CREATE FUNCTION public.fn_diamond_strip_odds(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path=public AS $$
 SELECT CASE jsonb_typeof(j)
  WHEN 'object' THEN (SELECT COALESCE(jsonb_object_agg(key,public.fn_diamond_strip_odds(value)),'{}'::jsonb) FROM jsonb_each(j)
   WHERE key<>ALL(ARRAY['weight','weights','weight_total','probability','eligible_ords','spec_rtp','realized_rtp','hit_rate','sd_chips','chip_share','diamond_share','house_share','crash_return_ppm']))
  WHEN 'array' THEN (SELECT COALESCE(jsonb_agg(public.fn_diamond_strip_odds(value) ORDER BY n),'[]'::jsonb) FROM jsonb_array_elements(j) WITH ORDINALITY x(value,n))
  ELSE j END
$$;
-- Once contract 7 is live a player's payload carries no odds; the host's operators still read theirs.
CREATE FUNCTION public.fn_diamond_player_payload(j jsonb,p_host uuid,p_kind text) RETURNS jsonb LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT CASE WHEN NOT public.fn_diamond_sealed_live() OR (p_host IS NOT NULL AND public.fn_wheel_can_operate(p_host,p_kind,auth.uid())) THEN j ELSE public.fn_diamond_strip_odds(j) END
$$;
-- The largest even entry whose biggest prize this host's allowance and surplus still carry.
CREATE FUNCTION public.fn_diamond_sealed_room(p_host uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT greatest(0,2*floor((c.exposure_allowance_chips*100+COALESCE((SELECT sum(collected-paid-owed-extra_reserved) FROM public.diamond_spin_pool WHERE host_id=p_host),0))/198))::bigint
 FROM public.wheel_configs c WHERE c.host_id=p_host
$$;
CREATE FUNCTION public.fn_diamond_sealed_state(s jsonb,p_host uuid,p_entry bigint) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=public AS $$
DECLARE top bigint; full_now boolean;
BEGIN
 IF NOT public.fn_diamond_sealed_live() THEN RETURN s; END IF;
 top:=least(div(COALESCE((s->>'max_entry')::bigint,0)::numeric,2)*2,public.fn_diamond_sealed_room(p_host))::bigint;
 -- "Up To 50x" is printed only while every game, won right now on this entry, would really be sealed at 50x.
 SELECT bool_and(public.fn_diamond_spin_pool_available(p_host,g)+p_entry*(SELECT ppm FROM public.fn_diamond_sealed_slices() WHERE component=g)::numeric/1000000>=60*p_entry) INTO full_now
  FROM unnest(ARRAY['plinko','crash','crossing','mines']) g;
 s:=s||jsonb_build_object('contract_version',7,'model_version','wheel-v7','min_entry',2,'entry_step',2,'max_entry',top,'max_funded_entry',top,
  'minimum_payout_chips',ceil(p_entry::numeric*50/public.fn_ca_bridge_rate())/100,'headline_cents',CASE WHEN full_now THEN 5000 END);
 s:=jsonb_set(s,'{config}',(s->'config')||jsonb_build_object('min_entry',2,'max_entry',top,'segment_version',7));
 RETURN public.fn_diamond_strip_odds(s-'pool')||jsonb_build_object('pool',public.fn_diamond_strip_odds(s->'pool'));
END $$;

-- ── 7. The switch and its guard ─────────────────────────────────────────────
ALTER TABLE public.diamond_wheel_release DROP CONSTRAINT diamond_wheel_release_contract_version_check,
 ADD CONSTRAINT diamond_wheel_release_contract_version_check CHECK (contract_version IN(4,5,6,7)) NOT VALID;
ALTER TABLE public.diamond_wheel_release VALIDATE CONSTRAINT diamond_wheel_release_contract_version_check;
CREATE OR REPLACE FUNCTION public.fn_diamond_spins_refuse_overpaying_release() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $function$
DECLARE worst numeric:=greatest(public.fn_diamond_spins_worst_played_return(),public.fn_diamond_sealed_worst_return());
BEGIN
 IF worst>1 THEN
  RAISE EXCEPTION 'Diamond Spins Would Return % Of An Entry In Some State; The Ceiling Is 1',worst
   USING ERRCODE='check_violation';
 END IF;
 RETURN NULL;
END $function$;
-- An award's cap was at least 30x or 40x, a height contract 6 never paid. Contract 7 states the real one.
ALTER TABLE public.wheel_bonus_awards DROP CONSTRAINT wheel_bonus_awards_check,
 ADD CONSTRAINT wheel_bonus_awards_check CHECK (cap_cents>=2000) NOT VALID;
ALTER TABLE public.wheel_bonus_awards VALIDATE CONSTRAINT wheel_bonus_awards_check;
ALTER TABLE public.crash_rounds ADD CONSTRAINT crash_sealed_v8_terms
 CHECK (payout_version IS DISTINCT FROM 8 OR (status='cashed' AND cashout_cents=crash_cents AND crash_cents BETWEEN 150 AND 5000 AND payout_chips>=bet_chips*1.5)) NOT VALID;
ALTER TABLE public.crash_rounds VALIDATE CONSTRAINT crash_sealed_v8_terms;
ALTER TABLE public.diamond_choice_rounds ADD CONSTRAINT choice_sealed_terms
 CHECK (payout_version IS NULL OR payout_version NOT IN(10,11) OR (status='cashed' AND cardinality(picked)>=1 AND payout_chips>=bet_chips*1.5)) NOT VALID;
ALTER TABLE public.diamond_choice_rounds VALIDATE CONSTRAINT choice_sealed_terms;

-- ── 8. The wheel, from the live contract 6 body ─────────────────────────────
-- Each edit must match exactly once; the result is a new function beside the old.
DO $wheel$
DECLARE body text:=pg_get_functiondef('public.fn_wheel_spin_v6_core(uuid,uuid,text,bigint,text,uuid)'::regprocedure); item record;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  (1,'FUNCTION public.fn_wheel_spin_v6_core(','FUNCTION public.fn_wheel_spin_v7_core('),
  (2,$o$v_contract integer:=CASE WHEN p_mode='paid' THEN 6 ELSE 4 END;$o$,$n$v_contract integer:=7;$n$),
  (3,$o$v_domain text:=CASE WHEN p_mode='paid' THEN 'wheel-v6' ELSE 'wheel-v4' END;$o$,
     $n$v_domain text:='wheel-v7';
  v_book text; v_available numeric; v_extra bigint:=0; v_level integer:=0; v_stake bigint; v_proof jsonb; v_check record;$n$),
  (4,$o$   RETURN jsonb_build_object('ok',false,'error','Choose A Valid Diamond Spins Entry'); END IF;$o$,
     $n$   RETURN jsonb_build_object('ok',false,'error','Choose A Valid Diamond Spins Entry'); END IF;
  IF p_entry_diamonds%2<>0 THEN RETURN jsonb_build_object('ok',false,'error','Choose An Even Number Of Diamonds'); END IF;$n$),
  (5,$o$  IF NOT public.fn_wheel_v2_enabled() THEN RETURN jsonb_build_object('ok',false,'error','The New Wheel Is Not Open Yet'); END IF;$o$,
     $n$  IF NOT public.fn_diamond_sealed_live() THEN RETURN jsonb_build_object('ok',false,'error','Refresh Diamond Spins To Load The Current Wheel. No Diamonds Were Spent'); END IF;$n$),
  (6,$o$v_segments:=CASE WHEN p_mode='paid' THEN public.fn_wheel_v6_segments(v_price,v_rate,false,v_vip) ELSE public.fn_wheel_v4_segments(v_price,v_rate,false,v_vip) END;$o$,
     $n$v_segments:=public.fn_wheel_v6_segments(v_price,v_rate,false,v_vip);$n$),
  (7,$o$  v_is_fixture := public.fn_ca_is_fixture_account(v_user) OR public.fn_ca_is_cert_account(v_user);$o$,
     $n$  v_is_fixture := public.fn_ca_is_fixture_account(v_user) OR public.fn_ca_is_cert_account(v_user);
  v_book:=COALESCE(public.fn_diamond_spin_book_of(v_user,p_welcome,p_bonus_ticket_id,v_is_fixture),'test');
  -- A horse's prizes are real chips from the club; the day's total has a ceiling. Won prizes are always paid.
  IF v_book='horse' AND COALESCE((SELECT sum(d.paid) FROM public.diamond_spin_returns_daily d WHERE d.host_id=v_host AND d.day=(now() AT TIME ZONE 'America/Chicago')::date AND d.book='horse'),0)>=cfg.horse_daily_chip_cap*100 THEN
    RETURN jsonb_build_object('ok',false,'error','The Horses Here Have Won Their Chips For Today');
  END IF;$n$),
  (8,$o$    v_cap:=2000*(v_boost+1)/v_boost;$o$,$n$    v_cap:=2000;$n$),
  (9,$o$v_weights:=CASE WHEN p_mode='paid' THEN public.fn_wheel_v6_weights(v_prev_ord,v_prev_super_game) ELSE public.fn_wheel_v4_weights(v_prev_ord,v_prev_super_game) END;$o$,
     $n$v_weights:=public.fn_wheel_v6_weights(v_prev_ord,v_prev_super_game);$n$),
  (10,$o$<>(CASE WHEN p_mode='paid' THEN 100000 ELSE COALESCE((SELECT weight FROM public.fn_wheel_v4_model() WHERE ord=v_prev_ord),100000) END) THEN$o$,$n$<>100000 THEN$n$),
  (11,$o$   RETURN jsonb_build_object('ok',false,'error','An Approved Plinko Table Must Be Open Before A Spin'); END IF;$o$,
     $n$   RETURN jsonb_build_object('ok',false,'error','An Approved Plinko Table Must Be Open Before A Spin'); END IF;
  -- The biggest prize of this entry must fit the host's allowance and surplus before the seed is read.
  IF v_book NOT IN('free','test') AND v_price>public.fn_diamond_sealed_room(v_host) THEN
   RETURN jsonb_build_object('ok',false,'error',v_cover_refusal); END IF;$n$),
  (12,$o$  IF v_prize_multiplier IS NOT NULL THEN
   v_prize_chips:=$o$,$n$  -- The pool takes this entry in before anything can be promised from it.
  IF v_book='paid' THEN
   PERFORM public.fn_diamond_spin_pool_post(v_host,sl.component,v_price::numeric*sl.ppm/1000000,0,0,0,0,CASE WHEN sl.component='wheel' THEN 1 ELSE 0 END)
    FROM (SELECT * FROM public.fn_diamond_sealed_slices() ORDER BY component) sl;
  END IF;
  IF v_prize_multiplier IS NOT NULL THEN
   v_prize_chips:=$n$),
  (13,$o$   v_value_chips:=v_prize_chips;
   BEGIN$o$,$n$   v_value_chips:=v_prize_chips;
   IF v_book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(v_host,'wheel',0,v_prize_chips*100,0,0,0,0); END IF;
   BEGIN$n$),
  (14,$o$   RETURNING * INTO v_card;$o$,$n$   RETURNING * INTO v_card;
   IF v_book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(v_host,'wheel',0,0,3*v_price,0,0,0); END IF;$n$),
  (15,$o$   v_cap:=(v_caps->>(v_game||':'||v_boost))::integer;v_hold:=ceil(v_budget::numeric/v_rate*v_cap)/100;$o$,
     $n$   v_stake:=v_budget*100/v_rate;
   v_available:=CASE WHEN v_book='paid' THEN public.fn_diamond_spin_pool_available(v_host,v_game) ELSE 0 END;
   v_extra:=greatest(0,least(floor(v_available/2),30*v_stake))::bigint;
   v_level:=div(v_extra::numeric*1000000,30*v_stake)::integer;
   v_cap:=2000+div(3000::numeric*v_level,1000000)::integer;
   v_hold:=(20*v_stake+v_extra)::numeric/100;$n$),
  (16,$o$v_boost,v_budget,v_cap,v_hold) RETURNING * INTO v_award;$o$,
     $n$v_boost,v_budget,v_cap,v_hold) RETURNING * INTO v_award;
   INSERT INTO public.diamond_sealed_awards(award_id,spin_id,host_id,game,book,contract,stake_cents,guarantee_cents,available_cents,extra_reserved,level_ppm)
   VALUES(v_award.id,v_spin_id,v_host,v_game,v_book,7,v_stake,ceil(v_stake::numeric*3/2)::bigint,v_available,v_extra,v_level);
   IF v_book='paid' THEN PERFORM public.fn_diamond_spin_pool_post(v_host,v_game,0,0,ceil(v_stake::numeric*3/2),v_extra,0,0); END IF;$n$),
  (17,$o$CASE WHEN v_contract>=6 THEN floor(v_price::numeric*50/v_rate) ELSE ceil(v_price::numeric*50/v_rate) END/100,'minimum_bonus_payout_chips',CASE WHEN v_contract>=6 THEN floor(v_award.base_diamonds::numeric*150/v_rate) ELSE ceil(v_award.base_diamonds::numeric*150/v_rate) END/100$o$,
     $n$ceil(v_price::numeric*50/v_rate)/100,'minimum_bonus_payout_chips',ceil(v_award.base_diamonds::numeric*150/v_rate)/100$n$),
  (18,$o$  INSERT INTO public.wheel_spins
    (id, host_id$o$,$n$  -- The full draw stays here; the receipt a player holds carries no odds.
  v_proof:=jsonb_build_object('fairness',v_result->'fairness','secondary',v_result#>'{secondary,fairness}');
  v_result:=public.fn_diamond_strip_odds(v_result);
  v_result:=jsonb_set(v_result,'{fairness}',(v_result->'fairness')-ARRAY['roll','locked','previous']||jsonb_build_object('checked',true));
  IF v_result ? 'secondary' THEN v_result:=v_result#-'{secondary,fairness}'; END IF;
  INSERT INTO public.wheel_spins
    (id, host_id$n$),
  (19,$o$  UPDATE public.wheel_seed_commits SET consumed_by = v_spin_id WHERE id = cm.id;$o$,
     $n$  INSERT INTO public.diamond_sealed_spins(spin_id,book,entry_diamonds,previous_ord,previous_super_game,proof) VALUES(v_spin_id,v_book,v_price,v_prev_ord,v_prev_super_game,v_proof);
  -- "Checked" is true because this ran: the same seeds, drawn again by a second function.
  SELECT * INTO v_check FROM public.fn_diamond_sealed_wheel_draw(cm.server_seed,v_client,v_nonce,v_prev_ord,v_prev_super_game);
  IF v_check.ord IS DISTINCT FROM v_pick.ord::integer OR v_check.upgrade_ord IS DISTINCT FROM v_second_ord THEN RAISE EXCEPTION 'The Wheel Draw Did Not Check'; END IF;
  UPDATE public.wheel_seed_commits SET consumed_by = v_spin_id WHERE id = cm.id;$n$)
 ) x(n,old,new) ORDER BY n LOOP
  IF (length(body)-length(replace(body,item.old,'')))/length(item.old)<>1 THEN
   RAISE EXCEPTION 'Contract 7 wheel edit % does not match once',item.n; END IF;
  body:=replace(body,item.old,item.new);
 END LOOP;
 EXECUTE body;
END $wheel$;
CREATE FUNCTION public.fn_wheel_spin_v7(p_club_id uuid,p_commit_id uuid,p_client_seed text,p_entry_diamonds bigint,p_mode text DEFAULT 'paid',p_bonus_ticket_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$
 SELECT public.fn_wheel_spin_v7_core(p_club_id,p_commit_id,p_client_seed,p_entry_diamonds,p_mode,p_bonus_ticket_id)
$$;

-- ── 9. The shared doors learn the new contract; contract 6 answers are unchanged ─
DO $doors$
DECLARE body text; item record; f regprocedure; last_sig text:='';
BEGIN
 FOR item IN SELECT * FROM (VALUES
  -- An old tab cannot be dealt contract 6 once 7 is live; its receipts still replay.
  (1,'public.fn_wheel_spin_v6(uuid,uuid,text,bigint,text,uuid)',$o$ SELECT public.fn_wheel_spin_v6_core($o$,
   $n$ SELECT CASE WHEN public.fn_diamond_sealed_live() AND NOT EXISTS(SELECT 1 FROM public.wheel_spins WHERE commit_id=p_commit_id)
  THEN jsonb_build_object('ok',false,'error','Refresh Diamond Spins To Load The Updated Wheel. No Diamonds Were Spent') ELSE public.fn_wheel_spin_v6_core($n$),
  (2,'public.fn_wheel_spin_v6(uuid,uuid,text,bigint,text,uuid)','p_mode,p_bonus_ticket_id)
','p_mode,p_bonus_ticket_id) END
'),
  (3,'public.fn_wheel_state_v2(uuid,bigint)',$o$ RETURN s||jsonb_build_object('pending_chip_prizes',$o$,$n$ RETURN public.fn_diamond_sealed_state(s||jsonb_build_object('pending_chip_prizes',$n$),
  (4,'public.fn_wheel_state_v2(uuid,bigint)',$o$'welcome',jsonb_build_object('available',welcome,'eligible',welcome,'entry_diamonds',100));$o$,
   $n$'welcome',jsonb_build_object('available',welcome,'eligible',welcome,'entry_diamonds',100)),h,p_entry_diamonds);$n$),
  (5,'public.fn_wheel_state(uuid)',$o$  RETURN jsonb_build_object(
    'ok', true, 'available', cfg.enabled, 'host_id'$o$,$n$  RETURN public.fn_diamond_player_payload(jsonb_build_object(
    'ok', true, 'available', cfg.enabled, 'host_id'$n$),
  (6,'public.fn_wheel_state(uuid)',$o$    'frozen', v_frozen);$o$,$n$    'frozen', v_frozen),v_host,v_kind);$n$),
  (7,'public.fn_wheel_welcome_state(uuid)',$o$  RETURN jsonb_build_object(
    'ok', true,
    'enabled'$o$,$n$  RETURN public.fn_diamond_player_payload(jsonb_build_object(
    'ok', true,
    'enabled'$n$),
  (8,'public.fn_wheel_welcome_state(uuid)',$o$    'segments', v_segments);$o$,$n$    'segments', v_segments),v_host,v_kind);$n$),
  (9,'public.fn_wheel_bonus_start(uuid,uuid,text,boolean,text,bigint,integer,integer,integer)',
   $o$  IF a.game='plinko' THEN v_result:=public.fn_plinko_bonus_run($o$,
   $n$  IF EXISTS(SELECT 1 FROM public.diamond_sealed_awards t WHERE t.award_id=a.id) THEN
   SELECT * INTO a FROM public.wheel_bonus_awards WHERE id=a.id;
   v_result:=public.fn_diamond_sealed_play(a,p_commit_id,p_client_seed,p_denom);
  ELSIF a.game='plinko' THEN v_result:=public.fn_plinko_bonus_run($n$),
  (10,'public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)',$o$ RETURN jsonb_build_object('ok',true,'contract_version',2,$o$,
   $n$ -- A sealed game is quoted by its own terms, over the player's own balances and limits.
 IF EXISTS(SELECT 1 FROM public.diamond_sealed_awards t WHERE t.award_id=a.id) THEN
  v_state:=public.fn_diamond_strip_odds(v_state-ARRAY['crash_floor_cents','crash_return_ppm','cashout_floor_cents','prizes','pool'])||public.fn_diamond_sealed_quote(a); END IF;
 RETURN jsonb_build_object('ok',true,'contract_version',2,$n$),
  (11,'public.fn_wheel_bonus_guarantee(wheel_bonus_awards)',$o$THEN '{"wheel_contract_version":6}'::jsonb$o$,$n$THEN jsonb_build_object('wheel_contract_version',(s.receipt_v2->>'contract_version')::integer)$n$),
  (12,'public.fn_wheel_diamond_cards_pick(uuid,smallint)',$o$THEN '{"contract_version":6}'::jsonb$o$,$n$THEN jsonb_build_object('contract_version',(receipt_v2->>'contract_version')::integer)$n$),
  (13,'public.fn_crash_round_result(crash_rounds)',$o$'cashout_floor_cents',CASE WHEN r.payout_version>=5$o$,$n$'cashout_floor_cents',CASE WHEN r.payout_version>=8 THEN 150 WHEN r.payout_version>=5$n$),
  (14,'public.fn_crash_round_result(crash_rounds)',$o$'crash_floor_cents',CASE WHEN r.payout_version>=7$o$,$n$'crash_floor_cents',CASE WHEN r.payout_version>=8 THEN 150 WHEN r.payout_version>=7$n$),
  (15,'public.fn_crash_round_result(crash_rounds)',$o$'crash_return_ppm',CASE WHEN r.payout_version>=7$o$,$n$'crash_return_ppm',CASE WHEN r.payout_version>=8 THEN NULL WHEN r.payout_version>=7$n$),
  -- A pick took both wallets and then the wheel's pool; a spin takes the pool and then
  -- the wallets. Two players at one host could deadlock, under contract 6 as well. One order now.
  (18,'public.fn_wheel_diamond_cards_pick(uuid,smallint)',$o$ -- Same lock order as the spin: both wallets by id, then the pool.
$o$,$n$ -- The spin's own lock order: the wheel's pool, then both wallets by id.
 PERFORM 1 FROM public.wheel_pools WHERE host_id=a.host_id FOR UPDATE;
$n$),
  -- The contract 4 and 5 doors already refused a new paid spin. Once 7 is live they
  -- refuse a new free one too, so no old tab is dealt the retired free table.
  (19,'public.fn_wheel_spin_v2(uuid,uuid,text,bigint,text,uuid)',$o$ IF p_mode='paid' AND NOT EXISTS$o$,$n$ IF (p_mode='paid' OR public.fn_diamond_sealed_live()) AND NOT EXISTS$n$),
  (20,'public.fn_wheel_spin_v5(uuid,uuid,text,bigint,text,uuid)',$o$ IF p_mode='paid' AND NOT EXISTS$o$,$n$ IF (p_mode='paid' OR public.fn_diamond_sealed_live()) AND NOT EXISTS$n$),
  -- Every game page reads this one. Its return and spread are the operators' own.
  (21,'public.fn_diamond_game_state(uuid,text)',$o$  RETURN jsonb_build_object(
    'ok', true, 'available', cfg.enabled$o$,$n$  RETURN public.fn_diamond_player_payload(jsonb_build_object(
    'ok', true, 'available', cfg.enabled$n$),
  (22,'public.fn_diamond_game_state(uuid,text)',$o$    'frozen', v_frozen);
END$o$,$n$    'frozen', v_frozen),v_host,v_kind);
END$n$),
  -- The engine asks for a spin; the door deals the contract that is live. A horse's 25 is played as 24.
  (17,'public.fn_horse_diamond_spins(uuid,text,jsonb)',$o$      v_result := public.fn_wheel_spin_v6(
        (a->>'club_id')::uuid, (a->>'commit_id')::uuid, a->>'client_seed',
        (a->>'entry_diamonds')::bigint, COALESCE(a->>'mode', 'paid'),
        (a->>'bonus_ticket_id')::uuid);$o$,$n$      IF public.fn_diamond_sealed_live() THEN
      v_result := public.fn_wheel_spin_v7(
        (a->>'club_id')::uuid, (a->>'commit_id')::uuid, a->>'client_seed',
        (a->>'entry_diamonds')::bigint/2*2, COALESCE(a->>'mode', 'paid'),
        (a->>'bonus_ticket_id')::uuid);
      ELSE
      v_result := public.fn_wheel_spin_v6(
        (a->>'club_id')::uuid, (a->>'commit_id')::uuid, a->>'client_seed',
        (a->>'entry_diamonds')::bigint, COALESCE(a->>'mode', 'paid'),
        (a->>'bonus_ticket_id')::uuid);
      END IF;$n$)
 ) x(n,sig,old,new) ORDER BY n LOOP
  body:=pg_get_functiondef(to_regprocedure(item.sig));
  IF (length(body)-length(replace(body,item.old,'')))/length(item.old)<>1 THEN
   RAISE EXCEPTION 'Contract 7 door edit % does not match once',item.n; END IF;
  -- Two edits to one function are installed one after the other only when each is valid alone.
  IF item.n IN(1,3,5,7,21) THEN last_sig:=replace(body,item.old,item.new); CONTINUE; END IF;
  IF item.n IN(2,4,6,8,22) THEN body:=last_sig; END IF;
  EXECUTE replace(body,item.old,item.new);
 END LOOP;
END $doors$;

-- ── 10. What the owner reads ────────────────────────────────────────────────
CREATE FUNCTION public.fn_diamond_spin_returns(p_club_id uuid,p_days integer DEFAULT 14) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE h uuid; k text; today date:=(now() AT TIME ZONE 'America/Chicago')::date; n integer:=least(greatest(COALESCE(p_days,14),1),92); cfg public.wheel_configs;
BEGIN
 IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In First'); END IF;
 SELECT host_id,host_kind INTO h,k FROM public.fn_wheel_host(p_club_id);
 IF h IS NULL THEN RETURN jsonb_build_object('ok',false,'error','That Club Could Not Be Found'); END IF;
 IF NOT public.fn_wheel_can_operate(h,k,auth.uid()) THEN RETURN jsonb_build_object('ok',false,'error','Only The Host''s Owners And Admins Read This'); END IF;
 SELECT * INTO cfg FROM public.wheel_configs WHERE host_id=h;
 RETURN jsonb_build_object('ok',true,'today',today,'days',n,'contract_version',(SELECT contract_version FROM public.diamond_wheel_release WHERE singleton),
  'rows',(SELECT COALESCE(jsonb_agg(jsonb_build_object('day',d.day,'book',d.book,'component',d.component,'collected',round(d.collected/100,2),'paid',round(d.paid/100,2),'extra',round(d.extra/100,2),'rounds',d.rounds) ORDER BY d.day DESC,d.book,d.component),'[]')
   FROM public.diamond_spin_returns_daily d WHERE d.host_id=h AND d.day>today-n),
  'pool',(SELECT COALESCE(jsonb_agg(jsonb_build_object('component',q.component,'collected',round(q.collected/100,2),'paid',round(q.paid/100,2),'owed',round((q.owed+q.extra_reserved)/100,2),'top_ups_paid',round(q.extra_paid/100,2),
    'surplus',round((q.collected-q.paid-q.owed-q.extra_reserved)/100,2),'rounds',q.rounds) ORDER BY q.component),'[]') FROM public.diamond_spin_pool q WHERE q.host_id=h),
  'horse_daily_chip_cap',cfg.horse_daily_chip_cap,
  'free_budget_chips',cfg.welcome_budget_chips,'free_budget_days',cfg.welcome_budget_period_days);
END $$;
CREATE FUNCTION public.fn_diamond_spins_set_horse_cap(p_club_id uuid,p_chips numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE h uuid; k text;
BEGIN
 IF NOT public.fn_caller_session_is_live() THEN RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE='28000'; END IF;
 SELECT host_id,host_kind INTO h,k FROM public.fn_wheel_host(p_club_id);
 IF h IS NULL OR NOT public.fn_wheel_can_operate(h,k,auth.uid()) THEN RETURN jsonb_build_object('ok',false,'error','Only The Host''s Owners And Admins Set This'); END IF;
 IF p_chips IS NULL OR p_chips<0 OR p_chips>100000 OR p_chips<>round(p_chips,2) THEN RETURN jsonb_build_object('ok',false,'error','Choose A Chip Amount From 0 To 100,000'); END IF;
 UPDATE public.wheel_configs SET horse_daily_chip_cap=p_chips,updated_at=now(),updated_by=auth.uid() WHERE host_id=h;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','The Diamond Wheel Is Not Open Here'); END IF;
 RETURN jsonb_build_object('ok',true,'horse_daily_chip_cap',p_chips);
END $$;
-- Any contract 7 spin and its game, drawn again from the stored seeds.
CREATE FUNCTION public.fn_diamond_spin_proof(p_club_id uuid,p_spin_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE h uuid; k text; s public.wheel_spins; p public.diamond_sealed_spins; t public.diamond_sealed_awards; d record; good boolean; second integer; pr jsonb;
BEGIN
 SELECT host_id,host_kind INTO h,k FROM public.fn_wheel_host(p_club_id);
 IF auth.uid() IS NULL OR h IS NULL OR NOT public.fn_wheel_can_operate(h,k,auth.uid()) THEN RETURN jsonb_build_object('ok',false,'error','Only The Host''s Owners And Admins Read This'); END IF;
 SELECT * INTO s FROM public.wheel_spins WHERE id=p_spin_id AND host_id=h;
 SELECT * INTO p FROM public.diamond_sealed_spins WHERE spin_id=p_spin_id;
 IF s.id IS NULL OR p.spin_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','That Spin Could Not Be Found'); END IF;
 SELECT * INTO d FROM public.fn_diamond_sealed_wheel_draw(s.server_seed,s.client_seed,s.nonce,p.previous_ord,p.previous_super_game);
 second:=(s.receipt_v2#>>'{secondary,outcome,ord}')::integer;
 good:=d.ord=s.outcome_ord AND d.upgrade_ord IS NOT DISTINCT FROM second AND encode(extensions.digest(s.server_seed,'sha256'),'hex')=s.server_seed_hash;
 SELECT * INTO t FROM public.diamond_sealed_awards WHERE spin_id=p_spin_id;
 IF t.status='played' AND t.tier IS NOT NULL THEN pr:=t.proof;
  good:=good AND t.tier=public.fn_diamond_sealed_tier(t.game,public.fn_diamond_sealed_roll(pr->>'server_seed',(pr->>'client_seed')||':'||(pr->>'nonce')||':sealed:'||t.game)); END IF;
 RETURN jsonb_build_object('ok',true,'verified',good,'spin',jsonb_build_object('id',s.id,'outcome',s.outcome_ord,'book',p.book,'draw',p.proof),
  'game',CASE WHEN t.award_id IS NOT NULL THEN to_jsonb(t) END);
END $$;

-- ── 11. The history the panel opens with: contract 6, and free spins since it ─
-- The floor feed's own row for a sealed Plinko batch says what the batch paid
-- against its stake, so a big Plinko win can be shown like the other games'.
-- Every earlier batch keeps the NULL it always had. Column names and types are
-- unchanged, so its three readers are untouched.
DO $book$ BEGIN
 IF md5(regexp_replace(pg_get_viewdef('public.diamond_game_round_book'::regclass,true),'\s+','','g'))<>'cd9f9db4970b37162bb20bc6e77e4bff' THEN
  RAISE EXCEPTION 'The round book is not the one this was written against'; END IF;
END $book$;
CREATE OR REPLACE VIEW public.diamond_game_round_book WITH (security_invoker=true) AS
SELECT id,host_id,club_id,user_id,'plinko'::text AS game,bet_diamonds,bet_chips,payout_chips,created_at,created_at AS settled_at,'cashed'::text AS status,is_fixture,
  multiplier_cents::numeric AS multiplier_cents,table_version,capped AS constrained
 FROM public.plinko_drops
UNION ALL
SELECT id,host_id,club_id,user_id,'crash'::text,bet_diamonds,bet_chips,payout_chips,started_at,settled_at,status,is_fixture,cashout_cents::numeric,NULL::integer,false
 FROM public.crash_rounds
UNION ALL
SELECT id,host_id,club_id,user_id,game,bet_diamonds,bet_chips,payout_chips,created_at,settled_at,status,is_fixture,
  CASE WHEN status='cashed' THEN payout_chips/bet_chips*100 END,NULL::integer,false
 FROM public.diamond_choice_rounds
UNION ALL
SELECT id,host_id,club_id,user_id,game,total_diamonds,total_diamonds::numeric/(result->>'diamonds_per_chip')::integer,(result->>'payout_chips')::numeric,created_at,created_at,'cashed'::text,is_fixture,
  CASE WHEN result->>'payout_version'='5' THEN round((result->>'payout_chips')::numeric*(result->>'diamonds_per_chip')::integer*100/total_diamonds) END,
  (result->>'table_version')::integer,false
 FROM public.diamond_bonus_entries WHERE game='plinko' AND result IS NOT NULL;
REVOKE ALL ON public.diamond_game_round_book FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.diamond_game_round_book TO service_role;

DO $backfill$
DECLARE s record; b text;
BEGIN
 FOR s IN SELECT w.*,(w.created_at AT TIME ZONE 'America/Chicago')::date d,
   CASE WHEN w.outcome_kind='chips' THEN w.prize_value_chips WHEN w.outcome_kind='upgrade' AND w.receipt_v2#>>'{secondary,outcome,kind}'='chips' THEN (w.receipt_v2#>>'{secondary,outcome,amount}')::numeric END chips,
   a.game bonus_game,a.commit_id bonus_commit,a.result bonus_result,a.id bonus_id,a.status bonus_status
  FROM public.wheel_spins w LEFT JOIN public.wheel_bonus_awards a ON a.spin_id=w.id
  WHERE (w.receipt_v2->>'contract_version')::integer>=6 OR ((w.is_welcome OR w.bonus_ticket_id IS NOT NULL)
   AND w.created_at>=(SELECT min(created_at) FROM public.wheel_spins WHERE (receipt_v2->>'contract_version')::integer>=6)) LOOP
  b:=public.fn_diamond_spin_book_of(s.user_id,s.is_welcome,s.bonus_ticket_id,s.is_fixture);
  CONTINUE WHEN b IS NULL;
  PERFORM public.fn_diamond_spin_returns_collect(s.host_id,b,s.spin_price_diamonds,s.d);
  IF s.chips>0 THEN PERFORM public.fn_diamond_spin_returns_post(s.host_id,b,'wheel',0,s.chips*100,0,0,s.d); END IF;
  PERFORM public.fn_diamond_spin_returns_post(s.host_id,b,'wheel',0,c.paid_diamonds,0,0,(c.picked_at AT TIME ZONE 'America/Chicago')::date)
   FROM public.wheel_card_awards c WHERE c.spin_id=s.id AND c.status='picked';
  PERFORM public.fn_diamond_spin_returns_post(s.host_id,b,s.bonus_game,0,g.pay*100,0,1,(g.at AT TIME ZONE 'America/Chicago')::date) FROM (
   SELECT payout_chips pay,settled_at at FROM public.crash_rounds WHERE s.bonus_game='crash' AND commit_id=s.bonus_commit AND status<>'open'
   UNION ALL SELECT payout_chips,settled_at FROM public.diamond_choice_rounds WHERE s.bonus_game IN('crossing','mines') AND commit_id=s.bonus_commit AND status<>'open'
   UNION ALL SELECT (COALESCE(p.sealed_result,e.result)->>'payout_chips')::numeric,e.created_at FROM public.diamond_bonus_entries e LEFT JOIN public.wheel_plinko_sessions p ON p.commit_id=e.commit_id WHERE s.bonus_game='plinko' AND e.commit_id=s.bonus_commit AND e.result IS NOT NULL
   UNION ALL SELECT u.paid_chips,u.settled_at FROM public.diamond_spins_unplayed_settlements u WHERE u.kind='award' AND u.ref_id=s.bonus_id) g;
 END LOOP;
END $backfill$;

-- ── 12. Who may call what ───────────────────────────────────────────────────
DO $acl$
DECLARE f record;
BEGIN
 -- Everything new is internal except the four doors named here.
 FOR f IN SELECT p.oid::regprocedure sig,p.proname FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prokind='f' AND
  (p.proname LIKE 'fn\_diamond\_sealed\_%' OR p.proname LIKE 'fn\_diamond\_spin\_returns%' OR p.proname LIKE 'fn\_diamond\_spin\_pool\_%'
   OR p.proname IN('fn_diamond_spin_book_of','fn_diamond_strip_odds','fn_diamond_player_payload','fn_wheel_spin_v7_core','fn_wheel_spin_v7','fn_diamond_spins_set_horse_cap','fn_diamond_spin_proof')) LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.sig);
  IF f.proname IN('fn_diamond_spin_returns','fn_wheel_spin_v7','fn_diamond_spins_set_horse_cap','fn_diamond_spin_proof') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated',f.sig); END IF;
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.sig);
 END LOOP;
 -- The odds were callable by any signed-in player. Every caller is a definer door, which still can.
 FOR f IN SELECT p.oid::regprocedure sig FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname IN(
  'fn_wheel_v4_weights','fn_wheel_v5_weights','fn_wheel_v6_weights','fn_wheel_v4_follow_model','fn_wheel_v4_upgrade_weights','fn_wheel_v4_model','fn_wheel_v3_model','fn_wheel_v3_upgrade_model',
  'fn_wheel_v4_segments','fn_wheel_v5_segments','fn_wheel_v6_segments','fn_wheel_segments_audit','fn_plinko_table_audit','fn_diamond_spins_game_value','fn_diamond_spins_worst_played_return','fn_crash_return_ppm_v5','fn_crash_v7_terms','fn_crash_point_cents') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f.sig);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f.sig);
 END LOOP;
END $acl$;

-- The four doors, by name: signed-in callers only. Each one checks who is asking.
REVOKE ALL ON FUNCTION public.fn_wheel_spin_v7(uuid,uuid,text,bigint,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_wheel_spin_v7(uuid,uuid,text,bigint,text,uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_diamond_spin_returns(uuid,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spin_returns(uuid,integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_diamond_spins_set_horse_cap(uuid,numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spins_set_horse_cap(uuid,numeric) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_diamond_spin_proof(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spin_proof(uuid,uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.fn_diamond_spin_returns_track() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_wheel_spin_v7_core(uuid,uuid,text,bigint,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_wheel_spin_v7_core(uuid,uuid,text,bigint,text,uuid) TO service_role;

-- Every definer body runs once before this commits, as a signed-in stranger, and is undone.
-- @probe-for: public.fn_wheel_spin_v6_core
-- @probe-for: public.fn_wheel_spin_v7_core
-- @probe-for: public.fn_diamond_spin_returns
-- @probe-for: public.fn_diamond_spin_proof
-- @probe-for: public.fn_diamond_spins_set_horse_cap
DO $probe$
DECLARE nobody uuid:=gen_random_uuid(); r jsonb; refused boolean:=false;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',nobody::text,true),set_config('request.jwt.claims',jsonb_build_object('sub',nobody,'role','authenticated')::text,true);
 r:=public.fn_wheel_spin_v6_core(gen_random_uuid(),gen_random_uuid(),'probe',100,'paid',NULL);
 IF r->>'ok' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'contract 6 probe: %',r; END IF;
 r:=public.fn_wheel_spin_v7_core(gen_random_uuid(),gen_random_uuid(),'probe',100,'paid',NULL);
 IF r->>'ok' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'contract 7 probe: %',r; END IF;
 r:=public.fn_diamond_spin_returns(COALESCE((SELECT host_id FROM public.wheel_configs WHERE host_kind='club' LIMIT 1),gen_random_uuid()),14);
 IF r->>'ok' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a stranger read the returns'; END IF;
 r:=public.fn_diamond_spin_proof(COALESCE((SELECT host_id FROM public.wheel_configs WHERE host_kind='club' LIMIT 1),gen_random_uuid()),gen_random_uuid());
 IF r->>'ok' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'a stranger read a proof'; END IF;
 BEGIN
  r:=public.fn_diamond_spins_set_horse_cap(gen_random_uuid(),150); refused:=r->>'ok'='false';
 EXCEPTION WHEN invalid_authorization_specification THEN refused:=true; END;
 IF refused IS NOT TRUE THEN RAISE EXCEPTION 'a stranger set the horse limit'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM<>'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
 IF public.fn_diamond_sealed_worst_return()<=0.999 OR public.fn_diamond_sealed_worst_return()>0.99949 THEN RAISE EXCEPTION 'Contract 7 worst return moved: %',public.fn_diamond_sealed_worst_return(); END IF;
 IF (SELECT contract_version FROM public.diamond_wheel_release WHERE singleton)<>6 THEN RAISE EXCEPTION 'Contract 7 must install with the switch off'; END IF;
 IF public.fn_diamond_sealed_live() THEN RAISE EXCEPTION 'Contract 7 must install with the switch off'; END IF;
END $post$;
COMMIT;
