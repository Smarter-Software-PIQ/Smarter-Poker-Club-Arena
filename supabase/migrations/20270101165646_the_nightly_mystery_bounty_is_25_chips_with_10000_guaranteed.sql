-- 20270101165646_the_nightly_mystery_bounty_is_25_chips_with_10000_guaranteed
--
-- THE 9:00 PM MYSTERY BOUNTY IS 25 CHIPS, 10,000 GUARANTEED, EVERY DAY (2027-01-01).
--
-- Owner, 2027-01-01 10:43 Chicago: "change all future 100 chip mystery bounties
-- including today's event to a 25 chip mystery bounty ... lower the guarantee to
-- 10k all the players that are currently registered, credit there accounts with 75
-- chip refunds, and make this tournament the same for every other day of the week
-- as well."
--
-- Catalog (times America/Chicago):
--   a70c1028-2100-...01  100 Chip Mystery Bounty (NLH), Saturday, 40,000
--        -> 25 Chip Mystery Bounty (NLH), every day 21:00, 22.50 + 2.50, 10,000
--   e6e07ddb             10 Chip Mystery Bounty (NLH), Sunday to Friday 21:00: retired.
--        It holds the same 9:00 PM start the 25 chip event now takes every day,
--        and no two events share a start (owner 2026-10-16).
--   a70c1028-2100-...a2  satellites 15 -> 5 chips, 13:45 and 22:45, same target
--   a70c1028-2100-...a1  stays retired; its terms follow because its last
--        occurrences of January 2 are still posted
--
-- THE BOUNTY IS 12 OF EACH 25. Half of the entry funds the chests, in whole chips
-- (fn_ca_mystery_mtt_terms, owner 2026-10-22); half of 25 is 12.50, so 12. Chests
-- keep the series' range of half a head to ten heads: 6 to 120.
--
-- Posted occurrences nobody has entered take the new terms here:
--   a13891c5  tonight's empty 10 chip event becomes tonight's 25 chip event
--   9d8467b7  Saturday January 2's 100 chip event
--   7d61a3ff  Sunday January 3's 10 chip event
--   the satellites into Saturday's event
-- Each is refused if it has an entrant. Tonight's 100 chip event (e007ae00) has
-- entrants: 20270101165647 returns its entries and 20270101165648 seats the same
-- players in the 25 chip event.
--
-- Active series 29 -> 28, weekly starts 211 (same), weekly guarantees
-- 406,750 -> 430,750.
--
-- Chips, not money. No table, cron, sweep or repair loop.
-- periodic-work: none added.
--
-- @live-proof: EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'a70c1028-2100-4000-9000-000000000001' AND active AND name = '25 Chip Mystery Bounty (NLH)' AND days_of_week = ARRAY[0,1,2,3,4,5,6] AND (config->>'buyIn')::numeric = 25 AND (config->>'guaranteedPrize')::numeric = 10000) AND NOT EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'e6e07ddb-7ff6-442d-acd9-072574cd9b0d' AND active)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $catalog$
DECLARE
  v_cat jsonb := public.fn_ca_midway_weekly_catalog();
  v_projected jsonb;
  v_name constant text := '25 Chip Mystery Bounty (NLH)';
  v_sat constant text := '25 Chip Mystery Satellite 5';
  v_main constant text := 'a70c1028-2100-4000-9000-000000000001';
  v_ten constant text := 'e6e07ddb-7ff6-442d-acd9-072574cd9b0d';
  v_feeders constant text[] := ARRAY['a70c1028-2100-4000-9000-0000000000a1', 'a70c1028-2100-4000-9000-0000000000a2'];
  v_active integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*),
         sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')),
         sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')
             * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0))
    INTO v_active, v_starts, v_gtd
    FROM jsonb_array_elements(v_cat) e WHERE (e->>'active')::boolean;
  IF jsonb_array_length(v_cat) <> 157 OR v_active <> 29 OR v_starts <> 211 OR v_gtd <> 406750 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED: entries=%, active=%, starts=%, gtd=%',
      jsonb_array_length(v_cat), v_active, v_starts, v_gtd;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) e WHERE e->>'id' = v_main
        AND e @> '{"active":true,"name":"100 Chip Mystery Bounty (NLH)","days_of_week":[6],"start_times_utc":["21:00"],"time_zone":"America/Chicago"}'::jsonb
        AND e->'config' @> '{"type":"mystery_bounty","buyIn":100,"rebuyCost":100,"bountyAmount":50,"guaranteedPrize":40000}'::jsonb
        AND e->'config'->'midwayWeeklyTerms' @> '{"buy_in_amount":90,"buy_in_fee":10,"bounty_amount":50,"rebuy_cost":100,"addon_cost":100,"guaranteed_prize":40000,"mystery_bounty_min":25,"mystery_bounty_max":500}'::jsonb)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) e WHERE e->>'id' = v_ten
        AND e @> '{"active":true,"name":"10 Chip Mystery Bounty (NLH)","days_of_week":[0,1,2,3,4,5],"start_times_utc":["21:00"]}'::jsonb)
     OR (SELECT count(*) FROM jsonb_array_elements(v_cat) e WHERE e->>'id' = ANY (v_feeders)
        AND e->'config' @> '{"type":"satellite","buyIn":15,"satelliteTargetName":"100 Chip Mystery Bounty (NLH)"}'::jsonb
        AND e->'config'->'midwayWeeklyTerms' @> '{"buy_in_amount":13.5,"buy_in_fee":1.5,"rebuy_cost":15,"addon_cost":15}'::jsonb) <> 2 THEN
    RAISE EXCEPTION 'MIDWAY_CHANGED_SERIES_PREIMAGE_CHANGED';
  END IF;

  SELECT jsonb_agg(CASE
      WHEN e->>'id' = v_main THEN e || jsonb_build_object(
        'name', v_name, 'description', 'Daily Mystery Bounty, 9:00 PM Central',
        'days_of_week', '[0,1,2,3,4,5,6]'::jsonb,
        'config', (e->'config') || jsonb_build_object(
          'name', v_name, 'buyIn', 25, 'rebuyCost', 25, 'addOnCost', 25, 'addonCost', 25,
          'bountyAmount', 12, 'guaranteedPrize', 10000,
          'midwayWeeklyTerms', (e->'config'->'midwayWeeklyTerms') || jsonb_build_object(
            'name', v_name, 'buy_in_amount', 22.5, 'buy_in_fee', 2.5, 'bounty_amount', 12,
            'rebuy_cost', 25, 'addon_cost', 25, 'guaranteed_prize', 10000,
            'mystery_bounty_min', 6, 'mystery_bounty_max', 120)))
      WHEN e->>'id' = v_ten THEN e || '{"active":false}'::jsonb
      WHEN e->>'id' = ANY (v_feeders) THEN e || jsonb_build_object(
        'name', v_sat, 'description', 'Satellite Into The Daily 25 Chip Mystery Bounty',
        'config', (e->'config') || jsonb_build_object(
          'name', v_sat, 'buyIn', 5, 'rebuyCost', 5, 'addOnCost', 5, 'addonCost', 5,
          'satelliteTargetName', v_name,
          'midwayWeeklyTerms', (e->'config'->'midwayWeeklyTerms') || jsonb_build_object(
            'name', v_sat, 'buy_in_amount', 4.5, 'buy_in_fee', 0.5, 'rebuy_cost', 5, 'addon_cost', 5)))
      ELSE e END ORDER BY ord)
    INTO v_projected
    FROM jsonb_array_elements(v_cat) WITH ORDINALITY t(e, ord);

  IF jsonb_array_length(v_projected) <> 157
     OR (SELECT count(*) FROM jsonb_array_elements(v_cat) WITH ORDINALITY o(e, ord)
           JOIN jsonb_array_elements(v_projected) WITH ORDINALITY n(e, ord) USING (ord)
          WHERE n.e IS DISTINCT FROM o.e) <> 4 THEN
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

