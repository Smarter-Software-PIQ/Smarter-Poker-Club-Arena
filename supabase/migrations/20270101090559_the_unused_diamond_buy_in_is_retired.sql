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
-- @live-proof: to_regprocedure('public.fn_atomic_buyin(uuid,uuid,integer,integer)') IS NULL
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.ca_money_rpc_registry WHERE proname = 'fn_atomic_buyin')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('public.fn_atomic_buyin(uuid,uuid,integer,integer)'::regprocedure))
     IS DISTINCT FROM '9b17d27327848cbc06fe8cf073df29ed' THEN
    RAISE EXCEPTION 'BUY_IN_PREIMAGE_MISMATCH';
  END IF;
  IF EXISTS (SELECT 1 FROM public.diamond_transactions WHERE source = 'fn_atomic_buyin' AND created_at > now() - interval '30 days') THEN
    RAISE EXCEPTION 'BUY_IN_IS_STILL_USED';
  END IF;
END
$before$;

DROP FUNCTION public.fn_atomic_buyin(uuid,uuid,integer,integer);
DELETE FROM public.ca_money_rpc_registry WHERE proname = 'fn_atomic_buyin';

COMMIT;
