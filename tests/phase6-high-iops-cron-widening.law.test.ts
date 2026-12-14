/**
 * PHASE 6 SUPABASE READ-IOPS REDUCTION: HIGH-IOPS PRUNER & SWEEP CRON WIDENING LAW
 *
 * Ensures migration 20261211182440_phase6_widen_high_iops_pruner_and_sweep_cron_schedules.sql:
 *  1. Passes naming, single-transaction, cost, probe, zero-new-cron, bounded-delete,
 *     banned-dash, lock_timeout, statement_timeout, and -- @live-proof: laws.
 *  2. Uses cron.alter_job (preserving active pg_cron job count; zero cron.schedule /
 *     cron.unschedule calls) guarded by to_regclass('cron.job') IS NOT NULL and
 *     active IS TRUE.
 *  3. Widens exactly the three target high-IOPS jobs to their staggered schedules:
 *     - sp_prune_hand_history_10m -> '30 seconds'
 *     - ca-promo-profit-hourly-sweep -> '4-59/10 * * * *'
 *     - ca-hand-fact-projection-receipts-retention -> '2-57/5 * * * *'
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { scheduledJobs } from '../scripts/ci/check-no-new-band-aids.mjs';
import { findUnboundedCronDeleteViolations } from '../scripts/ci/check-cron-deletes-are-bounded.mjs';
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { namingProblems } from '../scripts/ci/check-new-migration-version-collisions.mjs';

const ROOT = resolve(__dirname, '..');
const MIGRATION_NAME = '20261211182440_phase6_widen_high_iops_pruner_and_sweep_cron_schedules.sql';
const MIGRATION_PATH = resolve(ROOT, 'supabase/migrations', MIGRATION_NAME);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('Phase 6 high-IOPS pruner and sweep pg_cron schedule widening', () => {
  it('obeys naming, transaction, cost, probe, zero-new-cron, bounded-delete, dash, and live-proof laws', () => {
    expect(namingProblems(MIGRATION_NAME)).toEqual([]);
    expect(migrationTransactionShape(MIGRATION_NAME, sql).ok).toBe(true);
    expect(migrationCostRisks(MIGRATION_NAME, sql)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);
    expect(scheduledJobs(sql).added).toEqual([]);
    expect(findUnboundedCronDeleteViolations(sql, MIGRATION_NAME)).toEqual([]);
    expect(findBannedDashLines(sql)).toEqual([]);
    expect(sql).toMatch(/^-- @live-proof: .+/m);
  });

  it('sets bounded lock_timeout and statement_timeout inside BEGIN...COMMIT with nothing after COMMIT', () => {
    expect(sql).toContain("SET LOCAL lock_timeout = '3s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(sql.trim()).toMatch(/COMMIT;$/);
  });

  it('widens the three target active jobs via cron.alter_job guarded by to_regclass(cron.job)', () => {
    expect(sql).toContain("to_regclass('cron.job') IS NOT NULL");
    expect(sql).toContain(
      "to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL"
    );
    expect(sql).toContain('j.active IS TRUE');
    expect(sql).toContain('PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);');
    expect(sql).not.toMatch(/\bcron\.schedule\s*\(/i);
    expect(sql).not.toMatch(/\bcron\.unschedule\s*\(/i);

    expect(sql).toMatch(/'sp_prune_hand_history_10m'\s*,\s*'30 seconds'/);
    expect(sql).toMatch(/'ca-promo-profit-hourly-sweep'\s*,\s*'4-59\/10 \* \* \* \*'/);
    expect(sql).toMatch(/'ca-hand-fact-projection-receipts-retention'\s*,\s*'2-57\/5 \* \* \* \*'/);
  });

  it('includes all three target schedules in the -- @live-proof: predicate', () => {
    const liveProofLine = sql.split('\n').find((line) => line.startsWith('-- @live-proof:'));
    expect(liveProofLine).toBeDefined();
    expect(liveProofLine).toContain("'sp_prune_hand_history_10m'");
    expect(liveProofLine).toContain("'30 seconds'");
    expect(liveProofLine).toContain("'ca-promo-profit-hourly-sweep'");
    expect(liveProofLine).toContain("'4-59/10 * * * *'");
    expect(liveProofLine).toContain("'ca-hand-fact-projection-receipts-retention'");
    expect(liveProofLine).toContain("'2-57/5 * * * *'");
  });
});
