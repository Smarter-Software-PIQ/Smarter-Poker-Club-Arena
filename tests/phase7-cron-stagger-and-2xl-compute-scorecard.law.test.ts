/**
 * PHASE 7 DB CRON COLLISION STAGGER & 2XL COMPUTE READINESS SCORECARD LAW (2026-12-11)
 *
 * Ensures:
 *  1. Migration 20261211230423 passes naming, transaction shape, cost shape,
 *     function probe, zero-new-cron, bounded-delete, banned-dash, lock_timeout,
 *     and live-proof laws.
 *  2. Active non-tournament cron collision schedules are staggered via
 *     cron.alter_job guarded by to_regclass('cron.job') IS NOT NULL.
 *  3. public.fn_ops_db_headroom_scorecard(uuid) preserves all Phase 3 & Phase 4
 *     fields, operator authorization, redaction, anon revoke, and Law 10.5
 *     while adding 24h smarter_private.infra_metric_days 2XL compute readiness
 *     metrics without redacted JSONB keys.
 *  4. PlatformHeadroomCard in AdminDashboardPage renders the 2XL Compute Gate
 *     card cleanly with Title Case, zero forbidden terms, zero em/en dashes,
 *     and zero :hover.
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
const MIGRATION_NAME =
  '20261211230423_phase7_stagger_cron_collisions_and_2xl_compute_scorecard.sql';
const MIGRATION_PATH = resolve(ROOT, 'supabase/migrations', MIGRATION_NAME);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('Phase 7 DB cron collision stagger and 2XL compute readiness scorecard', () => {
  it('obeys naming, transaction, cost, probe, cron, bounded-delete, dash, timeout, and live-proof laws', () => {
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
  });

  it('staggers the four active non-tournament cron collision jobs via cron.alter_job', () => {
    expect(sql).toContain("IF to_regclass('cron.job') IS NOT NULL");
    expect(sql).toContain("('sp_prune_ca_settlements_10m', '13,43 * * * *')");
    expect(sql).toContain("('ca-stats-witness-audit-15m',  '21,51 * * * *')");
    expect(sql).toContain("('db-saturation-selftest',      '26 * * * *')");
    expect(sql).toContain("('prune-ca-hand-facts',         '41 * * * *')");
    expect(sql).toContain('AND j.active');
    expect(sql).toContain('PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);');
  });

  it('extends fn_ops_db_headroom_scorecard with 24h infra_metric_days 2XL compute gate under Law 10.5', () => {
    expect(sql).toContain('IF NOT public.fn_lightning_operator_may(p_club_id) THEN');
    expect(sql).toContain('RETURN public.fn_lightning_operator_redact(');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) FROM PUBLIC, anon;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) TO authenticated, service_role;'
    );

    const fnStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_ops_db_headroom_scorecard');
    const fnEnd = sql.indexOf('END $fn$;', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = sql.slice(fnStart, fnEnd);

    expect(fnBody.toLowerCase()).not.toContain('horse');
    expect(fnBody).toContain(
      "IF to_regclass('smarter_private.infra_metric_days') IS NOT NULL THEN"
    );
    expect(fnBody).toContain('FROM smarter_private.infra_metric_days');
    expect(fnBody).toContain('v_mem_peak <= 45');
    expect(fnBody).toContain('v_read_iops_peak <= 4800');
    expect(fnBody).toContain('v_conns_peak <= 90');

    for (const requiredKey of [
      'ready_for_2xl_connections',
      'active_connections',
      'idle_connections',
      'idle_in_transaction_connections',
      'longest_idle_in_txn_sec',
      'longest_active_query_sec',
      'waiting_on_locks_count',
      'total_connections',
      'max_connections',
      'cache_hit_pct',
      'cron_run_details_est_rows',
      'cron_run_details_bytes',
      'unused_large_indexes_count',
      'unused_large_indexes_bytes',
      'database_size_bytes',
      'bloat_and_txn_healthy',
      'infra_day',
      'mem_used_peak_pct',
      'swap_used_peak_mb',
      'read_iops_peak',
      'connections_peak',
      'fs_avail_gb_min',
      'ready_for_2xl_compute',
      'top_dead_tuple_tables',
      'unused_large_indexes',
    ]) {
      expect(fnBody).toContain(`'${requiredKey}'`);
    }

    const keyMatches = [...fnBody.matchAll(/'([a-z0-9_]+)'\s*,/g)].map((m) => m[1]);
    for (const key of keyMatches) {
      expect(key).not.toMatch(/(card|hole|deck|seed|shuffle)/i);
    }
  });

  it('renders the 2XL Compute Gate in PlatformHeadroomCard with Law 10.5 and UI hygiene', () => {
    const adminSrc = readFileSync(resolve(ROOT, 'src/pages/AdminDashboardPage.tsx'), 'utf8');
    const typesStart = adminSrc.indexOf('interface DbHeadroomMetrics');
    const nextSection = adminSrc.indexOf('function SettlementsTab', typesStart);
    expect(typesStart).toBeGreaterThan(-1);
    expect(nextSection).toBeGreaterThan(typesStart);
    const section = adminSrc.slice(typesStart, nextSection);

    for (const token of [
      'infra_day?:',
      'mem_used_peak_pct?:',
      'swap_used_peak_mb?:',
      'read_iops_peak?:',
      'connections_peak?:',
      'fs_avail_gb_min?:',
      'ready_for_2xl_compute?:',
      '2XL Compute Gate',
      'Ready For 2XL',
      'Hold On 4XL',
      'Peak Mem:',
      'Read IOPS:',
      'Peak Conns:',
    ]) {
      expect(section).toContain(token);
    }

    expect(section.toLowerCase()).not.toContain('horse');
    expect(section).not.toMatch(/[\u2013\u2014]/);
    expect(section).not.toContain(':hover');
  });
});
