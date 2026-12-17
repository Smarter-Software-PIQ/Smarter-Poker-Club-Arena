-- @live-proof: (SELECT p.prosrc !~ 'pg_timezone_names' AND p.prosrc ~ 'pg_catalog\.timezone' AND NOT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = to_regprocedure('public.fn_validate_home_group_timezone()'))
-- 20261217200119_home_group_time_zone_check_stops_scanning_the_zone_directory.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The Home Games direct apply recorded byte-exact as
-- 20261217161320_home_game_group_timezone_source installed a row trigger,
-- public.fn_validate_home_group_timezone(), that checks a group's zone with
-- NOT EXISTS (SELECT 1 FROM pg_timezone_names ...). pg_timezone_names reads
-- the whole OS zone directory on every call (about 90 ms), which is what
-- exceeded the 12 s transaction timeout on 2026-12-08 (run 48077871133) and
-- why tests/no-pg-timezone-names-in-row-validators.law.test.ts refuses any
-- row validator that scans it. The recording cannot gain a line, so the
-- function is replaced here.
--
-- The new body keeps every refusal and message of the recorded one (NULL or
-- blank zone, unknown zone, SQLSTATE 23514, INVALID_TIMEZONE with the same
-- hints) and checks the zone the way 20261208074455 made
-- public.fn_schedule_time_zone_is_known check it: UTC, GMT or an IANA
-- Area/Location name, proven known by one O(1) pg_catalog.timezone() call.
-- It is inlined rather than calling that helper, because the helper's EXECUTE
-- is held by service_role only and this trigger runs as whoever writes the
-- group. SECURITY INVOKER and the search_path stay as they were.
--
-- Pre-flight: every stored group zone must pass the new check, so an update
-- of an existing group can never start failing. Read on production
-- 2026-12-17 13:24 Chicago: 3 groups, all America/New_York.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_validate_home_group_timezone()') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: public.fn_validate_home_group_timezone() is missing';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM public.commander_home_groups g
     WHERE g.timezone NOT IN ('UTC', 'GMT')
       AND g.timezone !~ '^[A-Z][A-Za-z]+/[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)?$'
  ) THEN
    RAISE EXCEPTION 'pre-flight failed: a stored group zone is not UTC, GMT or an IANA Area/Location name';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_validate_home_group_timezone()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public','pg_temp' AS $function$
BEGIN
  -- Refuse, never rewrite. A missing column already received the column default.
  IF NEW.timezone IS NULL OR btrim(NEW.timezone) = '' THEN
    RAISE EXCEPTION 'INVALID_TIMEZONE' USING ERRCODE = '23514',
      HINT = 'A Home Game group needs an IANA time zone such as America/Chicago';
  END IF;
  -- O(1): one zone lookup through pg_catalog.timezone(), never a scan of the
  -- zone directory. The shape filter keeps POSIX offsets and abbreviations out.
  IF NEW.timezone NOT IN ('UTC', 'GMT')
     AND NEW.timezone !~ '^[A-Z][A-Za-z]+/[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)?$' THEN
    RAISE EXCEPTION 'INVALID_TIMEZONE' USING ERRCODE = '23514',
      HINT = 'timezone "' || NEW.timezone || '" is not a recognized IANA timezone name';
  END IF;
  BEGIN
    PERFORM pg_catalog.timezone(NEW.timezone, '2000-01-01 00:00:00+00'::timestamptz);
  EXCEPTION WHEN invalid_parameter_value THEN
    RAISE EXCEPTION 'INVALID_TIMEZONE' USING ERRCODE = '23514',
      HINT = 'timezone "' || NEW.timezone || '" is not a recognized IANA timezone name';
  END;
  RETURN NEW;
END;
$function$;

DO $post$
DECLARE
  v_src text;
BEGIN
  SELECT p.prosrc INTO v_src
    FROM pg_catalog.pg_proc p
   WHERE p.oid = to_regprocedure('public.fn_validate_home_group_timezone()');
  IF v_src IS NULL OR v_src ~ 'pg_timezone_names' OR v_src !~ 'pg_catalog\.timezone' THEN
    RAISE EXCEPTION 'post-check failed: the home group zone check still scans the zone directory';
  END IF;
END
$post$;
COMMIT;
