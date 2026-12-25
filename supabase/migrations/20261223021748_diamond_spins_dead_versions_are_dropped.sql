-- 20261223021748_diamond_spins_dead_versions_are_dropped.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ===========================================================================
--  DIAMOND SPINS: THE DEAD VERSIONS ARE DROPPED
-- ===========================================================================
--
-- Owner ruling, 2026-12-22: "clean up every single old dead version, that
-- should of been done after every update".
--
-- THE RULE THIS FILE OBEYS. A stored round is verified and replayed under the
-- version it was sealed with. An object is dead only when no function calls
-- it, no stored round can reach it, neither the client nor the engine calls
-- it and no law pins it. Everything else is history and stays. The full
-- classification of every candidate, with the callers and the round counts
-- read from production on 2026-12-22, is
-- docs/audits/2026-12-22-diamond-spins-dead-versions.md.
--
-- WHAT GOES (three functions, read from production on 2026-12-22 02:00 UTC):
--
--   public.fn_wheel_v2_model()
--   public.fn_wheel_v2_segments(integer, integer, boolean)
--     The prize table of wheel contract 2 (20260917202351). Contract 3
--     replaced it two days later. wheel_spins holds 0 rounds sealed under
--     contract 2 (segment_version 2 or receipt_v2 contract_version 2), no
--     function body, view, policy, trigger or cron command names either one
--     except fn_wheel_v2_segments naming fn_wheel_v2_model, EXECUTE is held
--     by postgres and service_role only, and no client or engine source
--     calls them. A version with no stored round and no caller is the
--     definition of a dead version.
--
--   public.claim_lucky_wheel_spin(uuid)
--     The pre-Diamond-Spins daily Lucky Wheel door (20260312005). Its page
--     component was never reachable from the app, EXECUTE was taken from
--     browser roles by 20260907232514, public.user_lucky_wheel_spins (its only
--     record of a spin) holds 0 rows, and nothing names it. It is the only
--     writer of that table. The table itself is dropped by a later migration,
--     once no serving client reads it (N-1 rule; the pull request that carries
--     this file removes the last reader).
--
-- WHAT STAYS. Every other versioned object: each of wheel 1, 3, 4, 5 and 6,
-- crash unversioned and 4 to 7, and choice unversioned and 4 to 9 holds
-- stored rounds, and the live contract calls down through most of the older
-- ones. public.lucky_wheel_segments also stays: fn_platform_invariants_health
-- reads it.
--
-- PROOF INSIDE THE TRANSACTION. After the drops, the oldest and the newest
-- stored round of every version of every game is replayed through its own
-- door (fn_wheel_spin_result, fn_crash_round_result, fn_choice_result,
-- fn_plinko_drop_result). One round that does not answer rolls the whole file
-- back. The same reading on 2026-12-22 answered for all 7,029 rounds.
--
-- NO BODY PIN. The bodies are not pinned by md5: a migration that pins a body
-- must declare the post-image it leaves (tests/a-patched-function-declares-
-- its-post-image.law.test.ts), and a dropped function leaves none. What makes
-- a drop safe is that nothing calls the function, no browser can, and no
-- round was sealed under it; the preimage refuses on each of those, and on
-- an overload that was not read.
--
-- LOCKS. Three function drops: catalogue rows only. No table is locked, no
-- row is written, no payout rule changes.
--
-- CLAUDE.md section 2: one migration, one transaction, applied once through
-- apply-merged-migration.yml.
-- ===========================================================================
-- @live-proof: to_regprocedure('public.fn_wheel_v2_model()') IS NULL AND to_regprocedure('public.fn_wheel_v2_segments(integer,integer,boolean)') IS NULL
-- @live-proof: to_regprocedure('public.claim_lucky_wheel_spin(uuid)') IS NULL
-- @live-proof: to_regprocedure('public.fn_wheel_spin_result(public.wheel_spins)') IS NOT NULL AND to_regprocedure('public.fn_crash_round_result(public.crash_rounds)') IS NOT NULL AND to_regprocedure('public.fn_choice_result(public.diamond_choice_rounds)') IS NOT NULL AND to_regprocedure('public.fn_plinko_drop_result(public.plinko_drops)') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 0. PREIMAGE: the estate is the one read on 2026-12-22
-- ---------------------------------------------------------------------------
DO $pre$
DECLARE
  v_bad text;
  v_n bigint;
