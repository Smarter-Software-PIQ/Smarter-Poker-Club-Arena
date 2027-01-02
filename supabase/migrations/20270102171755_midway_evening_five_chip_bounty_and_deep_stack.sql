-- 20270102171755_midway_evening_five_chip_bounty_and_deep_stack
--
-- THE 6:30 PM IS A 5 CHIP BOUNTY AND THE 7:15 PM IS A 5 CHIP DEEP STACK, EVERY DAY (2027-01-02).
--
-- Owner, 2027-01-02 11:14 to 11:15 Chicago: "remove the 20 chip bounty at 6:30 for
-- today, and all future dates, refund the players", "or replace that with a 5 chip
-- bounty instead of the 20 chip bounty", "change the 7:15 5 chip bounty, to a 5 chip
-- deep stack with a 500 chip guarantee. (for all days)".
--
-- Catalog (times America/Chicago, every day):
--   20 Chip Bounty (NLH), 18:30            retired
--   5 Chip Bounty (NLH), 11:30 and 19:15   now 11:30 and 18:30, same terms
--   5 Chip Deep Stack (NLH), 19:15         new: 4.50 + 0.50, 500 guaranteed, the
--       stack (10,000), levels (8 minutes), rebuys and add-on of the 10 Chip Deep Stack
-- The Prime Time 20 Chip Bounty at 20:00 is another series and is not touched.
--
-- POSTED EVENTS. January 3 and 4 have no entrant at either time, so the four rows take
-- the new terms here, each refused if somebody has entered. Tonight's two have
-- entrants: 20270102171935 and 20270102171938 return their entries in
-- full, one event per transaction (the cancellation authority admits one), and the
-- engine then posts tonight's new events from this calendar.
--
-- No satellite feeds the 6:30 PM event on any date and no ticket is good for it, so no
-- satellite winner is owed a seat (read from production 2027-01-02 11:15 Chicago).
--
-- Entries 157 -> 158, active series 28 (same), weekly starts 211 (same), weekly
-- guarantees 430,750 -> 427,250.
--
-- Chips, not money. No table, cron, sweep or repair loop.
-- periodic-work: none added.
--
-- @live-proof: EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = '5f0c7a1e-3b64-4d0a-9c15-7e2d5a90c415' AND active AND start_times_utc = ARRAY['19:15'] AND (config->>'buyIn')::numeric = 5 AND (config->>'guaranteedPrize')::numeric = 500) AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd' AND active AND start_times_utc = ARRAY['11:30','18:30']) AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'e173571f-7b5e-46f7-9634-a5094f8cd45b' AND NOT active)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $catalog$
DECLARE
  v_cat jsonb := public.fn_ca_midway_weekly_catalog();
  v_twenty constant text := 'e173571f-7b5e-46f7-9634-a5094f8cd45b';
  v_five constant text := 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd';
  v_deep constant text := '5f0c7a1e-3b64-4d0a-9c15-7e2d5a90c415';
  v_name constant text := '5 Chip Deep Stack (NLH)';
  v_ten jsonb; v_new jsonb; v_projected jsonb;
  v_active integer; v_starts integer; v_gtd numeric;
