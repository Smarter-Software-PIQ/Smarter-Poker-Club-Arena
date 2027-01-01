import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { namingProblems } from '../scripts/ci/check-new-migration-version-collisions.mjs';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';

const ROOT = resolve(__dirname, '..');
const MIG_NAME = '20261229145200_treasury_selftest_monday_close_grace_window.sql';
const MIG_SQL = readFileSync(resolve(ROOT, 'supabase/migrations', MIG_NAME), 'utf8');

describe('fn_union_treasury_selftest Monday active-close 2h grace window (#465009)', () => {
  it('satisfies transaction, cost, probe-exemption, dash, grant, and 60s timeout laws', () => {
    expect(namingProblems(MIG_NAME)).toEqual([]);
    expect(migrationTransactionShape(MIG_NAME, MIG_SQL).ok).toBe(true);
    expect(migrationCostRisks(MIG_NAME, MIG_SQL)).toEqual([]);
    expect(missingProbes(MIG_SQL, { rejectConditionalOnly: true })).toEqual([]);
    expect(findBannedDashLines(MIG_SQL)).toEqual([]);
    expect(MIG_SQL).toMatch(/^-- @live-proof: .+/m);
    expect(MIG_SQL).toContain("SET statement_timeout TO '60s'");
    expect(MIG_SQL).toContain(
      "now() < public.fn_union_accounting_run_at(public.fn_union_week_start(now())) + interval '2 hours'"
    );
    expect(MIG_SQL).toContain("AND qf.status = 'failed'");
    expect(MIG_SQL).toContain(
      'REVOKE ALL ON FUNCTION public.fn_union_treasury_selftest() FROM PUBLIC, anon, authenticated;'
    );
    expect(MIG_SQL).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_union_treasury_selftest() TO service_role;'
    );
  });

  it('proves fail-before and pass-after SQL semantics on isolated PostgreSQL 17', () => {
    const pgBins = ['/opt/homebrew/opt/postgresql@17/bin/initdb', '/usr/lib/postgresql/17/bin/initdb'];
    if (!pgBins.some((p) => existsSync(p))) {
      return;
    }
    const out = execFileSync(
      'python3',
      ['-B', resolve(ROOT, 'scripts/ci/test-treasury-selftest-monday-close-grace-pg17.py')],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60_000,
      }
    );
    expect(out).toContain(
      'PASS: PG17 fail-before/pass-after treasury selftest Monday close grace window (#465009)'
    );
  }, 60_000);
});
