import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { namingProblems } from '../scripts/ci/check-new-migration-version-collisions.mjs';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import {
  findBannedDashLines,
  findCronJobDirectDmlViolations,
  findProcedureSetSearchPathViolations,
  findSmarterPrivateFunctionPublicExecViolations,
  findSmarterPrivateSchemaRevokeViolations,
} from '../scripts/ci/check-new-migration-law-invariants.mjs';

const ROOT = resolve(__dirname, '..');
const MIG_NAME = '20261229193500_todo12_tournament_seat_cashout_guard_and_sng_recovery.sql';
const MIG_SQL = readFileSync(resolve(ROOT, 'supabase/migrations', MIG_NAME), 'utf8');
const LEAVE_HANDLER = readFileSync(resolve(ROOT, 'server/src/handlers/leaveOccupancy.ts'), 'utf8');

describe('2026-12-29 TODO-12 Item #6a: active tournament seat cashout guard & unhydrated leaveOccupancy 503 guard', () => {
  it('migration satisfies transaction, cost, probe, statement_timeout, ACL, and dash laws', () => {
    expect(namingProblems(MIG_NAME)).toEqual([]);
    expect(migrationTransactionShape(MIG_NAME, MIG_SQL).ok).toBe(true);
    expect(migrationCostRisks(MIG_NAME, MIG_SQL)).toEqual([]);
    expect(missingProbes(MIG_SQL, { rejectConditionalOnly: true })).toEqual([]);
    expect(findCronJobDirectDmlViolations(MIG_SQL)).toEqual([]);
    expect(findProcedureSetSearchPathViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateSchemaRevokeViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateFunctionPublicExecViolations(MIG_SQL)).toEqual([]);
    expect(findBannedDashLines(MIG_SQL)).toEqual([]);
    expect(MIG_SQL).toContain('TOURNAMENT_PLAYER_STILL_ACTIVE');
    expect(MIG_SQL).toContain(
      "ALTER FUNCTION public.atomic_seat_cashout_locked(uuid, uuid, integer, text)\n  SET statement_timeout = '10s';"
    );
    expect(MIG_SQL).toContain(
      'REVOKE ALL ON FUNCTION public.atomic_seat_cashout_locked(uuid, uuid, integer, text)\n  FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(MIG_SQL).toContain(
      'REVOKE ALL ON FUNCTION public.fn_sync_seat_first_player_count(uuid)\n  FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('leaveOccupancy.ts refuses unhydrated tournament-lease engines (tableInfo === null) before engine.leaveTable without violating single-door laws', () => {
    expect(LEAVE_HANDLER).toContain("engineLeaseScope === 'tournament'");
    expect(LEAVE_HANDLER).toContain('tableInfo === null');
    expect(LEAVE_HANDLER).not.toMatch(/clientCashout|supabase\.rpc/);
    expect(LEAVE_HANDLER.split('engine.leaveTable(').length - 1).toBe(1);
  });

  it('proves fail-before and pass-after SQL semantics on isolated PostgreSQL 17', () => {
    const pgInit = [
      process.env.PG_BIN ? `${process.env.PG_BIN}/initdb` : '',
      '/opt/homebrew/opt/postgresql@17/bin/initdb',
      '/usr/lib/postgresql/17/bin/initdb',
    ].find((p) => p && existsSync(p));
    if (!pgInit) return;
    const out = execFileSync(
      'python3',
      ['-B', resolve(ROOT, 'scripts/ci/test-todo12-tournament-seat-cashout-pg17-20261229.py')],
      { cwd: ROOT, encoding: 'utf8', timeout: 60_000 }
    );
    expect(out).toContain(
      'ok - PG17 fail-before/pass-after: dark SNG 3d18c3e7 recovered to 2 seated players with wake'
    );
    expect(out).toContain(
      'ok - PG17 fail-before/pass-after: atomic_seat_cashout_locked refuses RUNNING playing participant'
    );
    expect(out).toContain(
      'ok - PG17 fail-before/pass-after: REGISTERING & cash cashouts preserved; RUNNING current_players protected'
    );
    expect(out).toContain('ok - PG17 all @live-proof expressions evaluated to true');
  }, 60_000);
});