BEGIN
  SELECT count(*),
         sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')),
         sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')
             * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0))
    INTO v_active, v_starts, v_gtd
    FROM jsonb_array_elements(v_cat) e WHERE (e->>'active')::boolean;
  IF jsonb_array_length(v_cat) <> 157 OR v_active <> 28 OR v_starts <> 211 OR v_gtd <> 430750 THEN
    RAISE EXCEPTION 'MIDWAY_CATALOG_PREIMAGE_CHANGED: entries=%, active=%, starts=%, gtd=%',
      jsonb_array_length(v_cat), v_active, v_starts, v_gtd;
  END IF;
  SELECT e INTO v_ten FROM jsonb_array_elements(v_cat) e
   WHERE e->>'id' = 'd690ed66-8d5b-428d-94d7-1516729421bf'
     AND e @> '{"active":true,"name":"10 Chip Deep Stack (NLH)","days_of_week":[0,1,2,3,4,5,6],"time_zone":"America/Chicago"}'::jsonb
     AND e->'config' @> '{"type":"rebuy","buyIn":10,"rebuyCost":10,"addOnCost":10,"guaranteedPrize":500,"gameVariant":"nlh","blindPreset":"DEEPSTACK","startingStack":10000}'::jsonb
     AND e->'config'->'midwayWeeklyTerms' @> '{"buy_in_amount":9,"buy_in_fee":1,"rebuy_cost":10,"addon_cost":10,"is_bounty":false,"bounty_amount":0,"starting_chips":10000,"guaranteed_prize":500}'::jsonb;
  IF v_ten IS NULL
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) e WHERE e->>'id' = v_twenty
        AND e @> '{"active":true,"name":"20 Chip Bounty (NLH)","start_times_utc":["18:30"]}'::jsonb)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) e WHERE e->>'id' = v_five
        AND e @> '{"active":true,"name":"5 Chip Bounty (NLH)","days_of_week":[0,1,2,3,4,5,6]}'::jsonb
        AND e->'start_times_utc' = '["11:30","19:15"]'::jsonb)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_cat) e WHERE e->>'id' = v_deep) THEN
    RAISE EXCEPTION 'MIDWAY_CHANGED_SERIES_PREIMAGE_CHANGED';
  END IF;

  v_new := v_ten || jsonb_build_object(
    'id', v_deep, 'name', v_name, 'description', 'Evening Deep Stack, 7:15 PM Central',
    'start_times_utc', '["19:15"]'::jsonb,
    'config', (v_ten->'config') || jsonb_build_object(
      'name', v_name, 'buyIn', 5, 'rebuyCost', 5, 'addOnCost', 5, 'addonCost', 5,
      'guaranteedPrize', 500, 'midwaySourceScheduleId', v_deep,
      'midwayWeeklyTerms', (v_ten->'config'->'midwayWeeklyTerms') || jsonb_build_object(
        'name', v_name, 'buy_in_amount', 4.5, 'buy_in_fee', 0.5, 'rebuy_cost', 5, 'addon_cost', 5,
        'guaranteed_prize', 500)));

  SELECT jsonb_agg(CASE
      WHEN e->>'id' = v_twenty THEN e || '{"active":false}'::jsonb
      WHEN e->>'id' = v_five THEN e || jsonb_build_object(
        'description', 'Turbo Bounty, 11:30 AM And 6:30 PM Central',
        'start_times_utc', '["11:30","18:30"]'::jsonb)
      ELSE e END ORDER BY ord) || jsonb_build_array(v_new)
    INTO v_projected
    FROM jsonb_array_elements(v_cat) WITH ORDINALITY t(e, ord);

  IF jsonb_array_length(v_projected) <> 158
     OR (SELECT count(*) FROM jsonb_array_elements(v_cat) WITH ORDINALITY o(e, ord)
           JOIN jsonb_array_elements(v_projected) WITH ORDINALITY n(e, ord) USING (ord)
          WHERE n.e IS DISTINCT FROM o.e) <> 2
     OR v_new::text LIKE '%10 Chip%' THEN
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

-- The board rows follow the catalog through a01. A schema-only copy has no board.
UPDATE public.tournament_schedules SET updated_at = clock_timestamp()
 WHERE id IN ('e173571f-7b5e-46f7-9634-a5094f8cd45b', 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd');
INSERT INTO public.tournament_schedules
  (id, union_id, club_id, name, description, active, days_of_week, start_times_utc, interval_minutes, config, time_zone)
SELECT (e->>'id')::uuid, (e->>'union_id')::uuid, (e->>'club_id')::uuid, e->>'name', e->>'description', true,
       ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::integer),
       ARRAY(SELECT jsonb_array_elements_text(e->'start_times_utc')),
       NULL, e->'config', e->>'time_zone'
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
 WHERE e->>'id' = '5f0c7a1e-3b64-4d0a-9c15-7e2d5a90c415'
   AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd'::uuid);

-- Posted events with no entrant take the new terms. Every key of midwayWeeklyTerms is a
-- tournaments column, and on production those columns are the only difference between an
-- event of one series and of another, apart from identity and times.
DO $posted$
DECLARE
  r record;
  v_terms jsonb;
  v_cols text;
  v_rows integer;
