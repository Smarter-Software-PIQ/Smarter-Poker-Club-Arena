-- 20270101070025_midway_adds_small_buy_ins_and_a_20_chip_prime_time_bounty
--
-- MIDWAY ADDS SMALL BUY-INS AND A 20 CHIP PRIME TIME BOUNTY (2027-01-01).
--
-- Owner, 2027-01-01 00:55 Chicago: "make a couple other smaller tournaments
-- from 3-10 chip buy in's small guarantees. change the 40 chips bounty to a 20
-- chip bounty (and make sure you adjust the guarantees accordingly)".
--
-- New series (all times America/Chicago, every day):
--   Prime Time 20 Chip Bounty (NLH)  20:00, 18 + 2, 5 chip bounty, 750 guaranteed
--       The 8:00 PM event at half the price: the 40 chip series' own stack
--       (15,000), levels (8 minutes) and registration close (level 10); bounty
--       10 -> 5 and guarantee 1,500 -> 750. It takes rebuys until registration
--       closes, as every bounty MTT does (owner 2026-10-21).
--       First night Sunday 2027-01-03: the 40 chip event is already posted for
--       January 1 and 2 and those two nights keep it.
--   5 Chip Bounty (NLH)       11:30 and 19:15, 4.50 + 0.50, 2 chip bounty, 250 guaranteed
--   7 Chip Turbo (NLH)        15:15, 6.30 + 0.70, 350 guaranteed
--   10 Chip Deep Stack (NLH)  15:45, 9 + 1, 500 guaranteed
--
-- WHY A NEW SERIES AND NOT THE OLD 8:00 PM ROW. The tournaments trigger
-- fn_ca_bounty_mtt_rebuys_until_registration_closes names the 40 chip series
-- (a70c1028-2000-4000-9000-000000000001) by id: it writes 36 + 4 onto every
-- new occurrence of that series and holds it a freezeout. A 20 chip event on
-- that id would pass through a rule written for a 40 chip one. The old row
-- stays in the catalog, inactive, exactly as it is; the 20 chip event is a
-- series of its own and the general bounty rule applies to it.
--
-- The times were moved off anything already on the board: 7:30 PM is the
-- Wednesday PLO Stack, 3:00 PM and 4:00 PM still hold satellites posted under
-- the old timetable for January 1 and 2, and 4:00 PM sits 15 minutes from a
-- Nightly 35K satellite. Every start is inside 06:00 to 23:00.
--
-- The catalog grows 153 -> 157 entries. Active series 25 -> 29, weekly starts
-- 176 -> 211, weekly guarantees 392,050 -> 406,750. No installed entry changes.
-- No two events share a start. An occurrence already posted keeps its terms
-- and runs; nothing is cancelled and no chip moves.
--
-- Chips, not money. No table, cron, sweep or repair loop.
-- periodic-work: none added.
--
-- @live-proof: (SELECT count(*) = 29 FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e WHERE (e->>'active')::boolean) AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'da73d0af-077d-4412-b9aa-bd5ab7b76d70' AND active AND start_times_utc = ARRAY['20:00'] AND (config->>'buyIn')::numeric = 20 AND (config->>'guaranteedPrize')::numeric = 750) AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd' AND active AND start_times_utc = ARRAY['11:30','19:15'])

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';

