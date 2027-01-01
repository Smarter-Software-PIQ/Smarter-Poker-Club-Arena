-- 20261231194149_the_midway_schedule_follows_where_real_players_play
--
-- THE MIDWAY SCHEDULE FOLLOWS WHERE REAL PLAYERS PLAY (2026-12-31).
--
-- Owner, 2026-12-31 13:36 Chicago, after a 14 day audit of which Midway
-- tournaments real players enter: "go ahead and do all of these suggestions
-- except for adding more sit n go's ... Adjust any and all guarantees as you
-- see fit. and if you wanted to add in any smaller tournaments throughout the
-- day (when most humans are present) that is up to you to do."
--
-- What the audit read (2026-12-17 to 2026-12-31, completed Midway events):
-- 207 real players. 170 played the Free Buys, 65 paid into an MTT. Paid entries
-- sit at 5 to 15 chips and in the Nightly 35K. 79% of Nightly 35K satellites,
-- 95% of 100 Chip Mystery satellites and 94% of Sunday 200 satellites ran with
-- no real player. The 100 Chip Mystery Bounty drew 5 real entries in 13 nights
-- and the 40 Chip Bounty Freezeout 4 in 14.
--
-- Changed series (catalog entry, then its board row through a01):
--   f54d66e4 Nightly 35K Satellite 5     6 starts a day -> 09:15, 19:45
--   f44bc95c Nightly 35K Satellite 5     6 starts a day -> 10:45, 13:15, 16:15, 21:45
--            (the six starts real players entered; the feeders stay on every day)
--   a70c1028-2100-...a1 100 Chip Mystery Satellite 15   retired
--   a70c1028-2100-...a2 100 Chip Mystery Satellite 15   6 starts a day -> 13:45, 22:45
--   b0b18d55 Sunday Deep Stack Satellite 25   daily -> Friday, Saturday, Sunday
--   e7ffa8ec Sunday Deep Stack Satellite 30   daily -> Friday, Saturday
--   a70c1028-2100-...01 100 Chip Mystery Bounty (NLH)   daily -> Saturday, 40,000 unchanged
--   a70c1028-2000-...01 40 Chip Bounty Freezeout        retired
--   496fe7e6 Sunrise Bounty (NLH)        5 days -> every day
--   9e781e73 Lunch Rush (NLH Deep)       Friday, Saturday -> Monday to Saturday
--            (Sunday noon is the Sunday 10K)
--   95091bcf Happy Hour Bounty (NLH)     5 days -> every day
--   02c9209a Dinner Break PLO (PLO4)     retired; Wednesday PLO Stack stays
-- New series, each a copy of a maintained owner-sheet event's terms:
--   10 Chip Mystery Bounty (NLH)  Sunday to Friday 21:00, 1,000 guaranteed
--                                 (Midweek Mystery 294809bd at half the price)
--   20 Chip Bounty (NLH)          every day 18:30, 1,000 guaranteed, rebuys
--                                 (Midweek Bounty 92af3d78, unchanged terms)
--   Night Owl Turbo (NLH)         23:00 except Monday, 5 chips, 500 guaranteed
--                                 (Breakfast Turbo 23f7a9ff)
--   3 Chip Turbo (NLH)            every day 09:30, 13:30, 22:00, 300 guaranteed
--                                 (Breakfast Turbo 23f7a9ff at 3 chips)
-- The Sunday 200 Deep Stack is left as it is: seats and satellite tickets are
-- already sold into it.
--
-- The catalog grows 149 -> 153 entries. Active series 24 -> 25, weekly starts
-- 265 -> 176, weekly guarantees 619,250 -> 392,050. No two events share a start.
-- An occurrence already posted keeps its terms and runs; the spawner posts the
-- new calendar from here on.
--
-- The Nightly 35K satellite guard (owner 2026-12-17) keeps both feeders on,
-- every day; its six-starts-each floor becomes two, by this owner order.
--
-- Chips, not money. No table, cron, sweep or repair loop.
-- periodic-work: none added.
--
-- @live-proof: (SELECT count(*) = 25 FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e WHERE (e->>'active')::boolean) AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'e6e07ddb-7ff6-442d-acd9-072574cd9b0d' AND active AND start_times_utc = ARRAY['21:00']) AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa' AND active AND start_times_utc = ARRAY['09:15','19:45'])

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';
SET LOCAL ca.nightly_35k_satellites_owner_order = 'Owner 2026-12-31 13:36 Chicago: do all of these suggestions; the Nightly 35K satellites run at the six starts real players enter';

