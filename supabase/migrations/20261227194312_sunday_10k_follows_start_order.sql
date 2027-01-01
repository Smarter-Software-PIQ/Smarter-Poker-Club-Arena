-- Owner 2026-12-27: the Sunday 10K inherited two priority flags from
-- its Nightly template and appeared above earlier starts. Clear both at
-- their source. The posted Dec 27 event was already unpinned before entry.
-- No change to start times, entries, payout terms or any other schedule.
-- periodic-work: none added.
-- @live-proof: EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id='dc9d3fa3-01df-4faa-b630-82b040eb40aa' AND active AND days_of_week=ARRAY[0] AND start_times_utc=ARRAY['12:00'] AND time_zone='America/Chicago' AND config @> '{"isFeatured":false,"midwayWeeklyTerms":{"is_pinned":false}}'::jsonb)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
DO $catalog$
DECLARE
  series constant uuid := 'dc9d3fa3-01df-4faa-b630-82b040eb40aa';
  midway constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_catalog jsonb := public.fn_ca_midway_weekly_catalog();
  idx integer;
  prior jsonb;
  revised jsonb;
  posted jsonb;
BEGIN
  SELECT ord - 1, e INTO STRICT idx, prior
    FROM jsonb_array_elements(v_catalog) WITH ORDINALITY t(e, ord)
   WHERE e->>'id'=series::text;
  IF (prior @> jsonb_build_object('club_id',midway,'union_id',midway,'active',true,
        'name','Sunday 10K Rebuy + Add-On (NLH)','time_zone','America/Chicago',
        'config','{"buyIn":25,"guaranteedPrize":10000,"isFeatured":true,"midwayWeeklyTerms":{"is_pinned":true}}'::jsonb)
      AND prior->'days_of_week'='[0]'::jsonb AND prior->'start_times_utc'='["12:00"]'::jsonb) IS NOT TRUE THEN
    RAISE EXCEPTION 'SUNDAY_10K_PRIORITY_PREIMAGE_CHANGED';
  END IF;
  revised := jsonb_set(jsonb_set(prior,'{config,isFeatured}','false',false),
                       '{config,midwayWeeklyTerms,is_pinned}','false',false);
  v_catalog := jsonb_set(v_catalog,ARRAY[idx::text],revised,false);
  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
    RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'public'
    AS %L
  $ddl$, format('SELECT %L::jsonb', v_catalog::text));
  IF public.fn_ca_midway_weekly_catalog() IS DISTINCT FROM v_catalog THEN
    RAISE EXCEPTION 'SUNDAY_10K_PRIORITY_CATALOG_MISMATCH';
  END IF;

  -- The existing board trigger projects the catalog. Rehearsal has no rows.
  UPDATE public.tournament_schedules s SET updated_at=clock_timestamp()
   WHERE s.id=series AND s.union_id=midway AND to_jsonb(s) @> prior AND s.config=prior->'config'
   RETURNING to_jsonb(s) INTO posted;
  IF posted IS NULL THEN
    IF EXISTS (SELECT FROM public.tournament_schedules WHERE union_id=midway OR id=series) THEN
      RAISE EXCEPTION 'SUNDAY_10K_PRIORITY_BOARD_DRIFT';
    END IF;
  ELSIF (posted @> revised AND posted->'config'=revised->'config') IS NOT TRUE THEN
    RAISE EXCEPTION 'SUNDAY_10K_PRIORITY_BOARD_MISMATCH';
  END IF;

  IF (SELECT jsonb_object_agg(f.target, f.starts)
        FROM (SELECT e->'config'->>'satelliteTargetName' AS target,
                     sum(jsonb_array_length(e->'start_times_utc')) AS starts
                FROM jsonb_array_elements(v_catalog) e
               WHERE (e->>'active')::boolean AND e->'config'->>'type' = 'satellite'
                 AND e->'days_of_week' = '[0,1,2,3,4,5,6]'::jsonb
               GROUP BY 1) f)
       IS DISTINCT FROM '{"Nightly 35K (NLH)": 12, "Sunday 200 Deep Stack": 2, "100 Chip Mystery Bounty (NLH)": 12}'::jsonb
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'active')::boolean AND (e->'config'->>'type' = 'satellite' OR e->>'name' ILIKE '%satellite%')) <> 6
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'active')::boolean
            AND e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')) <> 2 THEN
    RAISE EXCEPTION 'MIDWAY_SATELLITES_FEED_THREE_EVENTS';
  END IF;

END $catalog$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog() TO service_role;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
BEGIN
  IF NOT EXISTS (
    SELECT FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
     WHERE e->>'id'='dc9d3fa3-01df-4faa-b630-82b040eb40aa'
       AND e->'config'->'isFeatured'='false'::jsonb
       AND e->'config'->'midwayWeeklyTerms'->'is_pinned'='false'::jsonb
       AND e->'days_of_week'='[0]'::jsonb AND e->'start_times_utc'='["12:00"]'::jsonb
  ) THEN RAISE EXCEPTION 'SUNDAY_10K_STILL_PINNED'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
