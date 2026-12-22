-- Owner order (2026-12-21): raise every active non-freeroll Midway guaranteed
-- schedule under 1,000 chips:
--   - 250 GTD paid schedules -> 500 GTD ("500 Chip Guarantee." in short_description)
--   - 500 and 750 GTD paid schedules -> 1,000 GTD ("1,000 Chip Guarantee." in short_description)
-- Update both future spawns (fn_ca_midway_weekly_catalog + tournament_schedules)
-- and already-published unstarted occurrences. Leave both guaranteed Free Buys
-- (Morning 250, Afternoon 500) and already-running events untouched.
-- periodic-work: none added.
-- @live-proof: (SELECT count(*) = 4 FROM public.tournament_schedules WHERE id IN ('496fe7e6-28a9-4383-9038-692fcf48fa0a', '9e781e73-bc37-400b-a2e9-fb9cef8ff859', '95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b', 'f62b4f5e-9cdb-4be3-b96a-2512b8435ce7') AND active AND config->>'guaranteedPrize' = '500' AND config#>>'{midwayWeeklyTerms,guaranteed_prize}' = '500' AND config#>>'{midwayWeeklyTerms,short_description}' LIKE '500 Chip Guarantee.%') AND (SELECT count(*) = 4 FROM public.tournament_schedules WHERE id IN ('b14c7932-f32b-4481-9106-3e78b14623c6', '02c9209a-eb36-4baf-9bca-b698d3d2f99d', 'c7c8d9f5-c2dc-47ac-8832-adf4c574419c', '296696e7-7789-44f7-85bc-35b2911ef5cd') AND active AND config->>'guaranteedPrize' = '1000' AND config#>>'{midwayWeeklyTerms,guaranteed_prize}' = '1000' AND config#>>'{midwayWeeklyTerms,short_description}' LIKE '1,000 Chip Guarantee.%') AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'a4e5ac92-019f-415a-b4c4-fb95bc037ecc' AND active AND config->>'guaranteedPrize' = '250') AND EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = '9a1b9e88-0bee-4f24-a0b6-f4dee36be24b' AND active AND config->>'guaranteedPrize' = '500') AND NOT EXISTS (SELECT 1 FROM public.tournaments WHERE schedule_id IN ('496fe7e6-28a9-4383-9038-692fcf48fa0a', '9e781e73-bc37-400b-a2e9-fb9cef8ff859', '95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b', 'f62b4f5e-9cdb-4be3-b96a-2512b8435ce7') AND status IN ('ANNOUNCED', 'REGISTERING') AND started_at IS NULL AND start_time > now() AND (guaranteed_prize IS DISTINCT FROM 500 OR coalesce(short_description, '') NOT LIKE '500 Chip Guarantee.%')) AND NOT EXISTS (SELECT 1 FROM public.tournaments WHERE schedule_id IN ('b14c7932-f32b-4481-9106-3e78b14623c6', '02c9209a-eb36-4baf-9bca-b698d3d2f99d', 'c7c8d9f5-c2dc-47ac-8832-adf4c574419c', '296696e7-7789-44f7-85bc-35b2911ef5cd') AND status IN ('ANNOUNCED', 'REGISTERING') AND started_at IS NULL AND start_time > now() AND (guaranteed_prize IS DISTINCT FROM 1000 OR coalesce(short_description, '') NOT LIKE '1,000 Chip Guarantee.%'))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';

CREATE OR REPLACE FUNCTION public.fn_ca_midway_paid_guarantees_floor_admitted(
  p_old public.tournaments,
  p_new public.tournaments
)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'pg_catalog'
AS $function$
  SELECT current_user = 'postgres'
     AND session_user = 'postgres'
     AND coalesce(current_setting('role', true), 'none') IN ('none', 'postgres')
     AND current_setting('app.owner_midway_paid_guarantees_floor', true) = p_old.id::text
     AND p_old.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
     AND p_old.status IN ('ANNOUNCED', 'REGISTERING')
     AND p_old.start_time > statement_timestamp()
     AND p_old.started_at IS NULL
     AND NOT coalesce(p_old.prize_pool_finalized, false)
     AND NOT coalesce(p_old.free_buy, false)
     AND (
       (
         p_old.schedule_id IN (
           '496fe7e6-28a9-4383-9038-692fcf48fa0a'::uuid,
           '9e781e73-bc37-400b-a2e9-fb9cef8ff859'::uuid,
           '95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b'::uuid,
           'f62b4f5e-9cdb-4be3-b96a-2512b8435ce7'::uuid
         )
         AND p_old.guaranteed_prize = 250
         AND p_new.guaranteed_prize = 500
         AND p_new.short_description = CASE
               WHEN coalesce(p_old.short_description, '') LIKE '500 Chip Guarantee.%'
                 THEN p_old.short_description
               WHEN coalesce(trim(p_old.short_description), '') = ''
                 THEN '500 Chip Guarantee.'
               ELSE '500 Chip Guarantee. ' || trim(p_old.short_description)
             END
       )
       OR (
         p_old.schedule_id IN (
           'b14c7932-f32b-4481-9106-3e78b14623c6'::uuid,
           '02c9209a-eb36-4baf-9bca-b698d3d2f99d'::uuid,
           'c7c8d9f5-c2dc-47ac-8832-adf4c574419c'::uuid,
           '296696e7-7789-44f7-85bc-35b2911ef5cd'::uuid
         )
         AND p_old.guaranteed_prize IN (500, 750)
         AND p_new.guaranteed_prize = 1000
         AND p_new.short_description = CASE
               WHEN coalesce(p_old.short_description, '') LIKE '1,000 Chip Guarantee.%'
                 THEN p_old.short_description
               WHEN coalesce(trim(p_old.short_description), '') = ''
                 THEN '1,000 Chip Guarantee.'
               ELSE '1,000 Chip Guarantee. ' || trim(p_old.short_description)
             END
       )
     )
     AND (to_jsonb(p_new) - ARRAY['guaranteed_prize', 'short_description', 'updated_at'])
       = (to_jsonb(p_old) - ARRAY['guaranteed_prize', 'short_description', 'updated_at'])
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_paid_guarantees_floor_admitted(public.tournaments, public.tournaments)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_paid_guarantees_floor_admitted(public.tournaments, public.tournaments)
  TO service_role;

-- Extend the shared admission called by the lifecycle and settlement guards.
-- Preserve existing Nightly and Mystery transitions and refuse a changed preimage.
DO $admission$
DECLARE
  v_def text := pg_get_functiondef(
    'public.fn_ca_owner_nightly_20k_admitted(public.tournaments,public.tournaments)'::regprocedure);
  v_anchor constant text := 'OR public.fn_ca_midway_daily_mystery_40k_admitted(p_old, p_new)';
BEGIN
  IF length(v_def) - length(replace(v_def, v_anchor, '')) <> length(v_anchor) THEN
    RAISE EXCEPTION 'MIDWAY_PAID_GUARANTEES_FLOOR_SETTLEMENT_ADMISSION_DRIFT';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_anchor ||
    E'\n  OR public.fn_ca_midway_paid_guarantees_floor_admitted(p_old, p_new)');
