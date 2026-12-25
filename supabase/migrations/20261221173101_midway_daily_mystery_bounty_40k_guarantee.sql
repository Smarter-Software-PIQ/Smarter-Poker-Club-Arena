-- Raise the daily Midway 9 PM Mystery Bounty guarantee from 20,000 to 40,000.
-- Keep the amount in the guarantee field and use one stable series name for
-- the tournament and both name-resolved feeder schedules.
-- The three already-published occurrences may adopt the increase before
-- they start, even with entries. Preserve their IDs, entries and ticket
-- targets. The usual affordability, readiness and funding guards still run.
-- periodic-work: none added.
-- @live-proof: EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = 'a70c1028-2100-4000-9000-000000000001' AND active AND name = '100 Chip Mystery Bounty (NLH)' AND config->>'guaranteedPrize' = '40000' AND config#>>'{midwayWeeklyTerms,guaranteed_prize}' = '40000') AND (SELECT count(*) = 2 FROM public.tournament_schedules WHERE id IN ('a70c1028-2100-4000-9000-0000000000a1', 'a70c1028-2100-4000-9000-0000000000a2') AND active AND config->>'satelliteTargetName' = '100 Chip Mystery Bounty (NLH)') AND NOT EXISTS (SELECT 1 FROM public.tournaments WHERE schedule_id = 'a70c1028-2100-4000-9000-000000000001' AND status IN ('ANNOUNCED', 'REGISTERING') AND started_at IS NULL AND start_time > now() AND guaranteed_prize IS DISTINCT FROM 40000)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';

CREATE OR REPLACE FUNCTION public.fn_ca_midway_daily_mystery_40k_admitted(
  p_old public.tournaments,
  p_new public.tournaments
)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'pg_catalog'
AS $function$
  SELECT current_user = 'postgres'
     AND session_user = 'postgres'
     AND coalesce(current_setting('role', true), 'none') IN ('none', 'postgres')
     AND current_setting('app.owner_daily_mystery_40k', true) = p_old.id::text
     AND p_old.id IN (
       'd80e43f6-e0c2-4621-b462-a9f83c01dc40'::uuid,
       'cf3131a9-ff5e-4f35-b384-0eedc4f7b5bc'::uuid,
       '47835b26-b42b-4063-8f84-52fbab87dca7'::uuid
     )
     AND p_old.schedule_id = 'a70c1028-2100-4000-9000-000000000001'::uuid
     AND p_old.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
     AND p_old.status IN ('ANNOUNCED', 'REGISTERING')
     AND p_old.start_time > statement_timestamp()
     AND p_old.started_at IS NULL
     AND NOT coalesce(p_old.prize_pool_finalized, false)
     AND p_old.name = '100 Chip Mystery Bounty - 20K GTD (NLH)'
     AND p_new.name = '100 Chip Mystery Bounty (NLH)'
     AND p_old.guaranteed_prize = 20000
     AND p_new.guaranteed_prize = 40000
     AND (to_jsonb(p_new) - ARRAY['name', 'guaranteed_prize', 'updated_at'])
       = (to_jsonb(p_old) - ARRAY['name', 'guaranteed_prize', 'updated_at'])
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_daily_mystery_40k_admitted(public.tournaments, public.tournaments)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_daily_mystery_40k_admitted(public.tournaments, public.tournaments)
  TO service_role;

-- Extend the shared admission called by the lifecycle and settlement guards.
-- Preserve both existing Nightly transitions and refuse a changed preimage.
DO $admission$
DECLARE
  v_def text := pg_get_functiondef(
    'public.fn_ca_owner_nightly_20k_admitted(public.tournaments,public.tournaments)'::regprocedure);
  v_anchor constant text := 'OR public.fn_ca_owner_nightly_35k_admitted(p_old, p_new)';
BEGIN
  IF length(v_def) - length(replace(v_def, v_anchor, '')) <> length(v_anchor) THEN
    RAISE EXCEPTION 'MIDWAY_MYSTERY_SETTLEMENT_ADMISSION_DRIFT';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_anchor ||
    E'\n  OR public.fn_ca_midway_daily_mystery_40k_admitted(p_old, p_new)');
END $admission$;

DO $catalog$
DECLARE
  v_series constant uuid := 'a70c1028-2100-4000-9000-000000000001';
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_feeders constant uuid[] := ARRAY[
    'a70c1028-2100-4000-9000-0000000000a1'::uuid,
    'a70c1028-2100-4000-9000-0000000000a2'::uuid
  ];
  v_old_name constant text := '100 Chip Mystery Bounty - 20K GTD (NLH)';
  v_name constant text := '100 Chip Mystery Bounty (NLH)';
  v_catalog jsonb := public.fn_ca_midway_weekly_catalog();
  v_entry jsonb;
  v_id uuid;
