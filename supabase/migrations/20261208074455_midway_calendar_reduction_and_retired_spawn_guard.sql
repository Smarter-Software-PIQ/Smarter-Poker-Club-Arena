-- 20261208074455_midway_calendar_reduction_and_retired_spawn_guard
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-08 07:44:55 UTC.
--
-- MIDWAY TOURNAMENT CALENDAR REDUCTION (380 -> 66 WEEKLY STARTS, 352,000 ->
-- 141,750 WEEKLY ADVERTISED GUARANTEES).
--
-- Audited 28-day window (2026-11-09 through 2026-12-06 America/Chicago):
--   - Retire 92 Midway series with zero human entries (183 weekly starts).
--   - Retire 39 Midway series with near-zero human entries (<= 1 human entry
--     per 4 actual starts and < 2 human events in the latest week; 121 starts).
--   - Remove 10 empty weekday starts from 4 continuing series:
--       * Sunrise Bounty (496fe7e6): remove Thu(4), Sat(6) -> [0,1,2,3,5]
--       * Lunch Rush (9e781e73): remove Mon-Thu(1,2,3,4) -> [5,6]
--       * Happy Hour Bounty (95091bcf): remove Tue(2) -> [1,3,4,5,6]
--       * Dinner Break PLO (02c9209a): remove Wed(3), Fri(5), Sat(6) -> [1,2,4]
--   - Lower guarantees on 6 retained series (-11,500 chips/week):
--       * 40 Chip Bounty Freezeout (a70c1028-2000): 2500 -> 1500 & rename 2.5K -> 1.5K GTD
--       * Dinner Break PLO (02c9209a): 1000 -> 500
--       * Happy Hour Bounty (95091bcf): 500 -> 250
--       * Monday Knockout (296696e7): 1500 -> 750
--       * Lunch Rush (9e781e73): 500 -> 250
--       * Wednesday PLO Stack (c7c8d9f5): 1000 -> 500
--   - Honor all already-posted future tournaments in public.tournaments (zero
--     mutations to public.tournaments; existing bookings keep original terms).
--   - Materializes public.fn_ca_midway_weekly_catalog() as a pre-projected
--     IMMUTABLE JSONB literal so a01_tournament_schedule_board_is_hard_coded
--     executes in milliseconds per row instead of re-projecting 145 times.
--
-- periodic-work: none added.
--
-- @live-proof: COALESCE((SELECT count(*) = 14 AND coalesce(sum(cardinality(s.days_of_week) * cardinality(s.start_times_utc)), 0) = 66 AND coalesce(sum(cardinality(s.days_of_week) * cardinality(s.start_times_utc) * coalesce((s.config->>'guaranteedPrize')::numeric, 0)), 0) = 141750 FROM public.tournament_schedules s WHERE s.active = true AND s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Verify exact live preimage (post-20261208055653 mandatory rebuy add-ons,
--    PR #12931, MD5 4d3f67afc86d1ad3a0736e32038eaf51), project the 2026-12-08
--    audited Midway calendar ONCE without losing any mandatory add-on fields,
--    and materialize public.fn_ca_midway_weekly_catalog() as a fast IMMUTABLE
--    JSONB literal.
DO $project$
DECLARE
  v_projected jsonb;
  v_ddl text;
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_midway_weekly_catalog()'::regprocedure))
     IS DISTINCT FROM '4d3f67afc86d1ad3a0736e32038eaf51'
  THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED';
  END IF;

  WITH retained(id, new_days, new_gtd, new_name) AS (
    VALUES
      ('9d0977ec-5f30-4a28-9beb-fa8e96cafe79', NULL::jsonb, NULL::numeric, NULL::text),
      ('9a1b9e88-0bee-4f24-a0b6-f4dee36be24b', NULL::jsonb, NULL::numeric, NULL::text),
      ('5e039757-7396-41db-a92d-90bce0e31c6e', NULL::jsonb, NULL::numeric, NULL::text),
      ('b9c31f19-70df-4b5c-9e8a-04ebaa945f61', NULL::jsonb, NULL::numeric, NULL::text),
      ('a4e5ac92-019f-415a-b4c4-fb95bc037ecc', NULL::jsonb, NULL::numeric, NULL::text),
      ('099ac5a4-c866-4acb-917c-31337bf468b1', NULL::jsonb, NULL::numeric, NULL::text),
      ('f62b4f5e-9cdb-4be3-b96a-2512b8435ce7', NULL::jsonb, NULL::numeric, NULL::text),
      ('496fe7e6-28a9-4383-9038-692fcf48fa0a', '[0,1,2,3,5]'::jsonb, NULL::numeric, NULL::text),
      ('9e781e73-bc37-400b-a2e9-fb9cef8ff859', '[5,6]'::jsonb, 250::numeric, NULL::text),
      ('95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b', '[1,3,4,5,6]'::jsonb, 250::numeric, NULL::text),
      ('02c9209a-eb36-4baf-9bca-b698d3d2f99d', '[1,2,4]'::jsonb, 500::numeric, NULL::text),
      ('a70c1028-2000-4000-9000-000000000001', NULL::jsonb, 1500::numeric, '40 Chip Bounty Freezeout - 1.5K GTD (NLH)'::text),
      ('296696e7-7789-44f7-85bc-35b2911ef5cd', NULL::jsonb, 750::numeric, NULL::text),
      ('c7c8d9f5-c2dc-47ac-8832-adf4c574419c', NULL::jsonb, 500::numeric, NULL::text)
  ),
  base AS (
    SELECT elem, ord
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) WITH ORDINALITY AS t(elem, ord)
  ),
  projected AS (
    SELECT
      b.ord,
      CASE
        WHEN r.id IS NULL THEN
          jsonb_set(b.elem, '{active}', 'false'::jsonb, true)
        ELSE
          (
            WITH step1 AS (
              SELECT
                CASE WHEN r.new_days IS NOT NULL
                     THEN jsonb_set(b.elem, '{days_of_week}', r.new_days, true)
                     ELSE b.elem END AS e1
            ),
            step2 AS (
              SELECT
                CASE WHEN r.new_gtd IS NOT NULL THEN
                  jsonb_set(
                    jsonb_set(e1, '{config,guaranteedPrize}', to_jsonb(r.new_gtd), true),
                    '{config,midwayWeeklyTerms,guaranteed_prize}', to_jsonb(r.new_gtd), true
                  )
                ELSE e1 END AS e2
              FROM step1
            ),
            step3 AS (
              SELECT
                CASE WHEN r.new_name IS NOT NULL THEN
                  jsonb_set(
                    jsonb_set(
                      jsonb_set(e2, '{name}', to_jsonb(r.new_name), true),
                      '{config,name}', to_jsonb(r.new_name), true
                    ),
                    '{config,midwayWeeklyTerms,name}', to_jsonb(r.new_name), true
                  )
                ELSE e2 END AS e3
              FROM step2
            )
            SELECT e3 FROM step3
          )
      END AS row_json
    FROM base b
    LEFT JOIN retained r ON r.id = b.elem->>'id'
  )
  SELECT jsonb_agg(row_json ORDER BY ord) INTO v_projected FROM projected;

  IF v_projected IS NULL OR jsonb_array_length(v_projected) <> 145 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PROJECTION_FAILED';
  END IF;

  v_ddl :=
    'CREATE OR REPLACE ' || 'FUNCTION public.' || 'fn_ca_midway_weekly_catalog() ' ||
    'RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO ''pg_catalog'', ''public'' ' ||
    'AS $fn$ SELECT ' || quote_literal(v_projected::text) || '::jsonb; $fn$';
  EXECUTE v_ddl;
END
$project$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog() TO service_role;

-- 2. Touch only the Midway rows in public.tournament_schedules whose active,
--    days_of_week, name, or guarantee changed so
--    a01_tournament_schedule_board_is_hard_coded materializes the reduced
--    14-series, 66-start, 141,750-GTD calendar well inside the 8s budget.
UPDATE public.tournament_schedules s
   SET updated_at = clock_timestamp()
 WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
   AND s.id NOT IN (
     '9d0977ec-5f30-4a28-9beb-fa8e96cafe79'::uuid,
     '9a1b9e88-0bee-4f24-a0b6-f4dee36be24b'::uuid,
     '5e039757-7396-41db-a92d-90bce0e31c6e'::uuid,
     'b9c31f19-70df-4b5c-9e8a-04ebaa945f61'::uuid,
     'a4e5ac92-019f-415a-b4c4-fb95bc037ecc'::uuid,
     '099ac5a4-c866-4acb-917c-31337bf468b1'::uuid,
     'f62b4f5e-9cdb-4be3-b96a-2512b8435ce7'::uuid
   )
   AND s.id IN (
     SELECT (e->>'id')::uuid
     FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
   );

-- 3. Verify exact postimage inside the transaction before COMMIT.
DO $verify$
DECLARE
  v_active_count integer;
  v_weekly_starts integer;
  v_weekly_gtd numeric;
  v_freezeout_name text;
  v_freezeout_gtd numeric;
BEGIN
  SELECT
    count(*),
    coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')), 0),
    coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc') * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0)), 0)
  INTO v_active_count, v_weekly_starts, v_weekly_gtd
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
  WHERE (e->>'active')::boolean = true;

  IF v_active_count <> 14 OR v_weekly_starts <> 66 OR v_weekly_gtd <> 141750 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%',
      v_active_count, v_weekly_starts, v_weekly_gtd;
  END IF;

  -- Preserve 20261208055653 invariant: every rebuy catalog entry retains
  -- mandatory add-on terms after the calendar projection.
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
    WHERE (
      coalesce(e->'config'->>'isRebuy', 'false') = 'true'
      OR coalesce(e->'config'->'midwayWeeklyTerms'->>'is_rebuy', 'false') = 'true'
    )
      AND (
        coalesce(e->'config'->>'addOnAvailable', 'false') <> 'true'
        OR coalesce(e->'config'->'midwayWeeklyTerms'->>'add_on_available', 'false') <> 'true'
        OR coalesce(nullif(e->'config'->>'addonCost', '')::numeric, 0) <= 0
        OR coalesce(nullif(e->'config'->'midwayWeeklyTerms'->>'addon_cost', '')::numeric, 0) <= 0
      )
  ) THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_REBUY_ADDON_REGRESSION';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.tournament_schedules
    WHERE union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
  ) THEN
    SELECT
      count(*),
      coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc)), 0),
      coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc) * coalesce((config->>'guaranteedPrize')::numeric, 0)), 0)
    INTO v_active_count, v_weekly_starts, v_weekly_gtd
    FROM public.tournament_schedules
    WHERE active = true
      AND union_id = 'fade0000-0000-0000-0000-000000000001'::uuid;

    IF v_active_count <> 14 OR v_weekly_starts <> 66 OR v_weekly_gtd <> 141750 THEN
      RAISE EXCEPTION 'MIDWAY_CALENDAR_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%',
        v_active_count, v_weekly_starts, v_weekly_gtd;
    END IF;

    SELECT name, (config->>'guaranteedPrize')::numeric
      INTO v_freezeout_name, v_freezeout_gtd
      FROM public.tournament_schedules
     WHERE id = 'a70c1028-2000-4000-9000-000000000001'::uuid;

    IF v_freezeout_name IS DISTINCT FROM '40 Chip Bounty Freezeout - 1.5K GTD (NLH)'
       OR v_freezeout_gtd IS DISTINCT FROM 1500 THEN
      RAISE EXCEPTION 'MIDWAY_FREEZEOUT_POSTIMAGE_MISMATCH: name=%, gtd=%',
        v_freezeout_name, v_freezeout_gtd;
    END IF;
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
