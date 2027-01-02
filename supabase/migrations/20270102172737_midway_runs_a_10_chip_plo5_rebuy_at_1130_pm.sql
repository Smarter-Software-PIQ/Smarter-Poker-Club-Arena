-- 20270102172737_midway_runs_a_10_chip_plo5_rebuy_at_1130_pm
--
-- A 10 CHIP PLO5 REBUY AND ADD-ON RUNS AT 11:30 PM EVERY DAY (2027-01-02).
--
-- Owner, 2027-01-02 11:16 Chicago: "11:30pm should have a 10 chip PLO5 rebuy add on
-- tournament with a 500 chip guarantee. add that in".
--
-- 10 Chip Rebuy + Add-On (PLO5): 9 + 1, rebuys and add-on 10, 500 guaranteed, 5,000 stack,
-- 8 minute levels, registration and rebuys through level 12: the terms of the retired
-- Five-Card Last Chance (Tuesday 11:00 PM), at its own price, with half its guarantee.
--
-- THE 11:00 PM LAST START. Tournaments start from 6:00 AM to 11:00 PM (owner 2026-11-03).
-- This order names 11:30 PM, so this one event, in the Midway Union, at exactly 11:30 PM,
-- joins the Midnight Free Buy and the Nightly 35K satellites as an exception. The 4:00 AM
-- close is not touched: the Five-Card Last Chance ran 184 minutes on average and 200 at
-- most (last 45 days), so an 11:30 PM start ends by about 2:50 AM, an hour before the last
-- hand at 3:58. The engine holds the same exception (server/src/maintenance/dailyWindow.ts,
-- LATE_PLO5_CARVE_OUT) and posts the event once it runs that build.
--
-- Entries 158 -> 159, active series 28 -> 29, weekly starts 211 -> 218, weekly guarantees
-- 427,250 -> 430,750.
--
-- Chips, not money. No table, cron, sweep or repair loop.
-- periodic-work: none added.
--
-- @live-proof: EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = '99f44299-9b4e-488b-b4e8-5dc066115b1b' AND active AND start_times_utc = ARRAY['23:30'] AND (config->>'buyIn')::numeric = 10 AND (config->>'guaranteedPrize')::numeric = 500 AND config->>'gameVariant' = 'plo5') AND smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid, 'fade0000-0000-0000-0000-000000000001'::uuid, '10 Chip Rebuy + Add-On (PLO5)', '23:30'::time)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. The database exception. It must still be the two this file adds a third to.
DO $carveout_pre$
BEGIN
  IF NOT smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid, 'fade0000-0000-0000-0000-000000000001'::uuid, 'Midnight Free Buy (NLH)', '00:30'::time)
     OR NOT smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid, 'fade0000-0000-0000-0000-000000000001'::uuid, 'Nightly 35K Satellite 5', '01:15'::time)
     OR smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid, 'fade0000-0000-0000-0000-000000000001'::uuid, '10 Chip Rebuy + Add-On (PLO5)', '23:30'::time) THEN
    RAISE EXCEPTION 'DAILY_WINDOW_CARVEOUT_PREIMAGE_CHANGED';
  END IF;
END $carveout_pre$;

CREATE OR REPLACE FUNCTION smarter_private.daily_window_start_carveout(p_union_id uuid, p_club_id uuid, p_name text, p_local_start time without time zone)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT coalesce((p_union_id='fade0000-0000-0000-0000-000000000001'::uuid
     OR p_club_id='fade0000-0000-0000-0000-000000000001'::uuid)
   AND ((p_name='Midnight Free Buy (NLH)' AND p_local_start='00:30'::time)
        -- 20270102172737 (owner 2027-01-02): the 10 chip PLO5 rebuy starts at 11:30 PM.
        OR (p_name='10 Chip Rebuy + Add-On (PLO5)' AND p_local_start='23:30'::time)
        -- 20261218012505 (owner 2026-12-17): the Nightly 35K satellites start
        -- after 11:00 PM up to 1:30 AM, ending well before the 3:58 last hand.
        OR (p_name='Nightly 35K Satellite 5'
            AND (p_local_start > '23:00'::time OR p_local_start <= '01:30'::time))),false)
$function$;
-- Grants restated exactly as installed: postgres only (its callers run as postgres).
REVOKE ALL ON FUNCTION smarter_private.daily_window_start_carveout(uuid, uuid, text, time without time zone)
  FROM PUBLIC, anon, authenticated, service_role;

