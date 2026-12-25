-- A wheel receipt is read, stripped and checked once, and answers what it always answered.
-- The receipts are production's, read on 2026-12-24, one of every contract and prize, with
-- every id replaced. Work is counted in function calls, so a slow machine changes nothing.
\set ON_ERROR_STOP on
\set receipts `cat "$DIAMOND_WHEEL_RECEIPTS"`
SET track_functions='all';
BEGIN;
CREATE TEMP TABLE kept AS SELECT row_number() OVER () n,r,jsonb_populate_record(NULL::public.wheel_spins,jsonb_build_object('receipt_v2',r,'segment_version',r->'segment_version')) s
 FROM jsonb_array_elements(:'receipts'::jsonb) r;
CREATE FUNCTION pg_temp.must(ok boolean,what text,seen text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: % %',what,COALESCE(left(seen,1500),''); END IF; END $$;
-- The two functions as they were until 2026-12-24, to answer beside the ones installed.
CREATE FUNCTION pg_temp.strip_was(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE jsonb_typeof(j)
  WHEN 'object' THEN (SELECT COALESCE(jsonb_object_agg(key,pg_temp.strip_was(value)),'{}'::jsonb) FROM jsonb_each(j)
   WHERE key<>ALL(ARRAY['weight','weights','weight_total','probability','eligible_ords','spec_rtp','realized_rtp','hit_rate','sd_chips','chip_share','diamond_share','house_share','crash_return_ppm']))
  WHEN 'array' THEN (SELECT COALESCE(jsonb_agg(pg_temp.strip_was(value) ORDER BY n),'[]'::jsonb) FROM jsonb_array_elements(j) WITH ORDINALITY x(value,n))
  ELSE j END $$;
CREATE FUNCTION pg_temp.result_was(s public.wheel_spins) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN r->>'contract_version'='7' THEN r ELSE
  (SELECT jsonb_set(CASE WHEN jsonb_typeof(o->'secondary')='object' THEN jsonb_set(o,'{secondary,fairness,checked}',c) ELSE o END,'{fairness,checked}',c)
   FROM (SELECT pg_temp.strip_was(r) o,to_jsonb(
     public.fn_wheel_draw_checked(r->'fairness',COALESCE(r->'segments',(SELECT jsonb_agg(jsonb_build_object('ord',g.ord,'weight',g.weight)) FROM public.wheel_segments g WHERE g.version=s.segment_version)),(r#>>'{outcome,ord}')::integer)
     AND (jsonb_typeof(r->'secondary') IS DISTINCT FROM 'object' OR public.fn_wheel_draw_checked(r#>'{secondary,fairness}',r#>'{secondary,segments}',(r#>>'{secondary,outcome,ord}')::integer))) c) x) END
 FROM (SELECT public.fn_wheel_spin_record(s) r) q $$;
CREATE FUNCTION pg_temp.calls(f text) RETURNS bigint LANGUAGE sql VOLATILE AS $$ SELECT COALESCE((SELECT calls FROM pg_stat_xact_user_functions WHERE funcid=f::regprocedure),0) $$;
-- Objects and arrays inside a receipt: the only places a key can hide.
CREATE FUNCTION pg_temp.places(j jsonb) RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM jsonb_path_query(j,'strict $.**') x WHERE jsonb_typeof(x) IN ('object','array') $$;
DO $$
DECLARE k record; got jsonb; was jsonb; a bigint; b bigint; d bigint; older integer:=0; most bigint:=0; j jsonb; i integer; shapes integer:=0;
BEGIN
 FOR k IN SELECT * FROM kept ORDER BY n LOOP
  a:=pg_temp.calls('public.fn_diamond_strip_odds(jsonb)'); b:=pg_temp.calls('public.fn_wheel_spin_record(wheel_spins)'); d:=pg_temp.calls('public.fn_wheel_draw_checked(jsonb,jsonb,integer)');
  got:=public.fn_wheel_spin_result(k.s);
  a:=pg_temp.calls('public.fn_diamond_strip_odds(jsonb)')-a; b:=pg_temp.calls('public.fn_wheel_spin_record(wheel_spins)')-b; d:=pg_temp.calls('public.fn_wheel_draw_checked(jsonb,jsonb,integer)')-d;
  was:=pg_temp.result_was(k.s);
  PERFORM pg_temp.must(got::text=was::text,'the receipt answers byte for byte what it did',got::text);
  PERFORM pg_temp.must(b=1,'the record is read once',b::text);
  IF k.r->>'contract_version'='7' THEN PERFORM pg_temp.must(a=0 AND d=0,'contract 7 is sent as it is',a||' '||d);
  ELSE older:=older+1; most:=greatest(most,a);
   PERFORM pg_temp.must(a<=pg_temp.places(k.r),'the stripping enters objects and arrays, once each',a||' calls for '||pg_temp.places(k.r));
   PERFORM pg_temp.must(d=CASE WHEN jsonb_typeof(k.r->'secondary')='object' THEN 2 ELSE 1 END,'each draw is checked once',d::text); END IF;
 END LOOP;
 PERFORM pg_temp.must(older>=20,'every older contract is among them',older::text);
 -- And for shapes no receipt has: nothing, scalars, nulls, empty and nested containers, a key at any depth.
 FOR i IN 1..4000 LOOP
  j:=to_jsonb((i*7919)%13);
  FOR a IN 1..1+i%6 LOOP
   j:=CASE (i/a+a*3)%7 WHEN 0 THEN jsonb_build_object('weight',j,'x',j) WHEN 1 THEN jsonb_build_array(j,null,'weight',1.50) WHEN 2 THEN jsonb_build_object('probability',1,'b',jsonb_build_array(),'c',j)
    WHEN 3 THEN jsonb_build_array(jsonb_build_object('house_share',2),j,jsonb_build_object()) WHEN 4 THEN jsonb_build_object('n',null,'Weight',3,'eligible_ords',j) WHEN 5 THEN jsonb_build_array() ELSE jsonb_build_object('z',j,'a',jsonb_build_object('weights',jsonb_build_array(1),'s','weight')) END;
  END LOOP;
  PERFORM pg_temp.must(public.fn_diamond_strip_odds(j)::text=pg_temp.strip_was(j)::text,'every shape is stripped alike',j::text); shapes:=shapes+1;
 END LOOP;
 FOREACH j IN ARRAY ARRAY['null','1','"weight"','{}','[]','[null]','{"weight":1}']::jsonb[] LOOP PERFORM pg_temp.must(public.fn_diamond_strip_odds(j) IS NOT DISTINCT FROM pg_temp.strip_was(j),'and so is '||j::text); END LOOP;
 PERFORM pg_temp.must(public.fn_diamond_strip_odds(NULL) IS NULL,'nothing stays nothing');
 RAISE NOTICE 'PASS Diamond Spins history reads fast: % older receipts byte for byte as before, each read, stripped and drawn once, at most % strips a receipt, % other shapes alike',older,most,shapes;
END $$;
ROLLBACK;
