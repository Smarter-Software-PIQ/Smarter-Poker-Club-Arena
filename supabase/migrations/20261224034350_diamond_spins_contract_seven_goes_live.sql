-- Diamond Spins contract 7 goes live (owner approval 2026-12-23: "yes switch them").
--
-- Everything contract 7 needs was installed switched off by 20261223102051 and
-- the pages that show it are published. This file moves the one release row from
-- 6 to 7 and nothing else. From its commit a new spin, paid, free or a horse's,
-- is dealt contract 7. A game already won is unaffected: what a game is played
-- under is decided by its own award, so a contract 6 prize finishes under 6.
--
-- THE WAY BACK is scripts/ops/diamond-spins-contract-seven-rollback.sql. It
-- returns the row to 6; a contract 7 prize already won still plays and pays by
-- its own sealed record (tests/sql/diamond-spins-contract-seven.sql, steps 12-13).
--
-- @live-proof: (SELECT enabled AND contract_version>=7 FROM public.diamond_wheel_release WHERE singleton)
-- @live-proof: public.fn_diamond_sealed_live() AND public.fn_diamond_sealed_worst_return()<=1
-- @rehearsal-schema-only-exempt: reads the live release row and the 39 approved prize rows and refuses without them; a schema-only restore holds neither, so it refuses there by design
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='10s';

DO $go$
DECLARE item record; moved integer;
BEGIN
 -- What was reviewed and tested is what is about to deal. This file edits none of
 -- them, so each is declared to leave as it came.
 FOR item IN SELECT * FROM (VALUES
  ('public.fn_wheel_spin_v7(uuid,uuid,text,bigint,text,uuid)','5ee27398384cc60e47e4c5d8abff3c46','5ee27398384cc60e47e4c5d8abff3c46'),
  ('public.fn_wheel_spin_v7_core(uuid,uuid,text,bigint,text,uuid)','64318dcfee818f99e98a3cef53e01654','64318dcfee818f99e98a3cef53e01654'),
  ('public.fn_wheel_spin_v6(uuid,uuid,text,bigint,text,uuid)','2818d0a8a2ec5382809a1a2297e3ec05','2818d0a8a2ec5382809a1a2297e3ec05'),
  ('public.fn_wheel_state_v2(uuid,bigint)','7a922f5ac9e0acfe31f803e0cebe521d','7a922f5ac9e0acfe31f803e0cebe521d'),
  ('public.fn_wheel_bonus_start(uuid,uuid,text,boolean,text,bigint,integer,integer,integer)','c5abbf8c81ec5141f508d30a7aaa9963','c5abbf8c81ec5141f508d30a7aaa9963'),
  ('public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)','e7f331c7145bf2984d301f711ba106ec','e7f331c7145bf2984d301f711ba106ec'),
  ('public.fn_diamond_sealed_live()','bfc710d84df9cff7ed58a41c3b53bd34','bfc710d84df9cff7ed58a41c3b53bd34'),
  ('public.fn_diamond_sealed_play(wheel_bonus_awards,uuid,text,bigint)','453e7d5e9f066ffef63edb1d5a16e28a','453e7d5e9f066ffef63edb1d5a16e28a'),
  ('public.fn_diamond_sealed_state(jsonb,uuid,bigint)','7b93fde6cecd1327f3318ba3bbb111fd','7b93fde6cecd1327f3318ba3bbb111fd'),
  ('public.fn_diamond_spin_pool_available(uuid,text)','8c8e42c03d8eb55faafae4356d6cd965','8c8e42c03d8eb55faafae4356d6cd965'),
  ('public.fn_diamond_spin_returns_track()','9c1f84dc9a2d856c3ad7ef2857aaddde','9c1f84dc9a2d856c3ad7ef2857aaddde'),
  ('public.fn_horse_diamond_spins(uuid,text,jsonb)','29ba06078d57f801732efdf3da02c2a9','29ba06078d57f801732efdf3da02c2a9')) v(sig,before,after) LOOP
  IF to_regprocedure(item.sig) IS NULL OR md5(pg_get_functiondef(to_regprocedure(item.sig))) IS DISTINCT FROM item.before THEN
   RAISE EXCEPTION 'preimage: % is not the text that was tested; read it again before going live',item.sig; END IF;
 END LOOP;
 IF (SELECT md5(string_agg(concat_ws(':',contract,game,tier,weight,base_cents,full_cents),',' ORDER BY contract,game,tier)) FROM public.diamond_sealed_tiers)
   IS DISTINCT FROM 'f9917041af2c331d088e32bca4a6d36f' THEN RAISE EXCEPTION 'preimage: the prize tables are not the ones the owner approved'; END IF;
 IF public.fn_diamond_sealed_worst_return()>1 THEN RAISE EXCEPTION 'preimage: contract 7 would return more than it takes in'; END IF;
 IF has_function_privilege('authenticated','public.fn_wheel_spin_v7(uuid,uuid,text,bigint,text,uuid)','EXECUTE') IS NOT TRUE THEN
  RAISE EXCEPTION 'preimage: a player could not call the contract 7 door'; END IF;
 -- A waiting prize plays by its own record. A contract 7 prize with no sealed
 -- record, or a sealed record on an earlier spin, would play under the wrong one.
 IF EXISTS(SELECT 1 FROM public.wheel_bonus_awards a JOIN public.wheel_spins w ON w.id=a.spin_id LEFT JOIN public.diamond_sealed_awards t ON t.award_id=a.id
   WHERE a.status='pending' AND (w.receipt_v2->>'contract_version' IS NOT DISTINCT FROM '7')<>(t.award_id IS NOT NULL)) THEN
  RAISE EXCEPTION 'preimage: a waiting prize does not match the contract that dealt it'; END IF;

 UPDATE public.diamond_wheel_release SET contract_version=7 WHERE singleton AND enabled AND contract_version=6;
 GET DIAGNOSTICS moved=ROW_COUNT;
 IF moved<>1 THEN RAISE EXCEPTION 'preimage: the release is not enabled on contract 6'; END IF;
 IF NOT public.fn_diamond_sealed_live() THEN RAISE EXCEPTION 'contract 7 did not go live'; END IF;
END $go$;
COMMIT;
