/**
 * LAW: DATABASE CPU WAVE 4 - ZERO-SPILL `ca_club_tables`, COMPLETED-MTT
 *      INDEX-ONLY ANTI-JOIN, USER-LEADING INDEXES & OPERATIONAL HOT FILLFACTOR (2026-12-21)
 *
 * Registry: docs/laws.d/tests-database-cpu-wave4-hygiene.md
 *
 * Root causes closed by migration 20261222023402:
 *   1. `public.ca_club_tables(uuid, integer)` materialized one full-union `scoped`
 *      CTE across all historical closed tournament tables (966,245 rows on union
 *      clubs when only ~238 are live), spilling 1,122 temp blocks (9 MB) per call
 *      (576,776 temp blocks across 514 calls, 481.22 ms mean) and scanning
 *      `public.table_seats` 3 separate times (`seats`, `seated_people`, `seat_rows`).
 *   2. `public.fn_ca_completed_without_a_champion()` (called inside `fn_ca_ratchet_watch`,
 *      30.5s mean) read 872,506 shared buffers (6.82 GB) per call because
 *      `public.tournaments` (993,624 COMPLETED rows) lacked an `(id) WHERE status = 'COMPLETED'`
 *      index to pair with `idx_tournament_players_winner_tourn`.
 *   3. Missing `(user_id, created_at DESC)` index on `public.social_likes` and
 *      missing `user_id`-leading index on `public.tournament_seat_move_receipts`.
 *   4. Default `fillfactor = 100` on `public.operational_alert_events` (90,831 pages,
 *      432,910 updates at 0.1% HOT across 14 indexes) and `public.cron_execution_log`
 *      (21,626 pages, 45,845 updates at 0.0% HOT across 5 indexes).
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM CI module
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
// @ts-expect-error plain ESM CI module
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
// @ts-expect-error plain ESM CI module
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
// @ts-expect-error plain ESM CI module
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
// @ts-expect-error plain ESM CI module
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
// @ts-expect-error plain ESM CI module
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
// @ts-expect-error plain ESM CI module
import { replacesMd5Pins } from '../scripts/ci/migration-stale-pins.mjs';
// @ts-expect-error plain ESM CI module
import { tableSizeAndLockFindings } from '../scripts/ci/migration-table-size-and-lock-guard.mjs';
// @ts-expect-error plain ESM CI module
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { undeclaredNotNullPredicates } from './a-partial-index-never-names-a-not-null-column.law.test';

const ROOT = join(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase', 'migrations');
const ENFORCE_FROM = '20261222023402';
const MIG_W4 = '20261222023402_cpu_wave4_club_tables_zero_spill_indexes_and_fillfactor.sql';

function stripComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

export function findWave4SqlRegressionViolations(sql: string): string[] {
  const cleaned = stripComments(sql);
  const hits: string[] = [];

  if (/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?ca_club_tables\b/i.test(cleaned)) {
    const fnStart = cleaned.search(
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?ca_club_tables\b/i
    );
    const bodyStart = cleaned.indexOf('$function$', fnStart);
    const bodyEnd = cleaned.indexOf('$function$', bodyStart + 10);
    const header = fnStart >= 0 && bodyStart > fnStart ? cleaned.slice(fnStart, bodyStart) : '';
    const body = bodyEnd > bodyStart ? cleaned.slice(bodyStart, bodyEnd) : '';

    if (!/\bSET\s+work_mem\b/i.test(header)) {
      hits.push(
        'ca_club_tables omits function-scoped `SET work_mem` (causes 9 MB temp-disk spills)'
      );
    }
    const seatScans = [...body.matchAll(/\bFROM\s+(?:public\.)?table_seats\b/gi)].length;
    if (seatScans > 1) {
      hits.push(
        `ca_club_tables scans public.table_seats ${seatScans} times instead of 1 single-pass materialized live_seat_rows CTE`
      );
    }
    if (
      /WITH\s+scoped\s+AS\s*\([\s\S]*?FROM\s+(?:public\.)?tables\s+t\s+WHERE\s+t\.club_id\s*=\s*p_club_id\s+OR\s*\(/i.test(
        body
      )
    ) {
      hits.push(
        'ca_club_tables materializes unfiltered union-wide `scoped` CTE over all historical closed tables (966K rows)'
      );
    }
    if (!/\bca_can_view_club\s*\(\s*p_club_id\s*\)/i.test(body)) {
      hits.push('ca_club_tables drops mandatory `ca_can_view_club(p_club_id)` authorization gate');
    }
  }

  return hits;
}

describe('LAW: Supabase CPU Wave 4 - zero-spill ca_club_tables, completed-MTT index-only anti-join & operational fillfactor', () => {
  const sqlW4 = readFileSync(join(MIG_DIR, MIG_W4), 'utf8');

  it('static regression detectors reject pre-Wave-4 ca_club_tables anti-patterns and accept Wave 4 implementation', () => {
    const legacySql = `
      CREATE OR REPLACE FUNCTION public.ca_club_tables(p_club_id uuid, p_limit integer DEFAULT 500)
       RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
      AS $function$
      BEGIN
        IF NOT ca_can_view_club(p_club_id) THEN RAISE EXCEPTION 'denied'; END IF;
        WITH scoped AS (
          SELECT t.id FROM tables t WHERE t.club_id = p_club_id OR (v_union IS NOT NULL AND t.union_id = v_union)
        ),
        seats AS (SELECT ts.table_id FROM table_seats ts)
        SELECT jsonb_build_object(
          'seated_people', (SELECT count(DISTINCT ts.user_id) FROM table_seats ts),
          'seat_rows', (SELECT count(*) FROM table_seats ts)
        );
      END;
      $function$;
    `;
    expect(findWave4SqlRegressionViolations(legacySql)).toHaveLength(3);
    expect(findWave4SqlRegressionViolations(sqlW4)).toEqual([]);
  });

  it('Wave 4 migration (20261222023402) passes all static transaction, cost, probe, security, lock, pin, nullable, and live-proof gates', () => {
    expect(migrationTransactionShape(MIG_W4, sqlW4)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_W4, sqlW4)).toEqual([]);
    expect(missingProbes(sqlW4)).toEqual([]);
    expect(lintMigration(sqlW4, MIG_W4)).toEqual([]);
    expect(findBannedDashLines(sqlW4)).toEqual([]);
    expect(findTournamentHotRowLockViolations(sqlW4)).toEqual([]);
    expect(
      tableSizeAndLockFindings(
        MIG_W4,
        sqlW4,
        new Map([
          ['public.tournaments', 200694],
          ['public.operational_alert_events', 90831],
          ['public.tables', 88751],
          ['public.cron_execution_log', 21626],
          ['public.tournament_seat_move_receipts', 13222],
          ['public.social_likes', 1151],
        ])
      )
    ).toEqual([]);
    expect(replacesMd5Pins(sqlW4)).toHaveLength(1);
    expect(undeclaredNotNullPredicates(sqlW4)).toEqual([]);
    const proofs = declaredProofs(sqlW4);
    expect(proofs).toHaveLength(1);
    expect(proofs.every(proofIsRunnable)).toBe(true);
  });

  it('every migration >= 20261222023402 obeys all Wave 4 CPU class guards', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= ENFORCE_FROM)
      .sort();
    expect(files).toContain(MIG_W4);
    for (const file of files) {
      const sql = readFileSync(join(MIG_DIR, file), 'utf8');
      expect(findWave4SqlRegressionViolations(sql), file).toEqual([]);
    }
  });

  it('executes native PostgreSQL 17 fails-before / passes-after harness cleanly', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-database-cpu-wave4-hygiene.py')],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120_000,
      }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('PG17_CPU_WAVE4_HYGIENE_PROOF_OK');
  }, 120_000);
});