END $admission$;

DO $catalog$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_to_500 constant uuid[] := ARRAY[
    '496fe7e6-28a9-4383-9038-692fcf48fa0a'::uuid, -- Sunrise Bounty (NLH): 250 -> 500
    '9e781e73-bc37-400b-a2e9-fb9cef8ff859'::uuid, -- Lunch Rush (NLH Deep): 250 -> 500
    '95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b'::uuid, -- Happy Hour Bounty (NLH): 250 -> 500
    'f62b4f5e-9cdb-4be3-b96a-2512b8435ce7'::uuid  -- Last Chance Six-Card PLO: 250 -> 500
  ];
  v_to_1000 constant uuid[] := ARRAY[
    'b14c7932-f32b-4481-9106-3e78b14623c6'::uuid, -- Afternoon Deep Stack (NLH): 500 -> 1000
    '02c9209a-eb36-4baf-9bca-b698d3d2f99d'::uuid, -- Dinner Break PLO (PLO4): 500 -> 1000
    'c7c8d9f5-c2dc-47ac-8832-adf4c574419c'::uuid, -- Wednesday PLO Stack: 500 -> 1000
    '296696e7-7789-44f7-85bc-35b2911ef5cd'::uuid  -- Monday Knockout: 750 -> 1000
  ];
  v_targets constant uuid[] := v_to_500 || v_to_1000;
  v_freerolls constant uuid[] := ARRAY[
    'a4e5ac92-019f-415a-b4c4-fb95bc037ecc'::uuid, -- Morning Free Buy (NLH): 250
    '9a1b9e88-0bee-4f24-a0b6-f4dee36be24b'::uuid  -- Afternoon Free Buy (NLH): 500
  ];
  v_catalog jsonb := public.fn_ca_midway_weekly_catalog();
  v_rec record;
