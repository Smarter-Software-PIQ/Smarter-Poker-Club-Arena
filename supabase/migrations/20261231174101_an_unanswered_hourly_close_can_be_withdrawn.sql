-- 20261231174101_an_unanswered_hourly_close_can_be_withdrawn.sql
--
-- An hourly close whose answer was lost can be withdrawn, so its table is never left guessing.
--
-- WHY. The engine closes a table with fn_cash_hourly_table_close and an operation id. When the answer is
-- lost it cannot know whether the players were cashed out, so it must not deal. Asking again has two
-- faults, both shown by scripts/ci/test-an-hourly-close-retry-proves-nothing-early.py (#15469):
--   * a retry that is refused proves nothing about a first request that has not ARRIVED yet. It can
--     still close the table after the engine has dealt on;
--   * while the close itself keeps timing out there is no answer at all, and a table of Horses waits
--     without end. (With a person seated the close answers early, once the first request has ended.)
--
-- WHAT. fn_cash_hourly_table_withdraw settles the id. It waits on the lock the close takes first, for the
-- same id, so an earlier request has ended. Then it returns that request's receipt if there is one, and
-- otherwise writes a receipt that says closed: false, operation_withdrawn. The close function already
-- answers from a receipt before it reads anything else, so a request that arrives later moves nobody.
--
-- WHY IT CAN NEVER WITHDRAW A PAID CLOSE. The close pays its seats and writes its receipt in one
-- transaction, under that lock. Whoever holds the lock next sees both or neither. The operation id is
-- the primary key, so there is only ever one receipt.
--
-- HARMLESS ALONE. Nothing calls it until the engine half ships, and fn_cash_hourly_table_close is not
-- changed. It does the least work there is, so unlike the close it does not time out on a busy floor.
--
-- Proof: scripts/ci/test-an-hourly-close-can-be-withdrawn.py races it both ways on production's own close.
--
-- @live-proof: has_function_privilege('service_role', 'public.fn_cash_hourly_table_withdraw(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_cash_hourly_table_withdraw(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_table_withdraw(uuid,uuid)', 'EXECUTE') AND position('operation_withdrawn' in pg_get_functiondef('public.fn_cash_hourly_table_withdraw(uuid,uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE
  v_close constant regprocedure := 'public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)'::regprocedure;
BEGIN
  -- The withdrawal is safe because of what this exact body does. A changed body needs a new look.
  IF md5(pg_get_functiondef(v_close)) IS DISTINCT FROM 'd0983037b6986eadffe266ba7e18aded' THEN
    RAISE EXCEPTION 'withdraw-20261231: fn_cash_hourly_table_close is not the body this was proved on: %',
      md5(pg_get_functiondef(v_close));
  END IF;
  -- An earlier body of this name is never replaced unseen. The same body may be installed again.
  IF to_regprocedure('public.fn_cash_hourly_table_withdraw(uuid,uuid)') IS NOT NULL
     AND md5(pg_get_functiondef(to_regprocedure('public.fn_cash_hourly_table_withdraw(uuid,uuid)'))) IS DISTINCT FROM 'b5c2408479a247dfb357f24b429dabe6' THEN
    RAISE EXCEPTION 'withdraw-20261231: another fn_cash_hourly_table_withdraw is installed';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_withdraw(p_table_id uuid, p_operation_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_closure public.cash_hourly_table_closures%ROWTYPE;
  v_receipt jsonb;
BEGIN
  IF NOT coalesce(public.fn_caller_is_engine(), false) THEN
    RAISE EXCEPTION 'Engine authority required' USING ERRCODE = '42501';
  END IF;
  IF p_table_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'cash_hourly_operation_required';
  END IF;
  -- The first lock fn_cash_hourly_table_close takes. Holding it means every request that arrived
  -- before this one has committed or rolled back, and none that arrives later has started.
  PERFORM pg_advisory_xact_lock(hashtextextended('cash_hourly_operation:' || p_operation_id::text, 0));
  SELECT * INTO v_closure FROM public.cash_hourly_table_closures WHERE operation_id = p_operation_id;
  IF FOUND THEN
    IF v_closure.table_id IS DISTINCT FROM p_table_id THEN
      RAISE EXCEPTION 'cash_hourly_operation_scope_mismatch';
    END IF;
    RETURN v_closure.receipt;
  END IF;
  v_receipt := jsonb_build_object('closed', false, 'reason', 'operation_withdrawn',
                                  'table_id', p_table_id, 'operation_id', p_operation_id);
  INSERT INTO public.cash_hourly_table_closures(operation_id, table_id, receipt)
  VALUES (p_operation_id, p_table_id, v_receipt);
  RETURN v_receipt;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_withdraw(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_withdraw(uuid, uuid) TO service_role;

DO $post$
DECLARE
  v_proc constant regprocedure := 'public.fn_cash_hourly_table_withdraw(uuid,uuid)'::regprocedure;
BEGIN
  IF md5(pg_get_functiondef(v_proc)) IS DISTINCT FROM 'b5c2408479a247dfb357f24b429dabe6' THEN
    RAISE EXCEPTION 'withdraw-20261231: post-image mismatch: %', md5(pg_get_functiondef(v_proc));
  END IF;
  -- This file changes nothing in the close: what it pinned above is what it leaves installed.
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)'::regprocedure)) IS DISTINCT FROM 'd0983037b6986eadffe266ba7e18aded' THEN
    RAISE EXCEPTION 'withdraw-20261231: the close function changed during this install';
  END IF;
  -- Exactly who may run the close may run this: compared grant by grant, in any order.
  IF (SELECT array_agg(a::text ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a WHERE p.oid = v_proc)
     IS DISTINCT FROM (SELECT array_agg(a::text ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a
                        WHERE p.oid = 'public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)'::regprocedure) THEN
    RAISE EXCEPTION 'withdraw-20261231: its grants are not the close function''s grants';
  END IF;
END $post$;

-- @probe-for: public.fn_cash_hourly_table_withdraw
DO $probe$
DECLARE
  v_table constant uuid := gen_random_uuid();
  v_op constant uuid := gen_random_uuid();
  v_first jsonb;
BEGIN
  v_first := public.fn_cash_hourly_table_withdraw(v_table, v_op);
  IF v_first->>'closed' IS DISTINCT FROM 'false' OR v_first->>'reason' IS DISTINCT FROM 'operation_withdrawn'
     OR public.fn_cash_hourly_table_withdraw(v_table, v_op) IS DISTINCT FROM v_first THEN
    RAISE EXCEPTION 'withdraw-20261231: an unused id was answered %', v_first;
  END IF;
  -- The close answers a withdrawn id from its receipt, before it looks at any table.
  IF public.fn_cash_hourly_table_close(v_table, v_op, 'probe', gen_random_uuid()) IS DISTINCT FROM v_first THEN
    RAISE EXCEPTION 'withdraw-20261231: the close did not honour a withdrawn id';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
