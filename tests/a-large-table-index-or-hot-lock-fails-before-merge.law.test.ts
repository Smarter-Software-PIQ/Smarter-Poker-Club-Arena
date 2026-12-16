/**
 * LAW: A LARGE-TABLE CONCURRENT INDEX OR HOT-TABLE EXCLUSIVE LOCK FAILS BEFORE MERGE
 * (2026-12-16, Wave 2 CI hardening).
 *
 * Registry: docs/laws.d/tests-a-large-table-index-or-hot-lock-fails-before-merge.md
 *
 * Two production incidents on 2026-12-16 passed schema-only CI (empty tables,
 * zero concurrent gameplay traffic) and then failed in production:
 *   (A) 20261216163000 ran CREATE INDEX CONCURRENTLY on
 *       public.cash_cluster_events (5.44M pages / ~43 GB), hitting the
 *       applier's 600s statement_timeout, leaving an INVALID index stub, and
 *       stalling newer merged migrations for 3 hours.
 *   (B) 20261216160236 ran ALTER TABLE public.tournaments ADD COLUMN ... and
 *       CREATE TRIGGER ... ON public.tournaments with lock_timeout = '1s'
 *       outside -- @install-window: daily-maintenance and hit 55P03 lock
 *       timeout 9 times in a row during live play.
 *
 * This law pins the permanent pre-merge CI gate wired into
 * scripts/ci/migration-guards-before-merge.mjs (run by the secretless `guards`
 * job of .github/workflows/window-migrations-install-before-merge.yml using
 * table-stats.json captured read-only from production).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
// @ts-expect-error plain ESM module
import {
  TABLE_SIZE_AND_LOCK_GUARD_FROM,
  MAX_ORDINARY_CONCURRENT_INDEX_PAGES,
  HOT_ACCESS_EXCLUSIVE_TABLES,
  buildTableStatsMap,
  tableSizeAndLockFindings,
  verdict,
} from '../scripts/ci/migration-guards-before-merge.mjs';
// @ts-expect-error plain ESM module
import { parseTableStats } from '../scripts/ci/window-queue-rehearsal.mjs';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const PROD_TABLE_STATS = buildTableStatsMap(
  parseTableStats([
    {
      schemaname: 'public',
      relname: 'cash_cluster_events',
      est_rows: 110_000_000,
      rel_bytes: 5_439_498 * 8192,
      rel_pages: 5_439_498,
    },
    {
      schemaname: 'public',
      relname: 'horse_adaptive_observation_journal',
      est_rows: 95_000_000,
      rel_bytes: 5_640_000 * 8192,
      rel_pages: 5_640_000,
    },
    {
      schemaname: 'public',
      relname: 'hand_history',
      est_rows: 42_000_000,
      rel_bytes: 2_060_000 * 8192,
      rel_pages: 2_060_000,
    },
    {
      schemaname: 'public',
      relname: 'tournaments',
      est_rows: 25_000,
      rel_bytes: 12_000 * 8192,
      rel_pages: 12_000,
    },
  ])
);

describe('a large-table concurrent index or hot-table exclusive lock fails before merge', () => {
  it('catches Incident A (5.44M-page CREATE INDEX CONCURRENTLY on cash_cluster_events) before merge', () => {
    const incidentA = [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_cluster_events_feeder_abandoned',
      "  ON public.cash_cluster_events (game_id, at DESC) WHERE kind = 'feeder_abandoned';",
      'BEGIN;',
      'SELECT 1;',
      'COMMIT;',
    ].join('\n');

    const findings = tableSizeAndLockFindings(
      '20261216220001_incident_a_regression.sql',
      incidentA,
      PROD_TABLE_STATS
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: 'large-table-concurrent-index',
      table: 'public.cash_cluster_events',
      relPages: 5_439_498,
      maxPages: MAX_ORDINARY_CONCURRENT_INDEX_PAGES,
    });

    const v = verdict(
      { outcome: 'installed' },
      { stale: [] },
      { findings: [] },
      { findings: [] },
      findings
    );
    expect(v.fail).toBe(true);
    expect(v.by).toBe('static');
    expect(v.reason).toContain('public.cash_cluster_events');
    expect(v.reason).toContain('5439498');
  });

  it('catches Incident B (20261216160236-style ALTER TABLE / CREATE TRIGGER on public.tournaments outside daily-maintenance) before merge', () => {
    const real20261216160236 = read(
      'supabase/migrations/20261216160236_scope_mtt_artwork_to_tournament_and_schedule.sql'
    );

    // Historical timestamp stays exempt so main never breaks retroactively.
    expect(
      tableSizeAndLockFindings(
        '20261216160236_scope_mtt_artwork_to_tournament_and_schedule.sql',
        real20261216160236,
        PROD_TABLE_STATS
      )
    ).toEqual([]);

    // The exact same SQL stamped >= TABLE_SIZE_AND_LOCK_GUARD_FROM fails before merge.
    const findings = tableSizeAndLockFindings(
      '20261216220002_scope_mtt_artwork_regression.sql',
      real20261216160236,
      PROD_TABLE_STATS
    );
    expect(findings.length).toBeGreaterThanOrEqual(2);
    expect(findings.every((f: any) => f.table === 'public.tournaments')).toBe(true);
    expect(findings.some((f: any) => /ALTER TABLE/i.test(f.reason))).toBe(true);
    expect(findings.some((f: any) => /CREATE TRIGGER/i.test(f.reason))).toBe(true);

    const v = verdict(
      { outcome: 'installed' },
      { stale: [] },
      { findings: [] },
      { findings: [] },
      findings
    );
    expect(v.fail).toBe(true);
    expect(v.by).toBe('static');
    expect(v.reason).toContain('daily-maintenance');

    // Moving it into -- @install-window: daily-maintenance passes the guard.
    const windowed = `-- @install-window: daily-maintenance\n-- @locks: public.tournaments\n${real20261216160236}`;
    expect(
      tableSizeAndLockFindings(
        '20261216220002_scope_mtt_artwork_windowed.sql',
        windowed,
        PROD_TABLE_STATS
      )
    ).toEqual([]);
  });

  it('wires tableSizeAndLockFindings and captured table-stats.json into migration-guards-before-merge.mjs and the PR workflow', () => {
    const guardScript = read('scripts/ci/migration-guards-before-merge.mjs');
    expect(guardScript).toContain("from './migration-table-size-and-lock-guard.mjs'");
    expect(guardScript).toContain("join(CAPTURE_DIR, 'table-stats.json')");
    expect(guardScript).toContain('parseTableStats(');
    expect(guardScript).toContain('tableSizeAndLockFindings(');
    expect(guardScript).toContain('verdict(exact, pins, guards, backfills, sizeAndLock)');

    // Verify the workflow already supplies table-stats.json with rel_pages to the guards job's CAPTURE_DIR.
    const wf = parse(
      read('.github/workflows/window-migrations-install-before-merge.yml')
    ) as Record<string, any>;
    const { capture, guards } = wf.jobs;
    const exportStep = capture.steps.find((s: any) =>
      String(s.run ?? '').includes('table-stats.json')
    );
    expect(exportStep).toBeDefined();
    expect(exportStep.run).toContain('rel_pages');
    const uploadStep = capture.steps.find((s: any) =>
      String(s.uses ?? '').startsWith('actions/upload-artifact')
    );
    expect(uploadStep.with.name).toBe('window-rehearsal-schema');
    expect(uploadStep.with.path).toContain('table-stats.json');

    const schemaDownload = guards.steps.find(
      (s: any) =>
        String(s.uses ?? '').startsWith('actions/download-artifact') &&
        s.with?.name === 'window-rehearsal-schema'
    );
    expect(schemaDownload).toBeDefined();
    const runStep = guards.steps.find((s: any) =>
      String(s.run ?? '').includes('migration-guards-before-merge.mjs rehearse')
    );
    expect(runStep).toBeDefined();
    expect(runStep.env.CAPTURE_DIR).toBe(schemaDownload.with.path);
  });

  it('pins all 8 hot exclusive tables against supabase-schema-manifest.json and enforces the exact cutoff & page ceiling', () => {
    expect(TABLE_SIZE_AND_LOCK_GUARD_FROM).toBe('20261216220000');
    expect(MAX_ORDINARY_CONCURRENT_INDEX_PAGES).toBe(1_500_000);

    const manifest = JSON.parse(read('scripts/ci/supabase-schema-manifest.json')) as {
      tables: string[];
    };
    const manifestTables = new Set(manifest.tables);
    expect(HOT_ACCESS_EXCLUSIVE_TABLES.size).toBe(8);
    for (const fqTable of HOT_ACCESS_EXCLUSIVE_TABLES) {
      const bare = String(fqTable).replace(/^public\./, '');
      expect(manifestTables.has(bare), `${fqTable} in supabase-schema-manifest.json`).toBe(true);
    }

    // No existing migration on main is retroactively broken.
    const migDir = join(ROOT, 'supabase/migrations');
    for (const f of readdirSync(migDir).filter((n) => /^\d{14}_[a-z0-9_]+\.sql$/.test(n))) {
      expect(
        tableSizeAndLockFindings(f, readFileSync(join(migDir, f), 'utf8'), PROD_TABLE_STATS),
        f
      ).toEqual([]);
    }
  });
});
