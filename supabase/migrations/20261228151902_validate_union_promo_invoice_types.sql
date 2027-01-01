-- @live-proof: EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.settlement_invoices'::regclass AND conname='settlement_invoices_invoice_type_check' AND convalidated AND pg_get_constraintdef(oid) LIKE '%union_weekly_superseded%')
-- Validate after the expansion transaction releases its exclusive lock.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
DO $verify$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.settlement_invoices'::regclass
   AND conname='settlement_invoices_invoice_type_check' AND pg_get_expr(conbin,conrelid) LIKE '%union_weekly_superseded%')
 THEN RAISE EXCEPTION 'invoice type expansion must install first'; END IF;
END $verify$;
ALTER TABLE public.settlement_invoices VALIDATE CONSTRAINT settlement_invoices_invoice_type_check;
COMMIT;
