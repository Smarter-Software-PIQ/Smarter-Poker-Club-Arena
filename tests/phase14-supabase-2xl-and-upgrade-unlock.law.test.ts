/**
 * PHASE 14 SUPABASE 2XL COMPUTE & POSTGRES 17.12 UPGRADE / DISK-SHRINK UNLOCK LAW
 *
 * Ensures migration 20261212204344_phase14_supabase_2xl_iops_cron_and_upgrade_unlock.sql:
 *  1. Passes naming, single-transaction, cost, probe, zero-new-cron, bounded-delete,
 *     banned-dash, lock_timeout, statement_timeout, and -- @live-proof: laws.
 *  2. Drops the two upgrade/disk-shrink blocker views (public.v_system_health_cron
 *     and ops.cron_health) and registers the schema-manifest tombstone fragment for
 *     v_system_health_cron.
 *  3. Guards and drops only the provably dead, unpinned public.idx_ca_union_rake_attr_basis
 *     index (~161 MiB) while never dropping the four pinned idx_scan=0 indexes.
 *  4. Staggers and widens all 24 verified active non-tournament pg_cron schedules
 *     via cron.alter_job (preserving active job count; zero cron.schedule /
 *     cron.unschedule calls) and includes all checks in -- @live-proof:.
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
const MIGRATION_NAME = '20261212204344_phase14_supabase_2xl_iops_cron_and_upgrade_unlock.sql';
const MIGRATION_PATH = resolve(ROOT, 'supabase/migrations', MIGRATION_NAME);
const sql = readFileSync(MIGRATION_PATH, 'utf8');
const sqlWithoutComments = sql.replace(/--[^\n]*/g, '');

const EXPECTED_CRON_SCHEDULES: ReadonlyArray<readonly [string, string]> = [
  ['daily-missions-outbox-minute-s1', '1-59/2 * * * *'],
  ['daily-missions-outbox-minute-s2', '0-58/2 * * * *'],
  ['daily-missions-outbox-minute-s3', '1-59/2 * * * *'],
  ['ca-horse-claim-due-minute', '1-59/2 * * * *'],
  ['ca-free-buy-funding-watch-15m', '1,31 * * * *'],
  ['ca-payout-guarantee-check-hourly', '29 * * * *'],
  ['ca-bust-backlog-page-2m', '1-59/2 * * * *'],
  ['reliability-controller-runbooks', '1-59/2 * * * *'],
  ['commander-test-week-auto-runner', '1-59/2 * * * *'],
  ['ca-cash-cluster-events-retention', '2-57/5 * * * *'],
  ['ca-bbj-threshold-notify-5m', '4-59/5 * * * *'],
  ['ca-union-treasury-log-5m', '1-56/5 * * * *'],
  ['cashout-overdue-owner-notify', '4-59/5 * * * *'],
  ['training_leaderboard_refresh_every_5m', '7-57/10 * * * *'],
  ['ca-rabbit-hunt-offers-prune', '3-53/10 * * * *'],
  ['ca-negative-balance-watch-10m', '6-56/10 * * * *'],
  ['ca-suspense-regression-15m', '8,23,38,53 * * * *'],
  ['home-game-reminders-6h-1h', '9,24,39,54 * * * *'],
  ['home-trending-refresh', '14,29,44,59 * * * *'],
  ['resolve-friend-challenges', '4,19,34,49 * * * *'],
  ['sp-announcement-award-15m', '6,21,36,51 * * * *'],
  ['sp-relaunch-award-15m', '12,27,42,57 * * * *'],
  ['pnm-locations-refresh', '19,49 * * * *'],
  ['prune_idempotency_keys', '31 * * * *'],
];

const PINNED_INDEXES_NOT_DROPPED = [
  'idx_rake_attributions_union_gap_record_player',
  'union_pnl_cash_outcomes_shape_gate_window',
  'idx_rake_records_union_gap_hand_window',
  'idx_managed_game_contract_versions_hash',
];

describe('Phase 14 Supabase 2XL compute and Postgres 17.12 upgrade unlock', () => {
  it('obeys naming, transaction, cost, probe, zero-new-cron, bounded-delete, dash, timeout, and live-proof laws', () => {
    expect(namingProblems(MIGRATION_NAME)).toEqual([]);
    expect(migrationTransactionShape(MIGRATION_NAME, sql).ok).toBe(true);
    expect(migrationCostRisks(MIGRATION_NAME, sql)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);
    expect(scheduledJobs(sql).added).toEqual([]);
    expect(findUnboundedCronDeleteViolations(sql, MIGRATION_NAME)).toEqual([]);
    expect(findBannedDashLines(sql)).toEqual([]);
    expect(sql).toMatch(/^-- @live-proof: .+/m);
    expect(sql).toContain("SET LOCAL lock_timeout = '3s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(sql.trim()).toMatch(/COMMIT;$/);
  });

  it('drops the two upgrade-blocking views and tombstones v_system_health_cron in schema-manifest.d', () => {
    expect(sqlWithoutComments).toContain('DROP VIEW IF EXISTS public.v_system_health_cron;');
    expect(sqlWithoutComments).toContain('DROP VIEW IF EXISTS ops.cron_health;');

    const manifestPath = resolve(
      ROOT,
      'scripts/ci/schema-manifest.d/phase14-supabase-2xl-and-upgrade-unlock.json'
    );
    const fragment = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      removedTables?: string[];
    };
    expect(fragment.removedTables).toEqual(['v_system_health_cron']);
  });

  it('guards and drops only idx_ca_union_rake_attr_basis and never drops pinned indexes', () => {
    expect(sqlWithoutComments).toContain("to_regclass('public.idx_ca_union_rake_attr_basis')");
    expect(sqlWithoutComments).toContain('s.idx_scan > 0');
    expect(sqlWithoutComments).toContain('pg_get_indexdef(v_target)');
    expect(sqlWithoutComments).toContain(
      'DROP INDEX IF EXISTS public.idx_ca_union_rake_attr_basis;'
    );

    for (const pinned of PINNED_INDEXES_NOT_DROPPED) {
      expect(sqlWithoutComments).not.toContain(pinned);
    }
  });

  it('staggers and widens all 24 active non-tournament pg_cron schedules via cron.alter_job', () => {
    expect(sqlWithoutComments).toContain("to_regclass('cron.job') IS NOT NULL");
    expect(sqlWithoutComments).toContain(
      "to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL"
    );
    expect(sqlWithoutComments).toContain('j.active IS TRUE');
    expect(sqlWithoutComments).toContain(
      'PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);'
    );
    expect(sqlWithoutComments).not.toMatch(/\bcron\.schedule\s*\(/i);
    expect(sqlWithoutComments).not.toMatch(/\bcron\.unschedule\s*\(/i);

    const liveProofLine = sql.split('\n').find((line) => line.startsWith('-- @live-proof:'));
    expect(liveProofLine).toBeDefined();
    expect(liveProofLine).toContain("to_regclass('public.v_system_health_cron') IS NULL");
    expect(liveProofLine).toContain("to_regclass('ops.cron_health') IS NULL");
    expect(liveProofLine).toContain("to_regclass('public.idx_ca_union_rake_attr_basis') IS NULL");

    for (const [jobname, schedule] of EXPECTED_CRON_SCHEDULES) {
      const escapedJob = jobname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedSched = schedule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(sqlWithoutComments).toMatch(new RegExp(`'${escapedJob}'\\s*,\\s*'${escapedSched}'`));
      expect(liveProofLine).toContain(`'${jobname}','${schedule}'`);
    }
  });
});
