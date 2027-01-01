import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every jackpot closure that writes a bbj_promo_sweep row is known to the one rule
 * that says how much of the row is promo. Alerts 466928 and 466929 (2027-01-01):
 * two closures were added after the union join and no promo reader had heard of them.
 * Behaviour is proved by tests/unit/aJackpotClosureIsPromoOnlyForItsPromo.pg.test.ts.
 *
 * Registry: docs/laws.d/tests-a-jackpot-closure-is-promo-only-for-its-promo.md
 */
const dir = resolve(__dirname, '../supabase/migrations');
const VERSION = '20270101040856';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const read = (f: string) => readFileSync(resolve(dir, f), 'utf8');

/** The reasons the newest definition of the rule knows. */
const known = (() => {
  const rule = files
    .filter((f) => f.slice(0, 14) >= VERSION)
    .map(read)
    .filter((s) => /FUNCTION smarter_private\.bbj_promo_part_of_sweep\(/.test(s))
    .at(-1)!;
  const list = /p_metadata->>'reason' IN \(([^)]*)\)/.exec(rule)![1];
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
})();

/** Reasons written into a bbj_promo_sweep row: the INSERT's own statement. */
const written = (body: string) =>
  [
    ...body.matchAll(
      /INSERT INTO (?:public\.)?chip_transactions(?:(?!\)\);|INSERT INTO)[\s\S])*?'bbj_promo_sweep'[\s\S]*?\);/gi
    ),
  ]
    .flatMap((m) => [...m[0].matchAll(/'reason'\s*,\s*'([^']+)'/g)])
    .map((m) => m[1]);

describe('a jackpot closure is promo only for its promo part', () => {
  it('every closure any migration writes is one the rule knows', () => {
    const reasons = new Set(files.flatMap((f) => written(read(f))));
    expect([...reasons].sort()).toEqual(
      expect.arrayContaining(['abandoned_club_closed', 'union_join', 'welcome_package_reset'])
    );
    for (const reason of reasons) expect(known, reason).toContain(reason);
  });

  it('no later redefinition of a promo reader goes back to its own rule', () => {
    for (const f of files.filter((name) => name.slice(0, 14) > VERSION)) {
      for (const [body] of read(f).matchAll(
        /CREATE OR REPLACE FUNCTION public\.fn_bbj_promo_(?:bank_check|facts)\([\s\S]*?\$function\$;/g
      ))
        expect(body, f).toContain('smarter_private.bbj_promo_part_of_sweep(');
    }
  });

  it('a later close_abandoned_club still records the split', () => {
    for (const f of files.filter((name) => name.slice(0, 14) > VERSION)) {
      for (const [body] of read(f).matchAll(
        /CREATE OR REPLACE FUNCTION smarter_private\.close_abandoned_club\([\s\S]*?\$function\$;/g
      ))
        expect(body, f).toMatch(/'bbj_promo',\s*COALESCE\(v_pool\.promo_balance, 0\)/);
    }
  });
});
