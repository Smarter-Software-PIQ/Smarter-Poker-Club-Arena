-- 20261218141053_invoice_correction_check_keeps_its_plan_between_calls.sql
-- @replaces-md5: public.fn_accounting_correction_is_unverified(uuid)=c199422b447ff87c8438e21f065111af
-- @live-proof: md5(pg_get_functiondef('public.fn_accounting_correction_is_unverified(uuid)'::regprocedure)) = '0548f63ddde92260e4b989ce5f66fd65' AND EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.fn_accounting_correction_is_unverified(uuid)'::regprocedure AND prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql') AND prosecdef AND provolatile = 's' AND proconfig = ARRAY['search_path=public'] AND position('KEEPS ITS PLAN 2026-12-18' in prosrc) > 0 AND proacl::text[] = ARRAY['postgres=X/postgres'])
--
-- THE LAST SLOW INBOX CASE (third pass on 20261218001243 / 20261218043137).
-- After the second pass the largest accounting inbox (4,616 conversations)
-- still cost 14.0 s of database time per full World Hub map, about 3 ms per
-- conversation. Nearly every conversation's newest message is an invoice
-- delivery, so the preview walk asks fn_messenger_invoice_visible_to once per
-- conversation, and that call cost 1.2 ms (5.6 s of the 14 s) while reading
-- only 39 buffers.
--
-- The time was planning, not reading. This helper was LANGUAGE sql with
-- SECURITY DEFINER and SET search_path, which Postgres can never inline, and a
-- non-inlined SQL function builds a fresh plan for its query every time a new
-- executor runs it. fn_messenger_invoice_visible_to is PL/pgSQL, so each call
-- runs its EXISTS query in a new executor and re-planned this helper's join on
-- every invoice. Inside one set-based query the same helper costs 0.02 ms per
-- row (its plan lives for the query), which is why every earlier measurement
-- of the helper on its own looked cheap.
--
-- PL/pgSQL keeps a function's plans for the life of the session, so the same
-- body as PL/pgSQL plans once per connection. Proved on production before this
-- file: fn_messenger_invoice_visible_to over the 4,545 invoices behind that
-- inbox, 5,588 ms against the live helper and 384 ms against a PL/pgSQL copy,
-- 0 differing answers. Same signature, body, volatility, definer, search_path,
-- owner and grants (postgres only; every caller is a postgres-owned definer).
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $preimage$
DECLARE
  v_got text;
BEGIN
  v_got := md5(pg_get_functiondef('public.fn_accounting_correction_is_unverified(uuid)'::regprocedure));
  IF v_got IS DISTINCT FROM 'c199422b447ff87c8438e21f065111af' THEN
    RAISE EXCEPTION 'pre-image drift on public.fn_accounting_correction_is_unverified(uuid): got %', v_got
      USING ERRCODE = '55000';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_accounting_correction_is_unverified(p_invoice_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- KEEPS ITS PLAN 2026-12-18: PL/pgSQL, never a SECURITY DEFINER or SET-clause
  -- SQL function. Those cannot be inlined, so they re-plan this join on every
  -- call from a PL/pgSQL caller (1.2 ms per invoice in the messenger inbox).
  RETURN EXISTS(
    SELECT 1 FROM public.settlement_invoices i
      JOIN public.chip_ledger l ON l.id = i.source_ledger_id
     WHERE i.id = p_invoice_id AND l.category = 'correction'
       AND (i.invoice_type <> 'accounting_correction'
         OR NOT EXISTS(SELECT 1 FROM public.accounting_correction_documents d
                        WHERE d.invoice_id = i.id AND d.source_ledger_id = l.id)));
END $function$;

-- @probe-for: public.fn_accounting_correction_is_unverified
-- Runs the new body on correction invoices of every shape and on ordinary
-- invoices (200 by id), and refuses the file if any answer differs from the old
-- SQL body.
DO $probe$
DECLARE
  v_checked int := 0;
  v_differ int;
BEGIN
  WITH sample AS (
    (SELECT i.id FROM public.settlement_invoices i
       JOIN public.chip_ledger l ON l.id = i.source_ledger_id
      WHERE l.category = 'correction' AND i.invoice_type = 'accounting_correction'
      ORDER BY i.id LIMIT 100)
    UNION
    (SELECT i.id FROM public.settlement_invoices i
       JOIN public.chip_ledger l ON l.id = i.source_ledger_id
      WHERE l.category = 'correction' AND i.invoice_type <> 'accounting_correction'
      ORDER BY i.id LIMIT 100)
    UNION
    (SELECT i.id FROM public.settlement_invoices i ORDER BY i.id DESC LIMIT 200)
  ), answers AS (
    SELECT s.id,
           public.fn_accounting_correction_is_unverified(s.id) AS got,
           EXISTS(SELECT 1 FROM public.settlement_invoices i
                    JOIN public.chip_ledger l ON l.id = i.source_ledger_id
                   WHERE i.id = s.id AND l.category = 'correction'
                     AND (i.invoice_type <> 'accounting_correction'
                       OR NOT EXISTS(SELECT 1 FROM public.accounting_correction_documents d
                                      WHERE d.invoice_id = i.id AND d.source_ledger_id = l.id))) AS want
      FROM sample s
  )
  SELECT count(*), count(*) FILTER (WHERE got IS DISTINCT FROM want)
    INTO v_checked, v_differ FROM answers;
  IF v_differ <> 0 THEN
    RAISE EXCEPTION 'correction check probe: % of % answers differ from the SQL body', v_differ, v_checked;
  END IF;
  IF public.fn_accounting_correction_is_unverified(NULL) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'correction check probe: a NULL invoice must answer false';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_accounting_correction_is_unverified(uuid) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
