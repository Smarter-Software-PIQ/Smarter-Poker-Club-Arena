import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20261222151700_daily_digest_actual_vip_revenue_and_renewals.sql'
);

describe('daily digest actual VIP revenue and renewals migration', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('declares a live-proof query and bounded transaction timeouts', () => {
    expect(sql).toContain('-- @live-proof:');
    expect(sql).toContain("SET LOCAL lock_timeout = '3s'");
    expect(sql).toContain("SET LOCAL statement_timeout = '15s'");
  });

  it('computes vip_new revenue from actual promo/comeback payment rather than list price', () => {
    expect(sql).toContain('LEFT JOIN public.vip_signup_promo_awards pa');
    expect(sql).toContain(
      'WHEN pa.stripe_subscription_id IS NOT NULL THEN pa.amount_paid_cents / 100.0'
    );
    expect(sql).toContain('LEFT JOIN public.vip_comeback_redemptions cb');
    expect(sql).toContain('WHEN cb.stripe_subscription_id IS NOT NULL THEN 10.00');
    expect(sql).toContain("'promo_count'");
    expect(sql).toContain("'comeback_count'");
  });

  it('adds vip_renewals from vip_renewal_promo_awards and includes it in revenue_usd', () => {
    expect(sql).toContain("'vip_renewals'");
    expect(sql).toContain('FROM public.vip_renewal_promo_awards r');
    expect(sql).toContain("(sv#>>'{vip_renewals,usd}')::numeric");
  });

  it('is idempotent and backfills only sales on snapshots from 2026-12-14 onward', () => {
    expect(sql).toContain("IF strpos(s, '''vip_renewals''') = 0 THEN");
    expect(sql).toContain("WHERE day >= DATE '2026-12-14'");
    expect(sql).toContain("jsonb_set(metrics, '{sales}', v_sales, true)");
  });
});
