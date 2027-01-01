-- Owner order (2026-12-27 12:22 Chicago):
--   1. Raise the Midway Sunday 200 Deep Stack guarantee from 25,000 to 50,000
--      for today's event (62a564de-12ca-4dfa-9b01-9bb4bbfec898) and all future
--      weekly occurrences.
--   2. Cut the Sunday 200 Deep Stack satellites in half: from 4 daily schedules
--      (28/week) to 2 daily schedules (14/week), retiring 048f4390 (1:15 PM)
--      and ef80591d (8:15 PM) while keeping b0b18d55 (11:15 AM, Satellite 25)
--      and e7ffa8ec (5:45 PM, Satellite 30) active every day.
--
-- Dec 27 handoff: today's pool has already finalized. Preserve it and any
-- accepted bookings. The existing Jan 3 booking and later schedules get 50K.
-- periodic-work: none added.
-- @live-proof: EXISTS (SELECT 1 FROM public.tournament_schedules WHERE id = '4a367d72-c992-44d1-a258-f093646e2c6f' AND active AND config->>'guaranteedPrize' = '50000' AND config#>>'{midwayWeeklyTerms,guaranteed_prize}' = '50000') AND (SELECT count(*) = 2 FROM public.tournament_schedules WHERE id IN ('b0b18d55-26de-428c-a016-6963e67433fe', 'e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4') AND active) AND (SELECT count(*) = 2 FROM public.tournament_schedules WHERE id IN ('048f4390-509c-4485-aa6d-cba7ce9960f5', 'ef80591d-882c-4f10-ac25-43218fa2a865') AND NOT active) AND NOT EXISTS (SELECT 1 FROM public.tournaments WHERE schedule_id = '4a367d72-c992-44d1-a258-f093646e2c6f' AND status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING', 'LATE_REG') AND NOT coalesce(prize_pool_finalized, false) AND guaranteed_prize IS DISTINCT FROM 50000)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';

CREATE OR REPLACE FUNCTION public.fn_ca_midway_sunday_200_50k_admitted(
  p_old public.tournaments,
  p_new public.tournaments
)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'pg_catalog'
AS $function$
  SELECT current_user = 'postgres'
     AND session_user = 'postgres'
     AND coalesce(current_setting('role', true), 'none') IN ('none', 'postgres')
     AND current_setting('app.owner_sunday_200_50k', true) = p_old.id::text
     AND p_old.schedule_id = '4a367d72-c992-44d1-a258-f093646e2c6f'::uuid
     AND p_old.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
     AND p_old.club_id = 'fade0000-0000-0000-0000-000000000001'::uuid
     AND p_old.status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING', 'LATE_REG')
     AND p_new.status = p_old.status
     AND NOT coalesce(p_old.prize_pool_finalized, false)
     AND NOT coalesce(p_new.prize_pool_finalized, false)
     AND p_old.guaranteed_prize = 25000
     AND p_new.guaranteed_prize = 50000
     AND (to_jsonb(p_new) - ARRAY['guaranteed_prize', 'updated_at'])
       = (to_jsonb(p_old) - ARRAY['guaranteed_prize', 'updated_at'])
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_sunday_200_50k_admitted(public.tournaments, public.tournaments)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_sunday_200_50k_admitted(public.tournaments, public.tournaments)
  TO service_role;

-- Extend the shared admission called by the lifecycle and settlement guards.
-- Preserve existing owner transitions and refuse a changed preimage.
DO $admission$
DECLARE
  v_def text := pg_get_functiondef(
    'public.fn_ca_owner_nightly_20k_admitted(public.tournaments,public.tournaments)'::regprocedure);
  v_anchor constant text := 'OR public.fn_ca_midway_paid_guarantees_floor_admitted(p_old, p_new)';
BEGIN
  IF length(v_def) - length(replace(v_def, v_anchor, '')) <> length(v_anchor) THEN
    RAISE EXCEPTION 'MIDWAY_SUNDAY_200_50K_SETTLEMENT_ADMISSION_DRIFT';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_anchor ||
    E'\n  OR public.fn_ca_midway_sunday_200_50k_admitted(p_old, p_new)');
END $admission$;

