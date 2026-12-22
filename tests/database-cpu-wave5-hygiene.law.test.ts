/**
 * LAW: DATABASE CPU WAVE 5 - SARGABLE `profiles`, GENERIC-PLAN `poker_news`,
 *      COVERING `accounting_conversations`, TOURNAMENT-LEADING `free_buy_ticket_redemptions`
 *      & HOT-UPDATE FILLFACTOR (2026-12-22)
 *
 * Registry: docs/laws.d/tests-database-cpu-wave5-hygiene.md
 *
 * Root causes closed by migration 20261222145700:
 *   1. `public.profiles` (9,014 rows, 2,647 pages) accumulated 3,051,330 sequential
 *      scans (26.08B rows scanned) because `idx_profiles_username` had been dropped
 *      leaving only expression indexes on `lower(username)` (unusable for PostgREST
 *      `WHERE username = $1`), zero index existed on `email` or `lower(email)`, and
 *      zero index existed on `is_horse` or `(id::text) INCLUDE (is_horse)`.
 *   2. `public.poker_news` (5,034 rows, 616 pages) accumulated 169,860 sequential
 *      scans (844.9M rows scanned) because partial `WHERE is_published` indexes
 *      cannot be proven under PostgreSQL generic prepared plans (`WHERE is_published = $1`).
 *   3. `public.accounting_conversations` (604,191 7-column lookups by `conversation_id`)
 *      required heap fetches on every call because the existing INCLUDE index covered
 *      only 2 of the 6 projected payload columns.
 *   4. `smarter_private.free_buy_ticket_redemptions` (108,346 rows, 1,318 pages)
 *      accumulated 8,899 sequential scans (696.5M rows scanned) because its unique
 *      partial index led with `user_id` while tournament completion queries
 *      `WHERE tournament_id = NEW.id AND returned_at IS NULL`.
 *   5. Default `fillfactor = 100` on 5 high-fanout update tables (`ca_promo_play_through_grants`,
 *      `ca_promo_principal_custody`, `club_members`, `trivia_questions`,
 *      `training_question_cache`).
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
const ENFORCE_FROM = '20261222145700';
const MIG_W5 = '20261222145700_cpu_wave5_sargable_profiles_news_redemptions_and_hot_fillfactor.sql';

const PROTECTED_WAVE5_INDEXES = [
  'idx_profiles_username',
  'idx_profiles_email',
  'idx_profiles_email_lower',
  'idx_profiles_is_horse_id',
  'idx_profiles_id_text_is_horse',
  'idx_poker_news_pub_published_at',
  'idx_poker_news_pub_cat_published_at',
  'idx_poker_news_pub_views_published_at',
  'idx_poker_news_source_pub_published_at',
  'idx_poker_news_source_scraped_at',
  'idx_accounting_conversations_conv_full_cover',
  'idx_free_buy_redemptions_live_tourn',
];

function stripComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

export function findWave5SqlRegressionViolations(sql: string): string[] {
  const cleaned = stripComments(sql);
  const hits: string[] = [];

  for (const idx of PROTECTED_WAVE5_INDEXES) {
    const dropRe = new RegExp(
      `\\bDROP\\s+INDEX\\s+(?:CONCURRENTLY\\s+)?(?:IF\\s+EXISTS\\s+)?(?:(?:public|smarter_private)\\.)?${idx}\\b`,
      'i'
    );
    if (dropRe.test(cleaned)) {
      hits.push(`drops protected Wave 5 CPU sargability index ${idx}`);
    }
  }

  for (const tbl of [
    'ca_promo_play_through_grants',
    'ca_promo_principal_custody',
    'club_members',
    'trivia_questions',
    'training_question_cache',
  ]) {
    const resetRe = new RegExp(
      `\\bALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:public\\.)?${tbl}\\s+RESET\\s*\\([^)]*\\bfillfactor\\b`,
      'i'
    );
    const ff100Re = new RegExp(
      `\\bALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:public\\.)?${tbl}\\s+SET\\s*\\([^)]*\\bfillfactor\\s*=\\s*(?:9[1-9]|100)\\b`,
      'i'
    );
    if (resetRe.test(cleaned) || ff100Re.test(cleaned)) {
      hits.push(`reverts HOT-update fillfactor protection on public.${tbl}`);
    }
  }

  return hits;
}

describe('LAW: Supabase CPU Wave 5 - sargable profiles/poker_news/redemptions/accounting indexes & HOT fillfactor', () => {
  const sqlW5 = readFileSync(join(MIG_DIR, MIG_W5), 'utf8');

  it('static regression detectors reject dropping protected Wave 5 indexes or reverting HOT fillfactor', () => {
    const badSql = `
      DROP INDEX CONCURRENTLY IF EXISTS public.idx_profiles_username;
      DROP INDEX IF EXISTS smarter_private.idx_free_buy_redemptions_live_tourn;
      ALTER TABLE public.ca_promo_play_through_grants RESET (fillfactor);
      ALTER TABLE public.club_members SET (fillfactor = 100);
    `;
    expect(findWave5SqlRegressionViolations(badSql)).toHaveLength(4);
    expect(findWave5SqlRegressionViolations(sqlW5)).toEqual([]);
  });

  it('Wave 5 migration (20261222145700) passes all static transaction, cost, probe, security, lock, pin, nullable, and live-proof gates', () => {
    expect(migrationTransactionShape(MIG_W5, sqlW5)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_W5, sqlW5)).toEqual([]);
    expect(missingProbes(sqlW5)).toEqual([]);
    expect(lintMigration(sqlW5, MIG_W5)).toEqual([]);
    expect(findBannedDashLines(sqlW5)).toEqual([]);
    expect(findTournamentHotRowLockViolations(sqlW5)).toEqual([]);
    expect(
      tableSizeAndLockFindings(
        MIG_W5,
        sqlW5,
        new Map([
          ['public.training_question_cache', 24071],
          ['public.trivia_questions', 5458],
          ['public.ca_promo_play_through_grants', 3759],
          ['public.profiles', 2647],
          ['public.ca_promo_principal_custody', 1427],
          ['smarter_private.free_buy_ticket_redemptions', 1318],
          ['public.poker_news', 616],
          ['public.club_members', 203],
          ['public.accounting_conversations', 130],
        ])
      )
    ).toEqual([]);
    expect(replacesMd5Pins(sqlW5)).toEqual([]);
    expect(undeclaredNotNullPredicates(sqlW5)).toEqual([]);
    const proofs = declaredProofs(sqlW5);
    expect(proofs).toHaveLength(1);
    expect(proofs.every(proofIsRunnable)).toBe(true);
  });

  it('every migration >= 20261222145700 obeys all Wave 5 CPU class guards', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= ENFORCE_FROM)
      .sort();
    expect(files).toContain(MIG_W5);
    for (const file of files) {
      const sql = readFileSync(join(MIG_DIR, file), 'utf8');
      expect(findWave5SqlRegressionViolations(sql), file).toEqual([]);
    }
  });

  it('executes native PostgreSQL 17 fails-before / passes-after harness cleanly', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-database-cpu-wave5-hygiene.py')],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120_000,
      }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('PG17_CPU_WAVE5_HYGIENE_PROOF_OK');
  }, 120_000);
});
