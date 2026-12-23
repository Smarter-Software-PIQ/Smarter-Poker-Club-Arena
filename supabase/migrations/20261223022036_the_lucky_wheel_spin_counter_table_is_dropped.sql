-- @install-window: daily-maintenance
-- @locks: public.profiles
--
-- 20261223022036_the_lucky_wheel_spin_counter_table_is_dropped.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- DIAMOND SPINS DEAD VERSIONS, SECOND FILE (owner ruling 2026-12-22: "clean up
-- every single old dead version").
--
-- public.user_lucky_wheel_spins is the per-player counter of the retired daily
-- Lucky Wheel (20260312005). Read from production on 2026-12-22: 0 rows, 0
-- inserts since statistics began, no trigger, no inbound foreign key, in no
-- publication. Its only writer, public.claim_lucky_wheel_spin(uuid), is
-- dropped by 20261223021748, and its only reader, the profile activity feed,
-- stopped reading it in the same pull request. The full classification is
-- docs/audits/2026-12-22-diamond-spins-dead-versions.md.
--
-- WHY THE DAILY BREAK. The table's foreign key points at public.profiles, so
-- dropping it removes the key's triggers from profiles, and that needs ACCESS
-- EXCLUSIVE on profiles (docs/changelog/2026-10-01-a-drop-trigger-takes-the-
-- auth-schema-hostage.md). CLAUDE.md section 2 rule 10: a migration that needs
-- such a lock on a live table waits for the daily 04:00 America/Chicago break.
-- One lock statement takes both tables or neither under the installer's 1 s
-- lock_timeout; the emptiness is read after the lock that keeps it empty.
--
-- No CASCADE and no IF EXISTS: an unread dependent aborts the file. The
-- table's one policy (ulws_select_all) and its grants go with it.
--
-- @live-proof: to_regclass('public.user_lucky_wheel_spins') IS NULL
-- @live-proof: to_regprocedure('public.claim_lucky_wheel_spin(uuid)') IS NULL

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre$
DECLARE
  v_bad text;
BEGIN
  IF to_regclass('public.user_lucky_wheel_spins') IS NULL THEN
    RAISE EXCEPTION 'preimage: user_lucky_wheel_spins does not exist; read the live catalog before applying this file';
  END IF;
  -- Its writer went first, so nothing can write between this check and the drop.
  IF EXISTS (SELECT 1 FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'claim_lucky_wheel_spin') THEN
    RAISE EXCEPTION 'preimage: claim_lucky_wheel_spin still exists; 20261223021748 drops it first';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND p.prokind IN ('f', 'p')
     AND p.prosrc ~ '\muser_lucky_wheel_spins\M';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: a caller appeared - a function names user_lucky_wheel_spins: %', v_bad;
  END IF;
  SELECT string_agg(c.oid::regclass::text, ', ') INTO v_bad
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('v', 'm')
     AND n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND pg_get_viewdef(c.oid) ~ '\muser_lucky_wheel_spins\M';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: a view reads user_lucky_wheel_spins: %', v_bad;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger t
              WHERE t.tgrelid = 'public.user_lucky_wheel_spins'::regclass AND NOT t.tgisinternal) THEN
    RAISE EXCEPTION 'preimage: user_lucky_wheel_spins carries a trigger';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint c
              WHERE c.contype = 'f' AND c.confrelid = 'public.user_lucky_wheel_spins'::regclass) THEN
    RAISE EXCEPTION 'preimage: a foreign key points at user_lucky_wheel_spins';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE schemaname = 'public' AND tablename = 'user_lucky_wheel_spins') THEN
    RAISE EXCEPTION 'preimage: user_lucky_wheel_spins is published';
  END IF;
END $pre$;

LOCK TABLE public.profiles, public.user_lucky_wheel_spins IN ACCESS EXCLUSIVE MODE;

DO $empty$
DECLARE
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n FROM public.user_lucky_wheel_spins;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'user_lucky_wheel_spins holds % row(s); it is dropped only when empty', v_n;
  END IF;
END $empty$;

REVOKE ALL ON TABLE public.user_lucky_wheel_spins FROM PUBLIC, anon, authenticated;
DROP TABLE public.user_lucky_wheel_spins;

COMMIT;
