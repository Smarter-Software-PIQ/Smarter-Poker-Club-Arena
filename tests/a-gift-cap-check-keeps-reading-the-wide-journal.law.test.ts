/**
 * A GIFT'S CAP CHECK KEEPS READING THE WIDE DIAMOND JOURNAL (2026-12-17).
 *
 * diamond_transactions.amount is a bigint. From about 2026-12-06 to the fix
 * 20261214213812 every diamond gift except KingFish's failed, because the
 * BEFORE INSERT trigger fn_enforce_anti_farming_caps() handed ABS(NEW.amount)
 * (a bigint) to fn_check_anti_farming_gift_cap(uuid, uuid, integer), and no
 * bigint signature exists: "function ... (uuid, uuid, bigint) does not exist",
 * and the whole gift rolled back. The refused transfer on 2026-12-10 at
 * 2:22 PM Chicago is the one players saw.
 *
 * tests/security-search-path-and-diamond-gift-canary.law.test.ts pins the
 * text of the fix migration itself. This law guards every LATER migration:
 * whatever redefines the trigger body or the cap function after the fix must
 * still hand the cap an integer it accepts, and keep refusing a debit beyond
 * the integer range before the cast, unless the cap function itself is
 * redefined to take a bigint.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = join(process.cwd(), 'supabase', 'migrations');
const FIX = '20261214213812_a_gift_cap_check_reads_the_wide_diamond_journal.sql';

const files = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const read = (f: string) => readFileSync(join(MIGRATIONS, f), 'utf8');
const later = files.filter((f) => f > FIX).map((f) => ({ f, sql: read(f) }));

// The newest signature the migrations give the cap function, if a later
// migration redefines it; otherwise the integer one the fix relies on.
function capTakesBigint(): boolean {
  let bigint = false;
  for (const { sql } of later) {
    const re =
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_check_anti_farming_gift_cap\s*\(([^)]*)\)/gi;
    for (const m of sql.matchAll(re)) {
      const args = m[1].split(',').map((a) => a.trim().toLowerCase());
      bigint = /\b(bigint|int8|numeric)\b/.test(args[2] ?? '');
    }
  }
  return bigint;
}

describe('a gift cap check keeps reading the wide diamond journal', () => {
  it('the fix migration exists and still proves itself on the live trigger body', () => {
    expect(files).toContain(FIX);
    const sql = read(FIX);
    expect(sql).toContain(
      "@live-proof: position('ABS(NEW.amount)::integer' IN pg_get_functiondef('public.fn_enforce_anti_farming_caps()'::regprocedure)) > 0"
    );
    expect(sql).toContain('@probe-for: public.fn_enforce_anti_farming_caps');
    expect(sql).toContain("RAISE EXCEPTION 'gift cap probe: a debit beyond the integer range was accepted'");
  });

  it('every later call of the cap with a journal amount casts it to the integer the cap takes', () => {
    if (capTakesBigint()) return;
    const offenders: string[] = [];
    for (const { f, sql } of later) {
      for (const m of sql.matchAll(/fn_check_anti_farming_gift_cap\s*\(([^;]*?)\)\s*;/gi)) {
        const call = m[1];
        if (/NEW\s*\.\s*amount/i.test(call) && !/::\s*(integer|int4|int)\b/i.test(call)) {
          offenders.push(`${f}: fn_check_anti_farming_gift_cap(${call.trim()})`);
        }
      }
    }
    expect(
      offenders,
      'diamond_transactions.amount is a bigint and fn_check_anti_farming_gift_cap takes an integer: ' +
        'cast with ::integer after refusing a debit beyond the integer range, as ' +
        FIX +
        ' does, or every gift fails with "function ... (uuid, uuid, bigint) does not exist"'
    ).toEqual([]);
  });

  it('every later redefinition of the trigger body keeps the cast and the out-of-range refusal', () => {
    if (capTakesBigint()) return;
    const offenders: string[] = [];
    for (const { f, sql } of later) {
      const re =
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_enforce_anti_farming_caps\s*\(\s*\)([\s\S]*?)\$(\w*)\$([\s\S]*?)\$\2\$/gi;
      for (const m of sql.matchAll(re)) {
        const body = m[3];
        if (!/fn_check_anti_farming_gift_cap/i.test(body)) {
          offenders.push(`${f}: the trigger body no longer runs the gift cap check`);
          continue;
        }
        if (!/ABS\s*\(\s*NEW\s*\.\s*amount\s*\)\s*::\s*integer/i.test(body)) {
          offenders.push(`${f}: the cap call is missing ABS(NEW.amount)::integer`);
        }
        if (!/NEW\s*\.\s*amount\s*<\s*-\s*2147483647/i.test(body)) {
          offenders.push(`${f}: the debit beyond the integer range is no longer refused before the cast`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('no later migration drops the gift cap trigger without creating it again', () => {
    const dropped = later
      .filter(({ sql }) => /DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?trg_enforce_anti_farming_caps/i.test(sql))
      .filter(({ sql }) => !/CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+trg_enforce_anti_farming_caps/i.test(sql))
      .map(({ f }) => f);
    expect(dropped, 'the anti-farming gift caps must keep guarding every gift debit').toEqual([]);
  });
});
