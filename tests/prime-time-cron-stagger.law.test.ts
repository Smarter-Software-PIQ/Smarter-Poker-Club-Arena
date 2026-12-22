/**
 * PRIME-TIME DAILY CRON STAGGER LAW (2026-12-22, incident 4345e404).
 *
 * Ensures `tourney_payout_sweep_detect_daily` stays scheduled at off-peak
 * `11 6 * * *` (06:11 UTC) rather than `31 2 * * *` (02:31 UTC, 1 minute after
 * Prime Time Free Buy launches on top of Nightly 35K).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const MIGRATION_PATH = resolve(
  REPO_ROOT,
  'supabase/migrations/20261222055500_stagger_daily_tourney_payout_sweep_off_prime_time.sql'
);

describe('Prime-Time daily cron stagger law (incident 4345e404)', () => {
  it('moves tourney_payout_sweep_detect_daily to off-peak 11 6 * * * with pg_cron existence guard and live-proof', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    expect(sql).toContain(
      "-- @live-proof: (SELECT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'tourney_payout_sweep_detect_daily' AND schedule = '11 6 * * *' AND active))"
    );
    expect(sql).toContain("WHERE n.nspname = 'cron'");
    expect(sql).toContain("AND p.proname = 'alter_job'");
    expect(sql).toContain("WHERE jobname = 'tourney_payout_sweep_detect_daily'");
    expect(sql).toContain("PERFORM cron.alter_job(v_jobid, schedule := '11 6 * * *');");
  });
});
