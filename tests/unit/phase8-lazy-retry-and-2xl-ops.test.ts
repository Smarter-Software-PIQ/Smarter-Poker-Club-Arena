import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  assertReadOnlySql,
  buildInfraMetricDaysQuery,
  computeHeadroomDelta,
  evaluate2xlReadiness,
  parseArgs,
} from '../../scripts/ops/db-2xl-headroom-delta.mjs';

const ROOT = resolve(__dirname, '../..');
const readRepoFile = (relPath: string) => readFileSync(join(ROOT, relPath), 'utf8');

const UPGRADED_LAZY_FILES: Array<{ path: string; expectedCount: number }> = [
  { path: 'src/components/navigation/ClubOperationsRail.tsx', expectedCount: 1 },
  { path: 'src/components/stats/StatsCharts.tsx', expectedCount: 1 },
  { path: 'src/pages/stats/AnalysisTab.tsx', expectedCount: 4 },
  { path: 'src/pages/stats/HandsTab.tsx', expectedCount: 1 },
  { path: 'src/pages/stats/OverviewTab.tsx', expectedCount: 5 },
  { path: 'src/pages/stats/StatsHeadlineDeck.tsx', expectedCount: 1 },
  { path: 'src/pages/stats/PerformanceTab.tsx', expectedCount: 2 },
  { path: 'src/pages/stats/PositionsTab.tsx', expectedCount: 2 },
  { path: 'src/pages/stats/RakeTab.tsx', expectedCount: 1 },
  { path: 'src/pages/stats/TrophiesTab.tsx', expectedCount: 1 },
];

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('Phase 8: remaining 9 non-tournament files use lazyWithRetry', () => {
  it.each(UPGRADED_LAZY_FILES)(
    '$path uses lazyWithRetry ($expectedCount call(s)) with zero plain lazy(',
    ({ path, expectedCount }) => {
      const code = stripComments(readRepoFile(path));
      expect(code).toContain("from '../../utils/lazyWithRetry'");
      expect(code).not.toMatch(/\blazy\s*\(/);
      expect(code).not.toMatch(/import\s*\{[^}]*\blazy\b[^}]*\}\s*from\s*['"]react['"]/);
      const retryCalls = code.match(/\blazyWithRetry\s*\(/g) ?? [];
      expect(retryCalls.length).toBe(expectedCount);
    }
  );
});

describe('Phase 8: db-2xl-headroom-delta.mjs read-only SQL guard and delta evaluator', () => {
  it('assertReadOnlySql accepts SELECT and WITH queries without semicolons', () => {
    expect(assertReadOnlySql('SELECT 1')).toBe('SELECT 1');
    expect(
      assertReadOnlySql(
        'WITH x AS (SELECT day FROM smarter_private.infra_metric_days) SELECT * FROM x'
      )
    ).toContain('WITH x AS');
  });

  it.each([
    ['semicolon', 'SELECT 1;'],
    ['stacked write', 'SELECT 1; DROP TABLE users'],
    ['INSERT', 'INSERT INTO smarter_private.infra_metric_days VALUES (now(), $1)'],
    ['UPDATE', 'UPDATE smarter_private.infra_metric_days SET metrics = NULL'],
    ['DELETE', 'DELETE FROM smarter_private.infra_metric_days'],
    ['DROP', 'DROP TABLE smarter_private.infra_metric_days'],
    ['ALTER', 'ALTER TABLE smarter_private.infra_metric_days ADD COLUMN x int'],
    ['TRUNCATE', 'TRUNCATE smarter_private.infra_metric_days'],
    ['CREATE', 'CREATE TABLE x (id int)'],
    ['GRANT', 'GRANT SELECT ON smarter_private.infra_metric_days TO anon'],
    ['REVOKE', 'REVOKE SELECT ON smarter_private.infra_metric_days FROM service_role'],
    ['CTE with mutating keyword', 'WITH d AS (DELETE FROM foo RETURNING *) SELECT * FROM d'],
    ['empty', '   '],
  ])('assertReadOnlySql rejects %s', (_label, sql) => {
    expect(() => assertReadOnlySql(sql)).toThrow();
  });

  it('buildInfraMetricDaysQuery produces read-only SQL targeting smarter_private.infra_metric_days', () => {
    const sql = buildInfraMetricDaysQuery({ days: 14, splitDate: '2026-12-10' });
    expect(assertReadOnlySql(sql)).toBe(sql);
    expect(sql).toContain('FROM smarter_private.infra_metric_days d');
    expect(sql).toContain("DATE '2026-12-10'");
    for (const key of [
      'mem_used_peak_pct',
      'read_iops_peak',
      'connections_peak',
      'swap_used_peak_mb',
      'fs_avail_gb_min',
      'cpu_busy_peak_pct',
    ]) {
      expect(sql).toContain(key);
    }
  });

  it('evaluate2xlReadiness passes at/below thresholds and fails when exceeded or missing', () => {
    const pass = evaluate2xlReadiness({
      mem_used_peak_pct: 45,
      read_iops_peak: 4800,
      connections_peak: 90,
    });
    expect(pass.readyFor2xlCompute).toBe(true);
    expect(pass.blockers).toEqual([]);

    const failMem = evaluate2xlReadiness({
      mem_used_peak_pct: 45.1,
      read_iops_peak: 3200,
      connections_peak: 65,
    });
    expect(failMem.readyFor2xlCompute).toBe(false);
    expect(failMem.checks.memory).toBe(false);
    expect(failMem.blockers.length).toBe(1);

    const failMissing = evaluate2xlReadiness({
      mem_used_peak_pct: 35,
      read_iops_peak: null,
      connections_peak: 50,
    });
    expect(failMissing.readyFor2xlCompute).toBe(false);
    expect(failMissing.checks.readIops).toBe(false);
  });

  it('evaluate2xlReadiness is tier-aware for live ci_2xlarge healthy, pressured, null-telemetry, and XL-ready rows', () => {
    const healthy2xl = evaluate2xlReadiness({
      compute_id: 'ci_2xlarge',
      compute_name: '2XL',
      compute_memory_gb: 32,
      iops_provisioned: 6000,
      max_connections: 380,
      mem_used_peak_pct: 68,
      swap_used_peak_mb: 489,
      read_iops_peak: 1800,
      connections_peak: 74,
    });
    expect(healthy2xl.on2xlOrSmaller).toBe(true);
    expect(healthy2xl.mode).toBe('2xl_live_health');
    expect(healthy2xl.readyFor2xlCompute).toBe(true);
    expect(healthy2xl.memUsedPeakGb).toBe(21.76);
    expect(healthy2xl.blockers).toEqual([]);
    expect(healthy2xl.readyForXlCompute).toBe(false);
    expect(healthy2xl.xlReadiness?.blockers.length).toBeGreaterThan(0);

    const xlReady2xl = evaluate2xlReadiness({
      compute_id: 'ci_2xlarge',
      compute_name: '2XL',
      compute_memory_gb: 32,
      iops_provisioned: 6000,
      max_connections: 380,
      mem_used_peak_pct: 42,
      swap_used_peak_mb: 128,
      read_iops_peak: 1900,
      connections_peak: 68,
    });
    expect(xlReady2xl.readyFor2xlCompute).toBe(true);
    expect(xlReady2xl.readyForXlCompute).toBe(true);
    expect(xlReady2xl.xlReadiness?.blockers).toEqual([]);

    const pressured2xl = evaluate2xlReadiness({
      compute_id: 'ci_2xlarge',
      compute_name: '2XL',
      compute_memory_gb: 32,
      iops_provisioned: 3000,
      max_connections: 380,
      mem_used_peak_pct: 89,
      swap_used_peak_mb: 1400,
      read_iops_peak: 2600,
      connections_peak: 195,
    });
    expect(pressured2xl.readyFor2xlCompute).toBe(false);
    expect(pressured2xl.checks.memory).toBe(false);
    expect(pressured2xl.checks.swap).toBe(false);
    expect(pressured2xl.checks.readIops).toBe(false);
    expect(pressured2xl.checks.connections).toBe(false);
    expect(pressured2xl.blockers.length).toBe(4);

    const nullTelemetry2xl = evaluate2xlReadiness({
      compute_id: 'ci_2xlarge',
      compute_name: '2XL',
      compute_memory_gb: 32,
      mem_used_peak_pct: null,
      read_iops_peak: null,
      connections_peak: null,
    });
    expect(nullTelemetry2xl.readyFor2xlCompute).toBe(false);
    expect(nullTelemetry2xl.readyForXlCompute).toBeNull();

    const preCutover4xl = evaluate2xlReadiness({
      compute_id: 'ci_4xlarge',
      compute_name: '4XL',
      compute_memory_gb: 64,
      iops_provisioned: 6000,
      max_connections: 480,
      mem_used_peak_pct: 52,
      swap_used_peak_mb: 0,
      read_iops_peak: 3200,
      connections_peak: 70,
    });
    expect(preCutover4xl.on2xlOrSmaller).toBe(false);
    expect(preCutover4xl.mode).toBe('4xl_to_2xl_readiness');
    expect(preCutover4xl.readyFor2xlCompute).toBe(false);
    expect(preCutover4xl.readyForXlCompute).toBeNull();
    expect(preCutover4xl.memUsedPeakGb).toBe(33.28);
  });

  it('computeHeadroomDelta evaluates 4XL before-window and live 2XL after-window accurately', () => {
    const rows = [
      {
        day: '2026-12-12',
        metrics: {
          compute_id: 'ci_4xlarge',
          compute_name: '4XL',
          compute_memory_gb: 64,
          mem_total_gb: 61,
          iops_provisioned: 6000,
          rw_iops_peak: 2800,
          max_connections: 480,
          mem_used_peak_pct: 38,
          read_iops_peak: 2100,
          connections_peak: 72,
          swap_used_peak_mb: 0,
          fs_avail_gb_min: 300,
          cpu_busy_peak_pct: 32,
        },
      },
      {
        day: '2026-12-13',
        metrics: {
          compute_id: 'ci_2xlarge',
          compute_name: '2XL',
          compute_memory_gb: 32,
          mem_total_gb: 31,
          iops_provisioned: 6000,
          rw_iops_peak: 2200,
          max_connections: 380,
          mem_used_peak_pct: 66,
          read_iops_peak: 1600,
          connections_peak: 64,
          swap_used_peak_mb: 489,
          fs_avail_gb_min: 310,
          cpu_busy_peak_pct: 41,
        },
      },
    ];
    const delta = computeHeadroomDelta(rows, { splitDate: '2026-12-13', windowDays: 7 });
    expect(delta.tier.compute_id).toBe('ci_2xlarge');
    expect(delta.tier.on2xlOrSmaller).toBe(true);
    expect(delta.tier.memUsedPeakGb).toBe(21.12);
    expect(delta.readyFor2xlCompute).toBe(true);
    expect(delta.readyForXlCompute).toBe(false);
    expect(delta.readiness.mode).toBe('2xl_live_health');
  });

  it('computeHeadroomDelta accurately computes before/after averages, peaks, and readiness', () => {
    const rows = [
      {
        day: '2026-12-08',
        metrics: {
          mem_used_peak_pct: 60,
          read_iops_peak: 6000,
          connections_peak: 110,
          swap_used_peak_mb: 500,
          fs_avail_gb_min: 100,
          cpu_busy_peak_pct: 70,
        },
      },
      {
        day: '2026-12-09',
        metrics: {
          mem_used_peak_pct: 50,
          read_iops_peak: 5000,
          connections_peak: 100,
          swap_used_peak_mb: 300,
          fs_avail_gb_min: 110,
          cpu_busy_peak_pct: 60,
        },
      },
      {
        day: '2026-12-10',
        mem_used_peak_pct: 40,
        read_iops_peak: 3000,
        connections_peak: 70,
        swap_used_peak_mb: 100,
        fs_avail_gb_min: 220,
        cpu_busy_peak_pct: 42,
      },
      {
        day: '2026-12-11',
        mem_used_peak_pct: 44,
        read_iops_peak: 4200,
        connections_peak: 80,
        swap_used_peak_mb: 120,
        fs_avail_gb_min: 230,
        cpu_busy_peak_pct: 48,
      },
    ];

    const delta = computeHeadroomDelta(rows, { splitDate: '2026-12-10', windowDays: 7 });
    expect(delta.beforeDays).toEqual(['2026-12-08', '2026-12-09']);
    expect(delta.afterDays).toEqual(['2026-12-10', '2026-12-11']);
    expect(delta.metrics.mem_used_peak_pct.before.avg).toBe(55);
    expect(delta.metrics.mem_used_peak_pct.after.avg).toBe(42);
    expect(delta.metrics.mem_used_peak_pct.delta.avg).toBe(-13);
    expect(delta.metrics.mem_used_peak_pct.after.peak).toBe(44);
    expect(delta.metrics.read_iops_peak.delta.peak).toBe(-1800);
    expect(delta.metrics.fs_avail_gb_min.delta.min).toBe(120);
    expect(delta.readyFor2xlCompute).toBe(true);
  });

  it('parseArgs parses flags and rejects malformed input', () => {
    const parsed = parseArgs(['--sql', '--split-date', '2026-12-10', '--json']);
    expect(parsed.sql).toBe(true);
    expect(parsed.splitDate).toBe('2026-12-10');
    expect(parsed.json).toBe(true);
    expect(() => parseArgs(['--split-date', 'not-a-date'])).toThrow();
    expect(() => parseArgs(['--unknown-flag'])).toThrow();
  });

  it('CLI --sql exits 0 and emits valid read-only SQL', () => {
    const scriptPath = join(ROOT, 'scripts/ops/db-2xl-headroom-delta.mjs');
    const out = execFileSync(process.execPath, [scriptPath, '--sql'], { encoding: 'utf8' });
    expect(assertReadOnlySql(out)).toContain('smarter_private.infra_metric_days');
  });

  it('CLI --from-json exits 0 and emits structured delta JSON', () => {
    const scriptPath = join(ROOT, 'scripts/ops/db-2xl-headroom-delta.mjs');
    const tempDir = mkdtempSync(join(tmpdir(), 'phase8-2xl-delta-'));
    try {
      const jsonPath = join(tempDir, 'metrics.json');
      writeFileSync(
        jsonPath,
        JSON.stringify([
          {
            day: '2026-12-09',
            mem_used_peak_pct: 52,
            read_iops_peak: 5100,
            connections_peak: 95,
            swap_used_peak_mb: 256,
            fs_avail_gb_min: 120,
            cpu_busy_peak_pct: 64,
          },
          {
            day: '2026-12-10',
            mem_used_peak_pct: 38,
            read_iops_peak: 3100,
            connections_peak: 72,
            swap_used_peak_mb: 64,
            fs_avail_gb_min: 245,
            cpu_busy_peak_pct: 41,
          },
        ]),
        'utf8'
      );
      const out = execFileSync(
        process.execPath,
        [scriptPath, '--from-json', jsonPath, '--split-date', '2026-12-10', '--json'],
        { encoding: 'utf8' }
      );
      const parsed = JSON.parse(out);
      expect(parsed.readyFor2xlCompute).toBe(true);
      expect(parsed.metrics.fs_avail_gb_min.delta.min).toBe(125);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Phase 8: INDEX-BLOAT-RECLAIM-RUNBOOK.md integrity', () => {
  const RUNBOOK_PATH = 'docs/INDEX-BLOAT-RECLAIM-RUNBOOK.md';

  it('exists, contains zero em/en dashes, and documents all required sections', () => {
    expect(existsSync(join(ROOT, RUNBOOK_PATH))).toBe(true);
    const content = readRepoFile(RUNBOOK_PATH);
    expect(content).not.toContain('\u2014');
    expect(content).not.toContain('\u2013');

    for (const expected of [
      '135.9 GB',
      'ca_hand_facts',
      'daily_challenge_progress_events',
      'horse_adaptive_observation_journal',
      'ca_settlements',
      'pgstattuple_approx',
      'REINDEX INDEX CONCURRENTLY',
      'scripts/ops/db-2xl-headroom-delta.mjs',
      'public.fn_ops_db_headroom_scorecard(uuid)',
      '$125-$250/mo',
    ]) {
      expect(content).toContain(expected);
    }
  });

  it('cites only existing repository paths', () => {
    const content = readRepoFile(RUNBOOK_PATH);
    const pathPattern = /`((?:\.github|server|scripts|docs|tests|supabase|src)\/[^`\s]+)`/g;
    const cited = [...content.matchAll(pathPattern)].map((m) => m[1]);
    expect(cited.length).toBeGreaterThan(0);
    for (const rel of cited) {
      if (/[*?<>]/.test(rel)) continue;
      const clean = rel.replace(/:\d+(-\d+)?$/, '').replace(/[),.;]+$/, '');
      expect(existsSync(join(ROOT, clean)), `Cited path ${clean} must exist`).toBe(true);
    }
  });
});
