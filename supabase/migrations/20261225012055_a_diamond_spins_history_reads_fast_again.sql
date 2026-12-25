-- A player's Diamond Spins history reads fast again, and says exactly what it said.
--
-- WHY. Since 20261224113124 every older receipt leaves without its odds and says it was
-- checked. That took about 13 to 29 ms a receipt, so the 25 a page asks for went from 7 ms
-- to 334 ms for a player with a long history. Two costs multiplied:
--  * fn_wheel_spin_result was one SQL statement. The planner writes a subquery's expression
--    out wherever its result is used, so each receipt was read, stripped and drawn again
--    two or three times over.
--  * fn_diamond_strip_odds called itself for every value, down to each number and word.
--
-- WHAT. The receipt is read, stripped and checked once each, in steps. The stripping enters
-- objects and arrays only and drops the keys of an object in one operation. Both answer the
-- same bytes: this file compares old and new on production's own receipts before it commits.
-- No stored row, grant, rule or caller changes.
--
-- @live-proof: (SELECT prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql') FROM pg_proc WHERE oid='public.fn_wheel_spin_result(wheel_spins)'::regprocedure)
-- @live-proof: NOT has_function_privilege('authenticated','public.fn_diamond_strip_odds(jsonb)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='10s';

-- The two functions as they are, kept for this transaction so that old can answer beside new.
DO $old$
DECLARE item record; body text;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  ('public.fn_diamond_strip_odds(jsonb)','6c62fca9b8cc34bc00762f7900a84965'),
  ('public.fn_wheel_spin_result(wheel_spins)','054ccd59993b9555f31b99ecaea71b99')) v(sig,before) LOOP
  body:=pg_get_functiondef(item.sig::regprocedure);
  IF md5(body)<>item.before THEN RAISE EXCEPTION 'preimage: % is not the text read on 2026-12-24 (md5 %)',item.sig,md5(body); END IF;
  EXECUTE replace(replace(body,'public.fn_diamond_strip_odds(','pg_temp.fn_diamond_strip_odds('),'public.fn_wheel_spin_result(','pg_temp.fn_wheel_spin_result(');
 END LOOP;
END $old$;

CREATE OR REPLACE FUNCTION public.fn_diamond_strip_odds(j jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=public AS $$
DECLARE o jsonb:=j;
 odds constant text[]:='{weight,weights,weight_total,probability,eligible_ords,spec_rtp,realized_rtp,hit_rate,sd_chips,chip_share,diamond_share,house_share,crash_return_ppm}';
BEGIN
 -- Only an object or an array can hold a key, so nothing else is entered, and one
 -- that holds neither is finished in a single step.
 IF jsonb_typeof(j)='object' THEN
  o:=j-odds;
  IF jsonb_path_exists(o,'strict $.* ? (@.type()=="object"||@.type()=="array")') THEN
   o:=o||(SELECT jsonb_object_agg(key,public.fn_diamond_strip_odds(value)) FROM jsonb_each(o) WHERE jsonb_typeof(value) IN ('object','array')); END IF;
 ELSIF jsonb_typeof(j)='array' AND jsonb_path_exists(j,'strict $[*] ? (@.type()=="object"||@.type()=="array")') THEN
  SELECT jsonb_agg(CASE WHEN jsonb_typeof(value)='object' AND NOT jsonb_path_exists(value,'strict $.* ? (@.type()=="object"||@.type()=="array")') THEN value-odds
    WHEN jsonb_typeof(value) IN ('object','array') THEN public.fn_diamond_strip_odds(value) ELSE value END ORDER BY n) INTO o FROM jsonb_array_elements(j) WITH ORDINALITY x(value,n);
 END IF;
 RETURN o;
END $$;

CREATE OR REPLACE FUNCTION public.fn_wheel_spin_result(s wheel_spins) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path TO 'public' AS $function$
DECLARE r jsonb:=public.fn_wheel_spin_record(s); o jsonb; c jsonb;
BEGIN
 IF r->>'contract_version'='7' THEN RETURN r; END IF;
 o:=public.fn_diamond_strip_odds(r);
 c:=to_jsonb(public.fn_wheel_draw_checked(r->'fairness',COALESCE(r->'segments',(SELECT jsonb_agg(jsonb_build_object('ord',g.ord,'weight',g.weight)) FROM public.wheel_segments g WHERE g.version=s.segment_version)),(r#>>'{outcome,ord}')::integer)
  AND (jsonb_typeof(r->'secondary') IS DISTINCT FROM 'object' OR public.fn_wheel_draw_checked(r#>'{secondary,fairness}',r#>'{secondary,segments}',(r#>>'{secondary,outcome,ord}')::integer)));
 IF jsonb_typeof(o->'secondary')='object' THEN o:=jsonb_set(o,'{secondary,fairness,checked}',c); END IF;
 RETURN jsonb_set(o,'{fairness,checked}',c);
END $function$;

DO $post$
DECLARE item record;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  -- (function, the text read on production before, the text tested)
  ('public.fn_diamond_strip_odds(jsonb)','6c62fca9b8cc34bc00762f7900a84965','ca0fb107db579817a6d30ad58692c846'),
  ('public.fn_wheel_spin_result(wheel_spins)','054ccd59993b9555f31b99ecaea71b99','3557645ef1423fab2601e2584b328f64')) v(sig,before,after) LOOP
  IF md5(pg_get_functiondef(item.sig::regprocedure)) IS DISTINCT FROM item.after THEN
   RAISE EXCEPTION 'postimage: % is not the text that was tested (md5 %)',item.sig,md5(pg_get_functiondef(item.sig::regprocedure)); END IF;
 END LOOP;
END $post$;

-- @probe-for: public.fn_wheel_spin_result
-- @probe-for: public.fn_diamond_strip_odds
DO $probe$
DECLARE n bigint; bad bigint;
BEGIN
 -- The oldest and newest receipt of every contract and prize, old answer beside new.
 SELECT count(*),count(*) FILTER (WHERE pg_temp.fn_wheel_spin_result(s)::text IS DISTINCT FROM public.fn_wheel_spin_result(s)::text) INTO n,bad
 FROM public.wheel_spins s JOIN (
   SELECT unnest(array[(array_agg(id ORDER BY created_at))[1],(array_agg(id ORDER BY created_at DESC))[1]]) id FROM public.wheel_spins GROUP BY receipt_v2->>'contract_version',outcome_kind) k USING(id);
 IF bad>0 THEN RAISE EXCEPTION '% of % sampled receipts would answer differently',bad,n USING ERRCODE='P0004'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM<>'probe-unwind' THEN RAISE; END IF;
END $probe$;
DROP FUNCTION pg_temp.fn_wheel_spin_result(wheel_spins);
DROP FUNCTION pg_temp.fn_diamond_strip_odds(jsonb);
COMMIT;