-- The feeders stay on, every day. Two starts each is the floor now.
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_nightly_35k_satellites_stay_on()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_order text := btrim(coalesce(current_setting('ca.nightly_35k_satellites_owner_order', true), ''));
BEGIN
  IF NEW.id NOT IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid,
                    'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'::uuid) THEN
    RETURN NEW;
  END IF;
  IF NEW.active IS TRUE
     AND NEW.days_of_week @> ARRAY[0,1,2,3,4,5,6]
     AND cardinality(NEW.start_times_utc) >= 2
     AND NEW.config->>'type' = 'satellite'
     AND NEW.config->>'satelliteTargetName' = 'Nightly 35K (NLH)' THEN
    RETURN NEW;
  END IF;
  IF length(v_order) >= 20 THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'NIGHTLY_35K_SATELLITES_STAY_ON: schedule % would stop qualifying players and horses into the Nightly 35K (active=%, days=%, starts=%). Owner orders 2026-12-17 and 2026-12-31: both feeders run every day, at least two starts each.',
    NEW.id, NEW.active, NEW.days_of_week, cardinality(NEW.start_times_utc)
    USING ERRCODE = 'check_violation';
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_nightly_35k_satellites_stay_on() FROM PUBLIC, anon, authenticated, service_role;

DO $catalog$
DECLARE
  v_cat jsonb := public.fn_ca_midway_weekly_catalog();
  v_union constant text := 'fade0000-0000-0000-0000-000000000001';
  v_rev constant text := 'owner-sheet-2026-11-07-v1';
  v_changes constant jsonb := '{
    "f54d66e4-4129-4bf1-8f0e-b267e4e08dfa": {"start_times_utc": ["09:15","19:45"]},
    "f44bc95c-6f9c-4e88-9aff-b767bab5c5a4": {"start_times_utc": ["10:45","13:15","16:15","21:45"]},
    "a70c1028-2100-4000-9000-0000000000a1": {"active": false},
    "a70c1028-2100-4000-9000-0000000000a2": {"start_times_utc": ["13:45","22:45"]},
    "b0b18d55-26de-428c-a016-6963e67433fe": {"days_of_week": [0,5,6]},
    "e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4": {"days_of_week": [5,6]},
    "a70c1028-2100-4000-9000-000000000001": {"days_of_week": [6], "description": "Saturday Mystery Bounty, 9:00 PM Central"},
    "a70c1028-2000-4000-9000-000000000001": {"active": false},
    "496fe7e6-28a9-4383-9038-692fcf48fa0a": {"days_of_week": [0,1,2,3,4,5,6]},
    "9e781e73-bc37-400b-a2e9-fb9cef8ff859": {"days_of_week": [1,2,3,4,5,6]},
    "95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b": {"days_of_week": [0,1,2,3,4,5,6]},
    "02c9209a-eb36-4baf-9bca-b698d3d2f99d": {"active": false}
  }'::jsonb;
  -- What each changed entry reads before this file. A different preimage stops it.
  v_before constant jsonb := '{
    "f54d66e4-4129-4bf1-8f0e-b267e4e08dfa": {"active": true, "days_of_week": [0,1,2,3,4,5,6], "start_times_utc": ["06:15","09:15","11:45","14:45","19:45","23:45"]},
    "f44bc95c-6f9c-4e88-9aff-b767bab5c5a4": {"active": true, "days_of_week": [0,1,2,3,4,5,6], "start_times_utc": ["01:15","07:45","10:45","13:15","16:15","21:45"]},
    "a70c1028-2100-4000-9000-0000000000a1": {"active": true, "days_of_week": [0,1,2,3,4,5,6], "start_times_utc": ["06:45","09:30","12:15","15:00","17:15","22:15"]},
    "a70c1028-2100-4000-9000-0000000000a2": {"active": true, "days_of_week": [0,1,2,3,4,5,6], "start_times_utc": ["08:15","11:00","13:45","16:00","18:15","22:45"]},
    "b0b18d55-26de-428c-a016-6963e67433fe": {"active": true, "days_of_week": [0,1,2,3,4,5,6], "start_times_utc": ["11:15"]},
    "e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4": {"active": true, "days_of_week": [0,1,2,3,4,5,6], "start_times_utc": ["17:45"]},
    "a70c1028-2100-4000-9000-000000000001": {"active": true, "days_of_week": [0,1,2,3,4,5,6], "start_times_utc": ["21:00"]},
    "a70c1028-2000-4000-9000-000000000001": {"active": true, "days_of_week": [0,1,2,3,4,5,6], "start_times_utc": ["20:00"]},
    "496fe7e6-28a9-4383-9038-692fcf48fa0a": {"active": true, "days_of_week": [0,1,2,3,5], "start_times_utc": ["08:00"]},
    "9e781e73-bc37-400b-a2e9-fb9cef8ff859": {"active": true, "days_of_week": [5,6], "start_times_utc": ["12:00"]},
    "95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b": {"active": true, "days_of_week": [1,3,4,5,6], "start_times_utc": ["17:30"]},
    "02c9209a-eb36-4baf-9bca-b698d3d2f99d": {"active": true, "days_of_week": [1,2,4], "start_times_utc": ["18:30"]}
  }'::jsonb;
  v_mystery jsonb; v_bounty jsonb; v_turbo jsonb;
  v_new jsonb := '[]'::jsonb;
  v_projected jsonb;
  v_n integer; v_active integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE (e->>'active')::boolean),
         coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc'))
                    FILTER (WHERE (e->>'active')::boolean), 0)
    INTO v_n, v_active, v_starts
    FROM jsonb_array_elements(v_cat) e;
  IF v_n <> 149 OR v_active <> 24 OR v_starts <> 265 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED: entries=%, active=%, starts=%', v_n, v_active, v_starts;
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(v_cat) e
       JOIN jsonb_each(v_before) b ON b.key = e->>'id'
      WHERE e @> b.value AND e->>'union_id' = v_union
        AND e->'config'->>'midwayWeeklyRevision' = v_rev) <> 12 THEN
    RAISE EXCEPTION 'MIDWAY_CHANGED_SERIES_PREIMAGE_CHANGED';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) e
              WHERE e->>'id' IN ('e6e07ddb-7ff6-442d-acd9-072574cd9b0d', 'e173571f-7b5e-46f7-9634-a5094f8cd45b', '08d30c4a-b287-430c-8635-c7465682c734', '6cfe1d6a-0b6a-4ab9-b6f0-02a197b407c1')) THEN
    RAISE EXCEPTION 'MIDWAY_NEW_SERIES_ALREADY_PRESENT';
  END IF;

  -- The three maintained owner-sheet events whose terms the new series copy.
  SELECT e INTO v_mystery FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = '294809bd-2ea8-453b-8e46-abfa8a2124da'
     AND e->'config' @> '{"type":"mystery_bounty","buyIn":20,"rebuyCost":20,"bountyAmount":10,"isRebuy":true,"gameVariant":"nlh"}'::jsonb
     AND e->'config'->'midwayWeeklyTerms' @> '{"buy_in_amount":18,"buy_in_fee":2,"bounty_amount":10,"mystery_bounty_min":5,"mystery_bounty_max":100,"is_mystery_bounty":true,"mystery_bounty_pool_percent":100}'::jsonb;
  SELECT e INTO v_bounty FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = '92af3d78-5a4c-4226-878e-fdf0bfd51db2'
     AND e->'config' @> '{"type":"bounty","buyIn":20,"rebuyCost":20,"bountyAmount":5,"isRebuy":true,"gameVariant":"nlh","guaranteedPrize":1000}'::jsonb
     AND e->'config'->'midwayWeeklyTerms' @> '{"buy_in_amount":18,"buy_in_fee":2,"bounty_amount":5,"guaranteed_prize":1000,"variant":"bounty"}'::jsonb;
  SELECT e INTO v_turbo FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = '23f7a9ff-914a-4d3e-b803-928671f775fa'
     AND e->'config' @> '{"type":"rebuy","buyIn":5,"rebuyCost":5,"isRebuy":true,"gameVariant":"nlh","blindPreset":"TURBO","startingStack":5000}'::jsonb
     AND e->'config'->'midwayWeeklyTerms' @> '{"buy_in_amount":4.5,"buy_in_fee":0.5,"rebuy_cost":5,"addon_cost":5,"is_turbo":true}'::jsonb;
  IF v_mystery IS NULL OR v_bounty IS NULL OR v_turbo IS NULL THEN
    RAISE EXCEPTION 'MIDWAY_TEMPLATE_PREIMAGE_CHANGED';
  END IF;

  -- 10 Chip Mystery Bounty: Midweek Mystery at half the price. 5 of each 10
  -- funds the chests, as in every mystery event (fn_ca_mystery_mtt_terms).
  v_new := v_new || jsonb_build_array(v_mystery || jsonb_build_object(
    'id', 'e6e07ddb-7ff6-442d-acd9-072574cd9b0d', 'name', '10 Chip Mystery Bounty (NLH)', 'active', true,
    'description', 'Mystery Bounty, 9:00 PM Central, Sunday To Friday',
    'days_of_week', '[0,1,2,3,4,5]'::jsonb, 'start_times_utc', '["21:00"]'::jsonb,
    'config', (v_mystery->'config') || jsonb_build_object(
      'name', '10 Chip Mystery Bounty (NLH)', 'buyIn', 10, 'rebuyCost', 10,
      'addOnCost', 10, 'addonCost', 10, 'bountyAmount', 5, 'guaranteedPrize', 1000,
      'midwaySourceScheduleId', 'e6e07ddb-7ff6-442d-acd9-072574cd9b0d',
      'midwayWeeklyTerms', (v_mystery->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', '10 Chip Mystery Bounty (NLH)', 'buy_in_amount', 9, 'buy_in_fee', 1,
        'rebuy_cost', 10, 'addon_cost', 10, 'bounty_amount', 5,
        'mystery_bounty_min', 2.5, 'mystery_bounty_max', 50, 'guaranteed_prize', 1000,
        'short_description', '1,000 Chip Guarantee. 10,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 12.'))));

  -- 20 Chip Bounty: Midweek Bounty's terms, every day.
  v_new := v_new || jsonb_build_array(v_bounty || jsonb_build_object(
    'id', 'e173571f-7b5e-46f7-9634-a5094f8cd45b', 'name', '20 Chip Bounty (NLH)', 'active', true,
    'description', 'Daily Bounty, 6:30 PM Central',
    'days_of_week', '[0,1,2,3,4,5,6]'::jsonb, 'start_times_utc', '["18:30"]'::jsonb,
    'config', (v_bounty->'config') || jsonb_build_object(
      'name', '20 Chip Bounty (NLH)', 'midwaySourceScheduleId', 'e173571f-7b5e-46f7-9634-a5094f8cd45b',
      'midwayWeeklyTerms', (v_bounty->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', '20 Chip Bounty (NLH)',
        'short_description', '1,000 Chip Guarantee. 10,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 12.'))));

  -- Night Owl Turbo: Breakfast Turbo's terms at 11:00 PM, 500 guaranteed.
  v_new := v_new || jsonb_build_array(v_turbo || jsonb_build_object(
    'id', '08d30c4a-b287-430c-8635-c7465682c734', 'name', 'Night Owl Turbo (NLH)', 'active', true,
    'description', 'Late Night Turbo, 11:00 PM Central',
    'days_of_week', '[0,2,3,4,5,6]'::jsonb, 'start_times_utc', '["23:00"]'::jsonb,
    'config', (v_turbo->'config') || jsonb_build_object(
      'name', 'Night Owl Turbo (NLH)', 'guaranteedPrize', 500, 'midwaySourceScheduleId', '08d30c4a-b287-430c-8635-c7465682c734',
      'midwayWeeklyTerms', (v_turbo->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', 'Night Owl Turbo (NLH)', 'guaranteed_prize', 500,
        'short_description', '500 Chip Guarantee. 5,000 Starting Chips. 5 Minute Levels. Late Registration Through Level 12.'))));

  -- 3 Chip Turbo: the same terms at 3 chips (2.70 + 0.30), three starts a day.
  v_new := v_new || jsonb_build_array(v_turbo || jsonb_build_object(
    'id', '6cfe1d6a-0b6a-4ab9-b6f0-02a197b407c1', 'name', '3 Chip Turbo (NLH)', 'active', true,
    'description', 'Three Starts A Day, 9:30 AM, 1:30 PM And 10:00 PM Central',
    'days_of_week', '[0,1,2,3,4,5,6]'::jsonb, 'start_times_utc', '["09:30","13:30","22:00"]'::jsonb,
    'config', (v_turbo->'config') || jsonb_build_object(
      'name', '3 Chip Turbo (NLH)', 'buyIn', 3, 'rebuyCost', 3, 'addOnCost', 3, 'addonCost', 3,
      'guaranteedPrize', 300, 'midwaySourceScheduleId', '6cfe1d6a-0b6a-4ab9-b6f0-02a197b407c1',
      'midwayWeeklyTerms', (v_turbo->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', '3 Chip Turbo (NLH)', 'buy_in_amount', 2.7, 'buy_in_fee', 0.3,
        'rebuy_cost', 3, 'addon_cost', 3, 'guaranteed_prize', 300,
        'short_description', '300 Chip Guarantee. 5,000 Starting Chips. 5 Minute Levels. Late Registration Through Level 12.'))));

  SELECT jsonb_agg(CASE WHEN v_changes ? (e->>'id') THEN e || (v_changes->(e->>'id')) ELSE e END ORDER BY ord)
         || v_new
    INTO v_projected
    FROM jsonb_array_elements(v_cat) WITH ORDINALITY AS t(e, ord);

  -- Every installed entry survives whole; a changed one differs only in the
  -- fields named above. Each new entry carries the owner-sheet marker the
  -- engine reads (server/src/config/fixedBoard.ts isOwnerSheetRow).
  IF jsonb_array_length(v_projected) <> 153
     OR EXISTS (
       SELECT 1
         FROM jsonb_array_elements(v_cat) WITH ORDINALITY AS o(e, ord)
         JOIN jsonb_array_elements(v_projected) WITH ORDINALITY AS n(e, ord) USING (ord)
        WHERE n.e IS DISTINCT FROM o.e || coalesce(v_changes->(o.e->>'id'), '{}'::jsonb))
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_new) e
        WHERE e->'config'->>'midwayWeeklyRevision' IS DISTINCT FROM v_rev
           OR e->>'union_id' IS DISTINCT FROM v_union
           OR e->'config'->>'midwaySourceScheduleId' IS DISTINCT FROM e->>'id') THEN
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

