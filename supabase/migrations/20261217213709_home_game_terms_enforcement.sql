-- 20261217213709_home_game_terms_enforcement
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'a_hg_host_terms' AND tgrelid = 'public.commander_home_groups'::regclass AND NOT tgisinternal)
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'a_hg_join_guard' AND tgrelid = 'public.commander_home_members'::regclass AND NOT tgisinternal)
--
-- TIER:    3
-- AFFECTS: trigger a_hg_host_terms on public.commander_home_groups and
--          trigger a_hg_join_guard on public.commander_home_members. Both
--          call functions installed by 20261217183046_home_game_trust_safety.
--          No function, row, grant or index changes.
--
-- WHAT WAS WRONG: a Home Game group could be created by someone who never
-- agreed that hosts take no rake, and a player could ask to join without
-- confirming legal age. The functions that refuse both were installed by
-- 20261217183046, but nothing called them.
--
-- WHAT THIS CHANGES: a new group needs its owner's current host terms
-- (HOST_TERMS_REQUIRED). A player's own join request needs the age
-- confirmation (AGE_CONFIRMATION_REQUIRED) and counts toward ten a day
-- (RATE_LIMITED). Existing groups and members are untouched; host roster rows
-- and service writes are not requests.
--
-- WHY IT IS ITS OWN FILE, AND LAST: installed with the functions, these two
-- triggers would have refused every host and player still on screens that
-- did not record acceptance. They ship only after the World Hub setup wizard
-- and the join screens that call hg_accept_terms are live in production
-- (World Hub #4250).
--
-- WHAT A USER WILL NOTICE: the host accepts the Host Terms once in the setup
-- wizard; a player confirms age once before a first join request.
-- MEASURED: proven on PostgreSQL 17 by World Hub
-- __tests__/home-game-trust-postgres.test.mjs.
-- periodic-work: none added.
--
-- UNDO: drop the two triggers.

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $pre$
BEGIN
  IF to_regprocedure('smarter_private.hg_require_host_terms()') IS NULL
     OR to_regprocedure('smarter_private.hg_join_guard()') IS NULL
     OR to_regprocedure('public.hg_accept_terms(text,integer)') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: apply 20261217183046_home_game_trust_safety first';
  END IF;
END $pre$;

CREATE TRIGGER a_hg_host_terms BEFORE INSERT ON public.commander_home_groups
 FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_require_host_terms();
CREATE TRIGGER a_hg_join_guard BEFORE INSERT OR UPDATE OF status, user_id ON public.commander_home_members
 FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_join_guard();

DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('a_hg_host_terms','a_hg_join_guard')) <> 2 THEN
    RAISE EXCEPTION 'post-apply assertion failed: terms enforcement triggers';
  END IF;
END $post$;

COMMIT;