DO $catalog$
DECLARE
  v_cat jsonb := public.fn_ca_midway_weekly_catalog();
  v_union constant text := 'fade0000-0000-0000-0000-000000000001';
  v_rev constant text := 'owner-sheet-2026-11-07-v1';
  v_ids constant text[] := ARRAY['da73d0af-077d-4412-b9aa-bd5ab7b76d70', 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd',
                                 'cdd880b4-36ab-4a1a-94fb-9f919911e2f1', 'd690ed66-8d5b-428d-94d7-1516729421bf'];
  v_forty jsonb; v_turbo jsonb; v_deep jsonb;
  v_new jsonb := '[]'::jsonb;
  v_projected jsonb;
  v_n integer; v_active integer; v_starts integer;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE (e->>'active')::boolean),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc'))
                    FILTER (WHERE (e->>'active')::boolean), 0)
    INTO v_n, v_active, v_starts
    FROM jsonb_array_elements(v_cat) e;
  IF v_n <> 153 OR v_active <> 25 OR v_starts <> 176 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED: entries=%, active=%, starts=%', v_n, v_active, v_starts;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) e WHERE e->>'id' = ANY (v_ids)) THEN
    RAISE EXCEPTION 'MIDWAY_NEW_SERIES_ALREADY_PRESENT';
  END IF;

  -- The three owner-sheet events whose terms the new series copy. The 40 chip
  -- series must still be the retired 8:00 PM freezeout this file reads it as.
  SELECT e INTO v_forty FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = 'a70c1028-2000-4000-9000-000000000001'
     AND e @> '{"active":false,"days_of_week":[0,1,2,3,4,5,6],"start_times_utc":["20:00"],"time_zone":"America/Chicago"}'::jsonb
     AND e->'config' @> '{"type":"bounty","buyIn":40,"bountyAmount":10,"guaranteedPrize":1500,"isRebuy":false,"addOnAvailable":false,"gameVariant":"nlh","startingStack":15000,"lateRegistrationLevels":10}'::jsonb
     AND e->'config'->'midwayWeeklyTerms' @> '{"buy_in_amount":36,"buy_in_fee":4,"bounty_amount":10,"guaranteed_prize":1500,"variant":"bounty","is_bounty":true,"is_rebuy":false,"add_on_available":false,"starting_chips":15000,"late_reg_levels":10}'::jsonb;
  SELECT e INTO v_turbo FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = '23f7a9ff-914a-4d3e-b803-928671f775fa'
     AND e->'config' @> '{"type":"rebuy","buyIn":5,"rebuyCost":5,"isRebuy":true,"gameVariant":"nlh","blindPreset":"TURBO","startingStack":5000}'::jsonb
     AND e->'config'->'midwayWeeklyTerms' @> '{"buy_in_amount":4.5,"buy_in_fee":0.5,"rebuy_cost":5,"addon_cost":5,"is_turbo":true,"is_bounty":false,"variant":"freezeout"}'::jsonb;
  SELECT e INTO v_deep FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = '476297c0-adfc-412d-a055-9707c8513d78'
     AND e->'config' @> '{"type":"rebuy","buyIn":10,"rebuyCost":10,"addOnCost":10,"isRebuy":true,"gameVariant":"nlh","blindPreset":"DEEPSTACK","startingStack":10000}'::jsonb
     AND e->'config'->'midwayWeeklyTerms' @> '{"buy_in_amount":9,"buy_in_fee":1,"rebuy_cost":10,"addon_cost":10,"is_turbo":false,"is_bounty":false,"starting_chips":10000}'::jsonb;
  IF v_forty IS NULL OR v_turbo IS NULL OR v_deep IS NULL THEN
    RAISE EXCEPTION 'MIDWAY_TEMPLATE_PREIMAGE_CHANGED';
  END IF;

  -- Prime Time 20 Chip Bounty: the 8:00 PM event at 20 chips (18 + 2), bounty
  -- 5, 750 guaranteed, rebuys until registration closes. An empty
  -- previousStartTimes with startTimesEffectiveFrom is the spawner's own
  -- "this event did not exist before that date" (scheduleTimeChange).
  v_new := v_new || jsonb_build_array(v_forty || jsonb_build_object(
    'id', 'da73d0af-077d-4412-b9aa-bd5ab7b76d70', 'name', 'Prime Time 20 Chip Bounty (NLH)', 'active', true,
    'description', 'Daily Bounty, 8:00 PM Central',
    'days_of_week', '[0,1,2,3,4,5,6]'::jsonb, 'start_times_utc', '["20:00"]'::jsonb,
    'config', (v_forty->'config') || jsonb_build_object(
      'name', 'Prime Time 20 Chip Bounty (NLH)', 'buyIn', 20, 'bountyAmount', 5, 'guaranteedPrize', 750,
      'isRebuy', true, 'isReentry', true, 'rebuyCost', 20, 'rebuyChips', 15000, 'rebuyLevels', 10,
      'maxRebuys', NULL, 'maxReentries', NULL,
      'previousStartTimes', '[]'::jsonb, 'startTimesEffectiveFrom', '2027-01-03',
      'midwaySourceScheduleId', 'da73d0af-077d-4412-b9aa-bd5ab7b76d70',
      'midwayWeeklyTerms', (v_forty->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', 'Prime Time 20 Chip Bounty (NLH)', 'buy_in_amount', 18, 'buy_in_fee', 2,
        'bounty_amount', 5, 'guaranteed_prize', 750,
        'is_rebuy', true, 'is_reentry', true, 'rebuy_cost', 20, 'rebuy_chips', 15000, 'rebuy_levels', 10,
        'max_rebuys', NULL, 'max_reentries', NULL,
        'short_description', '750 Chip Guarantee. 15,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 10.'))));

  -- 5 Chip Bounty: Breakfast Turbo's terms with a 2 chip bounty, twice a day.
  v_new := v_new || jsonb_build_array(v_turbo || jsonb_build_object(
    'id', 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd', 'name', '5 Chip Bounty (NLH)', 'active', true,
    'description', 'Turbo Bounty, 11:30 AM And 7:15 PM Central',
    'days_of_week', '[0,1,2,3,4,5,6]'::jsonb, 'start_times_utc', '["11:30","19:15"]'::jsonb,
    'config', (v_turbo->'config') || jsonb_build_object(
      'name', '5 Chip Bounty (NLH)', 'type', 'bounty', 'bountyAmount', 2, 'guaranteedPrize', 250,
      'midwaySourceScheduleId', 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd',
      'midwayWeeklyTerms', (v_turbo->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', '5 Chip Bounty (NLH)', 'is_bounty', true, 'variant', 'bounty', 'bounty_amount', 2,
        'guaranteed_prize', 250,
        'short_description', '250 Chip Guarantee. 2 Chip Bounties. 5,000 Starting Chips. 5 Minute Levels. Late Registration Through Level 12.'))));

  -- 7 Chip Turbo: the same turbo at 7 chips (6.30 + 0.70).
  v_new := v_new || jsonb_build_array(v_turbo || jsonb_build_object(
    'id', 'cdd880b4-36ab-4a1a-94fb-9f919911e2f1', 'name', '7 Chip Turbo (NLH)', 'active', true,
    'description', 'Afternoon Turbo, 3:15 PM Central',
    'days_of_week', '[0,1,2,3,4,5,6]'::jsonb, 'start_times_utc', '["15:15"]'::jsonb,
    'config', (v_turbo->'config') || jsonb_build_object(
      'name', '7 Chip Turbo (NLH)', 'buyIn', 7, 'rebuyCost', 7, 'addOnCost', 7, 'addonCost', 7,
      'guaranteedPrize', 350, 'midwaySourceScheduleId', 'cdd880b4-36ab-4a1a-94fb-9f919911e2f1',
      'midwayWeeklyTerms', (v_turbo->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', '7 Chip Turbo (NLH)', 'buy_in_amount', 6.3, 'buy_in_fee', 0.7,
        'rebuy_cost', 7, 'addon_cost', 7, 'guaranteed_prize', 350,
        'short_description', '350 Chip Guarantee. 5,000 Starting Chips. 5 Minute Levels. Late Registration Through Level 12.'))));

  -- 10 Chip Deep Stack: Morning Grind Deepstack's terms, 500 guaranteed.
  v_new := v_new || jsonb_build_array(v_deep || jsonb_build_object(
    'id', 'd690ed66-8d5b-428d-94d7-1516729421bf', 'name', '10 Chip Deep Stack (NLH)', 'active', true,
    'description', 'Afternoon Deep Stack, 3:45 PM Central',
    'days_of_week', '[0,1,2,3,4,5,6]'::jsonb, 'start_times_utc', '["15:45"]'::jsonb,
    'config', (v_deep->'config') || jsonb_build_object(
      'name', '10 Chip Deep Stack (NLH)', 'guaranteedPrize', 500,
      'midwaySourceScheduleId', 'd690ed66-8d5b-428d-94d7-1516729421bf',
      'midwayWeeklyTerms', (v_deep->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', '10 Chip Deep Stack (NLH)', 'guaranteed_prize', 500,
        'short_description', '500 Chip Guarantee. 10,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 12.'))));

  v_projected := v_cat || v_new;

  -- Every installed entry survives whole and in place. Each new entry carries
  -- the owner-sheet marker the engine reads, its own identity, the price its
  -- name says, a fee of one tenth, and a start inside 06:00 to 23:00.
  IF jsonb_array_length(v_projected) <> 157
     OR EXISTS (
       SELECT 1
         FROM jsonb_array_elements(v_cat) WITH ORDINALITY AS o(e, ord)
         JOIN jsonb_array_elements(v_projected) WITH ORDINALITY AS n(e, ord) USING (ord)
        WHERE n.e IS DISTINCT FROM o.e)
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_new) e
        WHERE e->'config'->>'midwayWeeklyRevision' IS DISTINCT FROM v_rev
           OR e->>'union_id' IS DISTINCT FROM v_union
           OR e->>'club_id' IS DISTINCT FROM v_union
           OR e->>'time_zone' IS DISTINCT FROM 'America/Chicago'
           OR e->'config'->>'midwaySourceScheduleId' IS DISTINCT FROM e->>'id'
           OR e->'config'->>'name' IS DISTINCT FROM e->>'name'
           OR e->'config'->'midwayWeeklyTerms'->>'name' IS DISTINCT FROM e->>'name'
           OR (e->'config'->>'buyIn')::numeric IS DISTINCT FROM substring(e->>'name' from '([0-9]+) Chip')::numeric
           OR (e->'config'->'midwayWeeklyTerms'->>'buy_in_amount')::numeric
              + (e->'config'->'midwayWeeklyTerms'->>'buy_in_fee')::numeric IS DISTINCT FROM (e->'config'->>'buyIn')::numeric
           OR (e->'config'->'midwayWeeklyTerms'->>'buy_in_fee')::numeric * 10 IS DISTINCT FROM (e->'config'->>'buyIn')::numeric
           OR (e->'config'->'midwayWeeklyTerms'->>'rebuy_cost')::numeric IS DISTINCT FROM (e->'config'->>'buyIn')::numeric
           OR (e->'config'->>'rebuyCost')::numeric IS DISTINCT FROM (e->'config'->>'buyIn')::numeric
           OR (e->'config'->'midwayWeeklyTerms'->>'guaranteed_prize')::numeric IS DISTINCT FROM (e->'config'->>'guaranteedPrize')::numeric
           OR (e->'config'->'midwayWeeklyTerms'->>'bounty_amount')::numeric IS DISTINCT FROM (e->'config'->>'bountyAmount')::numeric
           OR (e->'config'->'midwayWeeklyTerms'->>'is_rebuy')::boolean IS NOT TRUE
           OR (e->'config'->>'isRebuy')::boolean IS NOT TRUE
           OR e::text ~* 'freezeout -|1\.5K|40 Chip'
           OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(e->'start_times_utc') tm
                       WHERE tm !~ '^[0-2][0-9]:[0-5][0-9]$' OR tm < '06:00' OR tm > '23:00')) THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PROJECTION_FAILED';
  END IF;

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

