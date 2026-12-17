-- 20261217162105_the_accounting_correction_check_keeps_its_plan.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY (Poker Arena slowness sweep, 2026-12-17):
--
-- The Messages inbox calls fn_messenger_private_accounting_threads(user, up to
-- 200 conversation ids). Measured 2026-12-17: 1,217 ms mean over 379 calls in
-- 54 minutes, and 1,865 ms for the owner account (200 conversations, 239
-- messages). Almost all of it was one helper:
--
--   fn_messenger_invoice_visible_to -> fn_accounting_correction_is_unverified
--
-- fn_accounting_correction_is_unverified is LANGUAGE sql with SECURITY DEFINER
-- and SET search_path, so PostgreSQL can never inline it and keeps no plan for
-- it between executions of its caller: every time the caller's cached plpgsql
-- statement runs, the SQL body (settlement_invoices JOIN chip_ledger) is parsed
-- and planned again. Planning chip_ledger with its many indexes costs ~1 ms and
-- ~1,400 buffer hits, once per message per visibility check, two to three
-- checks per message. Measured per call of fn_messenger_invoice_visible_to:
-- 1.29 ms today, 0.275 ms with the identical query in plpgsql (plan cached for
-- the session).
--
-- The fix keeps the query text, signature, owner, SECURITY DEFINER,
-- search_path, volatility and grants exactly as they are and changes only the
-- language to plpgsql so the plan is cached. Result for every input is
-- unchanged: it is the same single EXISTS.
--
-- Hardening: tests/a-per-message-visibility-helper-keeps-its-plan.law.test.ts
-- fails if any public function called from the per-message visibility chain
-- (fn_messenger_message_visible_to, fn_messenger_invoice_visible_to,
-- fn_accounting_correction_legacy_identity, fn_messenger_accounting_threads)
-- is LANGUAGE sql with SECURITY DEFINER or a SET clause again.
--
-- @live-proof: (SELECT l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = 'public.fn_accounting_correction_is_unverified(uuid)'::regprocedure) = 'plpgsql'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'public.fn_accounting_correction_is_unverified(uuid)'::regprocedure
       AND p.prosecdef
       AND p.provolatile = 's'
       AND pg_get_userbyid(p.proowner) = 'postgres'
  ) THEN
    RAISE EXCEPTION 'fn_accounting_correction_is_unverified(uuid) is not the expected STABLE SECURITY DEFINER function owned by postgres';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_accounting_correction_is_unverified(p_invoice_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  /* THE ACCOUNTING CORRECTION CHECK KEEPS ITS PLAN (2026-12-17).
     Same query as the LANGUAGE sql version it replaces; plpgsql caches its
     plan per session instead of re-planning chip_ledger on every call made
     from a per-message visibility check. */
  RETURN EXISTS(
    SELECT 1
      FROM public.settlement_invoices i
      JOIN public.chip_ledger l ON l.id = i.source_ledger_id
     WHERE i.id = p_invoice_id
       AND l.category = 'correction'
       AND (i.invoice_type <> 'accounting_correction'
            OR NOT EXISTS(SELECT 1 FROM public.accounting_correction_documents d
                           WHERE d.invoice_id = i.id AND d.source_ledger_id = l.id)));
END
$function$;

-- Live grants are owner-only ({postgres=X/postgres}); CREATE OR REPLACE keeps
-- them, and this states them so no pre-login role can ever reach the helper.
-- It backs no RLS policy (checked 2026-12-17), only the SECURITY DEFINER
-- callers fn_messenger_invoice_visible_to and fn_deliver_accounting_invoice.
REVOKE ALL ON FUNCTION public.fn_accounting_correction_is_unverified(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_accounting_correction_is_unverified
DO $probe$
DECLARE
  v_invoice uuid;
BEGIN
  -- A real invoice (reaches the settlement_invoices/chip_ledger join) and an
  -- unknown id (must be false); both must run on the new plpgsql body.
  SELECT i.id INTO v_invoice FROM public.settlement_invoices i
   WHERE i.source_ledger_id IS NOT NULL ORDER BY i.created_at DESC LIMIT 1;
  IF v_invoice IS NOT NULL THEN
    PERFORM public.fn_accounting_correction_is_unverified(v_invoice);
  END IF;
  IF public.fn_accounting_correction_is_unverified('00000000-0000-0000-0000-000000000000'::uuid) THEN
    RAISE EXCEPTION 'an unknown invoice reported as an unverified correction';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF (SELECT l.lanname FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
       WHERE p.oid = 'public.fn_accounting_correction_is_unverified(uuid)'::regprocedure) <> 'plpgsql'
     OR NOT (SELECT p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=public']
               FROM pg_proc p WHERE p.oid = 'public.fn_accounting_correction_is_unverified(uuid)'::regprocedure)
     OR (SELECT p.proacl::text FROM pg_proc p
          WHERE p.oid = 'public.fn_accounting_correction_is_unverified(uuid)'::regprocedure)
        IS DISTINCT FROM '{postgres=X/postgres}' THEN
    RAISE EXCEPTION 'fn_accounting_correction_is_unverified changed something besides its language';
  END IF;
END
$post$;

COMMIT;
