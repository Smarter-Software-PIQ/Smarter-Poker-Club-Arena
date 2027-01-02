import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';

const ROOT = resolve(__dirname, '..');
const MIG_PATH = resolve(
  ROOT,
  'supabase/migrations/20270102062000_kings_club_payout_retry_expiry_and_preflight.sql'
);
const AUDIT_MIG_PATH = resolve(
  ROOT,
  'supabase/migrations/20270102081500_kings_club_preflight_tz_and_late_offer_guard.sql'
);
const WATCHER_PATH = resolve(ROOT, 'scripts/ops/lead-watcher/lead_watcher.py');

describe('KINGS CLUB payout hardening suite laws', () => {
  const migSql = readFileSync(MIG_PATH, 'utf8');
  const auditSql = readFileSync(AUDIT_MIG_PATH, 'utf8');
  const watcherPy = readFileSync(WATCHER_PATH, 'utf8');

  it('classifies migrations 20270102062000 and 20270102081500 as non-engine migrations', () => {
    expect(isNonEngineMigration(migSql)).toBe(true);
    expect(isNonEngineMigration(auditSql)).toBe(true);
  });

  it('reads authoritative union_wallets.promo_wallet and never legacy unions.promo_wallet', () => {
    expect(migSql).toContain('FROM public.union_wallets');
    expect(auditSql).toContain('FROM public.union_wallets');
    expect(migSql).not.toMatch(/FROM\s+public\.unions\b[\s\S]{0,120}promo_wallet/i);
    expect(auditSql).not.toMatch(/FROM\s+public\.unions\b[\s\S]{0,120}promo_wallet/i);
  });

  it('defines stale-offer expiry, failed-award retry, preflight telemetry, America/Chicago cap window, and late-offer guard trigger', () => {
    expect(migSql).toContain('smarter_private.fn_expire_stale_pending_ad_offers');
    expect(migSql).toContain('smarter_private.fn_reconcile_verified_signup_bonuses');
    expect(migSql).toContain('public.fn_kings_club_payout_preflight');
    expect(migSql).toContain('stale_unverified_expired');
    expect(migSql).toContain('retried_failed');
    expect(migSql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_kings_club_payout_preflight() FROM PUBLIC, anon, authenticated'
    );
    expect(auditSql).toContain("AT TIME ZONE 'America/Chicago'");
    expect(auditSql).toContain('trg_guard_late_pending_ad_offer');
  });

  it('lead_watcher.py surfaces stalledBreakdown, sends ALL CLEAR recovery, warns on preflight issues, and contains no hardcoded secrets', () => {
    expect(watcherPy).toContain('stalledBreakdown');
    expect(watcherPy).toContain('KINGS CLUB AUTO-PAYOUT QUEUE RECOVERED');
    expect(watcherPy).toContain('funnel_payout_stall_active');
    expect(watcherPy).toContain('dailyCapUtilizationPct');
    expect(watcherPy).toContain('reconcileCronStatus');
    expect(watcherPy).not.toMatch(
      /(sk_live|sk_test|EAA[A-Za-z0-9]{20}|re_[A-Za-z0-9]{20}|ghp_|github_pat_|sbp_|eyJhbGciOi)/
    );
  });
});
