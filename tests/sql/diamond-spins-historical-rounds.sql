-- Every stored version of Crash, Donkey Cross and Mines still answers exactly
-- what production answered before contract 7, except that Crash no longer states
-- the return it was priced at, and an older Mines or Donkey Cross says what the
-- server checked and where its road ended. The rows and answers were read from production on
-- 2026-12-23 and carry no player.
\set ON_ERROR_STOP on
\set rows `cat "$DIAMOND_HISTORICAL_ROUNDS"`
SET timezone=UTC;
BEGIN;
CREATE TEMP TABLE golden AS SELECT * FROM jsonb_to_recordset(:'rows'::jsonb) x(t text,v integer,"row" jsonb,result jsonb);
DO $$
DECLARE bad text; n integer; versions integer; closed boolean;
BEGIN
 -- Once no odds are sent, Crash states no return; every other field stays as it was.
 closed:=to_regprocedure('public.fn_wheel_spin_record(wheel_spins)') IS NOT NULL;
 SELECT count(*),count(DISTINCT (t,v)),string_agg(t||' version '||COALESCE(v::text,'unversioned'),', ')
   FILTER (WHERE CASE WHEN closed AND t='crash' THEN result||'{"crash_return_ppm":null}' ELSE result END IS DISTINCT FROM answer) INTO n,versions,bad
 FROM (SELECT g.*,CASE t WHEN 'crash' THEN public.fn_crash_round_result(jsonb_populate_record(NULL::public.crash_rounds,"row"))-'server_now'
   -- those two words have their own proof: tests/sql/diamond-spins-older-rounds-checked.sql
   ELSE (SELECT CASE WHEN result#>'{proof,road_end}' IS NULL THEN c#-'{proof,road_end}' ELSE c END#-'{proof,checked}'
     FROM (SELECT public.fn_choice_result(jsonb_populate_record(NULL::public.diamond_choice_rounds,"row")) c) y) END answer FROM golden g) x;
 IF bad IS NOT NULL OR n<20 OR versions<12 THEN RAISE EXCEPTION 'A historical Diamond Spins round no longer replays: % (% rounds, % versions)',bad,n,versions; END IF;
 RAISE NOTICE 'PASS Historical Diamond Spins rounds: % rounds of % sealed versions answer byte for byte',n,versions;
END $$;
ROLLBACK;
