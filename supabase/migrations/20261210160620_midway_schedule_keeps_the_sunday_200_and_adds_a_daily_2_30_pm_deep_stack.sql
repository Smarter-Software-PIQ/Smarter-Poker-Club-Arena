-- MIDWAY SCHEDULE KEEPS THE SUNDAY 200 AND ADDS A DAILY 2:30 PM DEEP STACK (2026-12-10).
--
-- Owner, 2026-12-10 10:01 Chicago, approving the reduced daily schedule from
-- 20261208074455: never touch the Sunday 200 Deep Stack, and add a tournament
-- at 2:30 (PM: the owner's standing rule allows no starts between 11 PM and
-- 6 AM, and the afternoon had no paid event between noon and 5:30 PM).
--   * Sunday 200 Deep Stack (4a367d72): active again, Sundays 1:00 PM, terms
--     unchanged (200 buy-in, 25,000 GTD). Its satellites stay retired.
--   * Afternoon Deep Stack (NLH) (b14c7932): active again at its existing
--     2:30 PM slot, now every day [0..6], terms unchanged (15 buy-in, 500 GTD).
-- Free Buys and the 7 PM Nightly 20K are untouched. Postimage: 16 series,
-- 74 weekly starts, 170,250 weekly advertised guarantees.
--
-- periodic-work: none added.
-- @live-proof: (SELECT count(*) = 16 AND sum(cardinality(s.days_of_week) * cardinality(s.start_times_utc)) = 74 FROM public.tournament_schedules s WHERE s.active AND s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $catalog$
DECLARE
  v_projected jsonb;
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_midway_weekly_catalog()'::regprocedure))
     IS DISTINCT FROM 'ba06a2bdb398444b8c15a8ecdd4014de' THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED';
  END IF;

  SELECT jsonb_agg(
           CASE e->>'id'
             WHEN '4a367d72-c992-44d1-a258-f093646e2c6f' THEN
               jsonb_set(e, '{active}', 'true'::jsonb, true)
             WHEN 'b14c7932-f32b-4481-9106-3e78b14623c6' THEN
               jsonb_set(jsonb_set(e, '{active}', 'true'::jsonb, true),
                         '{days_of_week}', '[0,1,2,3,4,5,6]'::jsonb, true)
             ELSE e
           END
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
  SELECT
    (e->>'id')::uuid AS id,
    (e->>'active')::boolean AS active,
    e->>'name' AS name,
    ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::integer) AS days_of_week,
    e->'config' AS config
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
)
UPDATE public.tournament_schedules s
   SET updated_at = clock_timestamp()
  FROM cat c
 WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
   AND s.id = c.id
   AND s.id IN ('4a367d72-c992-44d1-a258-f093646e2c6f'::uuid, 'b14c7932-f32b-4481-9106-3e78b14623c6'::uuid)
   AND (s.active IS DISTINCT FROM c.active OR s.days_of_week IS DISTINCT FROM c.days_of_week);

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
  IF v_n <> 16 OR v_starts <> 74 OR v_gtd <> 170250 THEN
    RAISE EXCEPTION 'MIDWAY_CALENDAR_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%', v_n, v_starts, v_gtd;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = '4a367d72-c992-44d1-a258-f093646e2c6f'::uuid AND active AND days_of_week = ARRAY[0])
     OR NOT EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'b14c7932-f32b-4481-9106-3e78b14623c6'::uuid AND active AND days_of_week = ARRAY[0,1,2,3,4,5,6] AND start_times_utc = ARRAY['14:30']) THEN
    RAISE EXCEPTION 'MIDWAY_RESTORED_ROWS_MISMATCH';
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