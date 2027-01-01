-- The unused Diamond buy-in is retired.
--
-- WHY. fn_atomic_buyin took Diamonds and added chips to a wallet at whatever rate it was given, in
-- any club, in a union or not, and never told the packs. Only the service role could call it.
-- NOTHING CALLS IT. No page, route, engine file, cron job or function in Club Arena or the World Hub
-- does (three comments and one error text name it). It writes a diamond_transactions row with its
-- own name as the source every time it pays: production has none, ever (read 2027-01-01), and
-- pg_stat_statements has no call since its last reset on 2026-12-13.
-- WHAT. The function is dropped, and so is its line in ca_money_rpc_registry. A player turns
-- Diamonds into chips through fn_micro_task_convert_diamonds, and an owner through
-- fn_mint_chips_from_diamonds.
-- NO BODY PIN. A pinned body must declare what it leaves installed, and a dropped function leaves
-- nothing (the same as 20261223021748). The file refuses on what makes the drop safe instead: one
-- overload, no caller, closed to browsers and no payment since the book was read.
-- @live-proof: to_regprocedure('public.fn_atomic_buyin(uuid,uuid,integer,integer)') IS NULL
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.ca_money_rpc_registry WHERE proname = 'fn_atomic_buyin')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
DECLARE
  v_named text;
BEGIN
  IF to_regprocedure('public.fn_atomic_buyin(uuid,uuid,integer,integer)') IS NULL
     OR (SELECT count(*) FROM pg_proc WHERE proname = 'fn_atomic_buyin') <> 1 THEN
    RAISE EXCEPTION 'BUY_IN_IS_NOT_THE_ONE_THAT_WAS_READ';
  END IF;
  -- The two that were read name it in a comment and in an error text. Anything else is a caller.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_named
    FROM pg_proc p
   WHERE p.prosrc ~* 'fn_atomic_buyin'
     AND p.proname NOT IN ('fn_atomic_buyin', 'fn_refuse_operator_move_while_settling', 'orb1_buyin_transaction');
  IF v_named IS NOT NULL THEN
    RAISE EXCEPTION 'BUY_IN_HAS_A_CALLER: %', v_named;
  END IF;
  IF has_function_privilege('anon', 'public.fn_atomic_buyin(uuid,uuid,integer,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_atomic_buyin(uuid,uuid,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'BUY_IN_IS_OPEN_TO_BROWSERS';
  END IF;
  -- No row had it when the whole book was read on 2027-01-01, so only the rows since then are asked.
  IF EXISTS (SELECT 1 FROM public.diamond_transactions WHERE source = 'fn_atomic_buyin' AND created_at >= '2027-01-01 08:00+00') THEN
    RAISE EXCEPTION 'BUY_IN_IS_STILL_USED';
  END IF;
END
$before$;

DROP FUNCTION public.fn_atomic_buyin(uuid,uuid,integer,integer);
DELETE FROM public.ca_money_rpc_registry WHERE proname = 'fn_atomic_buyin';

COMMIT;
