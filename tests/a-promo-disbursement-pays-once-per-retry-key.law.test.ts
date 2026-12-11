/**
 * ===========================================================================
 *  LAW: A PROMO DISBURSEMENT HOLDS ITS RETRY KEY BEFORE IT READS ITS RECEIPT
 * ===========================================================================
 *
 * WHAT HAPPENED (security lane W1-C, 2026-12-10). fn_promo_disburse is the one
 * door that pays union and club promo chips (the owner's send, the signup
 * bonus, the 25 To 1K bonus, the Midway weekly promo, relaunch and
 * announcement awards). It is idempotent on its op id only by READING
 * chip_transactions for a promo_disbursement row with that op id, and it read
 * that receipt before taking any lock. Nothing unique backs the read. Two
 * calls with one op id could both read "no receipt"; the second waited on the
 * union wallet row and, once the first committed, debited the wallet and
 * credited the player a second time. Proved on a real PostgreSQL: 1,000 promo
 * chips, two 25-chip calls with one key, 950 left and 50 paid.
 *
 * THE FIX, which this pins. 20261211012506 takes
 * pg_advisory_xact_lock('promo-disburse-op:' || op) BEFORE the receipt read,
 * so the second call waits for the first and returns its receipt. Every later
 * migration that redefines fn_promo_disburse must keep that order, and must
 * never grant it to anon. Behaviour (the race, replay, distinct keys, zero,
 * negative and NaN amounts, a non-owner caller) is proved before and after by
 * tests/sql/money-races-2026-12-10/run.sh, which CI runs in the accounting
 * shard 4.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FIX = '20261211012506_promo_disbursement_holds_its_retry_key_before_it_reads_the_r.sql';
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const code = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));

/** The body of the LAST CREATE OR REPLACE of fn_promo_disburse in a file. */
function lastBody(sql: string): string | null {
  const src = code(sql);
  const at = src.lastIndexOf('CREATE OR REPLACE FUNCTION public.fn_promo_disburse(');
  return at < 0 ? null : src.slice(at);
}

const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const definers = ALL.filter((f) =>
  /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_promo_disburse\s*\(/i.test(code(read(f)))
);

describe('a promo disbursement pays once per retry key', () => {
  it('the fix exists, is pinned to the production preimage and is one ordinary transaction', () => {
    const sql = read(FIX);
    expect(sql).toMatch(
      /md5\(pg_get_functiondef\('public\.fn_promo_disburse\(text,uuid,text,uuid,numeric,text,uuid,uuid\)'::regprocedure\)\)/
    );
    expect(sql).toContain("'05904c3ee91fd2929cc9e7acadfa0796'");
    expect(sql).not.toMatch(/@install-window/);
    expect(code(sql).match(/^\s*BEGIN;\s*$/gm)?.length).toBe(1);
    expect(code(sql).match(/^\s*COMMIT;\s*$/gm)?.length).toBe(1);
  });

  it('every definition from the fix on takes the op-id lock before it reads the receipt', () => {
    const from = definers.filter((f) => f >= FIX);
    expect(from[0]).toBe(FIX);
    for (const f of from) {
      const body = lastBody(read(f));
      expect(body, f).not.toBeNull();
      const lock = body!.search(
        /pg_advisory_xact_lock\(hashtextextended\('promo-disburse-op:'\s*\|\|\s*v_op::text,\s*0\)\)/
      );
      const receipt = body!.search(/INTO\s+v_prior\s+FROM\s+chip_transactions/i);
      expect(lock, `${f}: the op-id lock`).toBeGreaterThan(0);
      expect(receipt, `${f}: the receipt read`).toBeGreaterThan(0);
      expect(lock, `${f}: lock before receipt`).toBeLessThan(receipt);
      // A try-lock would let the second caller fail instead of waiting for the receipt.
      expect(body!).not.toMatch(/pg_try_advisory_xact_lock\(hashtextextended\('promo-disburse-op:/);
    }
  });

  it('no migration from the fix on grants fn_promo_disburse to anon or PUBLIC', () => {
    for (const f of ALL.filter((x) => x >= FIX)) {
      const sql = code(read(f));
      expect(sql, f).not.toMatch(
        /GRANT\s+[^;]*ON\s+FUNCTION\s+public\.fn_promo_disburse\b[^;]*TO\s+[^;]*\b(anon|PUBLIC)\b/i
      );
    }
  });

  it('CI runs the two-session proof', () => {
    const ci = readFileSync(resolve(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toContain('run: bash tests/sql/money-races-2026-12-10/run.sh');
    const sh = readFileSync(
      resolve(process.cwd(), 'tests/sql/money-races-2026-12-10/run.sh'),
      'utf8'
    );
    expect(sh).toContain(FIX);
    expect(sh).toMatch(/RACE one retry key/);
  });
});
