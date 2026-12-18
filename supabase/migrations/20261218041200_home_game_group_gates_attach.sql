-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.commander_home_groups'::regclass AND tgname = 'a_hg_group_gates' AND NOT tgisinternal)
--
-- TIER:    3
-- AFFECTS: new trigger a_hg_group_gates on commander_home_groups.
-- NEEDS:   20261218041100_home_game_round3 (smarter_private.hg_group_gates).
--
-- WHAT WAS WRONG: see 20261218041100. Staff could not pause new groups, and a
-- game at someone's home could be made public without a verified phone.
--
-- WHAT THIS CHANGES: attaches hg_group_gates before every insert, and before
-- every update of is_private, on commander_home_groups. It refuses a new group
-- while the new_groups switch is paused (FEATURE_PAUSED) and a group becoming
-- public when its owner has no verified phone (HOST_VERIFICATION_REQUIRED).
-- Groups already public stay public. Kept apart from 20261218041100 so this
-- DDL names no live table.
-- periodic-work: none.
--
-- UNDO: DROP TRIGGER a_hg_group_gates ON public.commander_home_groups;

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $pre$
BEGIN
  IF to_regprocedure('smarter_private.hg_group_gates()') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261218041100_home_game_round3 first';
  END IF;
END $pre$;

CREATE TRIGGER a_hg_group_gates BEFORE INSERT OR UPDATE OF is_private ON public.commander_home_groups
 FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_group_gates();

COMMIT;
