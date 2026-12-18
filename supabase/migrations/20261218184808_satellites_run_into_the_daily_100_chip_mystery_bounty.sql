-- 20261218184808_satellites_run_into_the_daily_100_chip_mystery_bounty
--
-- SATELLITES RUN INTO THE DAILY 100 CHIP MYSTERY BOUNTY (2026-12-18).
--
-- Owner, 2026-12-18 12:44 Chicago, verbatim: "CREATE SATELLITES (LIKE THE
-- NIGHTLY 35K) THAT RUN INTO THIS 100 CHIP DAILY EVENT. AND MAKE SURE THAT WE
-- HAVE SATELLITES RUNNING FOR THE 200 CHIP BUY IN ON SUNDAY AS WELL. THESE ARE
-- THE ONLY 3 TOURNAMENTS THAT SHOULD HAVE SATELLITES RUNNING FOR THEM."
--
-- 1. Two new series, "100 Chip Mystery Satellite 15", copies of the Nightly
--    35K Satellite 5 feeder (f44bc95c) with the price and target changed: 15
--    chip entry, rebuy and add-on at 15, one seat guaranteed, target the 9:00
--    PM event (a70c1028-2100). 15 is the Nightly feeder's own ratio (about
--    eight entries a ticket) and inside satelliteEntryValue's 5 to 10.
--    Every day, twelve starts, America/Chicago:
--      ...00a1: 6:45, 9:30 AM, 12:15, 3:00, 5:15, 10:15 PM
--      ...00a2: 8:15, 11:00 AM, 1:45, 4:00, 6:15, 10:45 PM
--    6:15 PM is the last start before the event, the same 2 h 45 min the
--    Nightly feeders leave; 10:15 and 10:45 PM feed the next night's event.
--    No start shares its minute with another event (owner 2026-10-16), and all
--    sit inside the 6:00 AM to 11:00 PM window, so no carve-out is needed.
-- 2. The Sunday 200 Deep Stack keeps its four daily feeders, checked here on
--    and every day: 11:15 AM (25, 3 seats), 1:15, 5:45 and 8:15 PM (30).
-- 3. Verified: every active Midway satellite feeds one of those three events.
--
-- Postimage: 148 entries, 25 active series, 277 weekly starts, 400,250 weekly
-- GTD (satellites carry none). Needs 20261218170258 first.
--
-- Chips, not money. No table, trigger, cron or repair loop.
-- periodic-work: none added.
--
-- @live-proof: (SELECT count(*) = 2 AND bool_and(s.active AND s.days_of_week = ARRAY[0,1,2,3,4,5,6] AND cardinality(s.start_times_utc) = 6) FROM public.tournament_schedules s WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid AND s.config->>'satelliteTargetName' = '100 Chip Mystery Bounty - 20K GTD (NLH)') AND NOT EXISTS (SELECT 1 FROM public.tournament_schedules s WHERE s.active AND s.config->>'type' = 'satellite' AND s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid AND s.config->>'satelliteTargetName' NOT IN ('Nightly 35K (NLH)', 'Sunday 200 Deep Stack', '100 Chip Mystery Bounty - 20K GTD (NLH)'))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $catalog$
DECLARE
  v_cat jsonb := public.fn_ca_midway_weekly_catalog();
  v_target constant text := '100 Chip Mystery Bounty - 20K GTD (NLH)';
  v_name constant text := '100 Chip Mystery Satellite 15';
  v_feeder jsonb;
  v_new jsonb;
  v_projected jsonb;
