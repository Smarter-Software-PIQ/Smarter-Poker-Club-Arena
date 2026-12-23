import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20261223042105_daily_digest_vip_revenue_hardening_suite.sql'
);

describe('daily digest VIP & revenue hardening suite migration', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('declares live-proof, bounded install timeouts, and probe exemptions without live-table ALTER TABLE locks', () => {
    expect(sql).toContain('-- @live-proof:');
    expect(sql).toContain("SET LOCAL lock_timeout = '3s'");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s'");
    expect(sql).toContain('-- @probe-exempt: public.fn_sp_daily_metrics_compute');
    expect(sql).toContain('-- @probe-exempt: public.fn_sp_daily_digest');
    expect(sql).not.toMatch(/\bALTER\s+TABLE\b/i);
  });

  it('excludes test/fixture accounts via sp_real_humans and tracks all VIP and Commander metrics', () => {
    expect(sql).toContain('smarter_private.sp_real_humans');
    expect(sql).toContain("'vip_test_excluded'");
    expect(sql).toContain("'vip_active_breakdown'");
    expect(sql).toContain("'vip_upcoming_7d'");
    expect(sql).toContain("'vip_past_due'");
    expect(sql).toContain("'vip_payment_failed_events'");
    expect(sql).toContain("'vip_renewal_rewards_open'");
    expect(sql).toContain("'vip_promo_conversion'");
    expect(sql).toContain("'commander_subscriptions'");
  });

  it('adds weekly and monthly VIP rollups to fn_sp_daily_digest and preserves max_degraded_run', () => {
    expect(sql).toContain("'vip_new_count'");
    expect(sql).toContain("'vip_renewals_count'");
    expect(sql).toContain("strpos(v_m, 'max_degraded_run') = 0");
  });
});
