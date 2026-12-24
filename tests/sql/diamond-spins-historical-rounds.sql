-- Every stored version of Crash, Donkey Cross and Mines still answers exactly
-- what production answered before contract 7. The rows and answers were read
-- from production on 2026-12-23 and carry no player.
\set ON_ERROR_STOP on
\set rows `cat "$DIAMOND_HISTORICAL_ROUNDS"`
SET timezone=UTC;
BEGIN;
CREATE TEMP TABLE golden AS SELECT * FROM jsonb_to_recordset(:'rows'::jsonb) x(t text,v integer,"row" jsonb,result jsonb);
DO $$
DECLARE bad text; n integer; versions integer;
BEGIN
 SELECT count(*),count(DISTINCT (t,v)),string_agg(t||' version '||COALESCE(v::text,'unversioned'),', ') FILTER (WHERE result IS DISTINCT FROM CASE t
   WHEN 'crash' THEN public.fn_crash_round_result(jsonb_populate_record(NULL::public.crash_rounds,"row"))-'server_now'
   ELSE public.fn_choice_result(jsonb_populate_record(NULL::public.diamond_choice_rounds,"row")) END) INTO n,versions,bad FROM golden;
 IF bad IS NOT NULL OR n<20 OR versions<12 THEN RAISE EXCEPTION 'A historical Diamond Spins round no longer replays: % (% rounds, % versions)',bad,n,versions; END IF;
 RAISE NOTICE 'PASS Historical Diamond Spins rounds: % rounds of % sealed versions answer byte for byte',n,versions;
END $$;
ROLLBACK;
