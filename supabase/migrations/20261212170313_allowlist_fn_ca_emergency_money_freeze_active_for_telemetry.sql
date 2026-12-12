-- @live-proof: (EXISTS (SELECT 1 FROM public.ca_browser_definer_allowlist WHERE proname = 'fn_ca_emergency_money_freeze_active' AND length(btrim(reason)) >= 20) AND to_regprocedure('public.fn_ca_emergency_money_freeze_active()') IS NOT NULL AND position('fn_ca_emergency_money_freeze_active' IN pg_get_functiondef(to_regprocedure('public.fn_platform_frozen()'))) > 0)
--
-- 20261212170313_allowlist_fn_ca_emergency_money_freeze_active_for_telemetry.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch so it cannot collide with another agent's in-flight work.
--
-- ALLOWLIST public.fn_ca_emergency_money_freeze_active() IN
-- public.ca_browser_definer_allowlist (2026-12-12).
--
-- WHY THIS IS NEEDED:
--   PR #13188 (migration 20261211141935_an_owner_can_freeze_every_chip_and_seat_movement_on_demand.sql)
--   created parameterless SECURITY DEFINER function
--   public.fn_ca_emergency_money_freeze_active() and granted EXECUTE to
--   anon, authenticated, and service_role because public.fn_platform_frozen()
--   is SECURITY INVOKER (called by anon, authenticated, and service_role inside
--   the zz_freeze_guard BEFORE triggers and entry doors) and now ORs
--   public.fn_ca_emergency_money_freeze_active() into its return expression.
--
--   PR #13188 accounted for the function in the repo allowlists
--   (docs/security/anon-executable-definers.json,
--   scripts/ci/definer-authorization.allowlist.json,
--   scripts/ci/definer-exposure-baseline.json), but omitted the matching row
--   in public.ca_browser_definer_allowlist. As a result, Telemetry Exposure
--   (.github/workflows/telemetry-exposure.yml) went red reporting
--   fn_ca_emergency_money_freeze_active.
--
-- WHY ALLOWLIST AND NOT REVOKE:
--   Revoking EXECUTE from anon or authenticated would break
--   public.fn_platform_frozen() for browser roles and fail every trigger and
--   entry door that evaluates it as the caller. The function is STABLE,
--   read-only, returns a single boolean (already disclosed by
--   fn_platform_frozen()), returns no reason/actor/row/timestamp, and
--   public.ca_emergency_money_freeze itself grants nothing to browser roles.
--
-- WHY NOT THE WINDOW:
--   Single-row idempotent INSERT into small metadata table
--   public.ca_browser_definer_allowlist. Takes no lock on any hot gameplay,
--   wallet, or ledger table.
--   periodic-work: none added.
--
-- ROLLBACK:
--   DELETE FROM public.ca_browser_definer_allowlist
--   WHERE proname = 'fn_ca_emergency_money_freeze_active';

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

INSERT INTO public.ca_browser_definer_allowlist (proname, reason)
VALUES (
  'fn_ca_emergency_money_freeze_active',
  'Returns one boolean: whether an owner emergency money freeze is open (docs/security/INCIDENT-RUNBOOK.md step A, migration 20261211141935). public.fn_platform_frozen() is SECURITY INVOKER and is called by anon, authenticated, and service_role inside zz_freeze_guard triggers and entry doors, so every role calling fn_platform_frozen() must be able to execute fn_ca_emergency_money_freeze_active(). No reason, actor, row id, or timestamp is returned, and public.ca_emergency_money_freeze grants nothing to browser roles. Read-only STABLE SQL.'
)
ON CONFLICT (proname) DO NOTHING;

-- Inline O(1) post-apply verification proving the allowlist entry is backed by
-- the real SECURITY DEFINER helper, fn_platform_frozen() still calls it, and
-- the exact telemetry-exposure exclusion predicate against pg_proc for this
-- function now returns zero rows (without scanning the full pg_proc catalog).
DO $probe$
DECLARE
  v_oid oid;
  v_prosecdef boolean;
  v_provolatile "char";
  v_allowlisted integer;
  v_unallowlisted_target integer;
BEGIN
  v_oid := to_regprocedure('public.fn_ca_emergency_money_freeze_active()');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'ALLOWLIST_TARGET_MISSING: public.fn_ca_emergency_money_freeze_active() does not exist';
  END IF;

  SELECT p.prosecdef, p.provolatile
    INTO v_prosecdef, v_provolatile
    FROM pg_proc p
   WHERE p.oid = v_oid;

  IF NOT v_prosecdef OR v_provolatile <> 's' THEN
    RAISE EXCEPTION 'ALLOWLIST_TARGET_SHAPE_DRIFT: expected SECURITY DEFINER STABLE, got prosecdef=%, provolatile=%',
      v_prosecdef, v_provolatile;
  END IF;

  IF position('fn_ca_emergency_money_freeze_active' IN pg_get_functiondef(to_regprocedure('public.fn_platform_frozen()'))) = 0 THEN
    RAISE EXCEPTION 'ALLOWLIST_REASON_STALE: public.fn_platform_frozen() no longer calls fn_ca_emergency_money_freeze_active()';
  END IF;

  SELECT count(*) INTO v_allowlisted
    FROM public.ca_browser_definer_allowlist
   WHERE proname = 'fn_ca_emergency_money_freeze_active'
     AND length(btrim(reason)) >= 20;
  IF v_allowlisted <> 1 THEN
    RAISE EXCEPTION 'ALLOWLIST_ROW_MISSING: expected 1 row for fn_ca_emergency_money_freeze_active, found %', v_allowlisted;
  END IF;

  -- Exact targeted predicate of public.fn_ca_browser_reachable_telemetry()
  -- scoped to p.pronamespace = 'public'::regnamespace AND p.proname = ...
  -- (O(1) index probe on pg_proc_proname_args_nsp_index + PK lookup on
  -- ca_browser_definer_allowlist, <5ms inside the 8s install timeout).
  SELECT count(*) INTO v_unallowlisted_target
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname = 'fn_ca_emergency_money_freeze_active'
     AND p.prosecdef
     AND (
       has_function_privilege('anon', p.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.ca_browser_definer_allowlist a
        WHERE a.proname = p.proname
     );
  IF v_unallowlisted_target <> 0 THEN
    RAISE EXCEPTION 'TELEMETRY_EXPOSURE_STILL_OPEN: fn_ca_emergency_money_freeze_active still matches browser-reachable definer predicate';
  END IF;
END $probe$;

COMMIT;
