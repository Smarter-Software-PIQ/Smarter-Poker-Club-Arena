/**
 * LAW: a five-minute break never turns into ten because promo grants grew.
 *
 * 2026-12-24 22:00Z: every table stood still for 632 seconds instead of 300.
 * The thaw moves each open promo grant's expiry forward before it may release.
 * It took 200 a call, about one call a second, and may start 90 seconds before
 * the end; 16,519 grants need 83 calls. It missed the release by about four
 * seconds and was charged another 336. Nothing reported it.
 *
 * Migration 20261224221038 takes 2,000 a call and marks receipts by exact key.
 * The behaviour is proved on PostgreSQL by scripts/ci/test-promo-expiry-thaw.py;
 * this file keeps the pieces connected.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
const MIGRATION = '20261224221038_the_thaw_credits_promo_expiries_in_batches_that_finish_on_ti.sql';
const WORKER = 'fn_credit_maintenance_thaw_targets';
const BATCH = "WHEN v_step = 'promo_expires_at' THEN 2000";

describe('a five-minute break never turns into ten', () => {
  it('credits promo expiries 2,000 a call and marks receipts by exact key', () => {
    const sql = read(`supabase/migrations/${MIGRATION}`);
    expect(sql).toContain(BATCH);
    expect(sql).toContain('x.target_id = ANY (ARRAY(SELECT d.target_id FROM due d))');
    // Swapping the worker under a running break is refused.
    expect(sql).toContain('PROMO_BATCH_REQUIRES_QUIESCENT_CUTOVER');
  });

  it('no later migration rewrites the worker back to a small promo batch', () => {
    const rewrites = readdirSync(join(ROOT, 'supabase/migrations'))
      .filter((name) => name > MIGRATION && name.endsWith('.sql'))
      .filter((name) =>
        new RegExp(`CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+(public\\.)?${WORKER}\\b`, 'i').test(
          read(`supabase/migrations/${name}`)
        )
      );
    for (const name of rewrites) expect(read(`supabase/migrations/${name}`), name).toContain(BATCH);
  });

  it('the PostgreSQL proof covers the crowded thaw and runs in the required promo check', () => {
    const proof = read('scripts/ci/test-promo-expiry-thaw.py');
    expect(proof).toContain(MIGRATION);
    expect(proof).toContain('crowded(16519, 215)');
    expect(proof).toContain('crowded(50000, 215)');
    expect(read('.github/workflows/promo-play-through.yml')).toContain(
      'python3 -B scripts/ci/test-promo-expiry-thaw.py'
    );
  });

  it('a break that runs long raises an alert the break itself cannot mute', () => {
    const rules = read('infra/monitoring/alert-rules.yml');
    const rule = rules.slice(rules.indexOf('- alert: PlatformFreezeRanLong'));
    expect(rule.split('\n')[1].trim()).toBe(
      'expr: max(min_over_time(poker_maintenance_break_active[9m])) == 1'
    );
  });
});
