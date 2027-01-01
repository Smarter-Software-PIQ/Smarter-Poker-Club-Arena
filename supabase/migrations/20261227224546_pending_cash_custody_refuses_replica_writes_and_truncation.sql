-- November's two new custody stores copied the October guard but omitted
-- ENABLE ALWAYS. Origin-only triggers never see the session they must refuse.
-- Preserve origin writes, permissions, receipts and all balances.
-- @live-proof: (SELECT count(*)=4 AND bool_and(tgenabled='A' AND tgfoid='public.fn_ca_refuse_replica_money_write()'::regprocedure AND tgqual IS NULL AND tgtype=CASE tgname WHEN 'aaa_ca_refuse_replica_money_write' THEN 30 ELSE 34 END) FROM pg_catalog.pg_trigger WHERE tgrelid IN ('public.cash_rake_pending'::regclass,'public.hand_bank_obligation_pending'::regclass) AND tgname IN ('aaa_ca_refuse_replica_money_write','aaa_ca_refuse_replica_money_truncate'))
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_refuse_replica_money_write()'::regprocedure)) = '42ed613371ddac424b618f5ac767a733'
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

ALTER TABLE public.cash_rake_pending ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
ALTER TABLE public.cash_rake_pending ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_truncate;
ALTER TABLE public.hand_bank_obligation_pending ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
ALTER TABLE public.hand_bank_obligation_pending ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_truncate;

DO $verify$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_refuse_replica_money_write()'::regprocedure))
       IS DISTINCT FROM '42ed613371ddac424b618f5ac767a733'
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_trigger
       WHERE tgfoid = 'public.fn_ca_refuse_replica_money_write()'::regprocedure
         AND (tgenabled <> 'A' OR tgqual IS NOT NULL OR tgtype NOT IN (30,34))
     ) THEN
    RAISE EXCEPTION 'Replica refusal contract changed or a custody guard can be skipped';
  END IF;
END
$verify$;
COMMIT;
