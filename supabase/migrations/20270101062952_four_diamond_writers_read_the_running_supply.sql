-- Four Diamond writers read the running supply instead of adding up the whole register.
--
-- WHY. Each of these fills one informational column, ca_mint_ledger.supply_after, by
-- summing every Diamond movement ever made. On 2026-12-31 the same sum stopped the
-- first VIP Diamond expiries at their eight second limit (alert 466546). That fixed
-- fn_ca_burn (20261231120927); these four kept the sum. It took 721 ms on 2027-01-01
-- and grows with the register. Deleting a profile paid it 224 times in three days.
-- WHAT. smarter_private.fn_ca_diamond_supply() reads the running supply that the
-- register's own trigger keeps in the same transaction as each movement, and falls back
-- to the register when the opening row is missing. fn_diamond_spin_book (used inventory),
-- fn_diamond_spin_settle_day, fn_ca_diamond_sweep_cash_rake and
-- fn_ca_journal_profile_deletion read it. On 2027-01-01 it equalled the register
-- exactly (137,077,916).
-- Every amount, balance, refusal, reason and grant is unchanged. fn_ca_mint_supply, the
-- sweep's own identity check and the audits still add up the register itself. None of them
-- compares it with the running supply, so a wrong running supply would not be found by them.
-- Only a direct write by the database owner can part the two (replica mode, the trigger
-- switched off, a hand edit); a separate file compares them every hour and refuses the first.
-- The comparison is not made in this file: it reads the whole register, and a slow moment
-- would refuse the install.
-- No row is written by this file. Proof on PostgreSQL 17, before and after:
-- tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts
-- @replaces-md5: public.fn_diamond_spin_book(uuid,uuid,uuid,text,uuid,text,bigint,text,text,date)=7889058d4c7555f5c1df02d73fc77481
-- @replaces-md5: public.fn_diamond_spin_settle_day(uuid,date)=8006a4633d8183d66754c1a15b5c40d2
-- @replaces-md5: public.fn_ca_diamond_sweep_cash_rake(text)=947e28e098cb67b3216f7844bc6e23b7
-- @replaces-md5: public.fn_ca_journal_profile_deletion()=37a2530ba6b283c7d3325184def06390
-- @live-proof: md5(pg_get_functiondef('public.fn_diamond_spin_book(uuid,uuid,uuid,text,uuid,text,bigint,text,text,date)'::regprocedure)) = '033c11c612b82d262f594ad837d894fa'
-- @live-proof: NOT has_function_privilege('anon','public.fn_diamond_spin_book(uuid,uuid,uuid,text,uuid,text,bigint,text,text,date)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_diamond_spin_book(uuid,uuid,uuid,text,uuid,text,bigint,text,text,date)','EXECUTE') AND NOT has_function_privilege('service_role','public.fn_diamond_spin_book(uuid,uuid,uuid,text,uuid,text,bigint,text,text,date)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_diamond_spin_settle_day(uuid,date)'::regprocedure)) = 'd5a7401532fa42ca71907e578e767283'
-- @live-proof: NOT has_function_privilege('anon','public.fn_diamond_spin_settle_day(uuid,date)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_diamond_spin_settle_day(uuid,date)','EXECUTE') AND has_function_privilege('service_role','public.fn_diamond_spin_settle_day(uuid,date)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_sweep_cash_rake(text)'::regprocedure)) = '29a3f1be4e6bb701e7b7fcd93a359004'
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_sweep_cash_rake(text)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_sweep_cash_rake(text)','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_diamond_sweep_cash_rake(text)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_journal_profile_deletion()'::regprocedure)) = '610f414b60aa4df71d2adf4d389121ea'
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_journal_profile_deletion()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_journal_profile_deletion()','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_journal_profile_deletion()','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_ca_diamond_supply()'::regprocedure)) = '6679887a18730f6ea44be0c25e4064c0'
-- @live-proof: md5(pg_get_functiondef('smarter_private.capture_diamond_supply_delta()'::regprocedure)) = '8c09eb37aca3b6cf6c7c49093906f98c'
-- @live-proof: NOT has_function_privilege('anon','smarter_private.fn_ca_diamond_supply()','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.fn_ca_diamond_supply()','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.fn_ca_diamond_supply()','EXECUTE')
-- @probe-exempt: public.fn_diamond_spin_book moves a real owner's Diamond Spins day; executed before and after in tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts
-- @probe-exempt: public.fn_diamond_spin_settle_day settles a real owner's closed day; executed before and after in tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts
-- @probe-exempt: public.fn_ca_diamond_sweep_cash_rake sweeps every unswept cash rake row to the house; executed before and after in tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts
-- @probe-exempt: public.fn_ca_journal_profile_deletion is the trigger of a profile deletion; executed before and after in tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  -- The running supply is only right while the register's own triggers keep it. A
  -- database without the opening row may install this: there the register answers.
  IF md5(pg_get_functiondef('smarter_private.capture_diamond_supply_delta()'::regprocedure))
     IS DISTINCT FROM '8c09eb37aca3b6cf6c7c49093906f98c'
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.ca_mint_ledger'::regclass
           AND tgenabled = 'O' AND tgfoid = 'smarter_private.capture_diamond_supply_delta()'::regprocedure
           AND tgname IN ('ca_diamond_supply_delta', 'ca_diamond_supply_reset')) <> 2 THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_CAPTURE_CHANGED';
  END IF;