-- The board rows follow the catalog through a01.
UPDATE public.tournament_schedules SET updated_at = clock_timestamp()
 WHERE id IN ('a70c1028-2100-4000-9000-000000000001', 'e6e07ddb-7ff6-442d-acd9-072574cd9b0d',
              'a70c1028-2100-4000-9000-0000000000a1', 'a70c1028-2100-4000-9000-0000000000a2');

-- Posted occurrences with no entrant take the new terms. A schema-only copy has none.
DO $posted$
DECLARE
  v_series constant uuid := 'a70c1028-2100-4000-9000-000000000001';
  v_terms jsonb;
  r record;
BEGIN
  SELECT e->'config'->'midwayWeeklyTerms' INTO STRICT v_terms
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e WHERE e->>'id' = v_series::text;
  FOR r IN
    SELECT t.id, t.start_time, t.status, t.started_at, t.entry_contract_locked,
           EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = t.id) AS entered
      FROM public.tournaments t
     WHERE t.id IN ('a13891c5-ab84-4e9d-b6bb-8538afc9b9c5', '9d8467b7-826c-4f4c-ab55-1fd08075609c',
                    '7d61a3ff-57dd-4275-aeb6-e5066c36a47a')
     ORDER BY t.id FOR NO KEY UPDATE OF t
  LOOP
    IF r.entered OR r.entry_contract_locked IS TRUE OR r.started_at IS NOT NULL
       OR r.status NOT IN ('ANNOUNCED', 'REGISTERING') OR r.start_time <= clock_timestamp() THEN
      RAISE EXCEPTION 'MYSTERY_OCCURRENCE_IS_NO_LONGER_EMPTY: %', r.id;
    END IF;
    UPDATE public.tournaments
       SET schedule_id = v_series, name = v_terms->>'name', is_pinned = (v_terms->>'is_pinned')::boolean,
           buy_in_amount = 22.5, buy_in_fee = 2.5, bounty_amount = 12, rebuy_cost = 25, addon_cost = 25,
           guaranteed_prize = 10000, mystery_bounty_min = 6, mystery_bounty_max = 120,
           blind_structure = v_terms->>'blind_structure', late_reg_mins = 0,
           late_reg_levels = (v_terms->>'late_reg_levels')::integer,
           rebuy_levels = (v_terms->>'rebuy_levels')::integer,
           short_description = v_terms->>'short_description', updated_at = clock_timestamp()
     WHERE id = r.id;
  END LOOP;

  -- Sunday's date now belongs to the daily series: claim it, so the spawner does
  -- not post a second 9:00 PM event. Saturday's claim is already the series' own,
  -- and tonight's moves with the 100 chip event in the next file.
  INSERT INTO public.tournament_schedule_spawns (schedule_id, spawn_key, tournament_id)
  SELECT v_series, v_series::text || ':2027-01-03:21:00', t.id
    FROM public.tournaments t WHERE t.id = '7d61a3ff-57dd-4275-aeb6-e5066c36a47a';

  -- The satellites into Saturday's event.
  IF EXISTS (SELECT 1 FROM public.tournaments s JOIN public.tournament_players p ON p.tournament_id = s.id
              WHERE s.satellite_target_id = '9d8467b7-826c-4f4c-ab55-1fd08075609c') THEN
    RAISE EXCEPTION 'MYSTERY_SATELLITE_IS_NO_LONGER_EMPTY';
  END IF;
  UPDATE public.tournaments
     SET name = 'Satellite Into 25 Chip Mystery Bounty (NLH)', buy_in_amount = 4.5, buy_in_fee = 0.5,
         rebuy_cost = 5, addon_cost = 5, updated_at = clock_timestamp()
   WHERE satellite_target_id = '9d8467b7-826c-4f4c-ab55-1fd08075609c'
     AND status IN ('ANNOUNCED', 'REGISTERING') AND started_at IS NULL;

  IF EXISTS (SELECT 1 FROM public.tournaments t
              WHERE t.id IN ('a13891c5-ab84-4e9d-b6bb-8538afc9b9c5', '9d8467b7-826c-4f4c-ab55-1fd08075609c',
                             '7d61a3ff-57dd-4275-aeb6-e5066c36a47a')
                AND (t.name, t.buy_in_amount + t.buy_in_fee, t.bounty_amount, t.rebuy_cost, t.addon_cost, t.guaranteed_prize)
                    IS DISTINCT FROM ('25 Chip Mystery Bounty (NLH)', 25, 12, 25, 25, 10000))
     OR EXISTS (SELECT 1 FROM public.tournaments t
              WHERE t.satellite_target_id = '9d8467b7-826c-4f4c-ab55-1fd08075609c'
                AND t.status IN ('ANNOUNCED', 'REGISTERING')
                AND (t.buy_in_amount + t.buy_in_fee, t.rebuy_cost, t.addon_cost) IS DISTINCT FROM (5, 5, 5)) THEN
    RAISE EXCEPTION 'MYSTERY_OCCURRENCE_POSTIMAGE_MISMATCH';
  END IF;
