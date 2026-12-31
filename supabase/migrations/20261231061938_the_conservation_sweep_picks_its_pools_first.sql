-- 20261231061938_the_conservation_sweep_picks_its_pools_first.sql
-- THE CONSERVATION SWEEP PICKS ITS POOLS FIRST (2026-12-31).
-- 20261231032723 listed the jackpot pools that changed, but left the planner free
-- to sum the journal for every pool first and narrow afterwards: 8,570 pools and
-- 21.0 s from disk, against 37 ms when the list is settled first. Its probe was
-- refused at the 8 s limit once; a later installer run retried it with the pages
-- in memory and it went in. MATERIALIZED settles the list. Same rows either way.
-- @replaces-md5: public.fn_ca_ledger_audit_checkpoint_advance()=38d681c72eb4e74a5c2ec00d9809a0c2
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_ledger_audit_checkpoint_advance()'::regprocedure)) = 'a59a99af1e0192579854ab3ddd296ecd'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $fence$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_ledger_audit_checkpoint_advance()'::regprocedure);
BEGIN
  IF md5(v_def) <> '38d681c72eb4e74a5c2ec00d9809a0c2' THEN
    RAISE EXCEPTION 'SWEEP_FENCE_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(v_def, E'      ), need AS (\n',
    E'        -- MATERIALIZED: without it the planner ran the sums below for all 8,570\n'
    || E'        -- pools (21 s from disk) and only then kept the 23 that changed.\n'
    || E'      ), need AS MATERIALIZED (\n');
  IF md5(pg_get_functiondef('public.fn_ca_ledger_audit_checkpoint_advance()'::regprocedure))
     <> 'a59a99af1e0192579854ab3ddd296ecd' THEN
    RAISE EXCEPTION 'SWEEP_FENCE_POSTIMAGE_MISMATCH';
  END IF;
END $fence$;
ALTER FUNCTION public.fn_ca_ledger_audit_checkpoint_advance() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_ledger_audit_checkpoint_advance() FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_ledger_audit_checkpoint_advance
DO $probe$
BEGIN
  PERFORM public.fn_ca_ledger_audit_checkpoint_advance();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
