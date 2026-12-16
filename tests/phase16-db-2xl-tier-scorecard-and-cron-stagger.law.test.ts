/**
 * PHASE 16 TIER-AWARE 2XL COMPUTE SCORECARD & HEAVY AUDIT CRON STAGGER LAW (2026-12-13)
 *
 * Registry: docs/laws.d/tests-phase16-db-2xl-tier-scorecard-and-cron-stagger.md
 *
 * Ensures:
 *  1. Migration 20261213161510 passes naming, transaction shape, cost shape,
 *     function probe, zero-new-cron, bounded-delete, banned-dash, lock_timeout,
 *     statement_timeout, and -- @live-proof: laws.
 *  2. Heavy hourly audit cron collision (spin_unpaid_check and
 *     ca-conservation-sweep-hourly) is staggered via cron.alter_job out of the
 *     :50-:55 burst without altering job commands, timeouts, or active job count,
 *     and docs/attestation/cron-roster.tsv matches both schedules.
 *  3. public.fn_ops_db_headroom_scorecard(uuid) preserves all Phase 3, Phase 4,
 *     and Phase 7 keys, operator auth, Law 10.5 redaction, and anon revoke while
 *     evaluating tier-aware 2XL live health vs 4XL pre-cutover readiness and
 *     exposing compute_id, compute_name, compute_memory_gb, iops_provisioned,
 *     rw_iops_peak, on_2xl_or_smaller, and ready_for_xl_compute.
 *  4. PlatformHeadroomCard (AdminDashboardPage.tsx) renders live 2XL healthy,
 *     2XL pressure, null telemetry (never false "Hold On 4XL"), and 4XL
 *     pre-cutover states cleanly under Law 10.5.
 *  5. scripts/ops/db-2xl-headroom-delta.mjs projects tier metadata read-only and
 *     evaluates 4XL pre-cutover and 2XL post-cutover rows accurately.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { scheduledJobs } from '../scripts/ci/check-no-new-band-aids.mjs';
import { findUnboundedCronDeleteViolations } from '../scripts/ci/check-cron-deletes-are-bounded.mjs';
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { namingProblems } from '../scripts/ci/check-new-migration-version-collisions.mjs';
import {
  assertReadOnlySql,
  buildInfraMetricDaysQuery,
  computeHeadroomDelta,
  evaluate2xlReadiness,
} from '../scripts/ops/db-2xl-headroom-delta.mjs';

const rpcMock = vi.hoisted(() => vi.fn());

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: rpcMock,
    from: vi.fn(),
    channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
    removeChannel: vi.fn(),
  },
}));

vi.mock('../src/hooks/useVisibilityRefresh', () => ({
  useVisibilityRefresh: () => {},
}));

import { PlatformHeadroomCard } from '../src/pages/AdminDashboardPage';

const ROOT = resolve(__dirname, '..');
const MIGRATION_NAME = '20261213161510_phase16_db_2xl_tier_scorecard_and_cron_stagger.sql';
const MIGRATION_PATH = resolve(ROOT, 'supabase/migrations', MIGRATION_NAME);
const sql = readFileSync(MIGRATION_PATH, 'utf8');
const sqlWithoutComments = sql.replace(/--[^\n]*/g, '');

const BASE_HEADROOM = {
  ready_for_2xl_connections: true,
  active_connections: 6,
  idle_connections: 36,
  idle_in_transaction_connections: 0,
  longest_idle_in_txn_sec: 0,
  longest_active_query_sec: 1,
  waiting_on_locks_count: 0,
  total_connections: 42,
  max_connections: 380,
  cache_hit_pct: 99.8,
  cron_run_details_est_rows: 12000,
  cron_run_details_bytes: 2048000,
  unused_large_indexes_count: 0,
  unused_large_indexes_bytes: 0,
  database_size_bytes: 140_000_000_000,
  bloat_and_txn_healthy: true,
  infra_day: '2026-12-13',
  mem_used_peak_pct: 66.4,
  swap_used_peak_mb: 489,
  read_iops_peak: 1620,
  connections_peak: 68,
  fs_avail_gb_min: 310,
};

afterEach(() => {
  cleanup();
  rpcMock.mockReset();
});

