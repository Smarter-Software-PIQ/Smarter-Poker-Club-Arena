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
  { path: 'src/pages/stats/OverviewTab.tsx', expectedCount: 3 },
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
