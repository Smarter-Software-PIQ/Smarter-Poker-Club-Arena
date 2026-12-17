-- 20261217183311_home_game_operations_signals_trigger.sql
-- TIER: 3. AUTHOR: Home Games (communications lane).
-- AFFECTS: trigger hg_claim_failure_hour on public.hg_claim_failures (hourly companion count).
-- IRREVERSIBLE: no (DROP TRIGGER hg_claim_failure_hour ON public.hg_claim_failures).
-- NEEDS: 20261217183242_home_game_operations_signals (smarter_private.hg_claim_failure_hour).
-- WHY THREE FILES (2026-12-17): the production DDL guard
-- smarter_private.fn_ca_live_tables_refuse_manual_ddl reads the whole message a
-- table, column, policy or trigger statement arrived in, and refuses it when
-- the text names a live table. The staff report functions here read profiles
-- and return a key named "tables", so the relations (183212), the functions
-- (183242) and the trigger (183311) ship separately and no table or trigger
-- message names a live table. Nothing here locks one.
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'hg_claim_failure_hour' AND tgrelid = 'public.hg_claim_failures'::regclass AND NOT tgisinternal)
BEGIN;
SET LOCAL lock_timeout='3s';
DO $pre$
BEGIN
 IF to_regprocedure('smarter_private.hg_claim_failure_hour()') IS NULL OR to_regclass('public.hg_claim_failures_hourly') IS NULL
 THEN RAISE EXCEPTION 'pre-flight failed: apply 20261217183242_home_game_operations_signals first'; END IF;
END $pre$;
CREATE TRIGGER hg_claim_failure_hour AFTER INSERT OR UPDATE OF attempts ON public.hg_claim_failures
 FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_claim_failure_hour();
COMMIT;
