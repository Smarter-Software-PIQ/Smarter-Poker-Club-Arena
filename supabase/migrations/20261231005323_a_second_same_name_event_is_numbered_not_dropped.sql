-- 20261231005323_a_second_same_name_event_is_numbered_not_dropped.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A SECOND EVENT WITH THE SAME NAME IS NUMBERED, NOT DROPPED (2026-12-30)
--
-- The owner of POW poker saved two daily tournaments on 2026-12-30, both named
-- "NLH 0.05/0.10" at 18:00 UTC: one with a 20 chip entry (12:40 PM Chicago) and
-- one with a 5 chip entry (12:56 PM). Only the 20 chip event has ever appeared.
-- uq_scheduled_tournament_one_live_per_occurrence holds one live
-- (club, type, name, start_time), so the spawner's insert of the other was
-- refused every minute for each of the next three days (1,005 refusals in the
-- log by 6:45 PM), read as "already live", and the owner was told nothing. An
-- owner creating a second event by hand at the same name and minute was
-- refused the same way.
--
-- That index is the spawners' dedupe and it stays exactly as it is. Two
-- satellites into one target met this on 2026-11-08 and are numbered " #2",
-- " #3"; every other event now gets the same answer, inside the same trigger
-- function, so this file takes no lock on public.tournaments.
--
-- Numbered: an event from ANOTHER schedule, or one a person creates by hand.
-- Still refused, as before: the same schedule's own occurrence a second time,
-- and an unscheduled event a server job writes twice (no schedule, no signed-in
-- person, no creation receipt), which is what the index was built to stop.
-- A retried hand creation never gets here: its request receipt answers first.
--
-- No existing row is written. The 5 chip event appears on the spawner's next
-- pass after install.
--
-- Regression: tests/unit/aSecondSameNameEventIsNumbered.pg.test.ts on real
-- PostgreSQL, the installed function refusing the insert and this one taking it.
--
-- @replaces-md5: public.fn_ca_tournament_copy_never_says_zero_guarantee()=fa76c5218ef576dc603faf91db11190c
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_tournament_copy_never_says_zero_guarantee()'::regprocedure)) = '930dcbdc71cb3f29557a9119b443e24d' AND to_regprocedure('public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text)') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_tournament_copy_never_says_zero_guarantee()'::regprocedure))
     <> 'fa76c5218ef576dc603faf91db11190c' THEN
    RAISE EXCEPTION 'fn_ca_tournament_copy_never_says_zero_guarantee is not the pinned text';
  END IF;
  IF to_regprocedure('public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'fn_ca_same_name_event_name already exists';
  END IF;
END $pre$;

CREATE FUNCTION public.fn_ca_same_name_event_name(
  p_club_id uuid,
  p_tournament_type text,
  p_status text,
  p_start_time timestamptz,
  p_schedule_id uuid,
  p_name text
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_held text;
  v_n integer := 2;
BEGIN
  -- Only the rows the occurrence index covers can collide.
  IF p_name IS NULL OR p_club_id IS NULL OR p_start_time IS NULL
     OR p_tournament_type NOT IN ('MTT', 'XMTT')
     OR p_status NOT IN ('ANNOUNCED', 'REGISTERING') THEN
    RETURN p_name;
  END IF;

  -- This schedule already has this occurrence under a number: hand back that
  -- name, so the index refuses the second copy.
  IF p_schedule_id IS NOT NULL THEN
    SELECT o.name INTO v_held
      FROM public.tournaments o
     WHERE o.club_id = p_club_id AND o.tournament_type = p_tournament_type
       AND o.start_time = p_start_time
       AND o.status IN ('ANNOUNCED', 'REGISTERING')
       AND o.schedule_id = p_schedule_id
       AND (o.name = p_name
            OR (left(o.name, length(p_name) + 2) = p_name || ' #'
                AND substr(o.name, length(p_name) + 3) ~ '^[0-9]+$'))
     LIMIT 1;
    IF v_held IS NOT NULL THEN
      RETURN v_held;
    END IF;
  ELSIF auth.uid() IS NULL THEN
    -- A server job with no schedule: the index stays its only guard.
    RETURN p_name;
  END IF;

  SELECT o.name INTO v_held
    FROM public.tournaments o
   WHERE o.club_id = p_club_id AND o.tournament_type = p_tournament_type
     AND o.start_time = p_start_time
     AND o.status IN ('ANNOUNCED', 'REGISTERING')
     AND o.name = p_name
     AND (auth.uid() IS NOT NULL
          OR o.schedule_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM smarter_private.tournament_create_receipts r
                      WHERE r.tournament_id = o.id));
  IF v_held IS NULL THEN
    RETURN p_name;
  END IF;

  WHILE EXISTS (
    SELECT 1 FROM public.tournaments o
     WHERE o.club_id = p_club_id AND o.tournament_type = p_tournament_type
       AND o.start_time = p_start_time
       AND o.status IN ('ANNOUNCED', 'REGISTERING')
       AND o.name = p_name || ' #' || v_n::text
  ) LOOP
    v_n := v_n + 1;
  END LOOP;
  RETURN p_name || ' #' || v_n::text;
END
$function$;

COMMENT ON FUNCTION public.fn_ca_same_name_event_name(uuid, text, text, timestamptz, uuid, text) IS
  '2026-12-30: two different events of one club at one minute may share a name; the later one is numbered " #2" instead of being refused by uq_scheduled_tournament_one_live_per_occurrence.';

REVOKE ALL ON FUNCTION public.fn_ca_same_name_event_name(uuid, text, text, timestamptz, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_same_name_event_name(uuid, text, text, timestamptz, uuid, text) TO service_role;

-- Read only: names a scheduled event already on the board from a schedule that
-- does not hold it (numbered), from its own (its own name back), and a name
-- nobody holds (unchanged).
-- @probe-for: public.fn_ca_same_name_event_name
DO $probe$
DECLARE
  v record;
  v_other constant uuid := gen_random_uuid();
BEGIN
  FOR v IN
    SELECT t.club_id, t.tournament_type, t.status, t.start_time, t.schedule_id, t.name
      FROM public.tournaments t
     WHERE t.status IN ('ANNOUNCED', 'REGISTERING') AND t.tournament_type IN ('MTT', 'XMTT')
       AND t.schedule_id IS NOT NULL AND t.name !~ ' #[0-9]+$'
     ORDER BY t.start_time, t.id
     LIMIT 1
  LOOP
    IF public.fn_ca_same_name_event_name(
         v.club_id, v.tournament_type, v.status, v.start_time, v_other, v.name)
       NOT LIKE '% #%' THEN
      RAISE EXCEPTION 'another schedule''s event was not numbered';
    END IF;
    IF public.fn_ca_same_name_event_name(
         v.club_id, v.tournament_type, v.status, v.start_time, v.schedule_id, v.name)
       IS DISTINCT FROM v.name THEN
      RAISE EXCEPTION 'a schedule''s own occurrence was renamed';
    END IF;
  END LOOP;
  IF public.fn_ca_same_name_event_name(
       v_other, 'MTT', 'REGISTERING', now(), v_other, 'Probe') IS DISTINCT FROM 'Probe' THEN
    RAISE EXCEPTION 'a name nobody holds was changed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_ca_tournament_copy_never_says_zero_guarantee()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_satellite_name text;
BEGIN
  NEW.name := public.fn_ca_text_without_zero_guarantee(NEW.name);
  NEW.description := public.fn_ca_text_without_zero_guarantee(NEW.description);
  NEW.short_description := public.fn_ca_text_without_zero_guarantee(NEW.short_description);
  IF NEW.satellite_target_id IS NOT NULL OR NEW.satellite_target IS NOT NULL THEN
    v_satellite_name := public.fn_ca_satellite_name_for_row(
      NEW.id, NEW.club_id, NEW.tournament_type, NEW.status, NEW.start_time,
      NEW.schedule_id, NEW.satellite_target_id, NEW.satellite_target);
    IF v_satellite_name IS NOT NULL THEN
      NEW.name := v_satellite_name;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    -- Two different events of one club may share a name and a start time.
    NEW.name := public.fn_ca_same_name_event_name(
      NEW.club_id, NEW.tournament_type, NEW.status, NEW.start_time,
      NEW.schedule_id, NEW.name);
  END IF;
  RETURN NEW;
END
$function$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_tournament_copy_never_says_zero_guarantee()'::regprocedure))
     <> '930dcbdc71cb3f29557a9119b443e24d' THEN
    RAISE EXCEPTION 'fn_ca_tournament_copy_never_says_zero_guarantee was not installed as reviewed';
  END IF;
  IF has_function_privilege('authenticated',
       'public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role',
       'public.fn_ca_same_name_event_name(uuid,text,text,timestamptz,uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_ca_same_name_event_name grants are wrong';
  END IF;
END $post$;

COMMIT;
