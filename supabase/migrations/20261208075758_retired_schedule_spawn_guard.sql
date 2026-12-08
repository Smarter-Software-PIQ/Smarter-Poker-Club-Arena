-- 20261208075758_retired_schedule_spawn_guard
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-08 07:57:58 UTC.
--
-- PREVENT CACHED SCHEDULERS FROM SPAWNING RETIRED TOURNAMENT SCHEDULES
-- (2026-12-08).
--
-- Adds a BEFORE INSERT trigger on public.tournament_schedule_spawns that
-- verifies the referenced public.tournament_schedules row is active = true.
-- Even a running engine holding a cached pre-cutover calendar cannot post a
-- retired tournament slot after cutover.
--
-- periodic-work: none added.
--
-- @live-proof: EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.tournament_schedule_spawns'::regclass AND t.tgname = 'trg_ca_block_retired_schedule_spawn' AND NOT t.tgisinternal) AND COALESCE((SELECT count(*) = 14 AND coalesce(sum(cardinality(s.days_of_week) * cardinality(s.start_times_utc)), 0) = 66 AND coalesce(sum(cardinality(s.days_of_week) * cardinality(s.start_times_utc) * coalesce((s.config->>'guaranteedPrize')::numeric, 0)), 0) = 141750 FROM public.tournament_schedules s WHERE s.active = true AND s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_block_retired_schedule_spawn()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_active boolean;
BEGIN
  SELECT s.active INTO v_active
    FROM public.tournament_schedules s
   WHERE s.id = NEW.schedule_id;
  IF NOT FOUND OR v_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SCHEDULE_RETIRED: schedule % is inactive and cannot claim new spawns', NEW.schedule_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_block_retired_schedule_spawn() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_ca_block_retired_schedule_spawn ON public.tournament_schedule_spawns;
CREATE TRIGGER trg_ca_block_retired_schedule_spawn
  BEFORE INSERT ON public.tournament_schedule_spawns
  FOR EACH ROW
  EXECUTE FUNCTION smarter_private.fn_ca_block_retired_schedule_spawn();

-- Complete batch 2 (~68 remaining rows) of the Midway calendar reduction sync
-- started in 20261208074455 so each transaction stays well inside the 12s
-- PostgreSQL 17 transaction_timeout despite per-row tz CHECK evaluation.
WITH cat AS (
  SELECT
    (e->>'id')::uuid AS id,
    (e->>'active')::boolean AS active,
    e->>'name' AS name,
    ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::integer) AS days_of_week,
    e->'config' AS config
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
)
UPDATE public.tournament_schedules s
   SET updated_at = clock_timestamp()
  FROM cat c
 WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
   AND s.id = c.id
   AND (
     s.active IS DISTINCT FROM c.active
     OR s.name IS DISTINCT FROM c.name
     OR s.days_of_week IS DISTINCT FROM c.days_of_week
     OR s.config IS DISTINCT FROM c.config
   );

DO $verify_midway$
DECLARE
  v_active_count integer;
  v_weekly_starts integer;
  v_weekly_gtd numeric;
  v_freezeout_name text;
  v_freezeout_gtd numeric;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.tournament_schedules
    WHERE union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
  ) THEN
    SELECT
      count(*),
      coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc)), 0),
      coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc) * coalesce((config->>'guaranteedPrize')::numeric, 0)), 0)
    INTO v_active_count, v_weekly_starts, v_weekly_gtd
    FROM public.tournament_schedules
    WHERE active = true
      AND union_id = 'fade0000-0000-0000-0000-000000000001'::uuid;

    IF v_active_count <> 14 OR v_weekly_starts <> 66 OR v_weekly_gtd <> 141750 THEN
      RAISE EXCEPTION 'MIDWAY_CALENDAR_POSTIMAGE_MISMATCH: active=%, starts=%, gtd=%',
        v_active_count, v_weekly_starts, v_weekly_gtd;
    END IF;

    SELECT name, (config->>'guaranteedPrize')::numeric
      INTO v_freezeout_name, v_freezeout_gtd
      FROM public.tournament_schedules
     WHERE id = 'a70c1028-2000-4000-9000-000000000001'::uuid;

    IF v_freezeout_name IS DISTINCT FROM '40 Chip Bounty Freezeout - 1.5K GTD (NLH)'
       OR v_freezeout_gtd IS DISTINCT FROM 1500 THEN
      RAISE EXCEPTION 'MIDWAY_FREEZEOUT_POSTIMAGE_MISMATCH: name=%, gtd=%',
        v_freezeout_name, v_freezeout_gtd;
    END IF;
  END IF;
END
$verify_midway$;

COMMIT;
