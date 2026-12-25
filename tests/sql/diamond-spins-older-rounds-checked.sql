-- An older Mines or Donkey Cross round says `checked` only when the server drew, priced
-- and paid it again from its own seed, and says where its road ended. The rows are
-- production's, read on 2026-12-23, and carry no player. Everything rolls back.
\set ON_ERROR_STOP on
\set rows `cat "$DIAMOND_HISTORICAL_ROUNDS"`
BEGIN;
CREATE TEMP TABLE golden AS SELECT v,result,jsonb_populate_record(NULL::public.diamond_choice_rounds,"row") r
 FROM jsonb_to_recordset(:'rows'::jsonb) x(t text,v integer,"row" jsonb,result jsonb) WHERE t='choice';
CREATE FUNCTION pg_temp.must(ok boolean,what text,seen jsonb DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: % %',what,COALESCE(left(seen::text,1500),''); END IF; END $$;
-- Beside the two new words, every field is what production answered before them.
DO $$ BEGIN
 PERFORM pg_temp.must((SELECT bool_and(result=(CASE WHEN result#>'{proof,road_end}' IS NULL THEN j#-'{proof,road_end}' ELSE j END)#-'{proof,checked}')
  FROM (SELECT result,public.fn_choice_result(r) j FROM golden) x),'every older field is byte for byte what it was');
END $$;
-- A won game's guarantee lives with its award, which these rows do not carry. Their
-- own first prize states it: that game's ladder starts at the guarantee plus a twentieth.
CREATE TEMP TABLE funded AS SELECT (r).commit_id c,(r).prizes[1]-(r).bet_chips*.05 guarantee FROM golden
 WHERE v=9 OR (v=8 AND (r).prizes[1]>(r).bet_chips*1.05);
CREATE OR REPLACE FUNCTION public.fn_wheel_earned_prize_floor(p_commit uuid) RETURNS numeric LANGUAGE sql STABLE STRICT SET search_path=public,pg_temp AS $$ SELECT guarantee FROM funded WHERE c=p_commit $$;
DO $$
DECLARE g record; j jsonb; t public.diamond_choice_rounds; tries integer:=0; kinds integer; field text; ends integer; started timestamptz;
BEGIN
 FOR g IN SELECT * FROM golden LOOP
  j:=public.fn_choice_result(g.r);
  PERFORM pg_temp.must(j#>>'{proof,checked}'='true','version '||COALESCE(g.v::text,'none')||' '||(g.r).game||' '||(g.r).status||' is checked',j);
  PERFORM pg_temp.must(((g.r).game='crossing')=(j->'proof' ? 'road_end'),'only a road has an end',j);
  ends:=(j#>>'{proof,road_end}')::integer;
  PERFORM pg_temp.must((g.r).game='mines' OR CASE (g.r).status WHEN 'lost' THEN ends=cardinality((g.r).picked)-1 ELSE ends BETWEEN cardinality((g.r).picked) AND (g.r).max_steps END,'the road ends where the round says',j);
  PERFORM pg_temp.must(j::text !~ '"[a-z_]*(chance|probab|odds|weight|return|rtp|edge)[a-z_]*":','nothing priced is sent',j);
  -- `checked` is a reading, not a word: change any one thing the round rests on and it is false.
  FOREACH field IN ARRAY ARRAY['server_seed','server_seed_hash','client_seed','nonce','draw','picked','prizes','payout','status'] LOOP
   t:=g.r;
   CASE field WHEN 'server_seed' THEN t.server_seed:=md5('x')||md5('y'); WHEN 'server_seed_hash' THEN t.server_seed_hash:=md5('x')||md5('y');
    WHEN 'client_seed' THEN CONTINUE WHEN t.payout_version IN (6,7,8); t.client_seed:=t.client_seed||'x';
    WHEN 'nonce' THEN CONTINUE WHEN t.payout_version IN (6,7,8); t.nonce:=t.nonce+1;
    WHEN 'draw' THEN CONTINUE WHEN t.payout_version IN (6,7,8);
     IF t.game='mines' THEN t.mine_cells[1]:=(SELECT min(x) FROM generate_series(0,24) x WHERE x<>ALL(t.mine_cells) AND x<>ALL(t.picked)); ELSE t.road_roll:=CASE WHEN t.road_roll>0 THEN t.road_roll-1 ELSE 1 END; END IF;
    WHEN 'picked' THEN t.picked:=t.picked||t.picked[1];
    WHEN 'prizes' THEN t.prizes[t.max_steps]:=t.prizes[t.max_steps]+0.01; WHEN 'payout' THEN t.payout_chips:=t.payout_chips+0.01;
    ELSE t.status:=CASE t.status WHEN 'lost' THEN 'cashed' ELSE 'lost' END; END CASE;
   PERFORM pg_temp.must(public.fn_choice_result(t)#>>'{proof,checked}'='false','version '||COALESCE(g.v::text,'none')||' '||t.game||' with another '||field||' does not check',to_jsonb(t)); tries:=tries+1;
  END LOOP;
  t:=g.r; t.status:='open'; t.payout_chips:=0;
  PERFORM pg_temp.must(public.fn_choice_result(t)->'proof'='null','an open round reveals nothing',public.fn_choice_result(t));
  t:=g.r; t.payout_version:=CASE t.game WHEN 'mines' THEN 11 ELSE 10 END;
  PERFORM pg_temp.must(NOT public.fn_choice_result(t)->'proof' ?| ARRAY['checked','road_end'],'a sealed game answers as before',public.fn_choice_result(t));
 END LOOP;
 SELECT count(DISTINCT (v,(r).game)) INTO kinds FROM golden;
 PERFORM pg_temp.must(kinds>=8,'every older contract is among them',to_jsonb(kinds));
 PERFORM pg_temp.must(NOT has_function_privilege(ro,f,'EXECUTE'),ro||' cannot call '||f) FROM unnest(ARRAY['anon','authenticated']) ro,unnest(ARRAY['public.fn_choice_round_checked(diamond_choice_rounds)','public.fn_choice_road_end(diamond_choice_rounds)']) f;
 RAISE NOTICE 'PASS Older Mines and Donkey Cross rounds: % kinds checked from their seed, % altered rounds refused',kinds,tries;
END $$;
ROLLBACK;
