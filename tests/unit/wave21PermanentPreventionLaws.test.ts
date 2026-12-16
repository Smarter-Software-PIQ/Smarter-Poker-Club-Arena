import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HEALTH_SQL } from '../../scripts/ops/db-perf-health-check.mjs';
import {
  CRITICAL_EMBED_PROBES,
  PROBE_LATENCY_WARN_MS,
} from '../../scripts/ops/postgrest-embed-smoke.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Wave 21A: permanent prevention laws (TablePage hero-seat race, core smoke latency, capacity-trend telemetry, and high-churn autovacuum creation law)', () => {
  it('TablePage.tsx clears appliedExitSnapshot when leftSeatPendingRef strips hero and guards reloadRoster against overwriting authoritative engine snapshots', () => {
    const src = readSrc('src/pages/TablePage.tsx');
    expect(src).toContain(
      'if (leftSeatPendingRef.current && !lightningObserver) {\n      setAppliedExitSnapshot(null);\n    } else {\n      setAppliedExitSnapshot({ snapshot: engineSnapshot, tableId, userId });\n    }'
    );
    const reloadIdx = src.indexOf('const reloadRoster = async () => {');
    expect(reloadIdx).toBeGreaterThan(-1);
    const reloadWindow = src.slice(reloadIdx, reloadIdx + 4500);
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

    const violations: string[] = [];
    for (const file of files) {
      const sql = readFileSync(resolve(migrationsDir, file), 'utf8');
      const matches = [...sql.matchAll(highChurnCreateRe)];
      if (matches.length > 0 && !/autovacuum_vacuum_scale_factor/i.test(sql)) {
        violations.push(`${file}: ${matches.map((m) => m[1]).join(', ')}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
