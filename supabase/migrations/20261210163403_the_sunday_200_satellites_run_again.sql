-- THE SUNDAY 200 SATELLITES RUN AGAIN (2026-12-10).
--
-- Owner, 2026-12-10 10:33 Chicago: the Sunday 200 satellites are the only
-- satellites that run. Restores the four Sunday Deep Stack satellite series
-- retired by 20261208074455, terms unchanged, every day:
--   b0b18d55 Sunday Deep Stack Satellite 25 at 11:15 AM
--   048f4390 Sunday Deep Stack Satellite 30 at 1:15 PM
--   e7ffa8ec Sunday Deep Stack Satellite 30 at 5:45 PM
--   ef80591d Sunday Deep Stack Satellite 30 at 8:15 PM
-- Every other satellite stays retired. Postimage: 20 series, 102 weekly
-- starts, 170,250 weekly advertised guarantees (satellites carry none).
--
-- periodic-work: none added.
-- @live-proof: (SELECT count(*) = 20 AND sum(cardinality(s.days_of_week) * cardinality(s.start_times_utc)) = 102 FROM public.tournament_schedules s WHERE s.active AND s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $catalog$
DECLARE
  v_projected jsonb;
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_midway_weekly_catalog()'::regprocedure))
     IS DISTINCT FROM 'ea38585bb7222357cc33764df59ea389' THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED';
  END IF;

  SELECT jsonb_agg(
           CASE WHEN e->>'id' IN ('b0b18d55-26de-428c-a016-6963e67433fe',
                                  '048f4390-509c-4485-aa6d-cba7ce9960f5',
                                  'e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4',
                                  'ef80591d-882c-4f10-ac25-43218fa2a865')
                THEN jsonb_set(e, '{active}', 'true'::jsonb, true)
                ELSE e END
           ORDER BY ord)
    INTO v_projected
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) WITH ORDINALITY AS t(e, ord);

  IF v_projected IS NULL OR jsonb_array_length(v_projected) <> 145 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PROJECTION_FAILED';
  END IF;

  EXECUTE $create_fn$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
     RETURNS jsonb
     LANGUAGE sql
     STABLE
     SET search_path TO 'pg_catalog', 'public'
    AS $function$
      SELECT $midway_cat$
  $create_fn$ || v_projected::text || $create_fn_end$
      $midway_cat$::jsonb;
    $function$;
  $create_fn_end$;
END
$catalog$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog() TO service_role;

WITH cat AS (
  SELECT (e->>'id')::uuid AS id, (e->>'active')::boolean AS active
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
)
UPDATE public.tournament_schedules s
   SET updated_at = clock_timestamp()
  FROM cat c
 WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
   AND s.id = c.id
   AND s.id IN ('b0b18d55-26de-428c-a016-6963e67433fe'::uuid, '048f4390-509c-4485-aa6d-cba7ce9960f5'::uuid,
                'e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4'::uuid, 'ef80591d-882c-4f10-ac25-43218fa2a865'::uuid)
   AND s.active IS DISTINCT FROM c.active;

DO $verify$
DECLARE
  v_n integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*),
         coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc)), 0),
         coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc) * coalesce((config->>'guaranteedPrize')::numeric, 0)), 0)
    INTO v_n, v_starts, v_gtd
    FROM public.tournament_schedules
   WHERE active AND union_id = 'fade0000-0000-0000-0000-000000000001'::uuid;
  IF v_n <> 20 OR v_starts <> 102 OR v_gtd <> 170250 THEN
    RAISE EXCEPTION 'MIDWAY_CALENDAR_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%', v_n, v_starts, v_gtd;
  END IF;
  IF (SELECT count(*) FROM public.tournament_schedules
       WHERE active AND union_id = 'fade0000-0000-0000-0000-000000000001'::uuid AND name ILIKE '%satellite%') <> 4
     OR EXISTS (SELECT 1 FROM public.tournament_schedules
       WHERE active AND union_id = 'fade0000-0000-0000-0000-000000000001'::uuid AND name ILIKE '%satellite%'
         AND name NOT ILIKE 'Sunday Deep Stack Satellite%') THEN
    RAISE EXCEPTION 'MIDWAY_ONLY_SUNDAY_200_SATELLITES_RUN_MISMATCH';
  END IF;
END
$verify$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
DECLARE v_cat jsonb;
BEGIN
  v_cat := public.fn_ca_midway_weekly_catalog();
  IF jsonb_array_length(v_cat) <> 145 THEN
    RAISE EXCEPTION 'probe_catalog_len_mismatch: %', jsonb_array_length(v_cat);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;