-- The board rows follow the catalog: a01 refills each touched row from it and
-- fills each new row. A schema-only rehearsal copy has no board.
UPDATE public.tournament_schedules
   SET updated_at = clock_timestamp()
 WHERE union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
   AND id IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4',
              'a70c1028-2100-4000-9000-0000000000a1', 'a70c1028-2100-4000-9000-0000000000a2',
              'b0b18d55-26de-428c-a016-6963e67433fe', 'e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4',
              'a70c1028-2100-4000-9000-000000000001', 'a70c1028-2000-4000-9000-000000000001',
              '496fe7e6-28a9-4383-9038-692fcf48fa0a', '9e781e73-bc37-400b-a2e9-fb9cef8ff859',
              '95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b', '02c9209a-eb36-4baf-9bca-b698d3d2f99d');

INSERT INTO public.tournament_schedules
  (id, union_id, club_id, name, description, active, days_of_week, start_times_utc, interval_minutes, config, time_zone)
SELECT (e->>'id')::uuid, (e->>'union_id')::uuid, (e->>'club_id')::uuid, e->>'name', e->>'description', true,
       ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::integer),
       ARRAY(SELECT jsonb_array_elements_text(e->'start_times_utc')),
       NULL, e->'config', e->>'time_zone'
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
 WHERE e->>'id' IN ('e6e07ddb-7ff6-442d-acd9-072574cd9b0d', 'e173571f-7b5e-46f7-9634-a5094f8cd45b', '08d30c4a-b287-430c-8635-c7465682c734', '6cfe1d6a-0b6a-4ab9-b6f0-02a197b407c1')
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
  IF jsonb_array_length(v_cat) <> 153 OR v_n <> 25 OR v_starts <> 176 OR v_gtd <> 392050 THEN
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
            AND s.id::text IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4',
              'a70c1028-2100-4000-9000-0000000000a1', 'a70c1028-2100-4000-9000-0000000000a2',
              'b0b18d55-26de-428c-a016-6963e67433fe', 'e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4',
              'a70c1028-2100-4000-9000-000000000001', 'a70c1028-2000-4000-9000-000000000001',
              '496fe7e6-28a9-4383-9038-692fcf48fa0a', '9e781e73-bc37-400b-a2e9-fb9cef8ff859',
              '95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b', '02c9209a-eb36-4baf-9bca-b698d3d2f99d',
              'e6e07ddb-7ff6-442d-acd9-072574cd9b0d', 'e173571f-7b5e-46f7-9634-a5094f8cd45b', '08d30c4a-b287-430c-8635-c7465682c734', '6cfe1d6a-0b6a-4ab9-b6f0-02a197b407c1')) <> 16 THEN
    RAISE EXCEPTION 'MIDWAY_BOARD_DID_NOT_FOLLOW_THE_CATALOG';
  END IF;
END
$verify$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
BEGIN
  IF (SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE e->>'id' IN ('e6e07ddb-7ff6-442d-acd9-072574cd9b0d', 'e173571f-7b5e-46f7-9634-a5094f8cd45b', '08d30c4a-b287-430c-8635-c7465682c734', '6cfe1d6a-0b6a-4ab9-b6f0-02a197b407c1') AND (e->>'active')::boolean) <> 4 THEN
    RAISE EXCEPTION 'probe_midway_new_series_missing';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