BEGIN
  -- Verify preimage: exact 4 paid 250 GTD schedules, exact 4 paid 500/750 GTD
  -- schedules, and the only other active < 1,000 GTD schedules are the two Free Buys.
  IF (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
       WHERE (e->>'id')::uuid = ANY(v_to_500)
         AND e->>'union_id' = v_union::text
         AND (e->>'active')::boolean
         AND coalesce((e->'config'->>'buyIn')::numeric, 0) > 0
         AND coalesce((e->'config'->>'guaranteedPrize')::numeric, 0) = 250
         AND coalesce((e->'config'->'midwayWeeklyTerms'->>'guaranteed_prize')::numeric, 0) = 250) <> 4
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'id')::uuid = ANY(v_to_1000)
            AND e->>'union_id' = v_union::text
            AND (e->>'active')::boolean
            AND coalesce((e->'config'->>'buyIn')::numeric, 0) > 0
            AND coalesce((e->'config'->>'guaranteedPrize')::numeric, 0) IN (500, 750)
            AND coalesce((e->'config'->'midwayWeeklyTerms'->>'guaranteed_prize')::numeric, 0)
                = coalesce((e->'config'->>'guaranteedPrize')::numeric, 0)) <> 4
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_catalog) e
        WHERE (e->>'active')::boolean
          AND coalesce((e->'config'->>'guaranteedPrize')::numeric, 0) > 0
          AND coalesce((e->'config'->>'guaranteedPrize')::numeric, 0) < 1000
          AND NOT ((e->>'id')::uuid = ANY(v_targets))
          AND NOT ((e->>'id')::uuid = ANY(v_freerolls))
     ) THEN
    RAISE EXCEPTION 'MIDWAY_PAID_GUARANTEES_FLOOR_CATALOG_PREIMAGE_CHANGED';
  END IF;

  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE union_id = v_union)
     AND (SELECT count(*) FROM public.tournament_schedules s
           JOIN jsonb_array_elements(v_catalog) e ON e->>'id' = s.id::text
          WHERE s.id = ANY(v_targets) AND NOT EXISTS (
              SELECT 1 FROM jsonb_each(e) AS field(key, value)
               WHERE key <> 'config' AND (to_jsonb(s)->key) IS DISTINCT FROM value)
            AND s.config @> ((e->'config') - ARRAY['blindStructure','lateRegistrationLevels','rebuyLevels'])) <> 8 THEN
    RAISE EXCEPTION 'MIDWAY_PAID_GUARANTEES_FLOOR_BOARD_PREIMAGE_CHANGED';
  END IF;

  SELECT jsonb_agg(
           CASE
             WHEN (e->>'id')::uuid = ANY(v_to_500) THEN
               jsonb_set(
                 jsonb_set(
                   jsonb_set(
                     e,
                     '{config,guaranteedPrize}', '500'::jsonb, false
                   ),
                   '{config,midwayWeeklyTerms,guaranteed_prize}', '500'::jsonb, false
                 ),
                 '{config,midwayWeeklyTerms,short_description}',
                 to_jsonb(
                   CASE
                     WHEN coalesce(e->'config'->'midwayWeeklyTerms'->>'short_description', '') LIKE '500 Chip Guarantee.%'
                       THEN e->'config'->'midwayWeeklyTerms'->>'short_description'
                     WHEN coalesce(trim(e->'config'->'midwayWeeklyTerms'->>'short_description'), '') = ''
                       THEN '500 Chip Guarantee.'
                     ELSE '500 Chip Guarantee. ' || trim(e->'config'->'midwayWeeklyTerms'->>'short_description')
                   END
                 ),
                 false
               )
             WHEN (e->>'id')::uuid = ANY(v_to_1000) THEN
               jsonb_set(
                 jsonb_set(
                   jsonb_set(
                     e,
                     '{config,guaranteedPrize}', '1000'::jsonb, false
                   ),
                   '{config,midwayWeeklyTerms,guaranteed_prize}', '1000'::jsonb, false
                 ),
                 '{config,midwayWeeklyTerms,short_description}',
                 to_jsonb(
                   CASE
                     WHEN coalesce(e->'config'->'midwayWeeklyTerms'->>'short_description', '') LIKE '1,000 Chip Guarantee.%'
                       THEN e->'config'->'midwayWeeklyTerms'->>'short_description'
                     WHEN coalesce(trim(e->'config'->'midwayWeeklyTerms'->>'short_description'), '') = ''
                       THEN '1,000 Chip Guarantee.'
                     ELSE '1,000 Chip Guarantee. ' || trim(e->'config'->'midwayWeeklyTerms'->>'short_description')
                   END
                 ),
                 false
               )
             ELSE e
           END ORDER BY ord)
    INTO v_catalog
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) WITH ORDINALITY t(e, ord);

  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
    RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'public'
    AS %L
  $ddl$, format('SELECT %L::jsonb', v_catalog::text));

  UPDATE public.tournament_schedules
     SET updated_at = clock_timestamp()
   WHERE union_id = v_union AND id = ANY(v_targets);

  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE union_id = v_union)
     AND (SELECT count(*) FROM public.tournament_schedules s
           JOIN jsonb_array_elements(v_catalog) e ON e->>'id' = s.id::text
          WHERE s.id = ANY(v_targets) AND NOT EXISTS (
              SELECT 1 FROM jsonb_each(e) AS field(key, value)
               WHERE key <> 'config' AND (to_jsonb(s)->key) IS DISTINCT FROM value)
            AND s.config @> ((e->'config') - ARRAY['blindStructure','lateRegistrationLevels','rebuyLevels'])) <> 8 THEN
    RAISE EXCEPTION 'MIDWAY_PAID_GUARANTEES_FLOOR_BOARD_POSTIMAGE_MISMATCH';
  END IF;

  IF (SELECT jsonb_object_agg(f.target, f.starts)
        FROM (SELECT e->'config'->>'satelliteTargetName' AS target,
                     sum(jsonb_array_length(e->'start_times_utc')) AS starts
                FROM jsonb_array_elements(v_catalog) e
               WHERE (e->>'active')::boolean AND e->'config'->>'type' = 'satellite'
                 AND e->'days_of_week' = '[0,1,2,3,4,5,6]'::jsonb
               GROUP BY 1) f)
       IS DISTINCT FROM '{"Nightly 35K (NLH)": 12, "Sunday 200 Deep Stack": 4, "100 Chip Mystery Bounty (NLH)": 12}'::jsonb
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'active')::boolean AND (e->'config'->>'type' = 'satellite' OR e->>'name' ILIKE '%satellite%')) <> 8
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'active')::boolean
            AND e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')) <> 2 THEN
    RAISE EXCEPTION 'MIDWAY_SATELLITES_FEED_THREE_EVENTS';
  END IF;

  -- Update already-published unstarted occurrences of all 8 schedules.
  FOR v_rec IN
    SELECT id,
           CASE WHEN schedule_id = ANY(v_to_500) THEN 500::numeric ELSE 1000::numeric END AS next_gtd,
           CASE WHEN schedule_id = ANY(v_to_500) THEN '500 Chip Guarantee.' ELSE '1,000 Chip Guarantee.' END AS prefix
      FROM public.tournaments
     WHERE union_id = v_union
       AND (
         (schedule_id = ANY(v_to_500) AND guaranteed_prize = 250)
         OR (schedule_id = ANY(v_to_1000) AND guaranteed_prize IN (500, 750))
       )
       AND status IN ('ANNOUNCED', 'REGISTERING')
       AND start_time > statement_timestamp()
       AND started_at IS NULL
       AND NOT coalesce(prize_pool_finalized, false)
       AND NOT coalesce(free_buy, false)
     ORDER BY start_time, id
  LOOP
    PERFORM set_config('app.owner_midway_paid_guarantees_floor', v_rec.id::text, true);
    UPDATE public.tournaments
       SET guaranteed_prize = v_rec.next_gtd,
           short_description = CASE
             WHEN coalesce(short_description, '') LIKE (v_rec.prefix || '%')
               THEN short_description
             WHEN coalesce(trim(short_description), '') = ''
               THEN v_rec.prefix
             ELSE v_rec.prefix || ' ' || trim(short_description)
           END,
           updated_at = clock_timestamp()
     WHERE id = v_rec.id
       AND status IN ('ANNOUNCED', 'REGISTERING')
       AND start_time > clock_timestamp()
       AND started_at IS NULL
       AND NOT coalesce(prize_pool_finalized, false)
       AND NOT coalesce(free_buy, false)
       AND guaranteed_prize IN (250, 500, 750);
  END LOOP;
  PERFORM set_config('app.owner_midway_paid_guarantees_floor', '', true);

  IF EXISTS (
    SELECT 1 FROM public.tournaments
     WHERE union_id = v_union
       AND status IN ('ANNOUNCED', 'REGISTERING')
       AND start_time > clock_timestamp()
       AND started_at IS NULL
       AND NOT coalesce(prize_pool_finalized, false)
       AND NOT coalesce(free_buy, false)
       AND (
         (schedule_id = ANY(v_to_500)
          AND (guaranteed_prize IS DISTINCT FROM 500 OR coalesce(short_description, '') NOT LIKE '500 Chip Guarantee.%'))
         OR (schedule_id = ANY(v_to_1000)
             AND (guaranteed_prize IS DISTINCT FROM 1000 OR coalesce(short_description, '') NOT LIKE '1,000 Chip Guarantee.%'))
       )
  ) THEN
    RAISE EXCEPTION 'MIDWAY_PAID_GUARANTEES_FLOOR_OPEN_OCCURRENCE_POSTIMAGE_MISMATCH';
  END IF;
