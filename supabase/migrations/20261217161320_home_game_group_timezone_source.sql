-- TIER: 2. AUTHOR: Home Games (communications lane). AFFECTS: commander_home_groups.timezone
-- default, its validation trigger function and one CHECK constraint. IRREVERSIBLE: no.
--
-- WHY: a Home Game group's time zone had three different "defaults". The column
-- default and fn_validate_home_group_timezone() both silently turned a missing
-- zone into 'America/New_York', while the hg_* SQL functions fell back to
-- 'America/Chicago' (planner, desk, night room, reminders) and a few to 'UTC'.
-- Because the column is NOT NULL and the trigger coerced NULL and '' before the
-- NOT NULL check, the function fallbacks were unreachable for groups and only
-- hid the disagreement: a group created without a zone opened in Eastern time
-- while every helper believed Central. Read-only check on production
-- (2026-12-17): 3 groups, all 'America/New_York', all valid IANA names; 0
-- invalid; 0 NULL or blank (the column is already NOT NULL).
--
-- HOW: one source of truth. The column default becomes 'America/Chicago' (the
-- zone the hg_* helpers already assume and the platform's operating zone), the
-- trigger REFUSES a NULL, blank or unknown zone instead of rewriting it, and a
-- CHECK constraint refuses a blank zone even if the trigger is ever bypassed.
-- An INSERT that omits the column still gets the default, because column
-- defaults are applied before BEFORE triggers run. Existing rows are not
-- touched: their zones are valid and were chosen at creation.
-- __tests__/home-game-group-timezone-postgres.test.mjs proves the refusals and
-- __tests__/home-game-timezone-fallback.law.test.mjs refuses any later Home
-- Games migration that hard-codes a different fallback zone.
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF to_regprocedure('public.fn_validate_home_group_timezone()') IS NULL
  OR NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
    AND table_name='commander_home_groups' AND column_name='timezone' AND is_nullable='NO')
 THEN RAISE EXCEPTION 'pre-flight failed: commander_home_groups.timezone shape changed'; END IF;
 IF EXISTS(SELECT 1 FROM public.commander_home_groups g WHERE g.timezone IS NULL OR btrim(g.timezone)=''
   OR NOT EXISTS(SELECT 1 FROM pg_timezone_names z WHERE z.name=g.timezone))
 THEN RAISE EXCEPTION 'pre-flight failed: a group has no valid IANA time zone'; END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_validate_home_group_timezone()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public','pg_temp' AS $function$
BEGIN
  -- Refuse, never rewrite. A rewrite to one zone while readers assumed another
  -- was the defect; an omitted column already received the column default.
  IF NEW.timezone IS NULL OR btrim(NEW.timezone)='' THEN
    RAISE EXCEPTION 'INVALID_TIMEZONE' USING ERRCODE='23514',
      HINT='A Home Game group needs an IANA time zone such as America/Chicago';
  ELSIF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name=NEW.timezone) THEN
    RAISE EXCEPTION 'INVALID_TIMEZONE' USING ERRCODE='23514',
      HINT='timezone "'||NEW.timezone||'" is not a recognized IANA timezone name';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER TABLE public.commander_home_groups ALTER COLUMN timezone SET DEFAULT 'America/Chicago';
ALTER TABLE public.commander_home_groups
  ADD CONSTRAINT commander_home_groups_timezone_present CHECK (btrim(timezone)<>'');

DO $post$
BEGIN
 IF (SELECT column_default FROM information_schema.columns WHERE table_schema='public'
     AND table_name='commander_home_groups' AND column_name='timezone') IS DISTINCT FROM '''America/Chicago''::text'
  OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.commander_home_groups'::regclass
     AND tgname='trg_validate_home_group_timezone' AND NOT tgisinternal)
 THEN RAISE EXCEPTION 'post-check failed: time zone source not installed'; END IF;
END $post$;
COMMIT;

-- ROLLBACK (copy-paste):
-- BEGIN;
-- ALTER TABLE public.commander_home_groups DROP CONSTRAINT commander_home_groups_timezone_present;
-- ALTER TABLE public.commander_home_groups ALTER COLUMN timezone SET DEFAULT 'America/New_York';
-- CREATE OR REPLACE FUNCTION public.fn_validate_home_group_timezone() RETURNS trigger LANGUAGE plpgsql
--  SET search_path TO 'public','pg_temp' AS $f$ BEGIN
--   IF NEW.timezone IS NULL OR NEW.timezone='' THEN NEW.timezone:='America/New_York';
--   ELSIF NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=NEW.timezone) THEN
--     RAISE EXCEPTION 'INVALID_TIMEZONE' USING HINT='timezone "'||NEW.timezone||'" is not a recognized IANA timezone name';
--   END IF; RETURN NEW; END $f$;
-- COMMIT;
