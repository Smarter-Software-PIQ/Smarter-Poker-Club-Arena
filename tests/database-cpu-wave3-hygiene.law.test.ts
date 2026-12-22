/**
 * LAW: DATABASE CPU WAVE 3 - MONITORING SNAPSHOT PREDICATES, VIDEO CATALOG
 *      PUSHDOWN, SINGLE-PASS ADMISSION SNAPSHOT & LAZY CLUSTER TICK (2026-12-21)
 *
 * Registry: docs/laws.d/tests-database-cpu-wave3-hygiene.md
 *
 * Root causes closed by migration 20261221200102:
 *   1. Every-60s full-table `financial_alerts` scan (27,829 pages / 217.4 MB) in
 *      `fn_monitoring_health_snapshot` (`FROM public.financial_alerts` lacked
 *      `WHERE NOT resolved` despite every aggregate using `FILTER (WHERE NOT resolved)`)
 *      plus 188,263-row `Incremental Sort` in `v_openclaw_job_staleness` because
 *      `cron_execution_log` lacked an ascending `(job_name, started_at ASC)`
 *      partial covering index.
 *   2. Every-60s full-table `tournament_rake_settlements` scan (28,014 pages /
 *      218 MB, 11.56B rows across 11,695 scans) in `fn_spin_metrics` via
 *      `v_tournament_rake_attribution_gaps` because `idx_rake_settlements_unmeasured`
 *      indexed only `attributed_users IS NULL` and omitted `OR attributed_users <= 0`.
 *   3. Every-60s historical Horse seat scan on `table_seats` (85,159 pages /
 *      665 MB) in `fn_ca_horse_fleet_metrics` because `idx_table_seats_horse_id`
 *      omitted `left_at IS NULL`.
 *   4. Per-row SECURITY DEFINER `fn_is_video_library_asset_eligible(v.id)`
 *      execution across all 4,900+ rows of `video_library_videos` before sargable
 *      column predicates in `public.video_library_public_catalog`, plus missing
 *      ordered partial B-tree indexes on `video_library_videos`, `poker_news(slug)`,
 *      `poker_news(category, published_at DESC) WHERE is_published`, and
 *      `cash_games(club_id)`.
 *   5. 4 separate `SELECT ... FROM public.tournaments WHERE id = ANY(p_tournament_ids)`
 *      passes per `fn_ca_tournament_admission_snapshot(uuid[])` call (496,346 calls),
 *      eager `tables JOIN table_seats` evaluation on already-due clusters in
 *      `fn_cash_clusters_tick_all_uncapped(jsonb)`, and `fillfactor=100` (`0.0% HOT`)
 *      on `push_outbox` and `horse_observation_capture_work`.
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
const ENFORCE_FROM = '20261221200102';
const MIG_W3 = '20261221200102_cpu_wave3_monitoring_indexes_video_catalog_and_cluster_tick.sql';
const MIG_W3_PUSH = '20261222002612_cpu_wave3_push_outbox_fillfactor.sql';

function stripComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

export function findWave3SqlRegressionViolations(sql: string): string[] {
  const cleaned = stripComments(sql);
  const hits: string[] = [];

  // 1. fn_monitoring_health_snapshot must keep `WHERE NOT resolved` on `FROM public.financial_alerts`
  if (
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_monitoring_health_snapshot\b/i.test(
      cleaned
    )
  ) {
    if (!/FROM\s+(?:public\.)?financial_alerts\s+WHERE\s+NOT\s+resolved\b/i.test(cleaned)) {
      hits.push(
        'fn_monitoring_health_snapshot omits `WHERE NOT resolved` on `FROM public.financial_alerts` (causes 217 MB full-table scan every 60s)'
      );
    }
  }

  // 2. video_library_public_catalog must push sargable `availability_status = 'verified'` before fn_is_video_library_asset_eligible
  if (
    /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+(?:public\.)?video_library_public_catalog\b/i.test(cleaned)
  ) {
    const viewMatch = cleaned.match(
      /CREATE\s+(?:OR\s+REPLACE\s+)?VIEW\s+(?:public\.)?video_library_public_catalog[\s\S]*?;/i
    );
    const viewSql = viewMatch ? viewMatch[0] : '';
    const verifiedPos = viewSql.search(/availability_status\s*=\s*'verified'/i);
    const fnPos = viewSql.search(/fn_is_video_library_asset_eligible\s*\(/i);
    if (verifiedPos === -1 || fnPos === -1 || verifiedPos > fnPos) {
      hits.push(
        "video_library_public_catalog omits sargable `availability_status = 'verified'` predicate before `fn_is_video_library_asset_eligible`"
      );
    }
    if (!/security_invoker\s*=\s*(?:true|'true')/i.test(viewSql)) {
      hits.push('video_library_public_catalog drops `security_invoker = true`');
    }
  }

  // 3. fn_ca_tournament_admission_snapshot must stay single-pass over public.tournaments
  if (
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_ca_tournament_admission_snapshot\b/i.test(
      cleaned
    )
  ) {
    const fnMatch = cleaned.match(
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_ca_tournament_admission_snapshot[\s\S]*?\$function\$/i
    );
    if (fnMatch) {
      const bodyStart = cleaned.indexOf('$function$', cleaned.indexOf(fnMatch[0]));
      const bodyEnd = cleaned.indexOf('$function$', bodyStart + 10);
      const body = bodyEnd > bodyStart ? cleaned.slice(bodyStart, bodyEnd) : '';
      const tournScans = [...body.matchAll(/\bFROM\s+(?:public\.)?tournaments\b/gi)].length;
      if (tournScans > 1) {
        hits.push(
          `fn_ca_tournament_admission_snapshot scans public.tournaments ${tournScans} times instead of 1 single-pass query`
        );
      }
    }
  }

  // 4. fn_cash_clusters_tick_all_uncapped must not eagerly evaluate `anyone_seated` in the outer FOR w IN SELECT
  if (
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_cash_clusters_tick_all_uncapped\b/i.test(
      cleaned
    )
  ) {
    if (
      /FOR\s+w\s+IN[\s\S]*?\bJOIN\s+(?:public\.)?table_seats\b[\s\S]*?FROM\s+(?:public\.)?fn_cash_clusters_to_tick/i.test(
        cleaned
      )
    ) {
      hits.push(
        'fn_cash_clusters_tick_all_uncapped eagerly joins table_seats inside outer `FOR w IN SELECT` instead of lazy evaluation'
      );
    }
    if (!/interval\s+'180 seconds'/i.test(cleaned)) {
      hits.push('fn_cash_clusters_tick_all_uncapped drops 180s dormant rest interval');
    }
  }

  return hits;
}

describe('LAW: Supabase CPU Wave 3 - monitoring snapshot, video catalog pushdown, single-pass admission & lazy cluster tick', () => {
  const sqlW3 = readFileSync(join(MIG_DIR, MIG_W3), 'utf8');
  const sqlW3Push = readFileSync(join(MIG_DIR, MIG_W3_PUSH), 'utf8');

  it('static regression detectors reject pre-Wave-3 anti-patterns and accept Wave 3 implementations', () => {
    expect(
      findWave3SqlRegressionViolations(
        `CREATE OR REPLACE FUNCTION public.fn_monitoring_health_snapshot(p integer) RETURNS void LANGUAGE sql AS $function$ SELECT 1 FROM public.financial_alerts; $function$;`
      )
    ).toHaveLength(1);

    expect(
      findWave3SqlRegressionViolations(
        `CREATE OR REPLACE VIEW public.video_library_public_catalog WITH (security_barrier = true, security_invoker = true) AS SELECT id FROM public.video_library_videos WHERE public.fn_is_video_library_asset_eligible(id);`
      )
    ).toHaveLength(1);

    expect(
      findWave3SqlRegressionViolations(
        `CREATE OR REPLACE FUNCTION public.fn_ca_tournament_admission_snapshot(p uuid[]) RETURNS jsonb LANGUAGE plpgsql AS $function$ BEGIN PERFORM 1 FROM public.tournaments; PERFORM 1 FROM public.tournaments; RETURN '{}'::jsonb; END $function$;`
      )
    ).toHaveLength(1);

    expect(
      findWave3SqlRegressionViolations(
        `CREATE OR REPLACE FUNCTION public.fn_cash_clusters_tick_all_uncapped(p jsonb) RETURNS jsonb LANGUAGE plpgsql AS $function$ BEGIN FOR w IN SELECT EXISTS (SELECT 1 FROM public.tables t JOIN public.table_seats ts ON ts.table_id = t.id) FROM public.fn_cash_clusters_to_tick() l LOOP NULL; END LOOP; RETURN '{}'::jsonb; END $function$;`
      )
    ).toHaveLength(2);

    expect(findWave3SqlRegressionViolations(sqlW3)).toEqual([]);
  });

  it('Wave 3 migration (20261221200102) passes all static transaction, cost, probe, security, lock, pin, and live-proof gates', () => {
    expect(migrationTransactionShape(MIG_W3, sqlW3)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_W3, sqlW3)).toEqual([]);
    expect(missingProbes(sqlW3)).toEqual([]);
    expect(lintMigration(sqlW3, MIG_W3)).toEqual([]);
    expect(findBannedDashLines(sqlW3)).toEqual([]);
    expect(findTournamentHotRowLockViolations(sqlW3)).toEqual([]);
    expect(
      tableSizeAndLockFindings(
        MIG_W3,
        sqlW3,
        new Map([
          ['public.table_seats', 85159],
          ['public.tournament_rake_settlements', 28014],
          ['public.financial_alerts', 27829],
          ['public.cron_execution_log', 21626],
          ['public.push_outbox', 22194],
          ['public.horse_observation_capture_work', 5896],
          ['public.video_library_videos', 1722],
          ['public.cash_games', 752],
          ['public.poker_news', 616],
        ])
      )
    ).toEqual([]);
    expect(replacesMd5Pins(sqlW3)).toHaveLength(3);
    expect(undeclaredNotNullPredicates(sqlW3)).toEqual([]);
    expect(undeclaredNotNullPredicates(sqlW3Push)).toEqual([]);
    expect(migrationTransactionShape(MIG_W3_PUSH, sqlW3Push)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_W3_PUSH, sqlW3Push)).toEqual([]);
    expect(lintMigration(sqlW3Push, MIG_W3_PUSH)).toEqual([]);
    const proofs = declaredProofs(sqlW3);
    expect(proofs).toHaveLength(1);
    expect(proofs.every(proofIsRunnable)).toBe(true);
    const pushProofs = declaredProofs(sqlW3Push);
    expect(pushProofs).toHaveLength(1);
    expect(pushProofs.every(proofIsRunnable)).toBe(true);
  });

  it('every migration >= 20261221200102 obeys all Wave 3 CPU class guards', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= ENFORCE_FROM)
      .sort();
    expect(files).toContain(MIG_W3);
    for (const file of files) {
      const sql = readFileSync(join(MIG_DIR, file), 'utf8');
      expect(findWave3SqlRegressionViolations(sql), file).toEqual([]);
    }
  });

  it('executes native PostgreSQL 17 fails-before / passes-after harness cleanly', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-database-cpu-wave3-hygiene.py')],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120_000,
      }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('PG17_CPU_WAVE3_HYGIENE_PROOF_OK');
  }, 120_000);
});