BEGIN
  IF (SELECT count(*) <> 146
             OR count(*) FILTER (WHERE (e->>'active')::boolean) <> 23
             OR coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc'))
                           FILTER (WHERE (e->>'active')::boolean), 0) <> 193
             OR count(*) FILTER (WHERE e->>'id' = 'a70c1028-2100-4000-9000-000000000001'
                                   AND e->>'name' = v_target
                                   AND (e->>'active')::boolean
                                   AND e->'start_times_utc' = '["21:00"]'::jsonb
                                   AND (e->'config'->>'buyIn')::numeric = 100) <> 1
             OR count(*) FILTER (WHERE e->>'id' IN ('a70c1028-2100-4000-9000-0000000000a1',
                                                    'a70c1028-2100-4000-9000-0000000000a2')) <> 0
        FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e) THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED';
  END IF;

  SELECT e INTO v_feeder FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'
     AND (e->>'active')::boolean
     AND e->'config'->>'type' = 'satellite'
     AND e->'config'->>'satelliteTargetName' = 'Nightly 35K (NLH)'
     AND (e->'config'->>'buyIn')::numeric = 5
     AND (e->'config'->>'satelliteSeats')::integer = 1
     AND (e->'config'->'midwayWeeklyTerms'->>'satellite_seats')::integer = 1;
  IF v_feeder IS NULL THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDER_PREIMAGE_CHANGED';
  END IF;

  SELECT jsonb_agg(v_feeder || jsonb_build_object(
           'id', n.id,
           'name', v_name,
           'description', 'Satellite Into The Daily 100 Chip Mystery Bounty',
           'days_of_week', '[0,1,2,3,4,5,6]'::jsonb,
           'start_times_utc', n.starts,
           'config', (v_feeder->'config') || jsonb_build_object(
             'name', v_name,
             'buyIn', 15,
             'rebuyCost', 15,
             'addOnCost', 15,
             'addonCost', 15,
             'satelliteTargetName', v_target,
             'midwaySourceScheduleId', n.id,
             'midwayWeeklyTerms', (v_feeder->'config'->'midwayWeeklyTerms') || jsonb_build_object(
               'name', v_name,
               'buy_in_amount', 13.5,
               'buy_in_fee', 1.5,
               'rebuy_cost', 15,
               'addon_cost', 15))) ORDER BY n.id)
    INTO v_new
    FROM (VALUES
      ('a70c1028-2100-4000-9000-0000000000a1', '["06:45","09:30","12:15","15:00","17:15","22:15"]'::jsonb),
      ('a70c1028-2100-4000-9000-0000000000a2', '["08:15","11:00","13:45","16:00","18:15","22:45"]'::jsonb)
    ) AS n(id, starts);

  -- Every installed entry is carried whole; the two feeders are appended.
  v_projected := v_cat || v_new;
  IF jsonb_array_length(v_projected) <> 148
     OR (SELECT jsonb_agg(e ORDER BY ord)
           FROM jsonb_array_elements(v_projected) WITH ORDINALITY AS t(e, ord)
          WHERE ord <= 146) IS DISTINCT FROM v_cat
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_projected) e
                 WHERE e->>'id' LIKE 'a70c1028-2100-4000-9000-0000000000a_'
                   AND e->'config'->>'midwayWeeklyRevision' IS DISTINCT FROM 'owner-sheet-2026-11-07-v1') THEN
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

-- The board rows come from the catalog (a01 fills them). A schema-only
-- rehearsal copy has no board and gets no row.
INSERT INTO public.tournament_schedules
  (id, union_id, club_id, name, description, active, days_of_week, start_times_utc, interval_minutes, config, time_zone)
SELECT (e->>'id')::uuid, (e->>'union_id')::uuid, (e->>'club_id')::uuid, e->>'name', e->>'description', true,
       ARRAY[0,1,2,3,4,5,6], ARRAY(SELECT jsonb_array_elements_text(e->'start_times_utc')), NULL, e->'config', e->>'time_zone'
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
 WHERE e->>'id' IN ('a70c1028-2100-4000-9000-0000000000a1', 'a70c1028-2100-4000-9000-0000000000a2')
   AND EXISTS (SELECT 1 FROM public.tournament_schedules
                WHERE id = 'a70c1028-2100-4000-9000-000000000001'::uuid);

DO $verify$
DECLARE
  v_n integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')), 0),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc') * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0)), 0)
    INTO v_n, v_starts, v_gtd
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
   WHERE (e->>'active')::boolean;
  IF v_n <> 25 OR v_starts <> 277 OR v_gtd <> 400250 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%', v_n, v_starts, v_gtd;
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

  -- No new feeder shares a start with another event, or starts in the last
  -- stretch before the 9:00 PM event.
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) a,
           jsonb_array_elements_text(a->'start_times_utc') AS st(hhmm),
           jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) b
     WHERE a->>'id' IN ('a70c1028-2100-4000-9000-0000000000a1', 'a70c1028-2100-4000-9000-0000000000a2')
       AND ((b->>'id' <> a->>'id' AND (b->>'active')::boolean AND b->'start_times_utc' ? st.hhmm)
            OR (st.hhmm > '18:15' AND st.hhmm < '21:00'))) THEN
    RAISE EXCEPTION 'MYSTERY_FEEDER_START_COLLIDES_OR_IS_TOO_LATE';
  END IF;

  IF EXISTS (SELECT 1 FROM public.tournament_schedules
              WHERE id = 'a70c1028-2100-4000-9000-000000000001'::uuid)
     AND (SELECT count(*) FROM public.tournament_schedules s
           WHERE s.id IN ('a70c1028-2100-4000-9000-0000000000a1'::uuid, 'a70c1028-2100-4000-9000-0000000000a2'::uuid)
             AND s.active AND s.days_of_week = ARRAY[0,1,2,3,4,5,6] AND cardinality(s.start_times_utc) = 6
             AND s.time_zone = 'America/Chicago'
             AND s.config->>'satelliteTargetName' = '100 Chip Mystery Bounty - 20K GTD (NLH)'
             AND (s.config->'midwayWeeklyTerms'->>'buy_in_amount')::numeric
               + (s.config->'midwayWeeklyTerms'->>'buy_in_fee')::numeric = 15) <> 2 THEN
    RAISE EXCEPTION 'MYSTERY_FEEDER_ROWS_DID_NOT_FOLLOW_THE_CATALOG';
  END IF;
END
$verify$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
DECLARE v_cat jsonb;
BEGIN
  v_cat := public.fn_ca_midway_weekly_catalog();
  IF jsonb_array_length(v_cat) <> 148 THEN
    RAISE EXCEPTION 'probe_catalog_len_mismatch: %', jsonb_array_length(v_cat);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
