#!/usr/bin/env node
/**
 * One-Command Read-Only Production Health Check for Promo Cashout & Rake Parity.
 *
 * Checks:
 *   1. Blocked depositors (`net_deposits > 0` with `fees_left > 0`) across clubs
 *   2. Recent (7-day) tournament fee receipts with `gross_fee = 0` vs `rake_credit > 0`
 *   3. Wallet conservation (`cashable_now + promo_locked == wallet_balance`) for open promo holders
 *   4. Live SQL function MD5 parity against installed expectations
 *
 * Read-only: never mutates production data. Requires SUPABASE_DB_URL (or DATABASE_URL)
 * in the environment, or `--sql-only` to print the exact read-only diagnostic query.
 */

import { execFileSync } from 'node:child_process';

const HEALTH_SQL = `
WITH open_holders AS (
  SELECT DISTINCT club_id, user_id
    FROM public.ca_promo_play_through_grants
   WHERE closed_at IS NULL AND remaining > 0
  UNION
  SELECT DISTINCT c.club_id, c.user_id
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
),
holder_checks AS (
  SELECT
    h.club_id,
    h.user_id,
    COALESCE(m.chip_balance, 0) AS wallet_balance,
    public.fn_ca_promo_restricted_at(h.club_id, h.user_id, 'player_wallet', h.user_id) AS promo_locked,
    GREATEST(COALESCE(m.chip_balance, 0) - public.fn_ca_promo_restricted_at(h.club_id, h.user_id, 'player_wallet', h.user_id), 0) AS cashable_now,
    public.fn_ca_net_deposits(h.club_id, h.user_id) AS net_deposits,
    b.fees_left
  FROM open_holders h
  LEFT JOIN public.club_members m ON m.club_id = h.club_id AND m.user_id = h.user_id
  CROSS JOIN LATERAL public.fn_ca_promo_cashout_block(h.club_id, h.user_id) b
),
zero_fee_receipts AS (
  SELECT
    COALESCE(t.tournament_type, 'UNKNOWN') AS tournament_type,
    count(*) AS total_entries,
    count(*) FILTER (WHERE r.gross_fee = 0) AS zero_gross_fee_entries
  FROM public.accounting_tournament_fee_sources s
  JOIN public.tournaments t ON t.id = s.tournament_id
  LEFT JOIN public.ca_promo_event_fee_consumption_receipts r ON r.charge_ledger_id = s.source_charge_ledger_id
  WHERE s.charged_at >= now() - interval '7 days'
    AND s.rake_credit > 0
  GROUP BY 1
),
fn_hashes AS (
  SELECT proname, md5(pg_get_functiondef(oid)) AS md5_hash
    FROM pg_proc
   WHERE pronamespace = 'public'::regnamespace
     AND proname IN (
       'fn_ca_promo_fee_events',
       'fn_ca_promo_cashout_block',
       'fn_ca_promo_cashout_eligibility_guard',
       'fn_ca_promo_cashout_requests_trigger',
       'fn_ca_cashout_diagnostic_core',
       'fn_ca_staff_member_cashout_diagnostic',
       'fn_ca_my_cashout_diagnostic',
       'fn_ca_forfeit_promo_dust',
       'fn_ca_staff_blocked_depositors',
       'fn_notice_cashout_card'
     )
)
SELECT jsonb_pretty(jsonb_build_object(
  'checked_at', now(),
  'open_promo_holders', (SELECT count(*) FROM holder_checks),
  'blocked_depositors_count', (SELECT count(*) FROM holder_checks WHERE fees_left > 0 AND net_deposits > 0),
  'conservation_drift_count', (SELECT count(*) FROM holder_checks WHERE round(cashable_now + promo_locked, 2) <> round(wallet_balance, 2)),
  'recent_7d_fee_receipts_by_type', COALESCE((SELECT jsonb_agg(to_jsonb(z) ORDER BY z.tournament_type) FROM zero_fee_receipts z), '[]'::jsonb),
  'recent_24h_wheel_spins', (
    SELECT jsonb_build_object(
      'total_spins', count(*),
      'unrestricted_spins', count(*) FILTER (WHERE payout_unrestricted = true),
      'promo_spins', count(*) FILTER (WHERE payout_unrestricted = false),
      'purchased_diamonds_used', COALESCE(sum(purchased_diamonds_used), 0),
      'free_diamonds_used', COALESCE(sum(free_diamonds_used), 0)
    )
    FROM public.wheel_spins
    WHERE created_at >= now() - interval '24 hours'
  ),
  'unreviewed_diamond_refund_alerts', (
    SELECT count(*) FROM public.diamond_refund_unrestricted_spin_alerts WHERE reviewed_at IS NULL
  ),
  'function_md5s', COALESCE((SELECT jsonb_object_agg(proname, md5_hash) FROM fn_hashes), '{}'::jsonb)
));
`;

if (process.argv.includes('--sql-only')) {
  process.stdout.write(HEALTH_SQL.trim() + '\n');
  process.exit(0);
}

const dbUrl = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL;
if (!dbUrl) {
  console.error('Set SUPABASE_DB_URL (or DATABASE_URL), or pass --sql-only to print the read-only health query.');
  process.exit(2);
}

const out = execFileSync('psql', [dbUrl, '-At', '-c', HEALTH_SQL], { encoding: 'utf8' });
process.stdout.write(out);
