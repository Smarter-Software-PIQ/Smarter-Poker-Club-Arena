import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * THE PROMO FEE READERS MOVE TOGETHER (2026-12-30).
 *
 * WHAT BROKE. 20261230055000 taught fn_ca_promo_fee_events to credit the rake
 * embedded in a Spin entry. The audit that counts the same fees again from the
 * raw tables, and the member statement that lists them, kept the old rule. The
 * two sides then disagreed by the embedded rake and 73.36 chips of correct
 * unlocks were reported as a critical ledger drift. 20261230064342 repaired
 * both readers, and their PostgreSQL tests are in promo-unlock-rules and
 * promo-statement-preserves-grant-history.
 *
 * THE LAW. The audit stays independent on purpose, so the rule cannot be
 * shared. Instead, a migration that changes what counts as a fee must change
 * all three, or name each reader it leaves alone and say why:
 *   -- @fee-reader-unchanged: fn_ca_promo_statement - reads no new fee source
 */
const DIR = join(__dirname, '..', 'supabase', 'migrations');
const FROM = '20261230064343';
const CREDIT = 'fn_ca_promo_fee_events';
const READERS = ['fn_ca_promo_recount_unlocks', 'fn_ca_promo_statement'];

const redefines = (sql: string, fn: string) =>
  new RegExp(String.raw`^\s*CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+public\.${fn}\s*\(`, 'im').test(
    sql
  );
export const readersLeftBehind = (sql: string) =>
  redefines(sql, CREDIT)
    ? READERS.filter(
        (fn) =>
          !redefines(sql, fn) &&
          !new RegExp(String.raw`^-- @fee-reader-unchanged: ${fn} - \S.{14,}`, 'm').test(sql)
      )
    : [];

describe('the promo fee readers move together', () => {
  it('refuses the change that broke them, and accepts a complete or explained one', () => {
    const broke = readFileSync(
      join(DIR, '20261230055000_closed_promos_do_not_block_cashouts_and_spin_fees_count.sql'),
      'utf8'
    );
    expect(readersLeftBehind(broke)).toEqual(READERS);
    const all = READERS.map((fn) => `CREATE OR REPLACE FUNCTION public.${fn}(x int)`).join('\n');
    expect(readersLeftBehind(`${broke}\n${all}`)).toEqual([]);
    const why = READERS.map((fn) => `-- @fee-reader-unchanged: ${fn} - adds no fee source`).join(
      '\n'
    );
    expect(readersLeftBehind(`${broke}\n${why}`)).toEqual([]);
    expect(readersLeftBehind(`${broke}\n-- @fee-reader-unchanged: ${READERS[0]} - ok`)).toEqual(
      READERS
    );
  });

  it('every later migration that changes what counts as a fee takes its readers along', () => {
    const behind = readdirSync(DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= FROM)
      .map((f) => ({ f, missing: readersLeftBehind(readFileSync(join(DIR, f), 'utf8')) }))
      .filter((x) => x.missing.length);
    expect(behind).toEqual([]);
  });
});
