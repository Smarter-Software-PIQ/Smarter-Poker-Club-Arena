-- @live-proof: NOT has_function_privilege('authenticated', 'public.zz_closed_period_is_immutable()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.trgfn_award_follow()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_chip_store_declared()', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_chip_store_declared()', 'EXECUTE')
-- 20261214214228_browser_roles_lose_definer_trigger_functions.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- THE BROWSER ROLES LOSE THE 20 OWNER-RIGHTS TRIGGER FUNCTIONS (2026-12-14).
--
-- WHAT WAS MEASURED. Supabase's security advisor on production (2026-12-14,
-- read-only) lists 983 SECURITY DEFINER functions in public that the signed-in
-- browser role `authenticated` may EXECUTE. The 2026-12-10 review
-- (docs/audits/2026-12-10-security-definer-inventory.md, migration
-- 20261211013933) revoked 210 and kept the rest for written reasons; it kept
-- the trigger functions as "hygiene only" because PostgREST cannot call a
-- function that returns `trigger`. Twenty such functions are still granted to
-- `authenticated` by name (proacl {postgres, authenticated, service_role};
-- none to anon or PUBLIC), each attached to one or two triggers.
--
-- WHY CLOSE THEM. A browser can never use the grant: PostgreSQL refuses to run
-- a trigger function outside a trigger ("trigger functions can only be called
-- as triggers"), and a trigger fires without checking EXECUTE on its function
-- (proved again by tests/sql/browser-roles-lose-definer-triggers/run.sh: a
-- signed-in insert still fires the closed trigger). So the grant buys nothing
-- and costs twenty advisor warnings that hide the ones that matter.
--
-- WHAT THIS DOES. Revokes EXECUTE from PUBLIC, anon and authenticated on
-- exactly these twenty signatures, keeps service_role's privilege as it was,
-- and refuses to commit if a browser role can still execute one or if a
-- listed signature has stopped returning `trigger`. A signature that is no
-- longer present is skipped with a notice. Privileges only: no table lock, no
-- function body change, no schema-cache reload.
--
-- Law: tests/browser-roles-cannot-execute-definer-trigger-functions.law.test.ts
-- (also stops a later migration from adding a new owner-rights trigger
-- function without closing it in the same file).

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

DO $browser_roles_lose_definer_triggers$
DECLARE
  v_sigs text[] := ARRAY[
    'public.fn_ca_chip_store_declared()',
    'public.fn_ca_club_gets_a_baseline()',
    'public.fn_ca_frozen_baseline_needs_a_reason()',
    'public.fn_ca_guard_cash_cutover_not_ahead_of_settler()',
    'public.fn_ca_tournament_felt_may_not_exceed_supply()',
    'public.fn_lightning_abandoned_instance_voids_its_hand()',
    'public.fn_p7_answer_guard()',
    'public.fn_tournament_schedule_board_is_hard_coded()',
    'public.fn_venue_games_from_pokeratlas_catalog()',
    'public.trg_ca_reporting_follows_a_changed_fact()',
    'public.trg_fn_delete_club_social_page()',
    'public.trgfn_award_daily_trivia()',
    'public.trgfn_award_first_training_session()',
    'public.trgfn_award_follow()',
    'public.trgfn_award_reaction_interaction()',
    'public.trgfn_award_reaction_like()',
    'public.trgfn_award_share_content()',
    'public.trgfn_award_social_post()',
    'public.trgfn_award_strategy_comment()',
    'public.zz_closed_period_is_immutable()'
  ];
  v_sig text;
  v_fn regprocedure;
  v_service boolean;
  v_closed integer := 0;
  v_absent integer := 0;
BEGIN
  FOREACH v_sig IN ARRAY v_sigs LOOP
    v_fn := to_regprocedure(v_sig);
    IF v_fn IS NULL THEN
      v_absent := v_absent + 1;
      RAISE NOTICE 'not present, skipped: %', v_sig;
      CONTINUE;
    END IF;
    IF (SELECT p.prorettype FROM pg_proc p WHERE p.oid = v_fn) <> 'trigger'::regtype THEN
      RAISE EXCEPTION 'DEFINER_TRIGGER_LIST_DRIFT: % no longer returns trigger', v_fn USING ERRCODE = '55000';
    END IF;
    v_service := has_function_privilege('service_role', v_fn, 'EXECUTE');
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
    -- A service_role that held EXECUTE only through PUBLIC keeps it by name.
    IF v_service AND NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'DEFINER_TRIGGER_STILL_BROWSER_EXECUTABLE: %', v_fn USING ERRCODE = '55000';
    END IF;
    IF has_function_privilege('service_role', v_fn, 'EXECUTE') IS DISTINCT FROM v_service THEN
      RAISE EXCEPTION 'DEFINER_TRIGGER_SERVICE_ROLE_CHANGED: %', v_fn USING ERRCODE = '55000';
    END IF;
    v_closed := v_closed + 1;
  END LOOP;
  RAISE NOTICE 'browser roles closed on % definer trigger functions, % not present', v_closed, v_absent;
END
$browser_roles_lose_definer_triggers$;

COMMIT;