BEGIN
  FOR r IN
    SELECT t.id, t.start_time, t.status, t.started_at, t.entry_contract_locked, w.series, w.was, w.key,
           EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = t.id) AS entered,
           t.schedule_id
      FROM public.tournaments t
      JOIN (VALUES
        ('b258c808-eecd-4340-be5d-f02ebcb519c0'::uuid, 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd'::uuid, 'e173571f-7b5e-46f7-9634-a5094f8cd45b'::uuid, '2027-01-03:18:30'),
        ('dc5ea9a8-3629-4e63-910b-2737fe677196'::uuid, 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd'::uuid, 'e173571f-7b5e-46f7-9634-a5094f8cd45b'::uuid, '2027-01-04:18:30'),
        ('39b3f372-13af-48ea-b6d4-719bed1c0657'::uuid, '5f0c7a1e-3b64-4d0a-9c15-7e2d5a90c415'::uuid, 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd'::uuid, '2027-01-03:19:15'),
        ('01538608-fda2-48d8-8d74-b2ce38ce5e60'::uuid, '5f0c7a1e-3b64-4d0a-9c15-7e2d5a90c415'::uuid, 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd'::uuid, '2027-01-04:19:15')
      ) w(id, series, was, key) ON w.id = t.id
     ORDER BY t.id FOR NO KEY UPDATE OF t
  LOOP
    IF r.entered OR r.entry_contract_locked IS TRUE OR r.started_at IS NOT NULL OR r.schedule_id IS DISTINCT FROM r.was
       OR r.status NOT IN ('ANNOUNCED', 'REGISTERING') OR r.start_time <= clock_timestamp() THEN
      RAISE EXCEPTION 'EVENING_OCCURRENCE_IS_NO_LONGER_EMPTY: %', r.id;
    END IF;
    SELECT e->'config'->'midwayWeeklyTerms' INTO STRICT v_terms
      FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e WHERE e->>'id' = r.series::text;
    SELECT string_agg(format('%I = n.%I', k, k), ', ' ORDER BY k) INTO v_cols FROM jsonb_object_keys(v_terms) k;
    EXECUTE format(
      'UPDATE public.tournaments t SET schedule_id = $2, updated_at = clock_timestamp(), %s
         FROM jsonb_populate_record(NULL::public.tournaments, $3) n WHERE t.id = $1', v_cols)
      USING r.id, r.series, v_terms;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN RAISE EXCEPTION 'EVENING_OCCURRENCE_NOT_CHANGED: %', r.id; END IF;
    -- The date belongs to its new series, so the engine does not post a second event.
    INSERT INTO public.tournament_schedule_spawns (schedule_id, spawn_key, tournament_id)
    VALUES (r.series, r.series::text || ':' || r.key, r.id);
  END LOOP;

  IF EXISTS (SELECT 1 FROM public.tournaments t
              WHERE t.id IN ('b258c808-eecd-4340-be5d-f02ebcb519c0', 'dc5ea9a8-3629-4e63-910b-2737fe677196')
                AND (t.name, t.buy_in_amount + t.buy_in_fee, t.bounty_amount, t.rebuy_cost, t.starting_chips, t.guaranteed_prize)
                    IS DISTINCT FROM ('5 Chip Bounty (NLH)', 5, 2, 5, 5000, 250))
     OR EXISTS (SELECT 1 FROM public.tournaments t
              WHERE t.id IN ('39b3f372-13af-48ea-b6d4-719bed1c0657', '01538608-fda2-48d8-8d74-b2ce38ce5e60')
                AND (t.name, t.buy_in_amount + t.buy_in_fee, t.bounty_amount, t.is_bounty, t.rebuy_cost, t.addon_cost,
                     t.starting_chips, t.guaranteed_prize)
                    IS DISTINCT FROM ('5 Chip Deep Stack (NLH)', 5, 0, false, 5, 5, 10000, 500)) THEN
    RAISE EXCEPTION 'EVENING_OCCURRENCE_POSTIMAGE_MISMATCH';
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
  IF v_active <> 28 OR v_starts <> 211 OR v_gtd <> 427250 THEN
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

  -- Where a board exists it reads what the catalog reads.
  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd')
     AND (SELECT count(*) FROM public.tournament_schedules s
           JOIN jsonb_array_elements(v_cat) e ON e->>'id' = s.id::text
          WHERE s.id IN ('e173571f-7b5e-46f7-9634-a5094f8cd45b', 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd', '5f0c7a1e-3b64-4d0a-9c15-7e2d5a90c415')
            AND s.active = (e->>'active')::boolean AND s.name = e->>'name'
            AND to_jsonb(s.start_times_utc) = e->'start_times_utc'
            AND (s.config->>'buyIn')::numeric = (e->'config'->>'buyIn')::numeric
            AND (s.config->>'guaranteedPrize')::numeric = (e->'config'->>'guaranteedPrize')::numeric) <> 3 THEN
    RAISE EXCEPTION 'MIDWAY_BOARD_DID_NOT_FOLLOW_THE_CATALOG';
  END IF;
END
$verify$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
                  WHERE e->>'id' = '5f0c7a1e-3b64-4d0a-9c15-7e2d5a90c415'
                    AND e->'config'->>'buyIn' = '5' AND e->'config'->>'guaranteedPrize' = '500') THEN
    RAISE EXCEPTION 'probe_midway_five_chip_deep_stack_missing';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
