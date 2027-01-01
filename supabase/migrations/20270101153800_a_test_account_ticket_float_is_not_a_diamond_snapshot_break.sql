-- A test account's diamond-value ticket float is not a Diamond snapshot break.
--
-- WHY. Commit cdccb554d99 (#8871) added fn_ca_diamond_value_ticket_float to
-- fn_ca_arena_diamonds() and to fn_ca_diamond_trial_balance()'s v_arena_fix,
-- but omitted it from fn_ca_diamond_snapshot()'s v_arena_fix. Whenever a
-- fixture/certification account holds an issued diamond-value satellite ticket,
-- fn_ca_diamond_snapshot() includes its value in arena_diamonds (via
-- fn_ca_arena_diamonds()) while omitting it from arena_fixture_diamonds. That
-- breaks both the deploy-gate unexplained calculation in ca_diamond_snapshots
-- and every subsequent trial balance comparison against that snapshot.
--
-- WHAT. Include fn_ca_diamond_value_ticket_float(ac.id) for fixture holders in
-- fn_ca_diamond_snapshot()'s v_arena_fix, reusing the existing account_classes
-- CTE so fn_ca_is_fixture_account is still called once per holder. Declare the
-- guard redefinition in the same transaction.
--
-- Proof on PostgreSQL: tests/unit/aTestAccountTicketFloatIsNotADiamondSnapshotBreak.pg.test.ts
-- Law: tests/diamond-fixture-arena-split-parity.law.test.ts
-- @replaces-md5: public.fn_ca_diamond_snapshot()=2ccb2a15dc8f9af4c144ccb71d914a9b
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_diamond_snapshot()'::regprocedure)) = '54e8e68a67468d40f42240d736f9f9fe'
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_diamond_snapshot()','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_diamond_snapshot()','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_diamond_snapshot()','EXECUTE')
-- @probe-exempt: public.fn_ca_diamond_snapshot writes an hourly snapshot row and scans the full Diamond register; executed in tests/unit/aTestAccountTicketFloatIsNotADiamondSnapshotBreak.pg.test.ts and every hour at :10
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_diamond_snapshot()'::regprocedure);
  c_old constant text := $t$         ((SELECT COALESCE(sum(balance),0) FROM public.poker_diamond_custody WHERE EXISTS(SELECT 1 FROM account_classes ac WHERE ac.id=user_id AND ac.fixture)) + (SELECT COALESCE(sum(pending_diamonds),0) FROM public.diamond_spin_days WHERE status='open' AND EXISTS(SELECT 1 FROM account_classes ac WHERE ac.id=owner_id AND ac.fixture))),
$t$;
  c_new constant text := $t$         ((SELECT COALESCE(sum(balance),0) FROM public.poker_diamond_custody WHERE EXISTS(SELECT 1 FROM account_classes ac WHERE ac.id=user_id AND ac.fixture)) + (SELECT COALESCE(sum(pending_diamonds),0) FROM public.diamond_spin_days WHERE status='open' AND EXISTS(SELECT 1 FROM account_classes ac WHERE ac.id=owner_id AND ac.fixture)) + (SELECT COALESCE(sum(public.fn_ca_diamond_value_ticket_float(ac.id)),0) FROM account_classes ac WHERE ac.fixture)),
$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '2ccb2a15dc8f9af4c144ccb71d914a9b' THEN
    RAISE EXCEPTION 'DIAMOND_SNAPSHOT_PREIMAGE_MISMATCH: %', md5(v_def);
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF md5(pg_get_functiondef('public.fn_ca_diamond_snapshot()'::regprocedure))
       IS DISTINCT FROM '54e8e68a67468d40f42240d736f9f9fe' THEN
    RAISE EXCEPTION 'DIAMOND_SNAPSHOT_POSTIMAGE_MISMATCH: %',
      md5(pg_get_functiondef('public.fn_ca_diamond_snapshot()'::regprocedure));
  END IF;
  IF to_regprocedure('public.fn_ca_declare_guard_redefinition(text,text)') IS NOT NULL THEN
    PERFORM public.fn_ca_declare_guard_redefinition(
      'fn_ca_diamond_snapshot',
      'migration 20270101153800_a_test_account_ticket_float_is_not_a_diamond_snapshot_break'
    );
  END IF;
END
$edit$;

COMMIT;
