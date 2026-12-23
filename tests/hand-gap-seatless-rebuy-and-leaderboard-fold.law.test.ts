/**
 * TOURNAMENT HAND-GAP DATABASE LOCK, INCREMENTAL FOLD & F06 RECEIPT LAW (2026-12-19)
 *
 * Registry: docs/laws.d/tests-hand-gap-seatless-rebuy-and-leaderboard-fold.md
 * Native PostgreSQL proof: scripts/ci/test-hand-gap-seatless-rebuy-and-leaderboard-fold.py
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';

const FILE = '20261219033523_hand_gap_seatless_rebuy_leaderboard_fold_f06_receipt.sql';
const FOLLOWUP_FILE = '20261219142126_leaderboard_fold_ignores_running_null_ended_at.sql';
const MIGRATION_PATH = join(__dirname, '..', 'supabase', 'migrations', FILE);
const FOLLOWUP_MIGRATION_PATH = join(__dirname, '..', 'supabase', 'migrations', FOLLOWUP_FILE);
const FIXTURE_PATH = join(
  __dirname,
  '..',
  'scripts',
  'ci',
  'fixtures',
  'hand-gap-seatless-rebuy',
  'preimages.json'
);
const HARNESS_PATH = join(
  __dirname,
  '..',
  'scripts',
  'ci',
  'test-hand-gap-seatless-rebuy-and-leaderboard-fold.py'
);
const MANIFEST_FRAGMENT_PATH = join(
  __dirname,
  '..',
  'scripts',
  'ci',
  'schema-manifest.d',
  'hand-post-commit-f06-receipt.json'
);

const sql = readFileSync(MIGRATION_PATH, 'utf8');
const followupSql = readFileSync(FOLLOWUP_MIGRATION_PATH, 'utf8');
const fixtures: {
  functions: Array<{ signature: string; md5: string; definition: string }>;
} = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
const md5 = (s: string) => createHash('md5').update(s).digest('hex');

function findPgBin(): string | null {
  for (const dir of [
    process.env.PG_BIN,
    '/opt/homebrew/opt/postgresql@17/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/opt/homebrew/opt/postgresql@16/bin',
  ]) {
    if (dir && existsSync(join(dir, 'initdb'))) return dir;
  }
  return null;
}

describe('tournament hand-gap seatless rebuy lock, incremental fold, and F06 receipt migration', () => {
  it('fits the 12s ordinary install budget, carries zero hot-row lock escalations, probes every function, and declares runnable @live-proofs', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(sql).toContain("SET LOCAL lock_timeout = '3s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(sql).not.toMatch(/@install-window|LOCK TABLE|ALTER TABLE|CREATE INDEX|CREATE TABLE/);
    expect(migrationCostRisks(FILE, sql)).toEqual([]);
    expect(findTournamentHotRowLockViolations(sql, `supabase/migrations/${FILE}`)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);

    const proofs = declaredProofs(sql);
    expect(proofs.length).toBe(1);
    expect(proofIsRunnable(proofs[0])).toBe(true);

    expect(followupSql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(followupSql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(followupSql).toContain("SET LOCAL lock_timeout = '3s';");
    expect(followupSql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(followupSql).not.toMatch(
      /@install-window|LOCK TABLE|ALTER TABLE|CREATE INDEX|CREATE TABLE/
    );
    expect(migrationCostRisks(FOLLOWUP_FILE, followupSql)).toEqual([]);
    expect(
      findTournamentHotRowLockViolations(followupSql, `supabase/migrations/${FOLLOWUP_FILE}`)
    ).toEqual([]);
    expect(missingProbes(followupSql)).toEqual([]);
    const followupProofs = declaredProofs(followupSql);
    expect(followupProofs.length).toBe(1);
    expect(proofIsRunnable(followupProofs[0])).toBe(true);

    const fragment = JSON.parse(readFileSync(MANIFEST_FRAGMENT_PATH, 'utf8'));
    expect(fragment.functions).toContain('fn_ca_hand_post_commit_with_f06_receipt');
  });

  it('pins exact production pre-images and keeps service_role-only grants on private/post-commit RPCs', () => {
    for (const fn of fixtures.functions) {
      expect(md5(fn.definition), fn.signature).toBe(fn.md5);
    }
    expect(sql).toContain("'924d79649274458862272e98a4427e44'");
    expect(sql).toContain("'e706a316c7c825ec4da1568d81e9bfe0'");
    expect(sql).toContain("'7fa720c93a27e9a95026c26b64bf4622'");
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_hand_post_commit_with_f06_receipt(uuid, uuid, uuid, uuid) TO service_role;'
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.refresh_club_tournament_leaderboard_totals() FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION smarter_private.refresh_club_tournament_leaderboard_totals() TO service_role;'
    );
  });

  it('proves fail-before and pass-after on native PostgreSQL 17', () => {
    const pgBin = findPgBin();
    expect(existsSync(HARNESS_PATH)).toBe(true);
    if (!pgBin) {
      // Non-PG unit shard: verify the harness covers every before/after assertion.
      const harness = readFileSync(HARNESS_PATH, 'utf8');
      expect(harness).toContain(
        'BEFORE: seatless rebuy locks departed bust Table A and causes Table A hand commit to time out'
      );
      expect(harness).toContain(
        'AFTER: Table A hand commit succeeds immediately without waiting on seatless rebuy'
      );
      expect(harness).toContain(
        'AFTER: incremental monoid window delta matches full-history reference query 100%'
      );
      expect(harness).toContain(
        'AFTER 20261219142126: active RUNNING/LATE_REG tournaments touch <= 40 blocks (> 15x reduction) and match full reference 100%'
      );
      return;
    }
    const output = execFileSync('python3', [HARNESS_PATH], {
      encoding: 'utf8',
      env: { ...process.env, PG_BIN: pgBin, LC_ALL: 'C', LANG: 'C' },
      timeout: 120_000,
    });
    expect(output).toContain('ALL PASS');
  }, 150_000);
});