-- 2. The calendar.
DO $catalog$
DECLARE
  v_cat jsonb := public.fn_ca_midway_weekly_catalog();
  v_id constant text := '99f44299-9b4e-488b-b4e8-5dc066115b1b';
  v_name constant text := '10 Chip Rebuy + Add-On (PLO5)';
  v_src jsonb; v_new jsonb; v_projected jsonb;
  v_active integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*),
         sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')),
         sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')
             * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0))
    INTO v_active, v_starts, v_gtd
    FROM jsonb_array_elements(v_cat) e WHERE (e->>'active')::boolean;
  IF jsonb_array_length(v_cat) <> 158 OR v_active <> 28 OR v_starts <> 211 OR v_gtd <> 427250
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) e WHERE e->>'id' = v_id) THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED: entries=%, active=%, starts=%, gtd=%',
      jsonb_array_length(v_cat), v_active, v_starts, v_gtd;
  END IF;
  SELECT e INTO v_src FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = '7f65be03-8bdf-44eb-babc-5a30eb302f01'
     AND e @> '{"active":false,"name":"Five-Card Last Chance","time_zone":"America/Chicago"}'::jsonb
     AND e->'config' @> '{"type":"rebuy","buyIn":10,"rebuyCost":10,"addOnCost":10,"addonCost":10,"gameVariant":"plo5","isRebuy":true,"addOnAvailable":true,"startingStack":5000,"bountyAmount":0}'::jsonb
     AND e->'config'->'midwayWeeklyTerms' @> '{"game_type":"PLO5","buy_in_amount":9,"buy_in_fee":1,"rebuy_cost":10,"addon_cost":10,"is_rebuy":true,"add_on_available":true,"is_bounty":false,"starting_chips":5000}'::jsonb;
  IF v_src IS NULL THEN
    RAISE EXCEPTION 'MIDWAY_TEMPLATE_PREIMAGE_CHANGED';
  END IF;

  v_new := v_src || jsonb_build_object(
    'id', v_id, 'name', v_name, 'active', true, 'description', 'Nightly PLO5 Rebuy, 11:30 PM Central',
    'days_of_week', '[0,1,2,3,4,5,6]'::jsonb, 'start_times_utc', '["23:30"]'::jsonb,
    'config', (v_src->'config') || jsonb_build_object(
      'name', v_name, 'guaranteedPrize', 500, 'midwaySourceScheduleId', v_id,
      'midwayWeeklyTerms', (v_src->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', v_name, 'guaranteed_prize', 500,
        'short_description', '500 Chip Guarantee. Rebuys And Add-On. 5,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 12.')));
  v_projected := v_cat || jsonb_build_array(v_new);

  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
    RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'public'
    AS %L
  $ddl$, format('SELECT %L::jsonb', v_projected::text));

  IF public.fn_ca_midway_weekly_catalog() IS DISTINCT FROM v_projected THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_POSTIMAGE_MISMATCH';
  END IF;
END
$catalog$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog() TO service_role;

-- The board row reads the catalog through a01. A schema-only copy has no board.
INSERT INTO public.tournament_schedules
  (id, union_id, club_id, name, description, active, days_of_week, start_times_utc, interval_minutes, config, time_zone)
SELECT (e->>'id')::uuid, (e->>'union_id')::uuid, (e->>'club_id')::uuid, e->>'name', e->>'description', true,
       ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::integer),
       ARRAY(SELECT jsonb_array_elements_text(e->'start_times_utc')),
       NULL, e->'config', e->>'time_zone'
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
 WHERE e->>'id' = '99f44299-9b4e-488b-b4e8-5dc066115b1b'
   AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd'::uuid);

DO $verify$
DECLARE
  v_cat jsonb := public.fn_ca_midway_weekly_catalog();
  v_active integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*),
         sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')),
         sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')
             * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0))
    INTO v_active, v_starts, v_gtd
    FROM jsonb_array_elements(v_cat) e WHERE (e->>'active')::boolean;
  IF jsonb_array_length(v_cat) <> 159 OR v_active <> 29 OR v_starts <> 218 OR v_gtd <> 430750 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%', v_active, v_starts, v_gtd;
  END IF;
  -- The Nightly 35K satellite feeders stay on, every day, six starts between them.
  IF (SELECT count(*) FROM jsonb_array_elements(v_cat) e
       WHERE e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')
         AND (e->>'active')::boolean AND jsonb_array_length(e->'days_of_week') = 7
         AND jsonb_array_length(e->'start_times_utc') >= 2) <> 2 THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDERS_CHANGED';
  END IF;

  -- Tournaments never start at the same time (owner 2026-10-16).
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_cat) e,
                  jsonb_array_elements_text(e->'days_of_week') d,
                  jsonb_array_elements_text(e->'start_times_utc') tm
     WHERE (e->>'active')::boolean GROUP BY d, tm HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'MIDWAY_TWO_EVENTS_SHARE_A_START';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd')
     AND NOT EXISTS (SELECT 1 FROM public.tournament_schedules s
                      WHERE s.id = '99f44299-9b4e-488b-b4e8-5dc066115b1b' AND s.active AND s.name = '10 Chip Rebuy + Add-On (PLO5)'
                        AND s.start_times_utc = ARRAY['23:30'] AND s.days_of_week = ARRAY[0,1,2,3,4,5,6]) THEN
    RAISE EXCEPTION 'MIDWAY_BOARD_DID_NOT_FOLLOW_THE_CATALOG';
  END IF;
END
$verify$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
-- @probe-for: smarter_private.daily_window_start_carveout
DO $probe$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
                  WHERE e->>'id' = '99f44299-9b4e-488b-b4e8-5dc066115b1b' AND e->'config'->>'guaranteedPrize' = '500') THEN
    RAISE EXCEPTION 'probe_midway_late_plo5_missing';
  END IF;
  IF NOT smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid, NULL, '10 Chip Rebuy + Add-On (PLO5)', '23:30'::time)
     OR smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid, NULL, '10 Chip Rebuy + Add-On (PLO5)', '23:45'::time)
     OR smarter_private.daily_window_start_carveout(NULL, '002c2d27-9584-4e52-835a-bb2be148fc81'::uuid, '10 Chip Rebuy + Add-On (PLO5)', '23:30'::time)
     OR NOT smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid, NULL, 'Midnight Free Buy (NLH)', '00:30'::time)
     OR NOT smarter_private.daily_window_start_carveout('fade0000-0000-0000-0000-000000000001'::uuid, NULL, 'Nightly 35K Satellite 5', '23:45'::time) THEN
    RAISE EXCEPTION 'probe_daily_window_exceptions_wrong';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
