/**
 * LAW: ROSTER FUNDING USES INDEXED LATERAL LOOKUPS, UNION TREASURY SELFTEST
 * NEVER DEADLOCKS ON 8s TIMEOUTS, AND HORSE FUNDING DEFERS ON LIVE LIGHTNING
 * HANDS (2026-12-03, migration 20261203102431).
 *
 * Production audit root-cause fixes & permanent anti-regression guards:
 *   1. `public.ca_club_members_cash_window`: misestimated `occupancies` CTE
 *      forced full-index Merge Joins over `cash_participant_funding_receipts`
 *      and `cash_seat_move_receipts` (379k buffers / 57014 timeouts in
 *      `useRosterWinLoss.Load`). Fix: `CROSS JOIN LATERAL (... OFFSET 0)`.
 *   2. `public.fn_union_treasury_selftest`,
 *      `public.fn_union_rake_ledger_checkpoint_verify`, and
 *      `public.fn_bbj_contributions_total_verify`: inherited `service_role`'s
 *      8 s `statement_timeout` and stacked both 24 h full-table verifies into
 *      one cycle when expired together, rolling back `last_verified_at` in an
 *      infinite timeout loop. Fix: `SET statement_timeout TO '60s'` on all
 *      three + `v_verified_this_cycle` staggering (max one full-table verify
 *      per selftest call).
 *   3. `public.fn_horse_fund_from_treasury_before_maintenance_gate`: checks
 *      `smarter_private.lightning_addon_blocked_by_other_live_hand` under the
 *      seat lock and returns `{success:false, deferred:true,
 *      error:'lightning_hand_in_progress'}` instead of hitting
 *      `trg_table_seats_lightning_anchor_guard` (`PLT01`).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { declaresMaintenanceWindow } from '../scripts/ci/maintenance-window-migrations.mjs';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = resolve(ROOT, 'supabase/migrations');
const MIGRATION = '20261203102431_roster_funding_lateral_selftest_timeout_and_horse_lightning_.sql';
const sql = readFileSync(resolve(MIG_DIR, MIGRATION), 'utf8');

const stripComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');

function newestFunctionDef(fnName: string): { file: string; def: string; fullSql: string } {
  const files = readdirSync(MIG_DIR)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f >= MIGRATION)
    .sort();
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${fnName}\\s*\\([\\s\\S]*?\\$function\\$[\\s\\S]*?\\$function\\$;`,
    'i'
  );
  let match: { file: string; def: string; fullSql: string } | null = null;
  for (const file of files) {
    const fullSql = readFileSync(resolve(MIG_DIR, file), 'utf8');
    const m = fullSql.match(re);
    if (m) match = { file, def: m[0], fullSql };
  }
  expect(match, `expected public.${fnName} in ${MIGRATION} or later`).not.toBeNull();
  return match!;
}

describe('roster funding lateral fence, union treasury selftest timeout/stagger, and horse Lightning defer', () => {
  it('ships as an ordinary bounded single transaction passing probe and cost guards', async () => {
    const shape = migrationTransactionShape(MIGRATION, sql);
    expect(shape.ok).toBe(true);
    expect(declaresMaintenanceWindow(sql)).toBe(false);
    expect(sql).toContain("SET LOCAL lock_timeout = '1s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(sql).toContain('-- @live-proof:');
    expect(stripComments(sql)).not.toMatch(/cron\.schedule/i);

    const probes = await import(
      /* @vite-ignore */ pathToFileURL(resolve(ROOT, 'scripts/ci/migration-function-probes.mjs'))
        .href
    );
    expect(probes.missingProbes(sql)).toEqual([]);

    const cost = await import(
      /* @vite-ignore */ pathToFileURL(resolve(ROOT, 'scripts/ci/migration-cost-shape.mjs')).href
    );
    expect(cost.migrationCostRisks(MIGRATION, sql)).toEqual([]);
  });

  it('pins CROSS JOIN LATERAL (... OFFSET 0) on both funding tables in ca_club_members_cash_window', () => {
    const { file, def, fullSql } = newestFunctionDef('ca_club_members_cash_window');
    const code = stripComments(def);
    const lateralCount = (code.match(/CROSS\s+JOIN\s+LATERAL\s*\([\s\S]*?OFFSET\s+0\s*\)/gi) ?? [])
      .length;
    expect(
      lateralCount,
      `${file} must fence both funding joins in ca_club_members_cash_window with CROSS JOIN LATERAL (... OFFSET 0)`
    ).toBeGreaterThanOrEqual(2);
    expect(code).toMatch(/FROM\s+public\.cash_participant_funding_receipts\s+x/i);
    expect(code).toMatch(/FROM\s+public\.cash_seat_move_receipts\s+m/i);
    expect(fullSql).toMatch(
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.ca_club_members_cash_window\([^)]*\)\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated\s*,\s*service_role/i
    );
  });

  it('pins 60s statement_timeout and single-verify-per-cycle staggering on union treasury selftest and verifiers', () => {
    for (const fn of [
      'fn_union_treasury_selftest',
      'fn_union_rake_ledger_checkpoint_verify',
      'fn_bbj_contributions_total_verify',
    ]) {
      const { file, def, fullSql } = newestFunctionDef(fn);
      expect(def, `${file}: ${fn} must set statement_timeout >= 60s`).toMatch(
        /SET\s+statement_timeout\s+TO\s+'60s'/i
      );
      expect(fullSql, `${file}: ${fn} must remain service_role-only`).toMatch(
        new RegExp(
          `REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+public\\.${fn}\\([^)]*\\)\\s+FROM\\s+PUBLIC\\s*,\\s*anon\\s*,\\s*authenticated`,
          'i'
        )
      );
      expect(fullSql, `${file}: ${fn} must grant EXECUTE to service_role`).toMatch(
        new RegExp(
          `GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+public\\.${fn}\\([^)]*\\)\\s+TO\\s+service_role`,
          'i'
        )
      );
    }

    const { file, def } = newestFunctionDef('fn_union_treasury_selftest');
    const code = stripComments(def);
    expect(code, `${file} must declare v_verified_this_cycle`).toContain(
      'v_verified_this_cycle boolean := false'
    );
    const guardMatches = code.match(/IF\s+NOT\s+v_verified_this_cycle\b/gi) ?? [];
    expect(
      guardMatches.length,
      `${file} must guard both 24h full-table verifiers with NOT v_verified_this_cycle`
    ).toBeGreaterThanOrEqual(2);
    const setMatches = code.match(/v_verified_this_cycle\s*:=\s*true;/gi) ?? [];
    expect(setMatches.length).toBeGreaterThanOrEqual(2);
  });

  it('pins live-Lightning defer in fn_horse_fund_from_treasury_before_maintenance_gate and wallets.ts handling', () => {
    const { file, def, fullSql } = newestFunctionDef(
      'fn_horse_fund_from_treasury_before_maintenance_gate'
    );
    const code = stripComments(def);
    expect(code, `${file} must keep pending_addon_in_flight guard`).toContain(
      'pending_addon_in_flight'
    );
    expect(code, `${file} must check lightning_addon_blocked_by_other_live_hand`).toContain(
      'smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id, p_user_id)'
    );
    expect(code, `${file} must return lightning_hand_in_progress with deferred=true`).toContain(
      "'lightning_hand_in_progress'"
    );
    const pendingIdx = code.indexOf('pending_addon_in_flight');
    const lightningIdx = code.indexOf('lightning_hand_in_progress');
    const walletCallIdx = code.indexOf('atomic_table_addon_before_maintenance_announcement_gate');
    expect(lightningIdx).toBeGreaterThan(pendingIdx);
    expect(walletCallIdx).toBeGreaterThan(lightningIdx);
    expect(fullSql).toMatch(
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.fn_horse_fund_from_treasury_before_maintenance_gate\([^)]*\)\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated\s*,\s*service_role/i
    );

    const wallets = readFileSync(resolve(ROOT, 'server/src/services/supabase/wallets.ts'), 'utf8');
    expect(wallets).toMatch(/data\?\.deferred === true[\s\S]*?return \{ status: 'unknown' \};/);
  });
});
