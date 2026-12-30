-- 20261229145200_treasury_selftest_monday_close_grace_window.sql
--
-- Hard-coded root-cause fix for false Monday morning critical financial alert
-- `fn_union_treasury_selftest` `lapsed_week_unclosed` (#465009 / 3a312678,
-- 2026-12-28T10:06:07Z):
--
-- WHY IT BROKE:
--   `public.fn_union_accounting_run_at('2026-12-28T08:00:00Z')` is Monday
--   `10:00:00Z` (04:00 CST). Under the multi-round weekly payout close
--   (`weekly-payout-rounds` / `weekly_prep_shard` / member club accounting),
--   agent, club, and player settlement rounds execute between `10:00Z` and
--   `~11:05Z` BEFORE `union_accounting_runs` (`scope_kind = 'union'`) enters
--   `'running'` and writes the final `union_rakeback_log` row. At `10:06:07Z`,
--   `now() >= fn_union_accounting_run_at(...)` was already true, the pre-run
--   `accounting_close_gates` window had elapsed, and no `'running'` union row
--   existed yet, so `fn_union_treasury_selftest()` fired a critical
--   `lapsed_week_unclosed` breach 6 minutes into an active, healthy close that
--   completed and auto-closed at `11:06Z`.
--
-- FIX:
--   Extend the existing "just-closed week is not lapsed before its close is
--   owed" guard in `public.fn_union_treasury_selftest()` with a bounded 2-hour
--   Monday close execution grace window (`now() < fn_union_accounting_run_at(
--   fn_union_week_start(now())) + interval '2 hours'`), matching
--   `smarter_private.weekly_close_check_payouts`, provided:
--     1. Only the just-ended week is outstanding (`MAX(period_end) >=
--        fn_union_week_start(now()) - interval '7 days'`; any older open week
--        still breaches immediately), and
--     2. No failed union accounting run (`status = 'failed'`) has been
--        recorded for this union and period_end (a failed close still breaches
--        immediately without waiting out the 2 hours).
--
-- Placed in its own 1-file pull request per AGENTS.md (Dec 28 rule) because
-- `fn_union_treasury_selftest` is listed in `scripts/ci/engine-database-surface.json`.
--
-- @live-proof: (SELECT position('interval ''2 hours''' IN pg_get_functiondef('public.fn_union_treasury_selftest()'::regprocedure)) > 0 AND position('qf.status = ''failed''' IN pg_get_functiondef('public.fn_union_treasury_selftest()'::regprocedure)) > 0)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_union_treasury_selftest()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_u record; v_breaches jsonb := '[]'::jsonb;
  v_credits numeric; v_debits numeric; v_expected numeric; v_drift numeric;
  v_dups integer; v_retired_bal numeric; v_lapsed_unclosed boolean;
  v_tolerance numeric := 150; v_cons jsonb; v_lag jsonb; b jsonb;
  v_verified_this_cycle boolean := false;
