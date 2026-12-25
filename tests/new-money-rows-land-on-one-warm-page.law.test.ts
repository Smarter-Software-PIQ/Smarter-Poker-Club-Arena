import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * LAW: the busiest money tables make time ordered ids (migration 20261223153536, 2026-12-23).
 *
 * A random id lands on a random page of every index it keys. chip_ledger.id keys about fifteen, so one add-on fetched
 * some 43 cold index pages while the whole field waited behind it, and the Nightly 35K left 300 of 670 unserved.
 */
const ROOT = process.cwd();
const DIR = join(ROOT, 'supabase/migrations');
const FILE = '20261223153536_new_money_rows_land_on_one_warm_page.sql';
const SQL = readFileSync(join(DIR, FILE), 'utf8');
const TABLES = [...SQL.matchAll(/^ALTER TABLE public\.(\w+) ALTER COLUMN (\w+) SET DEFAULT/gm)].map(
  (m) => ({ table: m[1]!, column: m[2]! })
);

describe('LAW: new money rows land on one warm page', () => {
  it('covers the ten tables, in the daily window', () => {
    expect(TABLES.map((t) => t.table)).toEqual([
      'accounting_cash_rake_sources',
      'accounting_tournament_fee_sources',
      'ca_settlements',
      'chip_ledger',
      'game_management_events',
      'rake_attributions',
      'rake_records',
      'tournament_participant_funding_receipts',
      'tournament_refund_entitlements',
      'wallet_transactions',
    ]);
    expect(SQL).toMatch(/^-- @install-window: daily-maintenance$/m);
  });

  it('no later migration gives one of them a random id again', () => {
    for (const name of readdirSync(DIR).filter((f) => f > FILE && f.endsWith('.sql'))) {
      const body = readFileSync(join(DIR, name), 'utf8').replace(/--.*$/gm, '');
      for (const { table, column } of TABLES)
        expect(
          body,
          `${name} makes ${table}.${column} random: use smarter_private.fn_time_ordered_uuid()`
        ).not.toMatch(
          new RegExp(
            `ALTER TABLE (?:ONLY )?public\\.${table}[^;]*ALTER (?:COLUMN )?${column} SET DEFAULT gen_random_uuid`,
            'i'
          )
        );
    }
  });

  it('a short statement reference still tells two records of one minute apart', () => {
    expect(readFileSync(join(ROOT, 'src/pages/CashierStatementsPage.tsx'), 'utf8')).toMatch(
      /reference\.id\.slice\(0, 8\)[\s\S]{0,80}reference\.id\.slice\(-4\)/
    );
  });

  const bin = '/usr/lib/postgresql/17/bin';
  it.skipIf(!existsSync(`${bin}/pg_ctl`) || process.getuid?.() === 0)(
    'on a real server, 300 rows touch a few index pages and not one each',
    () => {
      const out = execFileSync('python3', ['scripts/ci/test-money-rows-land-on-one-warm-page.py'], {
        encoding: 'utf8',
        env: { ...process.env, PG_BIN: bin },
      });
      expect(out).toContain('WARM_PAGE_PROOF_OK');
    },
    120_000
  );
});
