-- Prove late additions during the nonpaying certification visit. A deal
-- snapshot can precede the credit even though the manifest is recorded later.
-- Only the existing evidence owner can append a resolution. An unproven case
-- continues into the same refusal. No payout, scheduler or invoice is replayed.
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_process_weekly_accounting_scope(uuid,uuid)'::regprocedure)) = '42b28e1aa789f040d50d608cbfd93886')
-- @live-proof: (SELECT md5(pg_get_functiondef('smarter_private.weekly_payout_eligible_scopes(timestamptz,timestamptz)'::regprocedure)) = '7cc9090502abcff5036b1d8c3b32ba0b')
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_union_pnl_prove_late_seat_credit(uuid,bigint)'::regprocedure)) = '5648aa0c19755aeb7030666f74a1f5a4')
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='8s';
DO $install$
DECLARE
  scope_fn regprocedure := 'public.fn_process_weekly_accounting_scope(uuid,uuid)'::regprocedure;
  filter_fn regprocedure := 'smarter_private.weekly_payout_eligible_scopes(timestamptz,timestamptz)'::regprocedure;
  scope_before text := 'bde248beb85bc06e976176c87d4226b3';
  scope_after text := '42b28e1aa789f040d50d608cbfd93886';
  scope_def text := pg_get_functiondef(scope_fn);
  filter_def text := pg_get_functiondef(filter_fn);
BEGIN
  IF md5(scope_def) IS DISTINCT FROM scope_before
    OR md5(filter_def) IS DISTINCT FROM '23783e7577cc0f086678d728f25dd488'
    OR md5(pg_get_functiondef('public.fn_union_pnl_prove_late_seat_credit(uuid,bigint)'::regprocedure))
       IS DISTINCT FROM '5648aa0c19755aeb7030666f74a1f5a4' THEN
    RAISE EXCEPTION 'late_credit_close_preimage_changed';
  END IF;
  EXECUTE replace(scope_def,$before$            v_postpaid_quality:=public.fn_union_pnl_close_quality(v_union.id,v_from,v_end);$before$,$after$            -- A late add-on is provable only after the next dealt hand or exit.
            -- Keep its immutable receipt before the nonpaying close reads evidence.
            DECLARE candidate record;
            BEGIN
              FOR candidate IN
                SELECT o.table_id, o.hand_number
                FROM public.fn_union_pnl_week_shaped_hands(v_union.id,v_from,v_end,true) o
                WHERE o.evidence->>'status'='blocked'
                  AND o.evidence->'issues' @> '["original_cash_funding_incomplete"]'::jsonb
                  AND NOT public.fn_union_pnl_cash_outcome_accepted(o)
                ORDER BY o.table_id, o.hand_number
              LOOP
                PERFORM public.fn_union_pnl_resolve_blocked_cash_outcome(
                  candidate.table_id,candidate.hand_number,
                  'Weekly close: verify the original add-on and its carry into the next dealt stack or exit');
              END LOOP;
            END;
            v_postpaid_quality:=public.fn_union_pnl_close_quality(v_union.id,v_from,v_end);$after$);
  -- Preserve the eligibility gate's exact definition check.
  EXECUTE replace(filter_def,scope_before,scope_after);
  IF md5(pg_get_functiondef(scope_fn)) IS DISTINCT FROM scope_after
    OR md5(pg_get_functiondef(filter_fn)) IS DISTINCT FROM '7cc9090502abcff5036b1d8c3b32ba0b' THEN
    RAISE EXCEPTION 'late_credit_close_postimage_changed';
  END IF;
END $install$;
COMMIT;