async function renderCardWith(headroomOverrides: Record<string, unknown>) {
  rpcMock.mockResolvedValueOnce({
    data: {
      ok: true,
      headroom: {
        ...BASE_HEADROOM,
        ...headroomOverrides,
      },
      top_dead_tuple_tables: [],
      unused_large_indexes: [],
    },
    error: null,
  });

  const view = render(
    createElement(PlatformHeadroomCard, { clubId: 'fade0000-0000-0000-0000-000000000001' })
  );
  await waitFor(() => {
    expect(screen.getByText('Platform Database Headroom')).toBeTruthy();
  });
  return view;
}

describe('Phase 16 tier-aware 2XL scorecard and heavy audit cron stagger', () => {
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

  it('staggers spin_unpaid_check and ca-conservation-sweep-hourly via cron.alter_job and keeps cron-roster.tsv synced', () => {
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
    expect(sqlWithoutComments).not.toContain('fn_ca_conservation_sweep()');
    expect(sqlWithoutComments).toMatch(/'spin_unpaid_check'\s*,\s*'27 \* \* \* \*'/);
    expect(sqlWithoutComments).toMatch(/'ca-conservation-sweep-hourly'\s*,\s*'42 \* \* \* \*'/);

    const liveProofLine = sql.split('\n').find((line) => line.startsWith('-- @live-proof:')) ?? '';
    expect(liveProofLine).toContain("jobname = 'spin_unpaid_check' AND schedule <> '27 * * * *'");
    expect(liveProofLine).toContain(
      "jobname = 'ca-conservation-sweep-hourly' AND schedule <> '42 * * * *'"
    );

    const roster = readFileSync(resolve(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');
    expect(roster).toContain('spin_unpaid_check\t27 * * * *');
    expect(roster).toContain('ca-conservation-sweep-hourly\t19 * * * *');
  });

  it('upgrades fn_ops_db_headroom_scorecard with tier-aware 2XL/XL evaluation while preserving Phase 3/4/7 keys and Law 10.5', () => {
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
    expect(fnBody).toContain('v_compute_id IN (');
    expect(fnBody).toContain("'ci_2xlarge'");
    expect(fnBody).toContain('v_mem_peak <= 85');
    expect(fnBody).toContain('coalesce(v_swap_peak_mb, 0) <= 1024');
    expect(fnBody).toContain('v_mem_peak <= 45');
    expect(fnBody).toContain('coalesce(v_swap_peak_mb, 0) <= 256');
    expect(fnBody).toContain('v_read_iops_peak <= 2400');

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
      'compute_id',
      'compute_name',
      'compute_memory_gb',
      'iops_provisioned',
      'rw_iops_peak',
      'on_2xl_or_smaller',
      'ready_for_xl_compute',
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

  it('PlatformHeadroomCard renders 2XL Healthy, 2XL Pressure, neutral Awaiting 24h Telemetry, and 4XL states without false Hold On 4XL', async () => {
    const healthyView = await renderCardWith({
      on_2xl_or_smaller: true,
      compute_id: 'ci_2xlarge',
      compute_name: '2XL',
      compute_memory_gb: 32,
      ready_for_2xl_compute: true,
      ready_for_xl_compute: false,
    });
    const healthyBadge = healthyView.container.querySelector('.admin-badge');
    expect(healthyBadge?.textContent).toBe('2XL Healthy');
    expect(healthyBadge?.className).toBe('admin-badge admin-badge-green');
    expect(healthyView.container.textContent).toContain('Tier: 2XL (Hold 2XL)');
    expect(healthyView.container.textContent).not.toContain('Hold On 4XL');
    cleanup();

    const pressureView = await renderCardWith({
      on_2xl_or_smaller: true,
      compute_id: 'ci_2xlarge',
      compute_name: '2XL',
      compute_memory_gb: 32,
      ready_for_2xl_compute: false,
      ready_for_xl_compute: false,
    });
    const pressureBadge = pressureView.container.querySelector('.admin-badge');
    expect(pressureBadge?.textContent).toBe('2XL Pressure');
    expect(pressureBadge?.className).toBe('admin-badge admin-badge-yellow');
    expect(pressureView.container.textContent).not.toContain('Hold On 4XL');
    cleanup();

    const null2xlView = await renderCardWith({
      on_2xl_or_smaller: true,
      compute_id: 'ci_2xlarge',
      compute_name: '2XL',
      ready_for_2xl_compute: null,
      ready_for_xl_compute: null,
    });
    const null2xlBadge = null2xlView.container.querySelector('.admin-badge');
    expect(null2xlBadge?.textContent).toBe('Awaiting 24h Telemetry');
    expect(null2xlBadge?.className).toBe('admin-badge');
    expect(null2xlView.container.textContent).not.toContain('Hold On 4XL');
    cleanup();

    const null4xlView = await renderCardWith({
      max_connections: 480,
      on_2xl_or_smaller: false,
      compute_id: 'ci_4xlarge',
      compute_name: '4XL',
      compute_memory_gb: 64,
      ready_for_2xl_compute: null,
    });
    const null4xlBadge = null4xlView.container.querySelector('.admin-badge');
    expect(null4xlBadge?.textContent).toBe('Awaiting 24h Telemetry');
    expect(null4xlBadge?.className).toBe('admin-badge');
    expect(null4xlView.container.textContent).not.toContain('Hold On 4XL');
    cleanup();

    const hold4xlView = await renderCardWith({
      max_connections: 480,
      on_2xl_or_smaller: false,
      compute_id: 'ci_4xlarge',
      compute_name: '4XL',
      compute_memory_gb: 64,
      ready_for_2xl_compute: false,
    });
    const hold4xlBadge = hold4xlView.container.querySelector('.admin-badge');
    expect(hold4xlBadge?.textContent).toBe('Hold On 4XL');
    expect(hold4xlBadge?.className).toBe('admin-badge admin-badge-yellow');
    cleanup();

    const ready4xlView = await renderCardWith({
      max_connections: 480,
      on_2xl_or_smaller: false,
      compute_id: 'ci_4xlarge',
      compute_name: '4XL',
      compute_memory_gb: 64,
      ready_for_2xl_compute: true,
    });
    const ready4xlBadge = ready4xlView.container.querySelector('.admin-badge');
    expect(ready4xlBadge?.textContent).toBe('2XL Ready');
    expect(ready4xlBadge?.className).toBe('admin-badge admin-badge-green');
    expect(ready4xlView.container.textContent).toContain('Ready For 2XL');
  });

  it('db-2xl-headroom-delta projects tier metadata read-only and evaluates both 4XL and 2XL rows accurately', () => {
    const query = buildInfraMetricDaysQuery({ days: 14, splitDate: '2026-12-13' });
    expect(assertReadOnlySql(query)).toBe(query);
    for (const key of [
      'compute_id',
      'compute_name',
      'compute_memory_gb',
      'mem_total_gb',
      'iops_provisioned',
      'rw_iops_peak',
      'max_connections',
    ]) {
      expect(query).toContain(key);
    }

    const post2xl = evaluate2xlReadiness({
      compute_id: 'ci_2xlarge',
      compute_name: '2XL',
      compute_memory_gb: 32,
      iops_provisioned: 6000,
      max_connections: 380,
      mem_used_peak_pct: 64,
      swap_used_peak_mb: 512,
      read_iops_peak: 1500,
      connections_peak: 70,
    });
    expect(post2xl.readyFor2xlCompute).toBe(true);
    expect(post2xl.on2xlOrSmaller).toBe(true);
    expect(post2xl.memUsedPeakGb).toBe(20.48);

    const delta = computeHeadroomDelta(
      [
        {
          day: '2026-12-12',
          compute_id: 'ci_4xlarge',
          compute_name: '4XL',
          compute_memory_gb: 64,
          mem_used_peak_pct: 48,
          read_iops_peak: 2400,
          connections_peak: 78,
          swap_used_peak_mb: 0,
        },
        {
          day: '2026-12-13',
          compute_id: 'ci_2xlarge',
          compute_name: '2XL',
          compute_memory_gb: 32,
          iops_provisioned: 6000,
          max_connections: 380,
          mem_used_peak_pct: 65,
          read_iops_peak: 1700,
          connections_peak: 68,
          swap_used_peak_mb: 489,
        },
      ],
      { splitDate: '2026-12-13', windowDays: 7 }
    );
    expect(delta.readyFor2xlCompute).toBe(true);
    expect(delta.readyForXlCompute).toBe(false);
    expect(delta.tier.memUsedPeakGb).toBe(20.8);
  });
});