BEGIN
  -- The three exist under the signatures that were read.
  SELECT string_agg(x.sig, ', ') INTO v_bad
    FROM (VALUES ('public.fn_wheel_v2_model()'),
                 ('public.fn_wheel_v2_segments(integer,integer,boolean)'),
                 ('public.claim_lucky_wheel_spin(uuid)')) AS x(sig)
   WHERE to_regprocedure(x.sig) IS NULL;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: % does not exist; read the live catalog before applying this file', v_bad;
  END IF;

  -- Each name has exactly one overload, so nothing survives the drops below.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('fn_wheel_v2_model', 'fn_wheel_v2_segments', 'claim_lucky_wheel_spin')
     AND p.oid NOT IN ('public.fn_wheel_v2_model()'::regprocedure,
                       'public.fn_wheel_v2_segments(integer,integer,boolean)'::regprocedure,
                       'public.claim_lucky_wheel_spin(uuid)'::regprocedure);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: an unread overload of a function this file drops exists: %', v_bad;
  END IF;

  -- No caller appeared: no other function body names what is dropped.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND p.prokind IN ('f', 'p')
     AND p.prosrc ~ '\m(fn_wheel_v2_model|fn_wheel_v2_segments|claim_lucky_wheel_spin)\M'
     AND p.oid NOT IN ('public.fn_wheel_v2_segments(integer,integer,boolean)'::regprocedure,
                       'public.claim_lucky_wheel_spin(uuid)'::regprocedure);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: a caller appeared - a function this file does not drop names a dropped function: %', v_bad;
  END IF;

  -- No view, policy, trigger, column default or scheduled command names them.
  SELECT string_agg(c.oid::regclass::text, ', ') INTO v_bad
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('v', 'm')
     AND n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND pg_get_viewdef(c.oid) ~ '\m(fn_wheel_v2_model|fn_wheel_v2_segments|claim_lucky_wheel_spin)\M';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: a view names a dropped function: %', v_bad;
  END IF;
  SELECT string_agg(pol.polname || ' on ' || pol.polrelid::regclass::text, ', ') INTO v_bad
    FROM pg_policy pol
   WHERE (COALESCE(pg_get_expr(pol.polqual, pol.polrelid), '') || ' ' ||
          COALESCE(pg_get_expr(pol.polwithcheck, pol.polrelid), ''))
         ~ '\m(fn_wheel_v2_model|fn_wheel_v2_segments|claim_lucky_wheel_spin)\M';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: a policy names a dropped function: %', v_bad;
  END IF;
  SELECT string_agg(t.tgname || ' on ' || t.tgrelid::regclass::text, ', ') INTO v_bad
    FROM pg_trigger t
   WHERE t.tgfoid IN ('public.fn_wheel_v2_model()'::regprocedure,
                      'public.fn_wheel_v2_segments(integer,integer,boolean)'::regprocedure,
                      'public.claim_lucky_wheel_spin(uuid)'::regprocedure);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: a trigger runs a dropped function: %', v_bad;
  END IF;
  SELECT string_agg(d.adrelid::regclass::text, ', ') INTO v_bad
    FROM pg_attrdef d
   WHERE pg_get_expr(d.adbin, d.adrelid) ~ '\m(fn_wheel_v2_model|fn_wheel_v2_segments|claim_lucky_wheel_spin)\M';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: a column default names a dropped function: %', v_bad;
  END IF;
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE $q$SELECT string_agg(jobname, ', ') FROM cron.job
                WHERE command ~ '\m(fn_wheel_v2_model|fn_wheel_v2_segments|claim_lucky_wheel_spin)\M'$q$
       INTO v_bad;
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION 'preimage: a scheduled command names a dropped function: %', v_bad;
    END IF;
  END IF;

  -- No browser role can call them, so no cached client can be mid-call.
  SELECT string_agg(x.sig || ' -> ' || g.role, ', ') INTO v_bad
    FROM (VALUES ('public.fn_wheel_v2_model()'),
                 ('public.fn_wheel_v2_segments(integer,integer,boolean)'),
                 ('public.claim_lucky_wheel_spin(uuid)')) AS x(sig)
   CROSS JOIN (VALUES ('anon'), ('authenticated')) AS g(role)
   WHERE has_function_privilege(g.role, to_regprocedure(x.sig), 'EXECUTE');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'preimage: a browser role holds EXECUTE on a function this file drops: %', v_bad;
  END IF;

  -- No dependent round appeared: nothing was ever sealed under wheel contract 2
  -- and the release is not pointed at it.
  SELECT count(*) INTO v_n
    FROM public.wheel_spins s
   WHERE s.segment_version = 2 OR s.receipt_v2 ->> 'contract_version' = '2';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'preimage: % wheel spin(s) are sealed under contract 2; its prize table is history, not dead', v_n;
  END IF;
  IF EXISTS (SELECT 1 FROM public.diamond_wheel_release WHERE contract_version = 2) THEN
    RAISE EXCEPTION 'preimage: diamond_wheel_release points at contract 2';
  END IF;

  -- The Lucky Wheel never recorded a spin.
  SELECT count(*) INTO v_n FROM public.user_lucky_wheel_spins;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'preimage: user_lucky_wheel_spins holds % row(s); its door is dropped only while it is empty', v_n;
  END IF;