END
$posted$;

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
  IF v_active <> 28 OR v_starts <> 211 OR v_gtd <> 430750 THEN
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

  -- Satellites feed three events, and only these three (owner 2026-12-18).
  IF (SELECT jsonb_object_agg(f.target, f.starts)
        FROM (SELECT e->'config'->>'satelliteTargetName' AS target,
                     sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')) AS starts
                FROM jsonb_array_elements(v_cat) e
               WHERE (e->>'active')::boolean
                 AND (e->'config'->>'type' = 'satellite' OR e->>'name' ILIKE '%satellite%')
               GROUP BY 1) f)
       IS DISTINCT FROM '{"Nightly 35K (NLH)": 42, "Sunday 200 Deep Stack": 5, "25 Chip Mystery Bounty (NLH)": 14}'::jsonb THEN
    RAISE EXCEPTION 'MIDWAY_SATELLITES_FEED_THREE_EVENTS';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_cat) s
     WHERE (s->>'active')::boolean AND s->'config'->>'type' = 'satellite'
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) t
                        WHERE (t->>'active')::boolean AND t->>'name' = s->'config'->>'satelliteTargetName')) THEN
    RAISE EXCEPTION 'MIDWAY_SATELLITE_LOST_ITS_TARGET';
  END IF;

  -- Where a board exists it reads what the catalog reads.
  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'a70c1028-2100-4000-9000-000000000001')
     AND (SELECT count(*) FROM public.tournament_schedules s
           JOIN jsonb_array_elements(v_cat) e ON e->>'id' = s.id::text
          WHERE s.id IN ('a70c1028-2100-4000-9000-000000000001', 'e6e07ddb-7ff6-442d-acd9-072574cd9b0d',
                         'a70c1028-2100-4000-9000-0000000000a1', 'a70c1028-2100-4000-9000-0000000000a2')
            AND s.active = (e->>'active')::boolean AND s.name = e->>'name'
            AND to_jsonb(s.days_of_week) = e->'days_of_week'
            AND to_jsonb(s.start_times_utc) = e->'start_times_utc'
            AND (s.config->>'buyIn')::numeric = (e->'config'->>'buyIn')::numeric
            AND (s.config->>'guaranteedPrize')::numeric = (e->'config'->>'guaranteedPrize')::numeric) <> 4 THEN
    RAISE EXCEPTION 'MIDWAY_BOARD_DID_NOT_FOLLOW_THE_CATALOG';
  END IF;
END
$verify$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
                  WHERE e->>'id' = 'a70c1028-2100-4000-9000-000000000001'
                    AND e->'config'->>'buyIn' = '25' AND e->'config'->>'guaranteedPrize' = '10000') THEN
    RAISE EXCEPTION 'probe_midway_mystery_25_missing';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
