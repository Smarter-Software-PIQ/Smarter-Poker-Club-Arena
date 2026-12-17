-- 20261217232007_nightly_35k_satellites_run_around_the_clock
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-17 23:20:07 UTC.
--
-- THE NIGHTLY 35K SATELLITES RUN AGAIN, AROUND THE CLOCK (2026-12-17).
--
-- Owner, 2026-12-17 17:12 Chicago, verbatim: "you need to turn satellites back
-- on for the 35k nightly tournament, there should be satellites to this running
-- throughout the night and day to qualify horses and players into this event
-- every day".
--
-- The two Nightly Satellite 5 feeder series were retired with the rest of the
-- Midway satellites by 20261208074455, and 20261210163403 restored only the
-- Sunday 200 feeders ("the Sunday 200 satellites are the only satellites that
-- run"). This order supersedes that ruling for the Nightly 35K alone. Their
-- last starts were 2026-12-10 at 2:45 PM and 4:15 PM Chicago (10 and 14 seats
-- awarded); 20261212225327 renamed them to the Nightly 35K and left them off.
--
-- Both series come back on with their terms unchanged (5 chip entry, rebuy and
-- add-on, 1 seat guaranteed, target 'Nightly 35K (NLH)') and run every day of
-- the week, twelve starts a day, America/Chicago:
--   f54d66e4 Nightly 35K Satellite 5: 3:45 AM, 7:45 AM, 11:45 AM, 2:45 PM,
--            7:45 PM, 11:45 PM
--   f44bc95c Nightly 35K Satellite 5: 1:45 AM, 5:45 AM, 9:45 AM, 1:15 PM,
--            4:15 PM, 9:45 PM
-- A feeder awards seats in the next Nightly 35K that starts after the feeder
-- does (ScheduledTournamentService.resolveSatelliteTarget), so 7:45 PM through
-- 4:15 PM the next day feed that next evening's 7:00 PM event, and Saturday
-- night through Monday afternoon feed Monday's. 4:15 PM stays the last start
-- before the event, as it was while these ran; nothing starts between 4:15 PM
-- and 7:00 PM, so no feeder is still playing for a seat in an event that has
-- already begun.
--
-- Every other satellite stays retired. Postimage: 22 active Midway series, 186
-- weekly starts (102 + 2 x 6 x 7), 260,250 weekly advertised guarantees
-- (satellites carry none).
--
-- Chips, not money. No new table, trigger, cron or repair loop. No booking in
-- public.tournaments is touched: the scheduler posts the new starts itself.
-- periodic-work: none added.
--
-- @live-proof: (SELECT count(*) = 2 AND bool_and(s.active AND s.days_of_week = ARRAY[0,1,2,3,4,5,6] AND cardinality(s.start_times_utc) = 6 AND s.config->>'satelliteTargetName' = 'Nightly 35K (NLH)') FROM public.tournament_schedules s WHERE s.id IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid, 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'::uuid))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $catalog$
DECLARE
  v_projected jsonb;
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_midway_weekly_catalog()'::regprocedure))
     IS DISTINCT FROM '08f0b2d34ca45bfc26a02c702b1c7e26' THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED';
  END IF;

  IF (SELECT count(*)
        FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa',
                          'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')
         AND e->>'name' = 'Nightly 35K Satellite 5'
         AND (e->>'active')::boolean = false
         AND e#>>'{config,satelliteTargetName}' = 'Nightly 35K (NLH)'
         AND e->'days_of_week' = '[1,2,3,4,5,6]'::jsonb
         AND jsonb_array_length(e->'start_times_utc') = 1) <> 2 THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDER_PREIMAGE_CHANGED';
  END IF;

  SELECT jsonb_agg(
           CASE e->>'id'
             WHEN 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa' THEN
               e || jsonb_build_object(
                 'active', true,
                 'days_of_week', '[0,1,2,3,4,5,6]'::jsonb,
                 'start_times_utc', '["03:45","07:45","11:45","14:45","19:45","23:45"]'::jsonb)
             WHEN 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4' THEN
               e || jsonb_build_object(
                 'active', true,
                 'days_of_week', '[0,1,2,3,4,5,6]'::jsonb,
                 'start_times_utc', '["01:45","05:45","09:45","13:15","16:15","21:45"]'::jsonb)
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

-- a01_tournament_schedule_board_is_hard_coded repopulates each touched Midway
-- row from the catalog, so the touch is what turns the two series on.
UPDATE public.tournament_schedules s
   SET updated_at = clock_timestamp()
 WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
   AND s.id IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid,
                'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'::uuid);

DO $verify$
DECLARE
  v_n integer; v_starts integer; v_gtd numeric;
BEGIN
  -- The catalog is the authority and exists wherever this installs.
  SELECT count(*),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')), 0),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc') * coalesce((e#>>'{config,guaranteedPrize}')::numeric, 0)), 0)
    INTO v_n, v_starts, v_gtd
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
   WHERE (e->>'active')::boolean;
  IF v_n <> 22 OR v_starts <> 186 OR v_gtd <> 260250 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%', v_n, v_starts, v_gtd;
  END IF;

  IF (SELECT count(*)
        FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')
         AND (e->>'active')::boolean
         AND e->'days_of_week' = '[0,1,2,3,4,5,6]'::jsonb
         AND jsonb_array_length(e->'start_times_utc') = 6
         AND e#>>'{config,type}' = 'satellite'
         AND e#>>'{config,satelliteTargetName}' = 'Nightly 35K (NLH)'
         AND (e#>>'{config,buyIn}')::numeric = 5
         AND (e#>>'{config,satelliteSeats}')::integer = 1) <> 2 THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDER_CATALOG_POSTIMAGE_MISMATCH';
  END IF;

  IF (SELECT count(*)
        FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE (e->>'active')::boolean AND e->>'name' ILIKE '%satellite%') <> 6
     OR EXISTS (SELECT 1
        FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE (e->>'active')::boolean AND e->>'name' ILIKE '%satellite%'
         AND e->>'name' NOT ILIKE 'Sunday Deep Stack Satellite%'
         AND e->>'name' <> 'Nightly 35K Satellite 5') THEN
    RAISE EXCEPTION 'MIDWAY_ACTIVE_SATELLITES_MISMATCH';
  END IF;

  -- No feeder starts in the last stretch before the 7:00 PM event.
  IF EXISTS (SELECT 1
               FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e,
                    jsonb_array_elements_text(e->'start_times_utc') AS st(hhmm)
              WHERE e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')
                AND st.hhmm > '16:15' AND st.hhmm < '19:00') THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDER_STARTS_TOO_CLOSE_TO_ITS_TARGET';
  END IF;

  -- The board rows follow the catalog wherever the Midway board exists (a
  -- schema-only rehearsal copy holds no rows and has nothing to compare).
  IF EXISTS (SELECT 1 FROM public.tournament_schedules
              WHERE union_id = 'fade0000-0000-0000-0000-000000000001'::uuid) THEN
    SELECT count(*),
           coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc)), 0),
           coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc) * coalesce((config->>'guaranteedPrize')::numeric, 0)), 0)
      INTO v_n, v_starts, v_gtd
      FROM public.tournament_schedules
     WHERE active AND union_id = 'fade0000-0000-0000-0000-000000000001'::uuid;
    IF v_n <> 22 OR v_starts <> 186 OR v_gtd <> 260250 THEN
      RAISE EXCEPTION 'MIDWAY_CALENDAR_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%', v_n, v_starts, v_gtd;
    END IF;

    IF (SELECT count(*) FROM public.tournament_schedules
         WHERE id IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid, 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'::uuid)
           AND active
           AND days_of_week = ARRAY[0,1,2,3,4,5,6]
           AND cardinality(start_times_utc) = 6
           AND config->>'satelliteTargetName' = 'Nightly 35K (NLH)') <> 2 THEN
      RAISE EXCEPTION 'NIGHTLY_35K_FEEDER_ROWS_DID_NOT_FOLLOW_THE_CATALOG';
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