END $catalog$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
BEGIN
  IF (SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE (e->>'id')::uuid IN (
         '496fe7e6-28a9-4383-9038-692fcf48fa0a'::uuid,
         '9e781e73-bc37-400b-a2e9-fb9cef8ff859'::uuid,
         '95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b'::uuid,
         'f62b4f5e-9cdb-4be3-b96a-2512b8435ce7'::uuid
       )
         AND e->'config'->>'guaranteedPrize' = '500'
         AND e->'config'->'midwayWeeklyTerms'->>'guaranteed_prize' = '500'
         AND e->'config'->'midwayWeeklyTerms'->>'short_description' LIKE '500 Chip Guarantee.%') <> 4
     OR (SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
          WHERE (e->>'id')::uuid IN (
            'b14c7932-f32b-4481-9106-3e78b14623c6'::uuid,
            '02c9209a-eb36-4baf-9bca-b698d3d2f99d'::uuid,
            'c7c8d9f5-c2dc-47ac-8832-adf4c574419c'::uuid,
            '296696e7-7789-44f7-85bc-35b2911ef5cd'::uuid
          )
            AND e->'config'->>'guaranteedPrize' = '1000'
            AND e->'config'->'midwayWeeklyTerms'->>'guaranteed_prize' = '1000'
            AND e->'config'->'midwayWeeklyTerms'->>'short_description' LIKE '1,000 Chip Guarantee.%') <> 4 THEN
    RAISE EXCEPTION 'probe_midway_paid_guarantees_floor_missing';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_owner_nightly_20k_admitted
DO $probe$
BEGIN
  IF public.fn_ca_owner_nightly_20k_admitted(NULL::public.tournaments, NULL::public.tournaments) IS TRUE THEN
    RAISE EXCEPTION 'probe_tournament_guarantee_admission_accepted_null';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_midway_paid_guarantees_floor_admitted
DO $probe$
BEGIN
  IF public.fn_ca_midway_paid_guarantees_floor_admitted(NULL::public.tournaments, NULL::public.tournaments) IS TRUE THEN
    RAISE EXCEPTION 'probe_midway_paid_guarantees_floor_admitted_null';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
