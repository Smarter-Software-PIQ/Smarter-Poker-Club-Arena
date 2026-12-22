import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
import { findWave2RoutineRegressionViolations } from './database-cpu-wave2-hygiene.law.test';

const ROOT = join(__dirname, '..');
const MIG_FILE = '20261221203954_club_member_wallet_private_signals_and_owner_snapshots.sql';
const MIG_PATH = join(ROOT, 'supabase', 'migrations', MIG_FILE);

describe('LAW: Club member wallet private Broadcast signals & zero-roundtrip owner wallet snapshots', () => {
  const sql = readFileSync(MIG_PATH, 'utf8');

  it('passes all 10 static migration safety, lock, security, probe, pin, and Wave 2 CPU gates', () => {
    expect(migrationTransactionShape(MIG_FILE, sql)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_FILE, sql)).toEqual([]);
    expect(missingProbes(MIG_FILE, sql)).toEqual([]);
    expect(lintMigration(sql, MIG_FILE)).toEqual([]);
    expect(findBannedDashLines(sql)).toEqual([]);
    expect(findTournamentHotRowLockViolations(sql)).toEqual([]);
    expect(
      tableSizeAndLockFindings(
        MIG_FILE,
        sql,
        new Map([
          ['public.club_members', 50000],
          ['public.agents', 10000],
        ])
      )
    ).toEqual([]);
    expect(findWave2RoutineRegressionViolations(sql)).toEqual([]);
    expect(replacesMd5Pins(sql)).toHaveLength(3);
    const proofs = declaredProofs(sql);
    expect(proofs).toHaveLength(1);
    expect(proofs.every(proofIsRunnable)).toBe(true);
  });

  it('registers new helper functions in scripts/ci/schema-manifest.d/', () => {
    const manifest = JSON.parse(
      readFileSync(
        join(ROOT, 'scripts/ci/schema-manifest.d/club-member-wallet-private-signals.json'),
        'utf8'
      )
    ) as { functions?: string[] };
    expect(manifest.functions).toEqual(
      expect.arrayContaining(['fn_publish_club_roster_wallet', 'fn_publish_owner_wallet_snapshot'])
    );
  });

  it('passes native PostgreSQL 17 fails-before / passes-after behavioral execution', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-club-member-wallet-private-signals-postgres.py')],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120_000,
      }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('club-member-wallet-private-signals-postgres-passed');
  });
});
