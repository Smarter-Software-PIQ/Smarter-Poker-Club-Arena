-- Owner 2026-12-20: include Sunday at the existing 7 PM Central start.
-- The same series, terms and spawn key scheme serve all seven local dates.
-- The board trigger materializes the catalog. The normal scheduler books today.
-- periodic-work: none added.
-- @live-proof: EXISTS (SELECT 1 FROM public.tournament_schedules s WHERE s.id = '099ac5a4-c866-4acb-917c-31337bf468b1'::uuid AND s.active AND s.name = 'Nightly 35K (NLH)' AND s.days_of_week = ARRAY[0,1,2,3,4,5,6] AND s.start_times_utc = ARRAY['19:00'] AND s.time_zone = 'America/Chicago' AND (s.config->>'buyIn')::numeric = 35 AND (s.config->>'guaranteedPrize')::numeric = 35000)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $catalog$
DECLARE
  nightly constant uuid := '099ac5a4-c866-4acb-917c-31337bf468b1';
  midway constant uuid := 'fade0000-0000-0000-0000-000000000001';
  catalog jsonb := public.fn_ca_midway_weekly_catalog();
  idx integer;
  original jsonb;
  materialized jsonb;
BEGIN
  SELECT ord - 1, e INTO STRICT idx, original
    FROM jsonb_array_elements(catalog) WITH ORDINALITY t(e, ord)
   WHERE e->>'id' = nightly::text;

  IF (original @> jsonb_build_object('club_id', midway, 'union_id', midway,
        'active', true, 'name', 'Nightly 35K (NLH)', 'time_zone', 'America/Chicago',
        'config', '{"buyIn":35,"guaranteedPrize":35000,"midwayWeeklyTerms":{"buy_in_amount":31.5,"buy_in_fee":3.5,"guaranteed_prize":35000}}'::jsonb)
      AND original->'days_of_week' = '[1,2,3,4,5,6]'::jsonb
      AND original->'start_times_utc' = '["19:00"]'::jsonb) IS NOT TRUE THEN
    RAISE EXCEPTION 'NIGHTLY_35K_PREIMAGE_CHANGED';
  END IF;

  catalog := jsonb_set(catalog, ARRAY[idx::text, 'days_of_week'], '[0,1,2,3,4,5,6]'::jsonb, false);
  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
    RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'public'
    AS %L
  $ddl$, format('SELECT %L::jsonb', catalog::text));

  IF public.fn_ca_midway_weekly_catalog() IS DISTINCT FROM catalog THEN
    RAISE EXCEPTION 'NIGHTLY_35K_CATALOG_MISMATCH';
  END IF;

  UPDATE public.tournament_schedules s
     SET updated_at = clock_timestamp()
   WHERE s.id = nightly AND s.union_id = midway AND to_jsonb(s) @> original
     AND s.days_of_week = ARRAY[1,2,3,4,5,6]
   RETURNING to_jsonb(s) INTO materialized;
  -- The schema-only rehearsal has no board rows.
  IF materialized IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE union_id = midway OR id = nightly) THEN
      RAISE EXCEPTION 'NIGHTLY_35K_BOARD_DRIFT';
    END IF;
  ELSIF NOT (materialized @> (catalog->idx)) OR materialized->'days_of_week' IS DISTINCT FROM catalog->idx->'days_of_week' THEN
    RAISE EXCEPTION 'NIGHTLY_35K_BOARD_MISMATCH';
  END IF;

  -- MIDWAY_SATELLITES_FEED_THREE_EVENTS (owner 2026-12-18): the Nightly 35K,
  -- the Sunday 200 and the daily 100 chip mystery bounty each have their
  -- feeders on every day, and no other event has any.
  IF (SELECT jsonb_object_agg(f.target, f.starts)
        FROM (SELECT e->'config'->>'satelliteTargetName' AS target,
                     sum(jsonb_array_length(e->'start_times_utc')) AS starts
                FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
               WHERE (e->>'active')::boolean AND e->'config'->>'type' = 'satellite'
                 AND jsonb_array_length(e->'days_of_week') = 7
               GROUP BY 1) f)
       IS DISTINCT FROM '{"Nightly 35K (NLH)": 12, "Sunday 200 Deep Stack": 4, "100 Chip Mystery Bounty - 20K GTD (NLH)": 12}'::jsonb
     OR (SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
          WHERE (e->>'active')::boolean AND (e->'config'->>'type' = 'satellite' OR e->>'name' ILIKE '%satellite%')) <> 8
     OR (SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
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
    SELECT 1 FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
     WHERE e->>'id' = '099ac5a4-c866-4acb-917c-31337bf468b1' AND e->'days_of_week' = '[0,1,2,3,4,5,6]'::jsonb
  ) THEN RAISE EXCEPTION 'NIGHTLY_35K_SUNDAY_MISSING'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
