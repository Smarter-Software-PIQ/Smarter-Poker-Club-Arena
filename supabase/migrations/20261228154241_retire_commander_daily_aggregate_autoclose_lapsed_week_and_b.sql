-- 20261228154241_retire_commander_daily_aggregate_autoclose_lapsed_week_and_b.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THREE DEC 28, 2026 RELIABILITY & MONEY-INTEGRITY ROOT-CAUSE FIXES:
--
-- 1. OpenClawJobStale on /cron/commander-daily-aggregate (10x in 7d, the ONLY
--    stale job in v_openclaw_job_staleness):
--    /cron/commander-daily-aggregate was retired on 2026-12-25 (World Hub
--    docs/changelog/2026-12-25-the-dead-commander-rollup-is-off-the-schedule.md;
--    smarter-poker-workers returns 410 Gone because Club Commander stores
--    commander_analytics_daily in its nightly cage reconciliation). It was
--    never added to public.ca_retired_cron_jobs, so v_openclaw_job_staleness
--    kept flagging it stale once 48h elapsed after its last Dec 25 run.
--    Fix: record /cron/commander-daily-aggregate in public.ca_retired_cron_jobs
--    so v_openclaw_job_staleness excludes it and cron-staleness-watchdog
--    resolves its alert cleanly with resolution='retired'.
--
-- 2. Union treasury conservation breach: lapsed_week_unclosed staying open
--    after the lapsed week closes cleanly (drift incident a7904fc2, alert
--    3a312678):
--    fn_union_treasury_selftest() inserts a critical financial_alerts row for
--    lapsed_week_unclosed when a Monday close fails its first attempt, but had
--    no auto-close path for lapsed_week_unclosed once the weekly accounting
--    run finishes cleanly and fn_union_treasury_selftest() returns breaches=[].
--    Fix: auto-resolve open fn_union_treasury_selftest alerts whose
--    context->>'check' = 'lapsed_week_unclosed' when no current
--    lapsed_week_unclosed breach exists for that union_id. All balance and
--    conservation drift checks remain manual-close so real money drift is
--    never silently hidden.
--
-- 3. bbj_club_switch_ignored (0.06 chips on Cert RH 42254185 / ab6e87f0,
--    drift incident 6bb1bb78):
--    fn_rake_law_violations enforces clubs.bbj_rake_enabled = false => bbj = 0,
--    but both the engine (ServerTableEngineBase/Dealing/Settlement, fixed in
--    this PR) and public.fn_effective_bbj_drop ignored clubs.bbj_rake_enabled.
--    Fix: fn_effective_bbj_drop checks clubs.bbj_rake_enabled when p_club_id
--    is provided and returns 0 when explicitly FALSE.
--
-- @live-proof: (SELECT EXISTS (SELECT 1 FROM public.ca_retired_cron_jobs WHERE job_name = '/cron/commander-daily-aggregate') AND position('bbj_rake_enabled' IN pg_get_functiondef('public.fn_effective_bbj_drop(numeric,integer,boolean,uuid,uuid,text,numeric,numeric,numeric)'::regprocedure)) > 0 AND position('Auto-closed by fn_union_treasury_selftest: lapsed_week_unclosed cleared' IN pg_get_functiondef('public.fn_union_treasury_selftest()'::regprocedure)) > 0)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. Register retired /cron/commander-daily-aggregate in ca_retired_cron_jobs.
INSERT INTO public.ca_retired_cron_jobs (job_name, retired_at, reason, replaced_by)
VALUES (
  '/cron/commander-daily-aggregate',
  '2026-12-25 10:00:00+00'::timestamptz,
  'Retired from the OpenClaw dispatcher and workers on 2026-12-25 (World Hub changelog 2026-12-25-the-dead-commander-rollup-is-off-the-schedule.md; workers returns 410 Gone). The legacy route filtered poker_venues on non-existent status column; Club Commander stores commander_analytics_daily inside its nightly cage reconciliation.',
  'Club Commander runNightlyAnalyticsRollup inside /api/internal/cage-reconciliation (smarter-poker-commander #888)'
)
ON CONFLICT (job_name) DO NOTHING;

-- 2. Align fn_effective_bbj_drop with clubs.bbj_rake_enabled and fn_rake_law_violations.
CREATE OR REPLACE FUNCTION public.fn_effective_bbj_drop(p_bb numeric, p_players_dealt integer, p_saw_flop boolean, p_club_id uuid, p_table_id uuid DEFAULT NULL::uuid, p_variant text DEFAULT 'nlh'::text, p_sb numeric DEFAULT NULL::numeric, p_pot numeric DEFAULT NULL::numeric, p_rake numeric DEFAULT NULL::numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  r         public.ca_rake_rules%ROWTYPE;
  v_fee_bb  numeric;
  v_fee     numeric;
  v_tblpct  numeric := 100;
  v_club_bbj boolean;
  v_over    numeric;
BEGIN
  SELECT * INTO r FROM public.ca_rake_rules WHERE id = 1;

  IF lower(COALESCE(p_variant, 'nlh')) = ANY (r.bbj_ineligible_variants) THEN RETURN 0; END IF;
  IF NOT COALESCE(p_saw_flop, false) THEN RETURN 0; END IF;
  IF COALESCE(p_players_dealt, 0) < r.bbj_min_players_dealt THEN RETURN 0; END IF;

  -- Club-level BBJ switch (20261228154241): matches fn_rake_law_violations
  -- (bbj_club_switch_ignored) and ServerTableEngineBase.isClubBbjEnabled().
  IF p_club_id IS NOT NULL THEN
    SELECT c.bbj_rake_enabled INTO v_club_bbj FROM public.clubs c WHERE c.id = p_club_id;
    IF v_club_bbj IS FALSE THEN RETURN 0; END IF;
  END IF;

  IF p_table_id IS NOT NULL THEN
    SELECT COALESCE(t.bbj_percent, 100) INTO v_tblpct FROM public.tables t WHERE t.id = p_table_id;
    IF NOT COALESCE(v_tblpct, 100) > 0 THEN RETURN 0; END IF;
  END IF;

  SELECT p.bbj_fee_bb INTO v_fee_bb FROM public.fn_rake_stake_price(p_bb, p_sb) p;
  IF v_fee_bb IS NULL THEN
    SELECT t.bbj_fee_bb INTO v_fee_bb FROM public.fn_rake_tier_price(p_bb) t;
  END IF;
  v_fee := round(p_bb * COALESCE(v_fee_bb, 0), 2);

  IF p_pot IS NOT NULL AND p_rake IS NOT NULL AND p_rake + v_fee > p_pot THEN
    v_over := round(p_rake + v_fee - p_pot, 2);
    v_fee := CASE WHEN v_over <= v_fee THEN round(v_fee - v_over, 2) ELSE 0 END;
  END IF;
  RETURN v_fee;
END;
$function$;

-- 3. Auto-close lapsed_week_unclosed alerts in fn_union_treasury_selftest once closed.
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
          (2026-10-05). When the only week outstanding is the one that ended at
          this week's boundary, its close may not have run yet: before its run
          time (fn_union_accounting_run_at), while accounting_close_gates holds
          its first attempt for a quiet hour, or while it is running. An older
          week left open, or this week once its close is owed and has not
          happened, still breaches. Migration 20261005113359. */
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
                                   AND q.status = 'running')))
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