END $pre$;

-- ---------------------------------------------------------------------------
-- 1. GRANTS: nothing is left to hold before the drop (self-contained hygiene)
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_wheel_v2_segments(integer, integer, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_wheel_v2_model() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_lucky_wheel_spin(uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. THE DROPS (no CASCADE, no IF EXISTS: an unread dependent aborts the file)
-- ---------------------------------------------------------------------------
DROP FUNCTION public.fn_wheel_v2_segments(integer, integer, boolean);
DROP FUNCTION public.fn_wheel_v2_model();
DROP FUNCTION public.claim_lucky_wheel_spin(uuid);

-- ---------------------------------------------------------------------------
-- 3. EVERY VERSION A STORED ROUND CARRIES STILL REPLAYS THROUGH ITS DOOR
-- ---------------------------------------------------------------------------
DO $replay$
DECLARE
  v_bad text;
  v_versions int;
  v_rounds int;
BEGIN
  WITH wheel AS (
    SELECT 'wheel ' || COALESCE(s.receipt_v2 ->> 'contract_version', 'segment ' || s.segment_version::text) AS version,
           s.id::text AS id, public.fn_wheel_spin_result(s) AS answer
      FROM public.wheel_spins s
     WHERE s.id IN (
       SELECT q.id FROM (
         SELECT w.id,
                row_number() OVER (PARTITION BY COALESCE(w.receipt_v2 ->> 'contract_version', 'segment ' || w.segment_version::text)
                                       ORDER BY w.created_at, w.id) AS first_n,
                row_number() OVER (PARTITION BY COALESCE(w.receipt_v2 ->> 'contract_version', 'segment ' || w.segment_version::text)
                                       ORDER BY w.created_at DESC, w.id DESC) AS last_n
           FROM public.wheel_spins w) q
        WHERE q.first_n = 1 OR q.last_n = 1)
  ), crash AS (
    SELECT 'crash ' || COALESCE(r.payout_version::text, 'unversioned') AS version,
           r.id::text AS id, public.fn_crash_round_result(r) AS answer
      FROM public.crash_rounds r
     WHERE r.id IN (
       SELECT q.id FROM (
         SELECT c.id,
                row_number() OVER (PARTITION BY c.payout_version ORDER BY c.created_at, c.id) AS first_n,
                row_number() OVER (PARTITION BY c.payout_version ORDER BY c.created_at DESC, c.id DESC) AS last_n
           FROM public.crash_rounds c WHERE c.status <> 'open') q
        WHERE q.first_n = 1 OR q.last_n = 1)
  ), choice AS (
    SELECT 'choice ' || COALESCE(r.payout_version::text, 'unversioned') AS version,
           r.id::text AS id, public.fn_choice_result(r) AS answer
      FROM public.diamond_choice_rounds r
     WHERE r.id IN (
       SELECT q.id FROM (
         SELECT c.id,
                row_number() OVER (PARTITION BY c.payout_version ORDER BY c.created_at, c.id) AS first_n,
                row_number() OVER (PARTITION BY c.payout_version ORDER BY c.created_at DESC, c.id DESC) AS last_n
           FROM public.diamond_choice_rounds c WHERE c.status <> 'open') q
        WHERE q.first_n = 1 OR q.last_n = 1)
  ), plinko AS (
    SELECT 'plinko table ' || d.table_version::text AS version,
           d.id::text AS id, public.fn_plinko_drop_result(d) AS answer
      FROM public.plinko_drops d
     WHERE d.id IN (
       SELECT q.id FROM (
         SELECT p.id,
                row_number() OVER (PARTITION BY p.table_version ORDER BY p.created_at, p.id) AS first_n,
                row_number() OVER (PARTITION BY p.table_version ORDER BY p.created_at DESC, p.id DESC) AS last_n
           FROM public.plinko_drops p) q
        WHERE q.first_n = 1 OR q.last_n = 1)
  ), replayed AS (
    SELECT * FROM wheel UNION ALL SELECT * FROM crash
    UNION ALL SELECT * FROM choice UNION ALL SELECT * FROM plinko
  )
  SELECT count(DISTINCT version), count(*),
         string_agg(version || ' round ' || id, ', ')
           FILTER (WHERE answer IS NULL
                      OR NOT (COALESCE((answer ->> 'ok')::boolean, false) OR answer ? 'pending_prize'))
    INTO v_versions, v_rounds, v_bad
    FROM replayed;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'a stored round no longer replays through its door after the drops; nothing is applied: %', v_bad;
  END IF;
  RAISE NOTICE 'diamond spins dead versions: % stored version(s) replayed through their doors (% rounds), none refused', v_versions, v_rounds;
END $replay$;

-- ---------------------------------------------------------------------------
-- 4. POSTIMAGE: the three are gone and the doors and their helpers are not
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  v_bad text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace
                AND p.proname IN ('fn_wheel_v2_model', 'fn_wheel_v2_segments', 'claim_lucky_wheel_spin')) THEN
    RAISE EXCEPTION 'postimage: a dropped function is still in the catalog';
  END IF;
  SELECT string_agg(x.sig, ', ') INTO v_bad
    FROM (VALUES
      ('public.fn_wheel_spin_result(public.wheel_spins)'),
      ('public.fn_crash_round_result(public.crash_rounds)'),
      ('public.fn_choice_result(public.diamond_choice_rounds)'),
      ('public.fn_plinko_drop_result(public.plinko_drops)'),
      ('public.fn_diamond_bonus_replay(uuid)'),
      ('public.fn_wheel_award_receipt(uuid)'),
      ('public.fn_wheel_earned_prize_floor(uuid)'),
      ('public.fn_crash_return_ppm_v5(numeric,numeric)'),
      ('public.fn_crash_v7_terms(numeric,numeric,numeric)'),
      ('public.fn_choice_road_coins_vn(integer,text,text,bigint,integer)'),
      ('public.fn_choice_road_end_v6(boolean[])'),
      ('public.fn_choice_road_probability_v5(numeric[],integer,numeric)'),
      ('public.fn_diamond_bonus_minimum(numeric,integer)'),
      ('public.fn_wheel_v2_enabled()'),
      ('public.fn_wheel_v2_welcome_spent(uuid)')) AS x(sig)
   WHERE to_regprocedure(x.sig) IS NULL;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'postimage: a replay door or a helper a stored round needs is missing: %', v_bad;
  END IF;
  IF to_regclass('public.wheel_segments') IS NULL THEN
    RAISE EXCEPTION 'postimage: wheel_segments is missing; the first wheel spins read their labels from it';
  END IF;
  -- A spin stored without a receipt reads its label from wheel_segments. Every
  -- such spin must still find its row (9 spins, 9 rows on 2026-12-22). On a
  -- schema with no stored spins this holds trivially.
  SELECT string_agg(s.id::text, ', ') INTO v_bad
    FROM public.wheel_spins s
   WHERE s.receipt_v2 IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.wheel_segments g
                      WHERE g.version = s.segment_version AND g.ord = s.outcome_ord);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'postimage: a stored first-wheel spin has no wheel_segments row for its label: %', v_bad;
  END IF;
END $post$;

COMMIT;
