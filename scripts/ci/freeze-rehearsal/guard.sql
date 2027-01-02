-- The guard that refuses a money row written in replica mode stands aside while
-- the fixture's own rows are put in place (:mode is off), and is back exactly as
-- production has it (:mode is on) before anybody enters, plays or is paid.
\set ON_ERROR_STOP on
CREATE TABLE IF NOT EXISTS public.zz_rehearsal_guard AS
SELECT tgrelid::regclass AS relation, tgname, tgenabled
  FROM pg_trigger WHERE tgfoid = 'public.fn_ca_refuse_replica_money_write()'::regprocedure AND NOT tgisinternal;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM public.zz_rehearsal_guard) THEN RAISE 'the money guard was not found on this copy'; END IF; END $$;
SELECT format('ALTER TABLE %s %s TRIGGER %I', relation, CASE WHEN :'mode' = 'off' THEN 'DISABLE' WHEN tgenabled = 'D' THEN 'DISABLE'
              WHEN tgenabled = 'A' THEN 'ENABLE ALWAYS' WHEN tgenabled = 'R' THEN 'ENABLE REPLICA' ELSE 'ENABLE' END, tgname)
  FROM public.zz_rehearsal_guard \gexec
