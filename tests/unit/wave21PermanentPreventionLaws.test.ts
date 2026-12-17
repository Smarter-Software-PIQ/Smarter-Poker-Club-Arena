import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HEALTH_SQL } from '../../scripts/ops/db-perf-health-check.mjs';
import {
  CRITICAL_EMBED_PROBES,
  PROBE_LATENCY_WARN_MS,
} from '../../scripts/ops/postgrest-embed-smoke.mjs';
import { sliceMethod } from '../helpers/sourceWindow';

const ROOT = resolve(import.meta.dirname, '../..');
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Wave 21A: permanent prevention laws (TablePage hero-seat race, core smoke latency, capacity-trend telemetry, and high-churn autovacuum creation law)', () => {
  it('TablePage.tsx clears appliedExitSnapshot when leftSeatPendingRef strips hero and guards reloadRoster against overwriting authoritative engine snapshots', () => {
    const src = readSrc('src/pages/TablePage.tsx');
    expect(src).toContain(
      'if (leftSeatPendingRef.current && !lightningObserver) {\n      setAppliedExitSnapshot(null);\n    } else {\n      setAppliedExitSnapshot({ snapshot: engineSnapshot, tableId, userId });\n    }'
    );
    const reloadWindow = sliceMethod(src, 'const reloadRoster = async () => {');
    const engineGuards =
      reloadWindow.match(/if \(cancelled \|\| engineSnapshotRef\.current !== null\) return;/g) ??
      [];
    expect(engineGuards.length).toBeGreaterThanOrEqual(2);
  });

  it('postgrest-embed-smoke.mjs probes core tables + FK embed with PK sentinel filters and a <= 1500ms latency budget', () => {
    expect(PROBE_LATENCY_WARN_MS).toBeLessThanOrEqual(1_500);
    const paths = CRITICAL_EMBED_PROBES.map((p) => p.path);
    expect(paths.some((p) => p.includes('tournament_players_public'))).toBe(true);
    expect(paths.some((p) => p.includes('/rest/v1/clubs?'))).toBe(true);
    expect(paths.some((p) => p.includes('/rest/v1/tables?'))).toBe(true);
    expect(paths.some((p) => p.includes('/rest/v1/tournaments?'))).toBe(true);
    for (const probe of CRITICAL_EMBED_PROBES) {
      expect(probe.path).toContain('&id=eq.');
      expect(probe.path).toContain('&limit=1');
    }
  });

  it('db-perf-health-check.mjs tracks 24h slow-load breakdown by surface and non-unique unused indexes > 100 MB', () => {
    expect(HEALTH_SQL).toContain("'slow_load_by_surface_24h'");
    expect(HEALTH_SQL).toContain("'unused_large_indexes'");
    expect(HEALTH_SQL).toContain('i.indisunique = false');
    expect(HEALTH_SQL).toContain('i.indisprimary = false');
  });

  it('autovacuum creation law: every future migration (>= 20261217000000) creating a high-churn table declares autovacuum_vacuum_scale_factor', () => {
    const migrationsDir = resolve(ROOT, 'supabase/migrations');
    const files = readdirSync(migrationsDir).filter(
      (f) => f.endsWith('.sql') && f >= '20261217000000'
    );
    const highChurnCreateRe =
      /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+(?:public\.)?([a-z0-9_]+(?:_history|_telemetry|_snapshots|_events|_facts|_wakes|_reservations|_jobs))\b/gi;

    // A byte-exact recording of a direct apply (scripts/ci/recorded-migrations.manifest.json)
    // cannot gain a line, so for it the settings must arrive in a later migration
    // that names the relation in an ALTER TABLE ... SET (autovacuum_vacuum_scale_factor ...).
    const recorded = new Set<string>(
      JSON.parse(readSrc('scripts/ci/recorded-migrations.manifest.json')).recordings.map(
        (r: { file: string }) => r.file.split('/').pop()
      )
    );
    const tunedLater = (file: string, table: string) =>
      files.some(
        (later) =>
          later > file &&
          new RegExp(
            `ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:public\\.)?${table}\\s+SET\\s*\\([^)]*autovacuum_vacuum_scale_factor`,
            'i'
          ).test(readFileSync(resolve(migrationsDir, later), 'utf8'))
      );

    const violations: string[] = [];
    for (const file of files) {
      const sql = readFileSync(resolve(migrationsDir, file), 'utf8');
      const matches = [...sql.matchAll(highChurnCreateRe)];
      if (matches.length === 0 || /autovacuum_vacuum_scale_factor/i.test(sql)) continue;
      const untuned = matches
        .map((m) => m[1])
        .filter((table) => !(recorded.has(file) && tunedLater(file, table)));
      if (untuned.length > 0) violations.push(`${file}: ${untuned.join(', ')}`);
    }
    expect(violations).toEqual([]);
  });
});