END
$guard$;

CREATE FUNCTION smarter_private.fn_ca_diamond_supply()
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The opening row says the running parts are whole. Without it, the register itself answers.
  SELECT COALESCE(
    (SELECT sum(net) FROM smarter_private.diamond_supply_parts HAVING bool_or(writer_pid = 0)),
    (SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0)
       FROM public.ca_mint_ledger WHERE asset = 'diamonds'));
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_diamond_supply() FROM PUBLIC, anon, authenticated, service_role;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_diamond_spin_book(uuid,uuid,uuid,text,uuid,text,bigint,text,text,date)'::regprocedure);
  c_old1 constant text := $t$SELECT public.fn_ca_mint_supply('diamonds')+p_wide_amount INTO v_supply;$t$;
  c_new1 constant text := $t$SELECT smarter_private.fn_ca_diamond_supply()+p_wide_amount INTO v_supply;$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '7889058d4c7555f5c1df02d73fc77481' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_PREIMAGE_MISMATCH: fn_diamond_spin_book';
  END IF;
  v_def := replace(v_def, c_old1, c_new1);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_diamond_spin_book(uuid,uuid,uuid,text,uuid,text,bigint,text,text,date)'::regprocedure)) IS DISTINCT FROM '033c11c612b82d262f594ad837d894fa' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_POSTIMAGE_MISMATCH: fn_diamond_spin_book';
  END IF;
END
$edit$;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_diamond_spin_settle_day(uuid,date)'::regprocedure);
  c_old1 constant text := $t$SELECT public.fn_ca_mint_supply('diamonds')-v_burn INTO v_supply;$t$;
  c_new1 constant text := $t$SELECT smarter_private.fn_ca_diamond_supply()-v_burn INTO v_supply;$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '8006a4633d8183d66754c1a15b5c40d2' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_PREIMAGE_MISMATCH: fn_diamond_spin_settle_day';
  END IF;
  v_def := replace(v_def, c_old1, c_new1);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_diamond_spin_settle_day(uuid,date)'::regprocedure)) IS DISTINCT FROM 'd5a7401532fa42ca71907e578e767283' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_POSTIMAGE_MISMATCH: fn_diamond_spin_settle_day';
  END IF;
END
$edit$;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_sweep_cash_rake(text)'::regprocedure);
  c_old1 constant text := $t$SELECT COALESCE(SUM(CASE WHEN action='mint' THEN amount ELSE -amount END),0) INTO v_supply
    FROM public.ca_mint_ledger WHERE asset='diamonds';
  FOR v_p$t$;
  c_new1 constant text := $t$SELECT smarter_private.fn_ca_diamond_supply() INTO v_supply;
  FOR v_p$t$;
  c_old2 constant text := $t$SELECT COALESCE(SUM(CASE WHEN action='mint' THEN amount ELSE -amount END),0) INTO v_supply
      FROM public.ca_mint_ledger WHERE asset='diamonds';$t$;
  c_new2 constant text := $t$SELECT smarter_private.fn_ca_diamond_supply() INTO v_supply;$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '947e28e098cb67b3216f7844bc6e23b7' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_PREIMAGE_MISMATCH: fn_ca_diamond_sweep_cash_rake';
  END IF;
  v_def := replace(v_def, c_old1, c_new1);
  v_def := replace(v_def, c_old2, c_new2);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_ca_diamond_sweep_cash_rake(text)'::regprocedure)) IS DISTINCT FROM '29a3f1be4e6bb701e7b7fcd93a359004' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_POSTIMAGE_MISMATCH: fn_ca_diamond_sweep_cash_rake';
  END IF;
END
$edit$;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_journal_profile_deletion()'::regprocedure);
  c_old1 constant text := $t$COALESCE(public.fn_ca_mint_supply('diamonds'), 0) - v_burn,$t$;
  c_new1 constant text := $t$smarter_private.fn_ca_diamond_supply() - v_burn,$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '37a2530ba6b283c7d3325184def06390' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_PREIMAGE_MISMATCH: fn_ca_journal_profile_deletion';
  END IF;
  v_def := replace(v_def, c_old1, c_new1);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_ca_journal_profile_deletion()'::regprocedure)) IS DISTINCT FROM '610f414b60aa4df71d2adf4d389121ea' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_POSTIMAGE_MISMATCH: fn_ca_journal_profile_deletion';
  END IF;
END
$edit$;

-- @probe-for: smarter_private.fn_ca_diamond_supply
DO $probe$
BEGIN
  IF smarter_private.fn_ca_diamond_supply() IS NULL THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_PROBE_EMPTY';
  END IF;
END
$probe$;

COMMIT;
