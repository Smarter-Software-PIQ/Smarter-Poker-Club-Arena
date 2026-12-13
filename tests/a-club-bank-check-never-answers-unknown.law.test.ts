/**
 * ===========================================================================
 *  LAW: THE CLUB BANK CHECK ANSWERS TRUE OR FALSE, NEVER UNKNOWN
 * ===========================================================================
 *
 * WHAT WAS WRONG (2026-12-11, security attack-copy scan). fn_can_use_club_bank
 * answered NULL for a signed-in caller with no role in the club (NULL IN (...)
 * is NULL), and its callers test `IF NOT fn_can_use_club_bank(...)`, which does
 * not take the refusal branch on NULL. A stranger read any club's bank ledger
 * (fn_club_bank_ledger) and promo wallet ledger (fn_promo_wallet_ledger), and
 * fn_club_money_panel kept figures it strips for non-staff.
 *
 * THE FIX (20261212001820): the predicate is wrapped in COALESCE(..., false).
 * Proved with production's own bodies (md5-checked) by
 * tests/sql/club-bank-check-2026-12-11/run.sh (3 cases fail before).
 *
 * HOW IT IS PINNED: the latest migration that defines fn_can_use_club_bank
 * must keep the COALESCE to false.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const code = (s: string) => s.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
const DEF = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_can_use_club_bank\s*\(/i;

describe('the club bank check never answers unknown', () => {
  const files = readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const defining = files.filter((f) => DEF.test(code(readFileSync(resolve(DIR, f), 'utf8'))));

  it('is redefined by 20261212001820 or later', () => {
    expect(defining.at(-1)! >= '20261212001820').toBe(true);
  });

  it('the latest definition coalesces the answer to false', () => {
    const src = code(readFileSync(resolve(DIR, defining.at(-1)!), 'utf8'));
    const at = src.search(DEF);
    const body = src.slice(at, src.indexOf('$function$;', at));
    expect(body.replace(/\s+/g, ' ')).toMatch(
      /select coalesce\( auth\.uid\(\) is not null and public\.fn_club_bank_role\(p_club_id\) in \('owner', 'co_owner', 'admin'\), false\)/i
    );
  });

  it('has its native proof beside it', () => {
    expect(existsSync(resolve(process.cwd(), 'tests/sql/club-bank-check-2026-12-11/run.sh'))).toBe(
      true
    );
  });
});