-- The board rows follow the catalog: a01 fills each new row from it. A
-- schema-only rehearsal copy has no board.
INSERT INTO public.tournament_schedules
  (id, union_id, club_id, name, description, active, days_of_week, start_times_utc, interval_minutes, config, time_zone)
SELECT (e->>'id')::uuid, (e->>'union_id')::uuid, (e->>'club_id')::uuid, e->>'name', e->>'description', true,
       ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::integer),
       ARRAY(SELECT jsonb_array_elements_text(e->'start_times_utc')),
       NULL, e->'config', e->>'time_zone'
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
 WHERE e->>'id' IN ('da73d0af-077d-4412-b9aa-bd5ab7b76d70', 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd',
                    'cdd880b4-36ab-4a1a-94fb-9f919911e2f1', 'd690ed66-8d5b-428d-94d7-1516729421bf')
   AND EXISTS (SELECT 1 FROM public.tournament_schedules
                WHERE id = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid);

DO $verify$
DECLARE
  v_cat jsonb := public.fn_ca_midway_weekly_catalog();
  v_n integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')), 0),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')
                      * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0)), 0)
    INTO v_n, v_starts, v_gtd
    FROM jsonb_array_elements(v_cat) e
   WHERE (e->>'active')::boolean;
  IF jsonb_array_length(v_cat) <> 157 OR v_n <> 29 OR v_starts <> 211 OR v_gtd <> 406750 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%', v_n, v_starts, v_gtd;
  END IF;

  -- The Nightly 35K satellite feeders stay on, every day, six starts between them.
  IF (SELECT count(*) FROM jsonb_array_elements(v_cat) e
       WHERE e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')
         AND (e->>'active')::boolean
         AND jsonb_array_length(e->'days_of_week') = 7
         AND jsonb_array_length(e->'start_times_utc') >= 2) <> 2
     OR (SELECT sum(jsonb_array_length(e->'start_times_utc')) FROM jsonb_array_elements(v_cat) e
          WHERE e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')) <> 6 THEN
    RAISE EXCEPTION 'NIGHTLY_35K_FEEDERS_CHANGED';
  END IF;

  -- Tournaments never start at the same time (owner 2026-10-16).
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(v_cat) e,
           jsonb_array_elements_text(e->'days_of_week') d,
           jsonb_array_elements_text(e->'start_times_utc') tm
     WHERE (e->>'active')::boolean
     GROUP BY d, tm HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'MIDWAY_TWO_EVENTS_SHARE_A_START';
  END IF;

  -- Satellites feed three events, and only these three (owner 2026-12-18).
  IF (SELECT jsonb_object_agg(f.target, f.starts)
        FROM (SELECT e->'config'->>'satelliteTargetName' AS target,
                     sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')) AS starts
                FROM jsonb_array_elements(v_cat) e
               WHERE (e->>'active')::boolean
                 AND (e->'config'->>'type' = 'satellite' OR e->>'name' ILIKE '%satellite%')
               GROUP BY 1) f)
       IS DISTINCT FROM '{"Nightly 35K (NLH)": 42, "Sunday 200 Deep Stack": 5, "100 Chip Mystery Bounty (NLH)": 14}'::jsonb THEN
    RAISE EXCEPTION 'MIDWAY_SATELLITES_FEED_THREE_EVENTS';
  END IF;

  -- Every active satellite still names an active target.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_cat) s
     WHERE (s->>'active')::boolean AND s->'config'->>'type' = 'satellite'
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) t
                        WHERE (t->>'active')::boolean AND t->>'name' = s->'config'->>'satelliteTargetName')) THEN
    RAISE EXCEPTION 'MIDWAY_SATELLITE_LOST_ITS_TARGET';
  END IF;

  -- Where a board exists it reads what the catalog reads.
  IF EXISTS (SELECT 1 FROM public.tournament_schedules
              WHERE id = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid)
     AND (SELECT count(*) FROM public.tournament_schedules s
           JOIN jsonb_array_elements(v_cat) e ON e->>'id' = s.id::text
          WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
            AND s.active = (e->>'active')::boolean
            AND to_jsonb(s.days_of_week) = e->'days_of_week'
            AND to_jsonb(s.start_times_utc) = e->'start_times_utc'
            AND s.name = e->>'name'
            AND s.time_zone = e->>'time_zone'
            AND (s.config->>'buyIn')::numeric = (e->'config'->>'buyIn')::numeric
            AND (s.config->>'guaranteedPrize')::numeric = (e->'config'->>'guaranteedPrize')::numeric
            AND s.id::text IN ('da73d0af-077d-4412-b9aa-bd5ab7b76d70', 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd',
                               'cdd880b4-36ab-4a1a-94fb-9f919911e2f1', 'd690ed66-8d5b-428d-94d7-1516729421bf')) <> 4 THEN
    RAISE EXCEPTION 'MIDWAY_BOARD_DID_NOT_FOLLOW_THE_CATALOG';
  END IF;
END
$verify$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
BEGIN
  IF (SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE e->>'id' IN ('da73d0af-077d-4412-b9aa-bd5ab7b76d70', 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd',
                          'cdd880b4-36ab-4a1a-94fb-9f919911e2f1', 'd690ed66-8d5b-428d-94d7-1516729421bf')
         AND (e->>'active')::boolean) <> 4 THEN
    RAISE EXCEPTION 'probe_midway_new_series_missing';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