BEGIN
  FOR v_u IN SELECT uw.union_id, uw.chip_balance, uw.rake_wallet, uw.promo_wallet FROM public.union_wallets uw
  LOOP
    IF v_u.chip_balance < 0 OR v_u.rake_wallet < 0 OR v_u.promo_wallet < 0 THEN
      v_breaches := v_breaches || jsonb_build_object('union_id', v_u.union_id,
        'check', 'non_negative_wallets', 'chip', v_u.chip_balance,
        'rake', v_u.rake_wallet, 'promo', v_u.promo_wallet);
    END IF;

    -- CHECKPOINTED 2026-08-20; STAGGERED 2026-12-03: run at most one 24 h
    -- full-table checkpoint verification per selftest cycle so simultaneous
    -- expirations never stack into one transaction and time out.
    IF NOT v_verified_this_cycle
       AND NOT EXISTS (SELECT 1 FROM public.union_rake_ledger_checkpoint c
                        WHERE c.union_id = v_u.union_id
                          AND c.last_verified_at > now() - interval '24 hours') THEN
      PERFORM public.fn_union_rake_ledger_checkpoint_verify(v_u.union_id);
      v_verified_this_cycle := true;
    END IF;

    SELECT g.total_credits, g.total_debits
      INTO v_credits, v_debits
      FROM public.fn_union_rake_ledger_totals(v_u.union_id) g;

    v_expected := v_credits - v_debits;
    v_drift := round(v_u.rake_wallet - v_expected, 2);
    IF abs(v_drift) > v_tolerance THEN
      v_breaches := v_breaches || jsonb_build_object('union_id', v_u.union_id,
        'check', 'rake_wallet_ledger_reconciliation',
        'wallet', v_u.rake_wallet, 'ledger_expected', v_expected, 'drift', v_drift);
    END IF;

    SELECT (MAX(period_end) IS NOT NULL AND MAX(period_end) < public.fn_union_week_start(now()))
      INTO v_lapsed_unclosed FROM public.union_rakeback_log WHERE union_id = v_u.union_id;
    IF COALESCE(v_lapsed_unclosed, false)
       AND NOT public.fn_ca_launch_accounting_waived('union', v_u.union_id, public.fn_union_week_start(now()))
       /* THE JUST-CLOSED WEEK IS NOT LAPSED BEFORE ITS CLOSE IS OWED
          (2026-10-05; 2h active-close grace added 2026-12-29). When the only
          week outstanding is the one that ended at this week's boundary, its
          multi-round settlement and club accounting run across up to 2 hours
          from fn_union_accounting_run_at before the union_rakeback_log row is
          written. An older week left open, a recorded failed union accounting
          run, or this week still unclosed 2 hours past run_at still breaches. */
       AND NOT ((SELECT MAX(period_end) FROM public.union_rakeback_log WHERE union_id = v_u.union_id)
                  >= public.fn_union_week_start(now()) - interval '7 days'
                AND (now() < public.fn_union_accounting_run_at(public.fn_union_week_start(now()))
                     OR EXISTS (SELECT 1 FROM public.accounting_close_gates g
                                 WHERE g.scope_kind = 'union' AND g.scope_id = v_u.union_id
                                   AND g.period_end = public.fn_union_week_start(now())
                                   AND g.gate_until > now()
                                   AND NOT EXISTS (SELECT 1 FROM public.union_accounting_runs r
                                                    WHERE r.scope_kind = 'union' AND r.scope_id = v_u.union_id
                                                      AND r.period_start = g.period_start
                                                      AND r.period_end = g.period_end))
                     OR EXISTS (SELECT 1 FROM public.union_accounting_runs q
                                 WHERE q.scope_kind = 'union' AND q.scope_id = v_u.union_id
                                   AND q.period_end = public.fn_union_week_start(now())
                                   AND q.status = 'running')
                     OR (now() < public.fn_union_accounting_run_at(public.fn_union_week_start(now())) + interval '2 hours'
                         AND NOT EXISTS (SELECT 1 FROM public.union_accounting_runs qf
                                          WHERE qf.scope_kind = 'union' AND qf.scope_id = v_u.union_id
                                            AND qf.period_end = public.fn_union_week_start(now())
                                            AND qf.status = 'failed'))))
       AND EXISTS (SELECT 1 FROM public.union_wallet_transactions
                    WHERE union_id = v_u.union_id AND wallet='rake_wallet'
                      AND tx_type='rake' AND direction='credit'
                      AND created_at < public.fn_union_week_start(now())
                      AND created_at >= public.fn_ca_launch_accounting_start('union', v_u.union_id,
                        (SELECT MAX(period_end) FROM public.union_rakeback_log WHERE union_id = v_u.union_id))) THEN
      v_breaches := v_breaches || jsonb_build_object('union_id', v_u.union_id, 'check', 'lapsed_week_unclosed');
    END IF;
  END LOOP;

  -- BOUNDED 2026-08-20: was an unbounded GROUP BY over all of
  -- bbj_contributions, which timed out and killed the whole sentinel.
  SELECT COUNT(*) INTO v_dups FROM (
    SELECT 1 FROM public.bbj_contributions
     WHERE hand_id IS NOT NULL
       AND created_at > now() - interval '7 days'
     GROUP BY pool_id, hand_id HAVING COUNT(*) > 1) d;
  IF v_dups > 0 THEN
    v_breaches := v_breaches || jsonb_build_object('check', 'bbj_duplicate_hand_contributions', 'groups', v_dups);
  END IF;

  SELECT COALESCE(SUM(main_balance + backup_balance + promo_balance), 0) INTO v_retired_bal
    FROM public.bbj_pools WHERE status = 'retired';
  IF v_retired_bal <> 0 THEN
    v_breaches := v_breaches || jsonb_build_object('check', 'retired_pools_hold_money', 'total', v_retired_bal);
  END IF;

  IF EXISTS (SELECT 1 FROM public.bbj_pools WHERE main_balance < 0 OR backup_balance < 0 OR promo_balance < 0) THEN
    v_breaches := v_breaches || jsonb_build_object('check', 'negative_bbj_pool_balance');
  END IF;

  -- 2026-08-20: fn_bbj_conservation_check is STABLE and therefore cannot
  -- maintain its own checkpoint. This VOLATILE caller does it: fold the
  -- tail forward every cycle, and recompute against truth once per 24 h
  -- (staggered with the union rake verify above so at most one full-table
  -- verification runs per cycle).
  PERFORM public.fn_bbj_contributions_total_advance();
  IF NOT v_verified_this_cycle
     AND NOT EXISTS (SELECT 1 FROM public.money_flow_checkpoint c
                      WHERE c.metric_key = 'bbj_contributions_inflow'
                        AND c.last_verified_at > now() - interval '24 hours') THEN
    PERFORM public.fn_bbj_contributions_total_verify();
    v_verified_this_cycle := true;
  END IF;

  v_cons := public.fn_bbj_conservation_check();
  IF (v_cons->>'healthy')::boolean IS NOT TRUE THEN
    v_breaches := v_breaches || jsonb_build_object('check', 'bbj_pool_conservation_drift',
      'unexplained_since_opening', v_cons->'epoch'->>'unexplained_since_opening',
      'tolerance', v_cons->'tolerance',
      'epoch_opened_at', v_cons->'epoch'->>'opened_at',
      'lifetime_healthy', v_cons->>'lifetime_healthy',
      'moved_since_resolution', v_cons->'lifetime'->>'moved_since_resolution',
      'paid_without_a_payout_row_since', v_cons->'lifetime'->>'paid_without_a_payout_row_since',
      'context_lifetime_drift_from_baseline', v_cons->>'drift_from_baseline');
  END IF;

  v_lag := public.fn_settler_lag_check();
  IF (v_lag->>'healthy')::boolean IS NOT TRUE THEN
    v_breaches := v_breaches || jsonb_build_object('check', 'rakeback_settler_lagging',
      'lag_hours', v_lag->>'lag_hours', 'backlog_rows', v_lag->>'backlog_rows');
  END IF;

  FOR b IN SELECT * FROM jsonb_array_elements(v_breaches)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM public.financial_alerts
                    WHERE source = 'fn_union_treasury_selftest' AND resolved IS NOT TRUE
                      AND context->>'check' = b->>'check'
                      AND COALESCE(context->>'union_id','') = COALESCE(b->>'union_id','')) THEN
      INSERT INTO public.financial_alerts (severity, source, message, context)
      VALUES ('critical', 'fn_union_treasury_selftest',
              'Union treasury conservation breach: ' || (b->>'check'), b);
    END IF;
  END LOOP;

  -- Auto-close lapsed_week_unclosed once the lapsed week has closed cleanly
  -- (20261228154241). Balance and conservation breaches remain manual-close so
  -- real money drift is never silently hidden.
  UPDATE public.financial_alerts fa
     SET resolved = true,
         resolved_at = now(),
         resolution = 'Auto-closed by fn_union_treasury_selftest: lapsed_week_unclosed cleared once weekly union accounting completed.'
   WHERE fa.source = 'fn_union_treasury_selftest'
     AND fa.resolved IS NOT TRUE
     AND fa.context->>'check' = 'lapsed_week_unclosed'
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_breaches) AS br(elem)
        WHERE br.elem->>'check' = 'lapsed_week_unclosed'
          AND COALESCE(br.elem->>'union_id', '') = COALESCE(fa.context->>'union_id', ''));

  RETURN jsonb_build_object('success', true, 'healthy', jsonb_array_length(v_breaches) = 0,
    'breaches', v_breaches, 'bbj_conservation', v_cons, 'settler_lag', v_lag);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_union_treasury_selftest() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_treasury_selftest() TO service_role;

-- @probe-exempt: public.fn_union_treasury_selftest executes 24h full-table checkpoint scans across union_wallet_transactions and bbj_contributions that exceed the 10s migration statement_timeout

COMMIT;
