-- The Diamond tournament drain and the Diamond Spin draw read the running supply.
--
-- WHY. Both fill ca_mint_ledger.supply_after by summing every Diamond movement ever
-- made: the drain once for each fee, Spin surplus or overlay it returns to the house, the
-- draw once or twice while it holds the event and the house row. See the file this one
-- follows, which gave four other writers the running supply.
-- WHAT. Both read smarter_private.fn_ca_diamond_supply() from that file. Every amount,
-- balance, refusal, reason and grant is unchanged, and so are the draw's odds. A Spin
-- receipt names the md5 of the draw function, so new receipts name the new one; nothing
-- compares it.
-- This file is refused when the file it follows is not installed.
-- No row but the guard declaration is written by this file. Proof on PostgreSQL 17,
-- before and after: tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts
-- @replaces-md5: public.fn_poker_diamond_tournament_drain(uuid,text,bigint,text,text,uuid)=aaceceebb008cd1774dda84552a68a62
-- @replaces-md5: public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)=f29373a83570e158d6c5ab32638468d7
-- @live-proof: md5(pg_get_functiondef('public.fn_poker_diamond_tournament_drain(uuid,text,bigint,text,text,uuid)'::regprocedure)) = 'bbe4f6b40f1ca1cb45fab2b263d9c2ba'
-- @live-proof: NOT has_function_privilege('anon','public.fn_poker_diamond_tournament_drain(uuid,text,bigint,text,text,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_poker_diamond_tournament_drain(uuid,text,bigint,text,text,uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_poker_diamond_tournament_drain(uuid,text,bigint,text,text,uuid)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)'::regprocedure)) = '0d78abd422042b97247d897ed1e3016d'
-- @live-proof: NOT has_function_privilege('anon','public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('service_role','public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)','EXECUTE')
-- @live-proof: md5(pg_get_functiondef('smarter_private.capture_diamond_supply_delta()'::regprocedure)) = '8c09eb37aca3b6cf6c7c49093906f98c'
-- @probe-exempt: public.fn_poker_diamond_tournament_drain moves Diamonds out of a live event's custody; executed before and after in tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts
-- @probe-exempt: public.fn_poker_diamond_spin_draw draws a live Spin; executed before and after in tests/unit/diamondWritersReadTheRunningSupply.pg.test.ts
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  -- The running supply is only right while the register's own triggers keep it.
  IF md5(pg_get_functiondef('smarter_private.capture_diamond_supply_delta()'::regprocedure))
     IS DISTINCT FROM '8c09eb37aca3b6cf6c7c49093906f98c'
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.ca_mint_ledger'::regclass
           AND tgenabled = 'O' AND tgfoid = 'smarter_private.capture_diamond_supply_delta()'::regprocedure
           AND tgname IN ('ca_diamond_supply_delta', 'ca_diamond_supply_reset')) <> 2
     OR NOT EXISTS (SELECT 1 FROM smarter_private.diamond_supply_parts WHERE writer_pid = 0) THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_CAPTURE_CHANGED';
  END IF;
  IF to_regprocedure('smarter_private.fn_ca_diamond_supply()') IS NULL THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_READER_MISSING';
  END IF;
END
$guard$;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_poker_diamond_tournament_drain(uuid,text,bigint,text,text,uuid)'::regprocedure);
  c_old1 constant text := $t$SELECT COALESCE(SUM(CASE WHEN action='mint' THEN amount ELSE -amount END),0) INTO v_supply
          FROM public.ca_mint_ledger WHERE asset='diamonds';$t$;
  c_new1 constant text := $t$SELECT smarter_private.fn_ca_diamond_supply() INTO v_supply;$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'aaceceebb008cd1774dda84552a68a62' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_PREIMAGE_MISMATCH: fn_poker_diamond_tournament_drain';
  END IF;
  v_def := replace(v_def, c_old1, c_new1);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_poker_diamond_tournament_drain(uuid,text,bigint,text,text,uuid)'::regprocedure)) IS DISTINCT FROM 'bbe4f6b40f1ca1cb45fab2b263d9c2ba' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_POSTIMAGE_MISMATCH: fn_poker_diamond_tournament_drain';
  END IF;
END
$edit$;

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)'::regprocedure);
  c_old1 constant text := $t$SELECT COALESCE(SUM(CASE WHEN m.action = 'mint' THEN m.amount ELSE -m.amount END), 0) INTO v_supply
      FROM public.ca_mint_ledger m WHERE m.asset = 'diamonds';$t$;
  c_new1 constant text := $t$SELECT smarter_private.fn_ca_diamond_supply() INTO v_supply;$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'f29373a83570e158d6c5ab32638468d7' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_PREIMAGE_MISMATCH: fn_poker_diamond_spin_draw';
  END IF;
  v_def := replace(v_def, c_old1, c_new1);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_poker_diamond_spin_draw(uuid,uuid,uuid)'::regprocedure)) IS DISTINCT FROM '0d78abd422042b97247d897ed1e3016d' THEN
    RAISE EXCEPTION 'DIAMOND_SUPPLY_POSTIMAGE_MISMATCH: fn_poker_diamond_spin_draw';
  END IF;
END
$edit$;

-- The drain is on the guard watchlist: this change of it is declared.
SELECT public.fn_ca_declare_guard_redefinition('fn_poker_diamond_tournament_drain', 'migration the_diamond_spin_and_drain_read_the_running_supply');

COMMIT;