BEGIN
  SELECT e INTO STRICT v_entry FROM jsonb_array_elements(v_catalog) e
    WHERE e->>'id' = v_series::text;
  IF NOT (v_entry @> jsonb_build_object(
        'union_id', v_union, 'club_id', v_union, 'active', true, 'name', v_old_name,
        'days_of_week', '[0,1,2,3,4,5,6]'::jsonb, 'start_times_utc', '["21:00"]'::jsonb,
        'time_zone', 'America/Chicago', 'config', jsonb_build_object(
          'name', v_old_name, 'type', 'mystery_bounty', 'buyIn', 100, 'guaranteedPrize', 20000,
          'midwayWeeklyTerms', jsonb_build_object(
            'name', v_old_name, 'guaranteed_prize', 20000, 'bounty_amount', 50))))
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'id')::uuid = ANY(v_feeders)
            AND e->>'union_id' = v_union::text AND (e->>'active')::boolean
            AND e->'config'->>'satelliteTargetName' = v_old_name) <> 2 THEN
    RAISE EXCEPTION 'MIDWAY_MYSTERY_CATALOG_PREIMAGE_CHANGED';
  END IF;

  -- Board triggers normalize the blind structure and derived level counts.
  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE union_id = v_union)
     AND (SELECT count(*) FROM public.tournament_schedules s
           JOIN jsonb_array_elements(v_catalog) e ON e->>'id' = s.id::text
          WHERE (s.id = v_series OR s.id = ANY(v_feeders)) AND NOT EXISTS (
              SELECT 1 FROM jsonb_each(e) AS field(key, value)
               WHERE key <> 'config' AND (to_jsonb(s)->key) IS DISTINCT FROM value)
            AND s.config @> ((e->'config') - ARRAY['blindStructure','lateRegistrationLevels','rebuyLevels'])) <> 3 THEN
    RAISE EXCEPTION 'MIDWAY_MYSTERY_BOARD_PREIMAGE_CHANGED';
  END IF;

  SELECT jsonb_agg(
           CASE WHEN e->>'id' = v_series::text THEN
             jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(e,
               '{name}', to_jsonb(v_name), false),
               '{config,name}', to_jsonb(v_name), false),
               '{config,guaranteedPrize}', '40000', false),
               '{config,midwayWeeklyTerms,name}', to_jsonb(v_name), false),
               '{config,midwayWeeklyTerms,guaranteed_prize}', '40000', false)
           WHEN (e->>'id')::uuid = ANY(v_feeders) THEN
             jsonb_set(e, '{config,satelliteTargetName}', to_jsonb(v_name), false)
           ELSE e END ORDER BY ord)
    INTO v_catalog
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) WITH ORDINALITY t(e, ord);

  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
    RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'public'
    AS %L
  $ddl$, format('SELECT %L::jsonb', v_catalog::text));

  UPDATE public.tournament_schedules
     SET updated_at = clock_timestamp()
   WHERE union_id = v_union AND (id = v_series OR id = ANY(v_feeders));

  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE union_id = v_union)
     AND (SELECT count(*) FROM public.tournament_schedules s
           JOIN jsonb_array_elements(v_catalog) e ON e->>'id' = s.id::text
          WHERE (s.id = v_series OR s.id = ANY(v_feeders)) AND NOT EXISTS (
              SELECT 1 FROM jsonb_each(e) AS field(key, value)
               WHERE key <> 'config' AND (to_jsonb(s)->key) IS DISTINCT FROM value)
            AND s.config @> ((e->'config') - ARRAY['blindStructure','lateRegistrationLevels','rebuyLevels'])) <> 3 THEN
    RAISE EXCEPTION 'MIDWAY_MYSTERY_BOARD_POSTIMAGE_MISMATCH';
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

  FOR v_id IN
    SELECT id FROM public.tournaments
     WHERE schedule_id = v_series AND union_id = v_union
       AND name = v_old_name AND guaranteed_prize = 20000
       AND status IN ('ANNOUNCED', 'REGISTERING') AND start_time > statement_timestamp()
       AND started_at IS NULL AND NOT coalesce(prize_pool_finalized, false)
     ORDER BY start_time, id
  LOOP
    PERFORM set_config('app.owner_daily_mystery_40k', v_id::text, true);
    UPDATE public.tournaments
       SET name = v_name, guaranteed_prize = 40000, updated_at = clock_timestamp()
     WHERE id = v_id AND status IN ('ANNOUNCED', 'REGISTERING')
       AND start_time > clock_timestamp() AND started_at IS NULL
       AND NOT coalesce(prize_pool_finalized, false)
       AND name = v_old_name AND guaranteed_prize = 20000;
  END LOOP;
  PERFORM set_config('app.owner_daily_mystery_40k', '', true);
  IF EXISTS (
    SELECT 1 FROM public.tournaments
     WHERE schedule_id = v_series AND union_id = v_union
       AND status IN ('ANNOUNCED', 'REGISTERING') AND start_time > clock_timestamp()
       AND started_at IS NULL AND NOT coalesce(prize_pool_finalized, false)
       AND (name IS DISTINCT FROM v_name OR guaranteed_prize IS DISTINCT FROM 40000)
  ) THEN
    RAISE EXCEPTION 'MIDWAY_MYSTERY_OPEN_OCCURRENCE_POSTIMAGE_MISMATCH';
  END IF;
END $catalog$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
     WHERE e->>'id' = 'a70c1028-2100-4000-9000-000000000001'
       AND e->'config'->>'guaranteedPrize' = '40000'
       AND e->'config'->'midwayWeeklyTerms'->>'guaranteed_prize' = '40000'
  ) THEN RAISE EXCEPTION 'probe_midway_mystery_40k_missing'; END IF;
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

-- @probe-for: public.fn_ca_midway_daily_mystery_40k_admitted
DO $probe$
BEGIN
  IF public.fn_ca_midway_daily_mystery_40k_admitted(NULL::public.tournaments, NULL::public.tournaments) IS TRUE THEN
    RAISE EXCEPTION 'probe_midway_mystery_40k_admitted_null';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
