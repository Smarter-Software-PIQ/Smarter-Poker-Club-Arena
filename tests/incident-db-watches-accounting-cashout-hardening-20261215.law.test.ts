/**
 * INCIDENT HARDENING: WATCHES, SEALED INVENTORY POPULATION, CASHOUT TIMEOUTS,
 * RECEIPT PRUNER, AND CRON COLLISION STAGGER (2026-12-15)
 *
 * Pins the permanent root-cause fixes in migration
 * `20261215160638_attention_watches_inventory_population_and_cashout_timeout.sql`:
 *
 *  1. `fn_ca_free_buy_funding_watch()`: `early_prize_promo` reuses materialized
 *     `promo_send_legs` instead of running a 4.74M-cost CROSS JOIN LATERAL over
 *     `chip_ledger` (eliminates 60s timeout drift `96e82cd0` / `b37e550b`).
 *  2. `fn_union_pnl_inventory_population()` + `fn_union_pnl_inventory_seal_advance()`
 *     + `smarter_private.union_pnl_inventory_sealed_populations`: persists and
 *     cryptographically verifies (`md5(projection::text) = checkpoints.result_md5`)
 *     sealed weekly inventory populations while eliminating 3x 7.5M-row JSONB
 *     materializations on cold misses, moving the exact pin in
 *     `smarter_private.original_inventory_proof_sources_match()`.
 *  3. `fn_ca_engine_crash_watch_selfcheck()`: probes the tick's shared advisory
 *     lock non-blockingly and defers firing between 90s and 150s while a live
 *     tick is actively running (eliminates false `EngineCrashAlarmSilent`).
 *  4. `idx_ca_hand_fact_projection_receipts_projected_at_asc_cover` + cron batch
 *     tuned from 3000 to 750 via `cron.alter_job` (eliminates 23+ timeouts/48h).
 *  5. Cashout RPC `statement_timeout` ('10s') strictly below Node's
 *     `DEFAULT_CLIENT_TIMEOUT_MS` (15,000ms in `cashAccountingBatchBudget.ts`)
 *     so Postgres cancels before Node aborts with an unconfirmed timeout.
 *  6. Heavy `:19/:20/:21` cron collision stagger via `cron.alter_job`.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import {
  findBannedDashLines,
  findCronJobDirectDmlViolations,
  findHeavyProbeViolations,
  findProcedureSetSearchPathViolations,
} from '../scripts/ci/check-new-migration-law-invariants.mjs';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const MIG_FILE = '20261215160638_attention_watches_inventory_population_and_cashout_timeout.sql';
const sql = readFileSync(join(MIG_DIR, MIG_FILE), 'utf8');

function newestMigrationMatching(needle: RegExp): { file: string; sql: string } {
  const files = readdirSync(MIG_DIR)
    .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= MIG_FILE)
    .sort();
  let match = { file: MIG_FILE, sql };
  for (const f of files) {
    const body = readFileSync(join(MIG_DIR, f), 'utf8');
    if (needle.test(body)) match = { file: f, sql: body };
  }
  return match;
}

describe('incident hardening 20261215160638 (watches, sealed inventory, cashout timeout, cron stagger)', () => {
  it('passes transaction shape, concurrent preamble, cost shape, probes, dash, and cron/procedure guards', () => {
    const shape = migrationTransactionShape(MIG_FILE, sql);
    expect(shape.ok, shape.ok ? '' : shape.reason).toBe(true);
    expect(migrationCostRisks(MIG_FILE, sql)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);
    expect(findBannedDashLines(sql)).toEqual([]);
    expect(findHeavyProbeViolations(sql)).toEqual([]);
    expect(findCronJobDirectDmlViolations(sql)).toEqual([]);
    expect(findProcedureSetSearchPathViolations(sql)).toEqual([]);
    expect(sql).toMatch(
      /^-- @live-proof: smarter_private\.original_inventory_proof_sources_match\(\) IS TRUE$/m
    );
    expect(sql).toContain('idx_ca_hand_fact_projection_receipts_projected_at_asc_cover');
  });

  it('LAW 1: early_prize_promo in fn_ca_free_buy_funding_watch joins promo_send_legs instead of lateral scanning chip_ledger', () => {
    const latest = newestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.fn_ca_free_buy_funding_watch\(\)/
    );
    const earlyIdx = latest.sql.indexOf("SELECT 'early_prize_promo'");
    const nextIdx = latest.sql.indexOf("SELECT 'free_buy_without_format'", earlyIdx);
    expect(earlyIdx).toBeGreaterThan(-1);
    expect(nextIdx).toBeGreaterThan(earlyIdx);
    const earlyBranch = latest.sql.slice(earlyIdx, nextIdx);
    expect(earlyBranch).toContain('JOIN promo_send_legs cl');
    expect(earlyBranch).not.toMatch(/FROM\s+public\.chip_ledger/i);
    expect(earlyBranch).not.toMatch(/CROSS\s+JOIN\s+LATERAL/i);
  });

  it('LAW 2: fn_union_pnl_inventory_population verifies sealed populations against checkpoints.result_md5 and keeps proof pins intact', () => {
    const latest = newestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.fn_union_pnl_inventory_population\(/
    );
    expect(latest.sql).toContain('smarter_private.union_pnl_inventory_sealed_populations');
    expect(latest.sql).toContain('AND sp.projection_md5=c.result_md5');
    expect(latest.sql).toContain('AND md5(sp.projection::text)=c.result_md5');
    expect(latest.sql).toContain('original_inventory_proof_sources_match()');
    const createTable = latest.sql.slice(
      latest.sql.indexOf(
        'CREATE TABLE IF NOT EXISTS smarter_private.union_pnl_inventory_sealed_populations'
      ),
      latest.sql.indexOf('ALTER TABLE smarter_private.union_pnl_inventory_sealed_populations')
    );
    expect(createTable).not.toMatch(/\bREFERENCES\b/i);
    const manifestPath = join(
      ROOT,
      'scripts/ci/schema-manifest.d/union-pnl-inventory-sealed-populations.json'
    );
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { tables?: string[] };
    expect(manifest.tables).toContain('smarter_private.union_pnl_inventory_sealed_populations');
  });

  it('LAW 3: fn_ca_engine_crash_watch_selfcheck probes the tick lock non-blockingly and caps deferral at 150s', () => {
    const latest = newestMigrationMatching(
      /CREATE OR REPLACE FUNCTION public\.fn_ca_engine_crash_watch_selfcheck\(\)/
    );
    expect(latest.sql).toContain(
      "pg_catalog.pg_try_advisory_lock_shared(hashtextextended('ca-engine-crash-watch-tick', 0))"
    );
    expect(latest.sql).toContain(
      "pg_catalog.pg_advisory_unlock_shared(hashtextextended('ca-engine-crash-watch-tick', 0))"
    );
    expect(latest.sql).toContain("interval '150 seconds'");
    expect(latest.sql).toContain(
      'ELSIF v_problem IS NULL AND NOT v_defer AND st.silent_event_key IS NOT NULL'
    );
  });

  it('LAW 4: cashout RPC statement_timeout stays strictly below Node DEFAULT_CLIENT_TIMEOUT_MS', () => {
    const budgetSrc = readFileSync(
      join(ROOT, 'server/src/services/cashAccountingBatchBudget.ts'),
      'utf8'
    );
    const clientMatch = budgetSrc.match(
      /export\s+const\s+DEFAULT_CLIENT_TIMEOUT_MS\s*=\s*([0-9_]+)\s*;/
    );
    expect(clientMatch, 'DEFAULT_CLIENT_TIMEOUT_MS must be defined').toBeTruthy();
    const clientTimeoutMs = Number(clientMatch![1].replace(/_/g, ''));
    expect(clientTimeoutMs).toBeGreaterThanOrEqual(15_000);

    for (const fn of [
      'fn_cashout_seat_occupancy',
      'fn_cashout_unfunded_seat_occupancy',
      'atomic_seat_cashout_locked',
    ]) {
      const latest = newestMigrationMatching(
        new RegExp(`\\b${fn}\\b[\\s\\S]*?statement_timeout`, 'i')
      );
      const m = latest.sql.match(
        new RegExp(
          `ALTER\\s+FUNCTION\\s+public\\.${fn}\\([^)]*\\)\\s+SET\\s+statement_timeout\\s*=\\s*'(\\d+)s'`,
          'i'
        )
      );
      expect(m, `${fn} must set explicit statement_timeout in ${latest.file}`).toBeTruthy();
      const serverTimeoutMs = Number(m![1]) * 1000;
      expect(
        serverTimeoutMs,
        `${fn} server statement_timeout (${serverTimeoutMs}ms) must be strictly below Node DEFAULT_CLIENT_TIMEOUT_MS (${clientTimeoutMs}ms)`
      ).toBeLessThan(clientTimeoutMs);
    }
  });

  it('LAW 5: receipt retention cron batch is bounded to 750 and :19/:20/:21 heavy crons are staggered via cron.alter_job', () => {
    expect(sql).toContain('fn_ca_prune_hand_fact_projection_receipts(750)');
    expect(sql).toContain("jobname = 'tournament_rake_settlement_check_hourly'");
    expect(sql).toContain("schedule := '11 * * * *'");
    expect(sql).toContain("jobname = 'ca-diamond-trial-balance-hourly'");
    expect(sql).toContain("schedule := '32 * * * *'");
    expect(sql).toContain("jobname = 'ca-stats-witness-audit-15m'");
    expect(sql).toContain("schedule := '18,48 * * * *'");
  });
});