DO $catalog$
DECLARE
  v_series constant uuid := '4a367d72-c992-44d1-a258-f093646e2c6f';
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_keep_sats constant uuid[] := ARRAY[
    'b0b18d55-26de-428c-a016-6963e67433fe'::uuid, -- Sunday Deep Stack Satellite 25 (11:15)
    'e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4'::uuid  -- Sunday Deep Stack Satellite 30 (17:45)
  ];
  v_retire_sats constant uuid[] := ARRAY[
    '048f4390-509c-4485-aa6d-cba7ce9960f5'::uuid, -- Sunday Deep Stack Satellite 30 (13:15)
    'ef80591d-882c-4f10-ac25-43218fa2a865'::uuid  -- Sunday Deep Stack Satellite 30 (20:15)
  ];
  v_all_sats constant uuid[] := v_keep_sats || v_retire_sats;
  v_touched constant uuid[] := ARRAY[v_series] || v_retire_sats;
  v_catalog jsonb := public.fn_ca_midway_weekly_catalog();
  v_entry jsonb;
  v_id uuid;
BEGIN
  SELECT e INTO STRICT v_entry FROM jsonb_array_elements(v_catalog) e
   WHERE e->>'id' = v_series::text;
  IF NOT (v_entry @> jsonb_build_object(
        'union_id', v_union, 'club_id', v_union, 'active', true,
        'name', 'Sunday 200 Deep Stack',
        'days_of_week', '[0]'::jsonb, 'start_times_utc', '["13:00"]'::jsonb,
        'time_zone', 'America/Chicago',
        'config', jsonb_build_object(
          'guaranteedPrize', 25000,
          'midwayWeeklyTerms', jsonb_build_object('guaranteed_prize', 25000))))
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'id')::uuid = ANY(v_all_sats)
            AND e->>'union_id' = v_union::text
            AND (e->>'active')::boolean
            AND e->'config'->>'satelliteTargetName' = 'Sunday 200 Deep Stack') <> 4 THEN
    RAISE EXCEPTION 'MIDWAY_SUNDAY_200_CATALOG_PREIMAGE_CHANGED';
  END IF;

  -- Board triggers normalize the blind structure and derived level counts.
  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE union_id = v_union)
     AND (SELECT count(*) FROM public.tournament_schedules s
           JOIN jsonb_array_elements(v_catalog) e ON e->>'id' = s.id::text
          WHERE s.id = ANY(v_touched) AND NOT EXISTS (
              SELECT 1 FROM jsonb_each(e) AS field(key, value)
               WHERE key <> 'config' AND (to_jsonb(s)->key) IS DISTINCT FROM value)
            AND s.config @> ((e->'config') - ARRAY['blindStructure','lateRegistrationLevels','rebuyLevels'])) <> 3 THEN
    RAISE EXCEPTION 'MIDWAY_SUNDAY_200_BOARD_PREIMAGE_CHANGED';
  END IF;

  SELECT jsonb_agg(
           CASE WHEN e->>'id' = v_series::text THEN
             jsonb_set(
               jsonb_set(e, '{config,guaranteedPrize}', '50000', false),
               '{config,midwayWeeklyTerms,guaranteed_prize}', '50000', false)
           WHEN (e->>'id')::uuid = ANY(v_retire_sats) THEN
             jsonb_set(e, '{active}', 'false'::jsonb, false)
           ELSE e END ORDER BY ord)
    INTO v_catalog
    FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) WITH ORDINALITY t(e, ord);

  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
    RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'public'
    AS %L
  $ddl$, format('SELECT %L::jsonb', v_catalog::text));

  IF public.fn_ca_midway_weekly_catalog() IS DISTINCT FROM v_catalog THEN
    RAISE EXCEPTION 'MIDWAY_SUNDAY_200_CATALOG_POSTIMAGE_MISMATCH';
  END IF;
  UPDATE public.tournament_schedules
     SET updated_at = clock_timestamp()
   WHERE union_id = v_union AND id = ANY(v_touched);

  IF EXISTS (SELECT 1 FROM public.tournament_schedules WHERE union_id = v_union)
     AND (SELECT count(*) FROM public.tournament_schedules s
           JOIN jsonb_array_elements(v_catalog) e ON e->>'id' = s.id::text
          WHERE s.id = ANY(v_touched) AND NOT EXISTS (
              SELECT 1 FROM jsonb_each(e) AS field(key, value)
               WHERE key <> 'config' AND (to_jsonb(s)->key) IS DISTINCT FROM value)
            AND s.config @> ((e->'config') - ARRAY['blindStructure','lateRegistrationLevels','rebuyLevels'])) <> 3 THEN
    RAISE EXCEPTION 'MIDWAY_SUNDAY_200_BOARD_POSTIMAGE_MISMATCH';
  END IF;

  IF (SELECT jsonb_object_agg(f.target, f.starts)
        FROM (SELECT e->'config'->>'satelliteTargetName' AS target,
                     sum(jsonb_array_length(e->'start_times_utc')) AS starts
                FROM jsonb_array_elements(v_catalog) e
               WHERE (e->>'active')::boolean AND e->'config'->>'type' = 'satellite'
                 AND e->'days_of_week' = '[0,1,2,3,4,5,6]'::jsonb
               GROUP BY 1) f)
       IS DISTINCT FROM '{"Nightly 35K (NLH)": 12, "Sunday 200 Deep Stack": 2, "100 Chip Mystery Bounty (NLH)": 12}'::jsonb
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'active')::boolean AND (e->'config'->>'type' = 'satellite' OR e->>'name' ILIKE '%satellite%')) <> 6
     OR (SELECT count(*) FROM jsonb_array_elements(v_catalog) e
          WHERE (e->>'active')::boolean
            AND e->>'id' IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4')) <> 2 THEN
    RAISE EXCEPTION 'MIDWAY_SATELLITES_FEED_THREE_EVENTS';
  END IF;

  FOR v_id IN
    SELECT id FROM public.tournaments
     WHERE schedule_id = v_series AND union_id = v_union
       AND guaranteed_prize = 25000
       AND status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING', 'LATE_REG')
       AND NOT coalesce(prize_pool_finalized, false)
     ORDER BY start_time, id
  LOOP
    PERFORM set_config('app.owner_sunday_200_50k', v_id::text, true);
    UPDATE public.tournaments
       SET guaranteed_prize = 50000, updated_at = clock_timestamp()
     WHERE id = v_id AND schedule_id = v_series AND union_id = v_union AND club_id = v_union
       AND status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING', 'LATE_REG')
       AND NOT coalesce(prize_pool_finalized, false)
       AND guaranteed_prize = 25000;
  END LOOP;
  PERFORM set_config('app.owner_sunday_200_50k', '', true);

  IF EXISTS (
    SELECT 1 FROM public.tournaments
     WHERE schedule_id = v_series AND union_id = v_union
       AND status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING', 'LATE_REG')
       AND NOT coalesce(prize_pool_finalized, false)
       AND guaranteed_prize IS DISTINCT FROM 50000
  ) THEN
    RAISE EXCEPTION 'MIDWAY_SUNDAY_200_OPEN_OCCURRENCE_POSTIMAGE_MISMATCH';
  END IF;
END $catalog$;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
     WHERE e->>'id' = '4a367d72-c992-44d1-a258-f093646e2c6f'
       AND e->'config'->>'guaranteedPrize' = '50000'
       AND e->'config'->'midwayWeeklyTerms'->>'guaranteed_prize' = '50000'
  ) THEN RAISE EXCEPTION 'probe_midway_sunday_200_50k_missing'; END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
       WHERE e->>'id' IN ('b0b18d55-26de-428c-a016-6963e67433fe', 'e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4')
         AND (e->>'active')::boolean) <> 2
     OR (SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
          WHERE e->>'id' IN ('048f4390-509c-4485-aa6d-cba7ce9960f5', 'ef80591d-882c-4f10-ac25-43218fa2a865')
            AND NOT (e->>'active')::boolean) <> 2 THEN
    RAISE EXCEPTION 'probe_midway_sunday_200_satellites_not_halved';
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

-- @probe-for: public.fn_ca_midway_sunday_200_50k_admitted
DO $probe$
BEGIN
  IF public.fn_ca_midway_sunday_200_50k_admitted(NULL::public.tournaments, NULL::public.tournaments) IS TRUE THEN
    RAISE EXCEPTION 'probe_midway_sunday_200_50k_admitted_null';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
