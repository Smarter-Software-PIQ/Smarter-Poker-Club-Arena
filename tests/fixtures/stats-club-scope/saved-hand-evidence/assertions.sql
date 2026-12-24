-- Every one of the 32 evidence kinds, alone and in mixed sets, whole and clipped to a range.
CREATE TEMP TABLE cases AS
WITH hand AS (SELECT n,n&31 kind,jsonb_build_object('hand_id',t_hand(n),'is_cash',n&16>0,
   'bets',CASE WHEN n&8>0 THEN n%5 END,'calls',CASE WHEN n&8>0 THEN 1 END) j FROM generate_series(0,3199) n)
SELECT 'kind '||kind name,jsonb_agg(j) hands FROM hand GROUP BY kind
UNION ALL SELECT 'every '||step,jsonb_agg(j) FROM hand,unnest(ARRAY[1,3,7]) step WHERE n%step=0 GROUP BY step
UNION ALL SELECT 'saved only',jsonb_agg(j) FROM hand WHERE n&3=3
UNION ALL SELECT 'nothing',NULL;
DO $$ DECLARE r record; a jsonb; b jsonb; seen integer:=0; BEGIN
  FOR r IN SELECT name,hands,f,t FROM cases,(VALUES(NULL::timestamptz,NULL::timestamptz),('2026-10-29 06:00Z','2026-10-30 01:00Z')) w(f,t) LOOP
    a:=public.coverage_before('20000000-0000-0000-0000-000000000001',r.hands,r.f,r.t);
    b:=public.ca_player_recorded_hand_coverage('20000000-0000-0000-0000-000000000001',r.hands,r.f,r.t);
    IF a IS DISTINCT FROM b THEN RAISE EXCEPTION 'answer changed for %: % became %',r.name,a,b; END IF;
    seen:=seen+1;
  END LOOP;
  IF seen<>74 THEN RAISE EXCEPTION 'compared % sets, not 74',seen; END IF;
  -- The sets are not all empty answers.
  b:=public.ca_player_recorded_hand_coverage('20000000-0000-0000-0000-000000000001',(SELECT hands FROM cases WHERE name='saved only'));
  IF (b->>'aggression_factor')::numeric<=0 OR (b->>'hours_played')::numeric<=0 THEN RAISE EXCEPTION 'the saved set proves nothing: %',b; END IF;
END $$;
-- Hands whose evidence is saved open no hand record at all; the old reader opened every one.
CREATE FUNCTION pg_temp.opened(f text) RETURNS bigint LANGUAGE plpgsql AS $$ DECLARE a bigint; b bigint; BEGIN
  SELECT coalesce(idx_tup_fetch,0)+coalesce(seq_tup_read,0) INTO a FROM pg_stat_xact_all_tables WHERE relid='public.hand_history'::regclass;
  EXECUTE format('SELECT public.%I($1,(SELECT hands FROM cases WHERE name=''saved only''),NULL,NULL)',f) USING '20000000-0000-0000-0000-000000000001'::uuid;
  SELECT coalesce(idx_tup_fetch,0)+coalesce(seq_tup_read,0) INTO b FROM pg_stat_xact_all_tables WHERE relid='public.hand_history'::regclass;
  RETURN b-a; END $$;
BEGIN; SET LOCAL enable_seqscan=off; SET LOCAL enable_hashjoin=off; SET LOCAL enable_mergejoin=off;
DO $$ DECLARE n bigint; BEGIN
  n:=pg_temp.opened('ca_player_recorded_hand_coverage');
  IF n<>0 THEN RAISE EXCEPTION 'saved hands still opened % hand records',n; END IF;
  n:=pg_temp.opened('coverage_before');
  IF n<400 THEN RAISE EXCEPTION 'the old reader opened only % hand records, so this proves nothing',n; END IF;
END $$;
ROLLBACK;
DO $$ BEGIN
  IF has_function_privilege('authenticated','public.ca_player_recorded_hand_coverage(uuid,jsonb,timestamptz,timestamptz)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.ca_player_recorded_hand_coverage(uuid,jsonb,timestamptz,timestamptz)','EXECUTE')
  THEN RAISE EXCEPTION 'grants changed'; END IF;
END $$;
