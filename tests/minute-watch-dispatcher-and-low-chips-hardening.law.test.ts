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
const MIG_NAME = '20261230180500_harden_minute_watch_dispatcher_low_chips_and_ad_map.sql';
const MIG_SQL = readFileSync(resolve(ROOT, 'supabase/migrations', MIG_NAME), 'utf8');

describe('2026-12-30 minute-watch dispatcher, fn_low_chips_candidates, and Meta ad map hardening', () => {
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

  it('sp_ca_minute_watch_dispatcher checks exact pg_proc identity signatures for all default-arg watches', () => {
    // Regression guard: PostgreSQL to_regprocedure('fn()') returns NULL for functions with DEFAULT args.
    const bannedZeroArgChecks = [
      "to_regprocedure('smarter_private.reliability_tick()')",
      "to_regprocedure('smarter_private.reliability_runbooks_run()')",
      "to_regprocedure('public.fn_ca_bound_outside_snapshots()')",
      "to_regprocedure('public.fn_ca_hetzner_network_watch()')",
      "to_regprocedure('public.fn_lightning_alert_sweep()')",
    ];
    for (const banned of bannedZeroArgChecks) {
      expect(MIG_SQL).not.toContain(banned);
    }

    const requiredExactSigs = [
      "smarter_private.reliability_tick(timestamp with time zone)",
      "smarter_private.reliability_runbooks_run(timestamp with time zone,boolean,uuid)",
      "public.fn_ca_bound_outside_snapshots(interval)",
      "public.fn_ca_hetzner_network_watch(timestamp with time zone)",
      "public.fn_lightning_alert_sweep(timestamp with time zone)",
    ];
    for (const sig of requiredExactSigs) {
      expect(MIG_SQL).toContain(`to_regprocedure('${sig}')`);
    }

    // Hardening: missing watches are surfaced in missing / missing_count and errors instead of silent skip.
    expect(MIG_SQL).toContain("'missing_count'");
    expect(MIG_SQL).toContain("'missing', to_jsonb(v_missing)");
  });

  it('fn_low_chips_candidates drives from human club_members via LATERAL instead of scanning horse chip_ledger rows', () => {
    expect(MIG_SQL).toContain('WITH human_members AS MATERIALIZED');
    expect(MIG_SQL).toContain('recent_human_ledger AS MATERIALIZED');
    expect(MIG_SQL).toContain('FROM human_members hm\n      CROSS JOIN LATERAL');
    expect(MIG_SQL).toContain('REVOKE ALL ON FUNCTION public.fn_low_chips_candidates(uuid) FROM PUBLIC, anon, authenticated;');
    expect(MIG_SQL).toContain('GRANT EXECUTE ON FUNCTION public.fn_low_chips_candidates(uuid) TO service_role;');
  });

  it('explicitly maps Meta ad creative 120249378368230539 without overwriting operator rows', () => {
    expect(MIG_SQL).toContain("('120249378368230539', 'chips25', 'New Leads Ad', 'operator')");
    expect(MIG_SQL).toContain('ON CONFLICT (ad_or_campaign_id) DO NOTHING;');
  });
});
