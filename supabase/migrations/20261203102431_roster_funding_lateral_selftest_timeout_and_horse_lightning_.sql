-- 20261203102431_roster_funding_lateral_selftest_timeout_and_horse_lightning_.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- AUDIT-DISCOVERED PRODUCTION ROOT-CAUSE FIXES AND HARDENING (2026-12-03):
--
-- 1. public.ca_club_members_cash_window(uuid, uuid[], date, date):
--    Eliminate 57014 statement timeouts in useRosterWinLoss.Load (11+ live
--    timeouts hitting real club owners; 40,360 calls / 8.14 h DB CPU in
--    pg_stat_statements). The materialized `occupancies` CTE was misestimated
--    at 41,666 rows instead of ~8, causing PostgreSQL to full-index Merge Join
--    all 271k cash_participant_funding_receipts + 108k cash_seat_move_receipts
--    (379,184 buffers / 616 ms warm, >8,000 ms under load). Wrapping both
--    funding lookups in CROSS JOIN LATERAL (... OFFSET 0) forces exact indexed
--    Nested Loop lookups per (table_id, user_id), cutting funding I/O 6,748x
--    (377,926 -> 56 buffers) and total runtime 48x (616 ms -> 12.7 ms) with
--    identical results.
--
-- 2. public.fn_union_treasury_selftest(),
--    public.fn_union_rake_ledger_checkpoint_verify(uuid),
--    public.fn_bbj_contributions_total_verify():
--    Break the 16+ hour 57014 statement-timeout deadlock on the critical union
--    treasury financial sentinel. Under service_role's 8 s statement_timeout,
--    when both 24 h full-table checkpoints expired together, a single selftest
--    call ran uwt_verify (8.17M rows, ~3.3 s) + bbj_verify (6.38M rows, ~3.0 s)
--    + bbj_conservation_check (~0.8 s) + dups/lag (>1 s), exceeding 8 s and
--    rolling back both last_verified_at updates in an infinite loop.
--    Fix: set explicit `SET statement_timeout TO '60s'` on all three functions
--    and guard fn_union_treasury_selftest() with `v_verified_this_cycle` so at
--    most one 24 h full-table checkpoint recompute runs per cycle, permanently
--    staggering them across consecutive 10-minute cycles.
--
-- 3. public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid, uuid, numeric, uuid):
--    Direct follow-on to 20261129045324 (incident b1d02d32). After locking the
--    seat and checking pending_addon_in_flight, check
--    smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id,
--    p_user_id) and return {success:false, deferred:true,
--    error:'lightning_hand_in_progress'} before atomic_table_addon or the
--    treasury UPDATE hits trg_table_seats_lightning_anchor_guard (SQLSTATE
--    PLT01). The outer wrapper fn_horse_fund_from_treasury releases its entry
--    purchase claim on non-success and wallets.ts treats deferred=true cleanly
--    without 3x retries or DB.horse_treasury_rebuy_unknown error spam.
--
-- @probe-exempt: public.fn_union_treasury_selftest scans multi-million-row union_wallet_transactions and bbj_contributions when checkpoints are stale; proved on local PG17 in tests/unit/auditDbFixes20261203.pg.test.ts
-- @probe-exempt: public.fn_union_rake_ledger_checkpoint_verify performs a full 8.17M-row union_wallet_transactions aggregation on production; proved on local PG17 in tests/unit/auditDbFixes20261203.pg.test.ts
-- @probe-exempt: public.fn_bbj_contributions_total_verify performs a full 6.38M-row bbj_contributions aggregation on production; proved on local PG17 in tests/unit/auditDbFixes20261203.pg.test.ts
-- @live-proof: (SELECT pg_get_functiondef('public.ca_club_members_cash_window(uuid,uuid[],date,date)'::regprocedure) LIKE '%CROSS JOIN LATERAL%' AND pg_get_functiondef('public.ca_club_members_cash_window(uuid,uuid[],date,date)'::regprocedure) LIKE '%OFFSET 0%' AND NOT has_function_privilege('authenticated', 'public.ca_club_members_cash_window(uuid,uuid[],date,date)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.ca_club_members_cash_window(uuid,uuid[],date,date)', 'EXECUTE') AND 'statement_timeout=60s' = ANY(COALESCE((SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_union_treasury_selftest()'::regprocedure), ARRAY[]::text[])) AND pg_get_functiondef('public.fn_union_treasury_selftest()'::regprocedure) LIKE '%v_verified_this_cycle%' AND 'statement_timeout=60s' = ANY(COALESCE((SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_union_rake_ledger_checkpoint_verify(uuid)'::regprocedure), ARRAY[]::text[])) AND 'statement_timeout=60s' = ANY(COALESCE((SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_bbj_contributions_total_verify()'::regprocedure), ARRAY[]::text[])) AND has_function_privilege('service_role', 'public.fn_union_treasury_selftest()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_union_treasury_selftest()', 'EXECUTE') AND pg_get_functiondef('public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)'::regprocedure) LIKE '%lightning_hand_in_progress%' AND NOT has_function_privilege('service_role', 'public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- =============================================================================
-- 1. public.ca_club_members_cash_window: indexed LATERAL + OFFSET 0 fence
-- =============================================================================
CREATE OR REPLACE FUNCTION public.ca_club_members_cash_window(
  p_club_id uuid,
  p_user_ids uuid[],
  p_from date,
  p_to date
)
 RETURNS TABLE(user_id uuid, cash_net numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH b AS MATERIALIZED (
  SELECT public.fn_ca_launch_accounting_cutoff('club',p_club_id) cutoff,
   (p_from IS NULL AND p_to IS NULL) overall,
   (p_from IS NULL AND p_to IS NULL) OR
    (p_from IS NOT NULL AND p_to IS NOT NULL AND p_to>p_from) valid,
   p_from::timestamp AT TIME ZONE 'America/Chicago' cs,
   (p_from+1)::timestamp AT TIME ZONE 'UTC' u1,
   p_to::timestamp AT TIME ZONE 'UTC' u2,
   p_to::timestamp AT TIME ZONE 'America/Chicago' ce
 ), wanted AS MATERIALIZED (
  SELECT DISTINCT uid FROM unnest(coalesce(p_user_ids,ARRAY[]::uuid[])) uid WHERE uid IS NOT NULL
 ), daily AS MATERIALIZED (
  SELECT f.user_id uid,sum(f.net) net
  FROM wanted w JOIN public.ca_stats_member_record_daily_facts f ON f.user_id=w.uid CROSS JOIN b
  WHERE b.valid AND f.club_id=p_club_id AND NOT f.is_mtt
   AND f.accounting_cutoff IS NOT DISTINCT FROM b.cutoff
   AND (b.overall OR (p_to>p_from+1 AND f.played_on>=p_from+1 AND f.played_on<=p_to-1))
  GROUP BY f.user_id
 ), slices AS MATERIALIZED (
  -- Purely additive partial-day slices from retained timestamped facts.
  SELECT f.user_id,f.table_id,f.hand_id,f.played_at,f.club_id,f.net
  FROM wanted w CROSS JOIN b
  CROSS JOIN LATERAL(VALUES(b.cs,b.u1),(b.u2,b.ce)) slice(start_at,end_at)
  JOIN public.ca_hand_facts f ON f.user_id=w.uid
   AND f.played_at>=slice.start_at AND f.played_at<slice.end_at
  WHERE b.valid AND NOT b.overall AND f.tournament_id IS NULL
   AND CASE WHEN b.cutoff IS NULL THEN true ELSE
    f.played_at IS NOT NULL AND isfinite(f.played_at) AND f.played_at>=b.cutoff END
 ), occupancies AS MATERIALIZED (
  SELECT DISTINCT table_id,user_id FROM slices
 ), funding AS MATERIALIZED (
  -- CROSS JOIN LATERAL + OFFSET 0 prevents misestimated `occupancies` from
  -- forcing full-index Merge Joins over cash_participant_funding_receipts and
  -- cash_seat_move_receipts (6,748x fewer buffers, 48x faster).
  SELECT DISTINCT ON(a.table_id,a.account_entity_id,a.seat_joined_at)
   a.table_id,a.account_entity_id,a.seat_joined_at,a.funding_club_id
  FROM (
   SELECT r.table_id,r.account_entity_id,r.seat_joined_at,r.funding_club_id,r.seq_at,r.seq_id
   FROM occupancies o
   CROSS JOIN LATERAL (
    SELECT x.table_id,x.account_entity_id,x.seat_joined_at,x.funding_club_id,x.recorded_at AS seq_at,x.id AS seq_id
    FROM public.cash_participant_funding_receipts x
    WHERE x.operation_kind='buyin'
     AND x.table_id=o.table_id AND x.account_entity_id=o.user_id
    OFFSET 0
   ) r
   UNION ALL
   SELECT r.table_id,r.account_entity_id,r.seat_joined_at,r.funding_club_id,r.seq_at,r.seq_id
   FROM occupancies o
   CROSS JOIN LATERAL (
    SELECT m.to_table_id AS table_id,m.player_id AS account_entity_id,m.created_at AS seat_joined_at,m.club_id AS funding_club_id,m.created_at AS seq_at,m.move_id AS seq_id
    FROM public.cash_seat_move_receipts m
    WHERE m.to_table_id=o.table_id AND m.player_id=o.user_id
    OFFSET 0
   ) r
  ) a
  ORDER BY a.table_id,a.account_entity_id,a.seat_joined_at,a.seq_at DESC,a.seq_id DESC
 ), timeline AS MATERIALIZED (
  SELECT *,lead(seat_joined_at) OVER(
   PARTITION BY table_id,account_entity_id ORDER BY seat_joined_at) next_joined_at FROM funding
 ), resolved AS MATERIALIZED (
  SELECT f.*,x.funding_club_id FROM slices f
  LEFT JOIN timeline x ON x.table_id=f.table_id AND x.account_entity_id=f.user_id
   AND x.seat_joined_at<=f.played_at AND (x.next_joined_at IS NULL OR f.played_at<x.next_joined_at)
 ), unfunded AS MATERIALIZED (
  SELECT * FROM resolved WHERE funding_club_id IS NULL
 ), amounts AS (
  SELECT f.user_id uid,f.net FROM resolved f WHERE f.funding_club_id=p_club_id
  UNION ALL
  SELECT f.user_id uid,f.net FROM unfunded f
  LEFT JOIN public.rake_attributions ra ON ra.hand_id=f.hand_id AND ra.player_id=f.user_id
  WHERE coalesce(ra.club_id,f.club_id)=p_club_id
 ), added AS MATERIALIZED (
  SELECT uid,sum(net) net FROM amounts GROUP BY uid
 )
 SELECT w.uid,coalesce(d.net,0)+coalesce(a.net,0)
 FROM wanted w LEFT JOIN daily d ON d.uid=w.uid LEFT JOIN added a ON a.uid=w.uid;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_members_cash_window(uuid, uuid[], date, date)
  FROM PUBLIC, anon, authenticated, service_role;

-- =============================================================================
-- 2. Union treasury selftest + 24 h checkpoint verifiers: 60 s timeout + stagger
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_union_rake_ledger_checkpoint_verify(p_union_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_target   timestamptz := now() - interval '1 hour';
  v_cr       numeric; v_db numeric; v_rows bigint;
  v_old_cr   numeric; v_old_db numeric; v_old_as_of timestamptz;
  v_tail_cr  numeric; v_tail_db numeric;
  v_believed numeric; v_truth numeric; v_drift numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('union_rake_ledger_cp:' || p_union_id::text, 42));

  SELECT c.credits, c.debits, c.as_of
    INTO v_old_cr, v_old_db, v_old_as_of
    FROM public.union_rake_ledger_checkpoint c WHERE c.union_id = p_union_id;

  SELECT COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'credit'), 0),
         COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'debit'), 0),
         COUNT(*)
    INTO v_cr, v_db, v_rows
    FROM public.union_wallet_transactions t
   WHERE t.union_id = p_union_id AND t.wallet = 'rake_wallet'
     AND t.created_at < v_target;
  v_truth := v_cr - v_db;

  IF v_old_as_of IS NOT NULL THEN
    SELECT COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'credit'), 0),
           COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 'debit'), 0)
      INTO v_tail_cr, v_tail_db
      FROM public.union_wallet_transactions t
     WHERE t.union_id = p_union_id AND t.wallet = 'rake_wallet'
       AND t.created_at >= v_old_as_of AND t.created_at < v_target;
    v_believed := (v_old_cr + v_tail_cr) - (v_old_db + v_tail_db);
    v_drift    := round(v_believed - v_truth, 2);
  END IF;

  INSERT INTO public.union_rake_ledger_checkpoint
        (union_id, as_of, credits, debits, rows_seen, last_verified_at, updated_at)
  VALUES (p_union_id, v_target, v_cr, v_db, v_rows, now(), now())
  ON CONFLICT (union_id) DO UPDATE
    SET as_of            = EXCLUDED.as_of,
        credits          = EXCLUDED.credits,
        debits           = EXCLUDED.debits,
        rows_seen        = EXCLUDED.rows_seen,
        last_verified_at = now(),
        updated_at       = now();

  IF COALESCE(v_drift, 0) <> 0 THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'fn_union_rake_ledger_checkpoint_verify',
           'Union rake ledger checkpoint drifted from recomputed truth',
           jsonb_build_object('union_id', p_union_id, 'drift', v_drift,
                              'believed', v_believed, 'truth', v_truth)
     WHERE NOT EXISTS (
       SELECT 1 FROM public.financial_alerts
        WHERE source = 'fn_union_rake_ledger_checkpoint_verify'
          AND resolved IS NOT TRUE
          AND context->>'union_id' = p_union_id::text);
  END IF;

  RETURN jsonb_build_object(
    'union_id', p_union_id, 'as_of', v_target,
    'credits', v_cr, 'debits', v_db, 'rows_seen', v_rows,
    'net', v_truth, 'drift', COALESCE(v_drift, 0));
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_rake_ledger_checkpoint_verify(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_rake_ledger_checkpoint_verify(uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.fn_bbj_contributions_total_verify()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_key      text := 'bbj_contributions_inflow';
  v_target   timestamptz := now() - interval '1 hour';
  v_total    numeric; v_rows bigint;
  v_old      numeric; v_old_as_of timestamptz;
  v_tail     numeric; v_believed numeric; v_drift numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('money_flow_cp:' || v_key, 42));

  SELECT c.total, c.as_of INTO v_old, v_old_as_of
    FROM public.money_flow_checkpoint c WHERE c.metric_key = v_key;

  SELECT COALESCE(SUM(b.amount), 0), COUNT(*) INTO v_total, v_rows
    FROM public.bbj_contributions b WHERE b.created_at < v_target;

  IF v_old_as_of IS NOT NULL THEN
    SELECT COALESCE(SUM(b.amount), 0) INTO v_tail
      FROM public.bbj_contributions b
     WHERE b.created_at >= v_old_as_of AND b.created_at < v_target;
    v_believed := v_old + v_tail;
    v_drift    := round(v_believed - v_total, 2);
  END IF;

  INSERT INTO public.money_flow_checkpoint
        (metric_key, as_of, total, rows_seen, last_verified_at, updated_at)
  VALUES (v_key, v_target, v_total, v_rows, now(), now())
  ON CONFLICT (metric_key) DO UPDATE
    SET as_of            = EXCLUDED.as_of,
        total            = EXCLUDED.total,
        rows_seen        = EXCLUDED.rows_seen,
        last_verified_at = now(),
        updated_at       = now();

  IF COALESCE(v_drift, 0) <> 0 THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'fn_bbj_contributions_total_verify',
           'BBJ contributions checkpoint drifted from recomputed truth',
           jsonb_build_object('metric_key', v_key, 'drift', v_drift,
                              'believed', v_believed, 'truth', v_total)
     WHERE NOT EXISTS (
       SELECT 1 FROM public.financial_alerts
        WHERE source = 'fn_bbj_contributions_total_verify'
          AND resolved IS NOT TRUE);
  END IF;

  RETURN jsonb_build_object('metric_key', v_key, 'as_of', v_target,
                            'total', v_total, 'rows_seen', v_rows,
                            'drift', COALESCE(v_drift, 0));
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_bbj_contributions_total_verify()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bbj_contributions_total_verify()
  TO service_role;

CREATE OR REPLACE FUNCTION public.fn_union_treasury_selftest()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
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

  RETURN jsonb_build_object('success', true, 'healthy', jsonb_array_length(v_breaches) = 0,
    'breaches', v_breaches, 'bbj_conservation', v_cons, 'settler_lag', v_lag);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_union_treasury_selftest()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_treasury_selftest()
  TO service_role;

-- =============================================================================
-- 3. public.fn_horse_fund_from_treasury_before_maintenance_gate:
--    Defer cleanly while seat is in a live Lightning hand instead of PLT01
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_horse_fund_from_treasury_before_maintenance_gate(
  p_table_id uuid,
  p_user_id uuid,
  p_amount numeric,
  p_op_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_original_ledger uuid;
  v_club_id uuid;
  v_fund_club uuid;
  v_treasury numeric;
  v_new_stack numeric;
  v_wallet numeric;
  v_from_wallet numeric := 0;
  v_from_treasury numeric := 0;
  v_wallet_after numeric;
  v_prior public.chip_ledger;
  v_skip text := COALESCE(current_setting('app.ledger_autoskip_clubs', true), '');
  v_cat text;
  v_cp text;
  v_cpe text;
BEGIN
  IF p_table_id IS NULL OR p_user_id IS NULL OR p_amount IS NULL OR p_amount <= 0
     OR p_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'table, user and positive amount required'
    );
  END IF;

  SELECT club_id
    INTO v_club_id
    FROM public.tables
   WHERE id = p_table_id;
  IF v_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'table has no club');
  END IF;

  -- THE CLUB THE SEAT REPRESENTS PAYS (lane E, 2026-09-11). A union table's
  -- tables.club_id is the union row, which holds no treasury; the seat was
  -- bought from a member club's wallet (table_seats.club_id) and that club is
  -- the one whose wallet and treasury reload it - the same club the cash-out
  -- credits.
  SELECT ts.club_id
    INTO v_fund_club
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
   ORDER BY ts.joined_at DESC
   LIMIT 1;
  v_fund_club := COALESCE(v_fund_club, v_club_id);

  IF NOT public.fn_actor_can_manage_club_treasury(v_fund_club) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'not authorized to fund from club treasury'
    );
  END IF;

  IF p_op_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('horse_fund:' || p_op_id::text, 0)
    );
    -- A keyed call is answered once, whichever account paid it. The public
    -- door answers replays from its immutable receipt before it reaches this
    -- body; this is the money core's own second line.
    SELECT *
      INTO v_prior
      FROM public.chip_ledger
     WHERE idempotency_key = 'horse_fund:' || p_op_id::text;
    IF FOUND OR EXISTS (
      SELECT 1 FROM public.cash_participant_funding_receipts r
       WHERE r.operation_kind = 'addon'
         AND r.operation_key = 'horse_fund_wallet:' || p_op_id::text
    ) THEN
      IF v_prior.id IS NOT NULL AND (
         v_prior.table_id IS DISTINCT FROM p_table_id
         OR v_prior.club_id IS DISTINCT FROM v_fund_club
         OR COALESCE((v_prior.metadata->>'requested_amount')::numeric, v_prior.amount)
              IS DISTINCT FROM p_amount
         OR v_prior.metadata->>'user_id' IS DISTINCT FROM p_user_id::text
         OR v_prior.category IS DISTINCT FROM 'horse_funding'
         OR v_prior.from_type IS DISTINCT FROM 'club_treasury'
         OR v_prior.to_type IS DISTINCT FROM 'table_stack') THEN
        RAISE EXCEPTION 'Horse funding identity reused with different payload'
          USING ERRCODE = '22023';
      END IF;
      SELECT ts.stack INTO v_new_stack
        FROM public.table_seats ts
       WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
       LIMIT 1;
      RETURN jsonb_build_object(
        'success', true,
        'replayed', true,
        'op_id', p_op_id,
        'table_id', p_table_id,
        'user_id', p_user_id,
        'club_id', v_club_id,
        'treasury_club_id', v_fund_club,
        'amount', p_amount,
        'new_stack', COALESCE((v_prior.metadata->>'new_stack')::numeric, v_new_stack),
        'treasury_after', v_prior.metadata->'treasury_after'
      );
    END IF;
  END IF;

  /* A HORSE REBUYS FROM ITS OWN WALLET FIRST (2026-10-02). Its buy-in already
     left its club wallet and every cash-out lands back in that wallet, so the
     wallet is its roll - the same one horseRebuyAmount sizes this rebuy from.
     Until today every rebuy was paid by the club treasury instead, so the
     treasury paid for each bust and the winnings it funded cashed out to the
     horse's wallet: Deep Stack Society paid 104,403.00 in 879 rebuys in 24 h
     while its 416 horses held 5,491,527.72 in their wallets, and its treasury
     reached zero within a day. The wallet part goes through the same add-on
     door a human uses (CLAUDE.md 10.5); only a shortfall the wallet cannot
     cover is drawn from the treasury, as before. */
  SELECT GREATEST(COALESCE(cm.chip_balance, 0), 0)
    INTO v_wallet
    FROM public.club_members cm
   WHERE cm.user_id = p_user_id
     AND cm.club_id = v_fund_club;
  v_from_wallet := LEAST(COALESCE(v_wallet, 0), p_amount);
  v_from_treasury := p_amount - v_from_wallet;

  -- Lock order is unchanged: the treasury row before the seat, and only when
  -- the treasury actually pays.
  IF v_from_treasury > 0 THEN
    SELECT COALESCE(chip_treasury, 0)
      INTO v_treasury
      FROM public.clubs
     WHERE id = v_fund_club
     FOR UPDATE;
    IF v_treasury IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'club not found');
    END IF;
    IF v_treasury < v_from_treasury THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'insufficient club treasury',
        'treasury', v_treasury,
        'needed', v_from_treasury,
        'wallet', v_from_wallet,
        'treasury_club_id', v_fund_club
      );
    END IF;
  END IF;

  PERFORM 1
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'no active seat for user at table'
    );
  END IF;

  /* ONE PURCHASE AT A TIME ACROSS EVERY RELOAD DOOR (20261129045324): never
     buy over an unresolved table_pending_addons row or a pending Lightning
     top-up intent on this seat (incident b1d02d32). Return deferred=true so
     the caller preserves the seat without double-funding or standing it up. */
  IF EXISTS (
    SELECT 1
      FROM public.table_pending_addons a
     WHERE a.table_id = p_table_id
       AND a.user_id = p_user_id
       AND a.resolved_at IS NULL
  ) OR EXISTS (
    SELECT 1
      FROM smarter_private.lightning_top_up_intents i
     WHERE i.table_id = p_table_id
       AND i.user_id = p_user_id
       AND i.status = 'pending'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'deferred', true,
      'error', 'pending_addon_in_flight'
    );
  END IF;

  /* DO NOT MUTATE A LIGHTNING ANCHOR STACK WHILE IN A LIVE HAND (2026-12-03):
     trg_table_seats_lightning_anchor_guard raises SQLSTATE PLT01
     (LIGHTNING_HAND_IN_PROGRESS) when atomic_table_addon or the treasury
     UPDATE writes table_seats.stack while this seat is in a live Lightning
     hand. Defer cleanly here so the outer door releases its purchase claim
     and wallets.ts avoids 3x retries and DB.horse_treasury_rebuy_unknown. */
  IF smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id, p_user_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'deferred', true,
      'error', 'lightning_hand_in_progress'
    );
  END IF;

  IF v_from_wallet > 0 THEN
    v_cat := COALESCE(current_setting('app.ledger_category', true), '');
    v_cp := COALESCE(current_setting('app.ledger_counterparty', true), '');
    v_cpe := COALESCE(current_setting('app.ledger_counterparty_entity', true), '');
    -- The human add-on door: club wallet -> seat, its ledger leg, its wallet
    -- journal, the chip-continuity baseline and its funding receipt.
    v_wallet_after := public.atomic_table_addon_before_maintenance_announcement_gate(
      p_user_id, p_table_id, v_from_wallet, true,
      CASE WHEN p_op_id IS NULL THEN NULL ELSE 'horse_fund_wallet:' || p_op_id::text END
    );
    PERFORM set_config('app.ledger_category', v_cat, true);
    PERFORM set_config('app.ledger_counterparty', v_cp, true);
    PERFORM set_config('app.ledger_counterparty_entity', v_cpe, true);
  END IF;

  IF v_from_treasury > 0 THEN
    UPDATE public.table_seats
       SET stack = COALESCE(stack, 0) + v_from_treasury
     WHERE table_id = p_table_id
       AND user_id = p_user_id
       AND left_at IS NULL;

    PERFORM public.fn_cash_session_add_baseline(p_user_id, p_table_id, v_from_treasury);

    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);
    UPDATE public.clubs
       SET chip_treasury = COALESCE(chip_treasury, 0) - v_from_treasury,
           updated_at = NOW()
     WHERE id = v_fund_club;
    PERFORM set_config('app.ledger_autoskip_clubs', v_skip, true);
  END IF;

  SELECT ts.stack
    INTO v_new_stack
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL;

  IF v_from_treasury > 0 THEN
    INSERT INTO public.chip_transactions (
      id,
      club_id,
      from_user_id,
      to_user_id,
      amount,
      transaction_type,
      notes,
      balance_after,
      created_at
    ) VALUES (
      gen_random_uuid(),
      v_fund_club,
      NULL,
      p_user_id,
      v_from_treasury,
      'horse_treasury_funding',
      CASE WHEN v_from_wallet > 0
           THEN 'Horse rebuy shortfall funded from club treasury (wallet paid '
                || v_from_wallet::text || ')'
           ELSE 'Horse buy-in/rebuy funded from club treasury' END,
      v_treasury - v_from_treasury,
      NOW()
    );

    BEGIN
      INSERT INTO public.chip_ledger (
        performed_by,
        from_type,
        from_entity_id,
        to_type,
        to_entity_id,
        amount,
        category,
        club_id,
        table_id,
        description,
        idempotency_key,
        metadata
      ) VALUES (
        COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
        'club_treasury',
        v_fund_club,
        'table_stack',
        p_table_id,
        v_from_treasury,
        'horse_funding',
        v_fund_club,
        p_table_id,
        'Buy-in/rebuy shortfall funded from club treasury (fn_horse_fund_from_treasury) for '
          || p_user_id::text,
        CASE
          WHEN p_op_id IS NULL THEN NULL
          ELSE 'horse_fund:' || p_op_id::text
        END,
        jsonb_build_object(
          'user_id', p_user_id,
          'op_id', p_op_id,
          'door', 'fn_horse_fund_from_treasury',
          'table_club_id', v_club_id,
          'new_stack', v_new_stack,
          'treasury_after', v_treasury - v_from_treasury,
          'requested_amount', p_amount,
          'wallet_amount', v_from_wallet
        )
      ) RETURNING id INTO v_original_ledger;
      PERFORM public.fn_cash_record_original_funding('horse_funding',p_op_id::text,p_user_id,p_table_id,
        v_original_ledger,NULL,v_fund_club,v_from_treasury,v_treasury-v_from_treasury,NULL);
    EXCEPTION WHEN OTHERS THEN
      -- A journal failure aborts the entire chip movement. Bare RAISE preserves
      -- the original SQLSTATE, DETAIL, HINT and context for the caller's retry.
      RAISE;
    END;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'new_stack', v_new_stack,
    'treasury_after', CASE WHEN v_from_treasury > 0 THEN v_treasury - v_from_treasury END,
    'op_id', p_op_id,
    'table_id', p_table_id,
    'user_id', p_user_id,
    'club_id', v_club_id,
    'treasury_club_id', v_fund_club,
    'amount', p_amount,
    'wallet_amount', v_from_wallet,
    'treasury_amount', v_from_treasury,
    'wallet_after', v_wallet_after
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid, uuid, numeric, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_horse_fund_from_treasury_before_maintenance_gate
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_horse_fund_from_treasury_before_maintenance_gate(NULL, NULL, 0, NULL);
  IF v_res->>'success' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'unexpected probe response: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
