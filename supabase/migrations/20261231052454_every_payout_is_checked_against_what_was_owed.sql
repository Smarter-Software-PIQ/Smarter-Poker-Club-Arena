-- 20261231052454_every_payout_is_checked_against_what_was_owed.sql
-- EVERY PAYOUT IS CHECKED AGAINST WHAT WAS OWED (2026-12-31).
-- Errors were planted in a copy of production's schema after its own functions had
-- paid jackpots, Lightning hands and a whole rakeback week. No scheduled check
-- reported a jackpot share or a rakeback payment that was a cent short, sent to the
-- wrong player, sent twice or never sent, nor a Lightning pot given to the wrong
-- seat: each leaves every total right, and the checks compared totals.
-- Three reads now compare each payment with the record of who was owed it, inside
-- the hourly conservation sweep; no job is added. Read against production before
-- installing they report nothing: 45 jackpots with 299 shares since November 1,
-- 5,213 Lightning stacks over twelve days, and the last rakeback week (1,225 player
-- payouts), in 18 ms and 37 ms.
-- @replaces-md5: public.fn_ca_conservation_sweep()=c71291c2adb632febdace247f97b9c1e
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_jackpot_payout_check(integer)'::regprocedure)) = '3cfc8bf0a9ada8a3b1c206eeb53e62f6' AND md5(pg_get_functiondef('public.fn_ca_lightning_stack_check(integer)'::regprocedure)) = 'a835bda411e7d0ac1d83d2b79a2fafe0' AND md5(pg_get_functiondef('public.fn_ca_weekly_payout_check(integer)'::regprocedure)) = '4d8ed7e27168268642e702f9380e0761' AND md5(pg_get_functiondef('public.fn_ca_conservation_sweep()'::regprocedure)) = '09295d74ce2fee8d4a332a3de465f0fc'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_jackpot_payout_check(p_days integer DEFAULT 7)
 RETURNS TABLE(payout_id uuid, user_id uuid, problem text, owed numeric, found numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  /* EVERY JACKPOT SHARE IS CHECKED AGAINST WHAT WAS OWED (2026-12-31).
     bbj_payouts names the hand, the two players and the three shares. The main
     jackpot stores the player who lost the hand in winner_user_id, and the mini
     in loser_user_id; both pay that player loser_share. */
  WITH p AS MATERIALIZED (
    SELECT b.id, b.pool_id, b.table_id, b.hand_number, b.hand_id, b.kind, b.total_amount, b.loser_share, b.winner_share,
           b.table_share, b.table_player_count,
           CASE WHEN b.kind = 'mini' THEN b.loser_user_id ELSE b.winner_user_id END AS lost,
           CASE WHEN b.kind = 'mini' THEN b.winner_user_id ELSE b.loser_user_id END AS won
      FROM public.bbj_payouts b
     WHERE b.created_at > now() - make_interval(days => p_days)
  ), r AS MATERIALIZED (
    SELECT p.id, x.user_id, x.amount, x.created_at, false AS kept,
           o.source IS NOT DISTINCT FROM 'committed_wallet_credit' AS to_wallet
      FROM p JOIN public.bbj_payout_recipients x ON x.payout_id = p.id
      LEFT JOIN public.bbj_recipient_reporting_owners o ON o.payout_id = p.id AND o.user_id = x.user_id
    UNION ALL
    SELECT p.id, u.user_id, u.amount, u.created_at, true, false
      FROM p JOIN public.bbj_unclaimed_shares u ON u.payout_id = p.id AND u.paid_at IS NULL
  )
  SELECT p.id, NULL::uuid, 'the shares paid and kept do not add up to the jackpot', p.total_amount, s.total
    FROM p CROSS JOIN LATERAL (SELECT COALESCE(sum(r.amount), 0) AS total, count(*) AS people FROM r WHERE r.id = p.id) s
   WHERE s.total <> p.total_amount OR s.people <> p.table_player_count + 2
      OR p.loser_share + p.winner_share + p.table_share <> p.total_amount
  UNION ALL
  SELECT p.id, r.user_id, 'a share is not the one this player was owed', due.amount, r.amount
    FROM p JOIN r ON r.id = p.id
    CROSS JOIN LATERAL (SELECT CASE r.user_id WHEN p.lost THEN p.loser_share WHEN p.won THEN p.winner_share
             ELSE round(p.table_share / NULLIF(p.table_player_count, 0), 2) END AS amount) due
   WHERE r.amount IS DISTINCT FROM due.amount
  UNION ALL
  SELECT p.id, r.user_id, 'a share went to somebody who was not dealt in', 0::numeric, r.amount
    FROM p JOIN r ON r.id = p.id
    JOIN public.hand_history h ON h.id = p.hand_id AND jsonb_typeof(h.players) = 'array'
   WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(h.players) d WHERE d->>'userId' = r.user_id::text)
  UNION ALL
  -- Read by player, so a second credit under any key is seen as well as a missing one.
  SELECT NULL::uuid, w.user_id, 'the wallet credits are not the shares recorded', w.owed, l.found
    FROM (SELECT r.user_id, sum(r.amount) AS owed, min(r.created_at) AS since FROM r WHERE r.to_wallet GROUP BY r.user_id) w
    CROSS JOIN LATERAL (SELECT COALESCE(sum(l.amount), 0) AS found FROM public.chip_ledger l
                         WHERE l.to_entity_id = w.user_id AND l.created_at >= w.since AND l.to_type = 'player_wallet'
                           AND l.category = 'bbj_payout' AND l.from_type = 'table_stack') l
   WHERE l.found <> w.owed
  UNION ALL
  SELECT p.id, NULL::uuid, 'the jackpot bank was not charged what was paid', p.total_amount, l.amount
    FROM p LEFT JOIN public.chip_ledger l ON l.idempotency_key = CASE WHEN p.kind = 'mini'
           THEN 'bbj_mini:' || p.pool_id || ':' || p.table_id || ':' || p.hand_number ELSE 'bbj_payout:' || p.id END
   WHERE l.amount IS DISTINCT FROM p.total_amount;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_lightning_stack_check(p_hours integer DEFAULT 3)
 RETURNS TABLE(pool_session_id uuid, player_id uuid, problem text, owed numeric, found numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  /* A LIGHTNING STACK IS WHAT ITS HANDS MADE IT (2026-12-31): the chips a
     player brought, plus every hand's result, plus every chip added at this
     game's tables while playing. A pot given to the wrong seat keeps the total
     right, so nothing that adds up whole tables can see it. */
  WITH s AS MATERIALIZED (
    SELECT ps.id, ps.player_id, ps.cluster_id, ps.entered_at, COALESCE(ps.exited_at, now()) AS until,
           ps.starting_stack + ps.net_result AS played,
           CASE WHEN ps.exited_at IS NULL THEN seat.stack ELSE ps.ending_stack END AS stack
      FROM public.lightning_pool_session ps
      LEFT JOIN public.table_seats seat ON ps.exited_at IS NULL AND seat.id = ps.anchor_seat_id
                                       AND seat.user_id = ps.player_id AND seat.left_at IS NULL
     WHERE ps.exited_at IS NULL OR ps.exited_at > now() - make_interval(hours => p_hours)
  )
  SELECT s.id, s.player_id, 'a Lightning stack is not what its hands made it', s.played + a.added, s.stack
    FROM s CROSS JOIN LATERAL (
      SELECT COALESCE(sum(l.amount), 0) AS added
        FROM public.chip_ledger l JOIN public.tables t ON t.id = l.to_entity_id AND t.cluster_id = s.cluster_id
       WHERE l.from_entity_id = s.player_id AND l.created_at > s.entered_at AND l.created_at <= s.until
         AND l.from_type = 'player_wallet' AND l.to_type = 'table_stack') a
   WHERE s.stack IS NOT NULL AND s.stack <> s.played + a.added;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_weekly_payout_check(p_days integer DEFAULT 8)
 RETURNS TABLE(scope_id uuid, club_id uuid, payee uuid, problem text, owed numeric, found numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  /* THE MONDAY PAYOUT IS CHECKED AGAINST THE PLANS IT WAS PAID FROM
     (2026-12-31): round 1 against the certified earned plan, round 2 against
     the published agent plan, round 3 against each player's certificate. A
     week is read once it has its final receipt, never while it is being paid. */
  WITH weeks AS MATERIALIZED (
    SELECT r.scope_kind, r.scope_id, r.period_start, r.period_end, r.recorded_at
      FROM smarter_private.weekly_payout_financial_receipts r
     WHERE r.recorded_at > now() - make_interval(days => p_days)
  ), since AS (SELECT COALESCE(min(weeks.period_end), now()) AS at FROM weeks
  ), legs AS MATERIALIZED (
    SELECT l.id, l.club_id, l.category, l.from_type, l.from_entity_id, l.to_type, l.to_entity_id, l.amount, l.metadata, l.union_id
      FROM public.chip_ledger l
     WHERE l.category IN ('rakeback', 'commission') AND l.club_id IN (SELECT c.id FROM public.clubs c)
       AND l.created_at >= (SELECT since.at FROM since) AND l.metadata ? 'period_end'
  ), r1 AS (
    SELECT r.scope_id, r.period_end, (b->>'club_id')::uuid AS club, sum((b->>'payout')::numeric) AS owed
      FROM weeks r JOIN public.accounting_close_certificates c ON c.kind = 'earned_plan' AND c.union_id = r.scope_id
                                                              AND c.period_start = r.period_start AND c.period_end = r.period_end
      CROSS JOIN LATERAL jsonb_array_elements(c.value->'basis_detail') b
     WHERE r.scope_kind = 'union' GROUP BY 1, 2, 3
  ), r1_paid AS (
    SELECT l.union_id AS scope_id, (l.metadata->>'period_end')::timestamptz AS period_end, l.to_entity_id AS club, sum(l.amount) AS found
      FROM legs l WHERE l.category = 'rakeback' AND l.from_type = 'union_wallet' AND l.to_type = 'club_treasury' GROUP BY 1, 2, 3
  ), r2 AS (
    SELECT r.scope_id, r.period_end, (e->>'club_id')::uuid AS club, COALESCE(e->>'payer_user', e->>'club_id')::uuid AS payer,
           (e->>'payee_user')::uuid AS payee, sum((e->>'amount')::numeric) AS owed
      FROM weeks r JOIN smarter_private.weekly_agent_payout_plans a ON (a.scope_kind, a.scope_id, a.period_start, a.period_end)
                                                                      = (r.scope_kind, r.scope_id, r.period_start, r.period_end)
      CROSS JOIN LATERAL jsonb_array_elements(a.edges) e
     WHERE a.verified GROUP BY 1, 2, 3, 4, 5
  ), r2_paid AS (
    SELECT (l.metadata->>'accounting_scope_id')::uuid AS scope_id, (l.metadata->>'period_end')::timestamptz AS period_end, l.club_id AS club,
           l.from_entity_id AS payer, l.to_entity_id AS payee, sum(l.amount - COALESCE((l.metadata->>'rakeback_funding')::numeric, 0)) AS found
      FROM legs l WHERE l.category = 'commission' GROUP BY 1, 2, 3, 4, 5
  ), r3 AS (
    SELECT p.id, p.club_id AS club, p.user_id, p.payout_amount,
           (SELECT c.rakeback_amount FROM public.accounting_rakeback_period_calculations c
             WHERE c.period_id = p.rakeback_period_id ORDER BY c.id DESC LIMIT 1) AS certified
      FROM public.rakeback_period_payouts p
     WHERE p.status = 'paid' AND p.paid_at >= (SELECT since.at FROM since)
  ), r3_paid AS (
    SELECT (l.metadata->>'payout_id')::uuid AS id, l.club_id AS club, l.to_entity_id AS user_id, sum(l.amount) AS found
      FROM legs l WHERE l.category = 'rakeback' AND l.metadata ? 'payout_id' GROUP BY 1, 2, 3
  )
  SELECT COALESCE(r1.scope_id, r1_paid.scope_id), COALESCE(r1.club, r1_paid.club), NULL::uuid,
         'a club was not paid what the union''s plan owed it', COALESCE(r1.owed, 0), COALESCE(r1_paid.found, 0)
    FROM r1 FULL JOIN r1_paid ON r1_paid.scope_id = r1.scope_id AND r1_paid.period_end = r1.period_end AND r1_paid.club = r1.club
   WHERE COALESCE(r1.owed, 0) <> COALESCE(r1_paid.found, 0)
     AND EXISTS (SELECT 1 FROM r1 k WHERE k.scope_id = COALESCE(r1.scope_id, r1_paid.scope_id) AND k.period_end = COALESCE(r1.period_end, r1_paid.period_end))
  UNION ALL
  -- A club owner's own commission stays in the club bank and has no leg.
  SELECT COALESCE(r2.scope_id, r2_paid.scope_id), COALESCE(r2.club, r2_paid.club), COALESCE(r2.payee, r2_paid.payee),
         'an agent was not paid the commission planned', COALESCE(r2.owed, 0), COALESCE(r2_paid.found, 0)
    FROM r2 FULL JOIN r2_paid ON r2_paid.scope_id = r2.scope_id AND r2_paid.period_end = r2.period_end AND r2_paid.club = r2.club
                             AND r2_paid.payer = r2.payer AND r2_paid.payee = r2.payee
   WHERE COALESCE(r2.owed, 0) <> COALESCE(r2_paid.found, 0)
     AND EXISTS (SELECT 1 FROM r2 k WHERE k.scope_id = COALESCE(r2.scope_id, r2_paid.scope_id) AND k.period_end = COALESCE(r2.period_end, r2_paid.period_end))
     AND NOT (r2_paid.payee IS NULL AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = r2.club AND c.owner_id = r2.payee))
  UNION ALL
  SELECT NULL::uuid, COALESCE(r3.club, r3_paid.club), COALESCE(r3.user_id, r3_paid.user_id),
         'a player was not paid the rakeback certified', COALESCE(r3.certified, 0), COALESCE(r3_paid.found, 0)
    FROM r3 FULL JOIN r3_paid ON r3_paid.id = r3.id AND r3_paid.club = r3.club AND r3_paid.user_id = r3.user_id
   WHERE (COALESCE(r3.certified, 0) <> COALESCE(r3_paid.found, 0) OR r3.payout_amount IS DISTINCT FROM r3.certified);
$function$;

ALTER FUNCTION public.fn_ca_jackpot_payout_check(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_jackpot_payout_check(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_jackpot_payout_check(integer) TO service_role;
ALTER FUNCTION public.fn_ca_lightning_stack_check(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_lightning_stack_check(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_lightning_stack_check(integer) TO service_role;
ALTER FUNCTION public.fn_ca_weekly_payout_check(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_weekly_payout_check(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_weekly_payout_check(integer) TO service_role;

DO $sweep$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_conservation_sweep()'::regprocedure)) <> 'c71291c2adb632febdace247f97b9c1e' THEN
    RAISE EXCEPTION 'PAYOUT_CHECKS_SWEEP_PREIMAGE_MISMATCH';
  END IF;
END $sweep$;

-- Restated whole. New: the three entries under WHAT A PAYOUT OWED, and OFFSET 0 on
-- two entries whose function ran once per mention of its answer instead of once.
CREATE OR REPLACE FUNCTION public.fn_ca_conservation_sweep()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c record; v_n bigint; v_rows jsonb; v_verdict jsonb;
  v_found int := 0; v_failed int := 0; v_ran int := 0;
BEGIN
  /* EACH LEDGER LEG IS READ ONCE (20261022162545). The member drift and the
     jackpot books re-summed every leg since their baselines each hour (3.65M
     and 7.1M legs). The sums of legs older than every open transaction cannot
     change (the journal is append-only), so they are kept and advanced here;
     the checks add only the legs after them. */
  BEGIN
    PERFORM public.fn_ca_ledger_audit_checkpoint_advance();
  EXCEPTION WHEN OTHERS THEN
    v_failed := v_failed + 1;
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_conservation_sweep:fn_ca_ledger_audit_checkpoint_advance', 'unknown', 'warning',
      'sweepfail:fn_ca_ledger_audit_checkpoint_advance:' || CURRENT_DATE::text,
      0, NULL, NULL, 'ledger', 'fn_ca_ledger_audit_checkpoint_advance',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'the conservation checkpoint could not advance: ' || SQLERRM
        || ' - the checks still run and read the whole range',
      false, jsonb_build_object('sqlstate', SQLSTATE));
  END;

  FOR c IN
    SELECT * FROM (VALUES
      ('fn_chip_integrity_report',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_chip_integrity_report() where severity <> ''ok'' limit 20) t',
       'warning'),
      ('fn_settlement_conservation_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_settlement_conservation_check() limit 20) t',
       'critical'),
      ('fn_union_chip_integrity_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_union_chip_integrity_check() limit 20) t',
       'critical'),
      ('fn_union_money_path_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_union_money_path_check() limit 20) t',
       'warning'),
      ('fn_club_arena_global_wallet_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_club_arena_global_wallet_check() limit 20) t',
       'warning'),
      ('fn_tournament_chip_conservation_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_tournament_chip_conservation_check(0.01) limit 20) t',
       'warning'),
      ('fn_satellite_conservation_audit',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_satellite_conservation_audit(24) limit 20) t',
       'warning'),
      ('fn_tournament_prize_disbursement_audit',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_tournament_prize_disbursement_audit(24) limit 20) t',
       'warning'),
      /* ONE FINDING IS FILED ONCE (2026-10-15). fn_union_governance_check
         ends with UNION ALL SELECT * FROM fn_union_credit_risk_check(), so
         running both filed every credit-risk finding twice under two
         sources. The governance check carries those rows with their own
         invariant names. Migration 20261015030651. */
      ('fn_union_governance_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_union_governance_check() limit 20) t',
       'warning'),
      ('fn_union_house_club_stamp_check',
       'select v.n, case when v.n > 0 then jsonb_build_object(''unstamped_union_tables'', v.n) end from (select public.fn_union_house_club_stamp_check() as n offset 0) v',
       'warning'),
      ('fn_union_law_integrity_breaches',
       'select coalesce(jsonb_array_length(v.j),0), case when coalesce(jsonb_array_length(v.j),0) > 0 then v.j end from (select public.fn_union_law_integrity_breaches() as j offset 0) v',
       'critical'),
      ('fn_union_overload_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_union_overload_check() limit 20) t',
       'warning'),
      ('fn_rake_spec_self_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_rake_spec_self_check() limit 20) t',
       'warning'),
      ('fn_spin_ladder_drift_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_spin_ladder_drift_check(7) limit 20) t',
       'warning'),
      ('fn_ca_payout_rows_without_money',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_payout_rows_without_money(3) limit 20) t',
       'warning'),
      ('fn_ca_undeclared_leg_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_undeclared_leg_check(24) limit 20) t',
       'warning'),
      ('fn_ca_stranded_tournament_players',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_stranded_tournament_players() limit 20) t',
       'warning'),
      ('fn_ca_absent_tournament_players',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_absent_tournament_players(10) limit 20) t',
       'critical'),
      ('fn_ca_hand_commit_refusals',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_hand_commit_refusals(24) limit 20) t',
       'warning'),
      ('fn_ca_chip_store_coverage_gaps',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_chip_store_coverage_gaps() limit 20) t',
       'warning'),
      /* THE SILENCES (2026-09-12). Every check above this line measures an
         ERROR. The five below measure an ABSENCE, which is what five hours of
         zero hands actually looked like on the wire. */
      ('fn_ca_orphaned_running_tournaments',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_orphaned_running_tournaments(10) limit 20) t',
       'critical'),
      ('fn_ca_knockout_door_stalled',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_knockout_door_stalled(15) limit 20) t',
       'critical'),
      ('fn_ca_tables_that_cannot_deal',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_tables_that_cannot_deal(5) limit 20) t',
       'critical'),
      ('fn_ca_stranded_completing_tournaments',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_stranded_completing_tournaments(15) limit 20) t',
       'critical'),
      /* WHAT A PAYOUT OWED (2026-12-31). A share sent to the wrong player, or
         one cent short, leaves every total right; these three compare each
         payment with the record that says who was owed what. */
      ('fn_ca_jackpot_payout_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_jackpot_payout_check(7) limit 20) t',
       'critical'),
      ('fn_ca_lightning_stack_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_lightning_stack_check(3) limit 20) t',
       'critical'),
      ('fn_ca_weekly_payout_check',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_weekly_payout_check(8) limit 20) t',
       'critical'),
      ('fn_ca_rake_rollup_writer_silent',
       'select count(*), jsonb_agg(to_jsonb(t)) from (select * from public.fn_ca_rake_rollup_writer_silent(26) limit 20) t',
       'warning')
    ) v(check_name, q, sev)
  LOOP
    BEGIN
      v_ran := v_ran + 1;
      EXECUTE c.q INTO v_n, v_rows;
      IF COALESCE(v_n,0) > 0 THEN
        v_found := v_found + 1;
        PERFORM public.fn_ca_raise_drift_incident(
          'fn_ca_conservation_sweep:' || c.check_name, 'ledger_imbalance', c.sev,
          'sweep:' || c.check_name || ':' || CURRENT_DATE::text,
          0, NULL, v_n::numeric, 'ledger', c.check_name,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          c.check_name || ' returned ' || v_n || ' finding(s) - an invariant does not hold',
          false, jsonb_build_object('rows', v_rows, 'row_count', v_n)
            || CASE WHEN c.check_name='fn_union_governance_check' AND (
              v_rows @> '[{"invariant":"union_eco_not_recorded"}]'::jsonb
              OR EXISTS(SELECT 1 FROM public.ca_drift_incidents old
                WHERE old.source='fn_ca_conservation_sweep:fn_union_governance_check'
                  AND old.status<>'resolved' AND old.metadata ? 'eco_obligations')) THEN
              jsonb_build_object('eco_obligations',(
                SELECT COALESCE(jsonb_agg(DISTINCT obligation),'[]'::jsonb) FROM (
                  -- Exact obligations survive both message refresh and week rollover.
                  SELECT value AS obligation FROM public.ca_drift_incidents i
                  CROSS JOIN LATERAL jsonb_array_elements(CASE
                    WHEN jsonb_typeof(i.metadata->'eco_obligations')='array'
                    THEN i.metadata->'eco_obligations' ELSE '[]'::jsonb END)
                  WHERE i.source='fn_ca_conservation_sweep:fn_union_governance_check'
                    AND i.status<>'resolved'
                  UNION ALL
                  SELECT jsonb_build_object('union_id',un.id,
                    'period_start',public.fn_union_prev_week_start(),
                    'period_end',public.fn_union_week_start())
                  FROM public.unions un
                  WHERE v_rows @> '[{"invariant":"union_eco_not_recorded"}]'::jsonb
                    AND COALESCE((un.settings->>'eco_enabled')::boolean,false)
                    AND EXISTS(SELECT 1 FROM public.union_clubs uc WHERE uc.union_id=un.id)
                    AND NOT public.fn_ca_launch_accounting_waived('union',un.id,public.fn_union_week_start())
                    AND NOT EXISTS(SELECT 1 FROM public.union_eco_ledger e WHERE e.union_id=un.id
                      AND e.period_start=public.fn_union_prev_week_start() AND e.period_end=public.fn_union_week_start())
                    AND NOT public.fn_ca_governance_eco_proven(jsonb_build_object(
                      'eco_obligations',jsonb_build_array(jsonb_build_object(
                        'union_id',un.id,'period_start',public.fn_union_prev_week_start(),
                        'period_end',public.fn_union_week_start()))))
                    AND NOT (now()<public.fn_union_accounting_run_at(public.fn_union_week_start())
                      OR EXISTS(SELECT 1 FROM public.accounting_close_gates g
                        WHERE g.scope_kind='union' AND g.scope_id=un.id AND g.period_end=public.fn_union_week_start()
                          AND g.gate_until>now() AND NOT EXISTS(SELECT 1 FROM public.union_accounting_runs r
                            WHERE r.scope_kind='union' AND r.scope_id=un.id
                              AND r.period_start=g.period_start AND r.period_end=g.period_end))
                      OR EXISTS(SELECT 1 FROM public.union_accounting_runs r
                        WHERE r.scope_kind='union' AND r.scope_id=un.id
                          AND r.period_end=public.fn_union_week_start() AND r.status='running'))
                ) original_obligations)) ELSE '{}'::jsonb END);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      PERFORM public.fn_ca_raise_drift_incident(
        'fn_ca_conservation_sweep:' || c.check_name, 'unknown', 'warning',
        'sweepfail:' || c.check_name || ':' || CURRENT_DATE::text,
        0, NULL, NULL, 'ledger', c.check_name,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
        'check could not run: ' || SQLERRM
          || ' - a check that errors is as silent as one that never runs',
        false, jsonb_build_object('sqlstate', SQLSTATE));
    END;
  END LOOP;

  FOR c IN
    SELECT * FROM (VALUES
      ('fn_bbj_conservation_check',   'select public.fn_bbj_conservation_check()',   'healthy'),
      ('fn_bbj_promo_bank_check',     'select public.fn_bbj_promo_bank_check()',     'reconciles'),
      ('fn_settler_lag_check',        'select public.fn_settler_lag_check()',        'healthy'),
      ('fn_tournament_guarantee_check','select public.fn_tournament_guarantee_check(24)','__guarantee')
    ) v(check_name, q, health_key)
  LOOP
    BEGIN
      v_ran := v_ran + 1;
      EXECUTE c.q INTO v_verdict;

      IF (c.health_key = '__guarantee'
            AND (COALESCE((v_verdict->>'short_of_guarantee')::numeric,0) > 0
              OR COALESCE((v_verdict->>'paid_nothing')::numeric,0) > 0))
         OR (c.health_key <> '__guarantee'
            AND COALESCE((v_verdict->>c.health_key)::boolean, true) IS NOT TRUE)
      THEN
        v_found := v_found + 1;
        PERFORM public.fn_ca_raise_drift_incident(
          'fn_ca_conservation_sweep:' || c.check_name, 'ledger_imbalance', 'warning',
          'sweep:' || c.check_name || ':' || CURRENT_DATE::text,
          COALESCE((v_verdict->>'drift_from_baseline')::numeric,
                   (v_verdict->>'over_swept')::numeric,
                   (v_verdict->>'chips_short')::numeric, 0),
          NULL, NULL, 'ledger', c.check_name,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          c.check_name || ' reports a conservation failure',
          false, v_verdict);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      PERFORM public.fn_ca_raise_drift_incident(
        'fn_ca_conservation_sweep:' || c.check_name, 'unknown', 'warning',
        'sweepfail:' || c.check_name || ':' || CURRENT_DATE::text,
        0, NULL, NULL, 'ledger', c.check_name,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
        'check could not run: ' || SQLERRM,
        false, jsonb_build_object('sqlstate', SQLSTATE));
    END;
  END LOOP;

  INSERT INTO public.ca_detector_runs (detector, detail)
  VALUES ('fn_ca_conservation_sweep',
          jsonb_build_object('checks_run', v_ran, 'with_findings', v_found, 'errored', v_failed));

  RETURN jsonb_build_object('ok', true, 'checks_run', v_ran,
                            'with_findings', v_found, 'errored', v_failed);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_conservation_sweep() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_conservation_sweep() TO service_role;

-- @probe-for: public.fn_ca_jackpot_payout_check
-- @probe-for: public.fn_ca_lightning_stack_check
-- @probe-for: public.fn_ca_weekly_payout_check
-- @probe-exempt: public.fn_ca_conservation_sweep one run reads production for 33 to 42 seconds, past this file's 8 second limit; the three entries added to it run below
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_ca_jackpot_payout_check(7);
  PERFORM count(*) FROM public.fn_ca_lightning_stack_check(3);
  PERFORM count(*) FROM public.fn_ca_weekly_payout_check(8);
  IF position('fn_ca_weekly_payout_check(8)' IN pg_get_functiondef('public.fn_ca_conservation_sweep()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'PAYOUT_CHECKS_NOT_IN_THE_SWEEP';
  END IF;
END $probe$;

COMMIT;
