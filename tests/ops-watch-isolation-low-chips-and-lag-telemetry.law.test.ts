import { readFileSync } from 'node:fs';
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
import { engineObjectsChanged, isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';

const ROOT = resolve(__dirname, '..');
const MIG_NAME = '20261230193000_harden_watch_isolation_low_chips_lag_snapshot_and_health.sql';
const MIG_SQL = readFileSync(resolve(ROOT, 'supabase/migrations', MIG_NAME), 'utf8');

describe('2026-12-30 per-watch isolation, lag activity snapshot, and global to_regprocedure health guard', () => {
  it('migration satisfies immediate non-engine install, transaction, cost, probe, and security laws', () => {
    expect(namingProblems(MIG_NAME)).toEqual([]);
    expect(engineObjectsChanged(MIG_SQL)).toEqual([]);
    expect(isNonEngineMigration(MIG_SQL)).toBe(true);
    expect(migrationTransactionShape(MIG_NAME, MIG_SQL).ok).toBe(true);
    expect(migrationCostRisks(MIG_NAME, MIG_SQL)).toEqual([]);
    expect(missingProbes(MIG_SQL, { rejectConditionalOnly: true })).toEqual([]);
    expect(findCronJobDirectDmlViolations(MIG_SQL)).toEqual([]);
    expect(findProcedureSetSearchPathViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateSchemaRevokeViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateFunctionPublicExecViolations(MIG_SQL)).toEqual([]);
    expect(findBannedDashLines(MIG_SQL)).toEqual([]);
    expect(MIG_SQL).not.toContain('supabase_migrations');
    expect(MIG_SQL.match(/^-- @live-proof: .+/gm)?.length).toBe(4);
    expect(MIG_SQL).toContain("SET LOCAL lock_timeout = '3s';");
    expect(MIG_SQL).toContain("SET LOCAL statement_timeout = '8s';");
  });

  it('sp_ca_minute_watch_dispatcher enforces per-watch timeout isolation, health telemetry, and active alerting', () => {
    expect(MIG_SQL).toContain("PERFORM set_config('statement_timeout', v_step.step_timeout, true);");
    expect(MIG_SQL).toContain("PERFORM set_config('statement_timeout', '55s', true);");
    expect(MIG_SQL).toContain('CREATE TABLE IF NOT EXISTS smarter_private.dispatcher_step_telemetry');
    expect(MIG_SQL).toContain('REVOKE ALL ON TABLE smarter_private.dispatcher_step_telemetry FROM PUBLIC, anon, authenticated;');
    expect(MIG_SQL).toContain("'minute-watch-missing-signature'");
    expect(MIG_SQL).toContain("'minute-watch-error:' || v_step.watch_name");
  });

  it('fn_ca_post_commit_lag_watch snapshots sanitized pg_stat_activity blockers when lagging', () => {
    expect(MIG_SQL).toContain('pg_catalog.pg_stat_activity');
    expect(MIG_SQL).toContain("'db_activity_snapshot', v_activity_snapshot");
    expect(MIG_SQL).toContain("regexp_replace(COALESCE(a.query, ''), '''[^'']*''', '''?''', 'g')");
  });

  it('fn_ca_minute_watch_health_summary audits every to_regprocedure literal in public and smarter_private', () => {
    expect(MIG_SQL).toContain("CREATE OR REPLACE FUNCTION public.fn_ca_minute_watch_health_summary()");
    expect(MIG_SQL).toContain("AND to_regprocedure(m[1]) IS NULL");
    expect(MIG_SQL).toContain('REVOKE ALL ON FUNCTION public.fn_ca_minute_watch_health_summary() FROM PUBLIC, anon, authenticated;');
    expect(MIG_SQL).toContain('GRANT EXECUTE ON FUNCTION public.fn_ca_minute_watch_health_summary() TO service_role;');
  });
});
