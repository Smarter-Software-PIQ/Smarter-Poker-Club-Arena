/**
 * EVERY REBUY COUNTS TOWARD THE PAID PLACES, AND A MIN CASH IS SMALL.
 *
 * Dan, 2026-12-26, on the Nightly 35K (725 players, 665 rebuys, 109 places, the
 * last paid 5.2 buy-ins): "PAYING 5X FOR A MIN CASH IS CRAZY. AND EACH REBUY
 * SHOULD BE CONSIDERED ANOTHER PAY OUT. IT SHOULD BE 208 PLACES PAID?" and "DO
 * NOT CHANGE TODAYS' PAYOUTS... WE WILL RESTRUCTURE THIS FOR FUTURE EVENTS".
 *
 * Reads the newest migration that defines fn_ca_entry_payout_structure, pins
 * its text, and prices the 35K by the same arithmetic.
 *
 * Registry: docs/laws.d/every-rebuy-counts-toward-the-paid-places.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const files = readdirSync(DIR)
  .filter((name) => name.endsWith('.sql') && name >= '20261227')
  .sort()
  .map((name) => readFileSync(join(DIR, name), 'utf8'));
const DEFINES =
  /CREATE (?:OR REPLACE )?FUNCTION public\.fn_ca_entry_payout_structure\([\s\S]*?AS (\$\w*\$)([\s\S]*?)\1/;
const body = files
  .map((sql) => DEFINES.exec(sql)?.[2])
  .filter((text): text is string => Boolean(text))
  .at(-1)!;
const install = files.find((sql) => DEFINES.test(sql))!;
const finalTable = /c_final_table constant numeric\[\] := ARRAY\[([^\]]+)\]/
  .exec(body)![1]
  .split(',')
  .map(Number);

const band = (i: number) =>
  i <= 9
    ? i
    : i <= 18
      ? 10 + 3 * Math.floor((i - 10) / 3)
      : i <= 54
        ? 19 + 9 * Math.floor((i - 19) / 9)
        : i <= 108
          ? 55 + 18 * Math.floor((i - 55) / 18)
          : 109 + 36 * Math.floor((i - 109) / 36);

/** Hundredths of a percent: [the whole final table, tenth place, ... last]. */
function ladder(places: number) {
  const all = Array.from({ length: places }, (_, i) => i + 1);
  const own = (i: number) => (i <= 9 ? finalTable[i - 1] : Math.pow(10 / i, 0.9));
  const mean = (i: number) => {
    const mates = all.filter((j) => band(j) === band(i));
    return mates.reduce((sum, j) => sum + own(j), 0) / mates.length;
  };
  const total = all.reduce((sum, i) => sum + mean(i), 0);
  const tail = all.slice(9).map((i) => {
    const bp = Math.max(1, Math.floor((10000 * mean(i)) / total));
    return bp - (i === places && i > band(i) && bp >= 2 ? 1 : 0);
  });
  return [10000 - tail.reduce((a, b) => a + b, 0), ...tail];
}

describe('every rebuy counts toward the paid places', () => {
  it('counts players plus rebuys, rounded down, for events from the cutoff on', () => {
    expect(body).toContain(
      '(count(*) + COALESCE(sum(GREATEST(COALESCE(tp.rebuys, 0), 0)), 0))::int'
    );
    expect(body).toContain('floor(v_entries * v_pct / 100.0)::int, v_alive / 2');
    expect(body).toContain("t.start_time >= TIMESTAMPTZ '2026-12-27 18:00:00+00'");
    expect(Math.floor(((725 + 665) * 15) / 100)).toBe(208);
  });

  it('is asked first by all three callers, which keep the old ladder on NULL', () => {
    expect(body).toContain('IF NOT FOUND THEN RETURN NULL; END IF;');
    for (const caller of [
      'fn_ca_provisional_payout_structure(uuid)',
      'fn_finalize_tournament_entry_pool_locked(uuid,text,text)',
      'fn_ca_fund_overlay_on_lock()',
    ])
      expect(install).toContain(`('public.${caller}'`);
    expect(install.match(/COALESCE\(public\.fn_ca_entry_payout_structure\(/g)).toHaveLength(3);
    expect(install).toContain('COALESCE(jsonb_array_length(public.fn_ca_entry_payout_structure(');
  });

  it('keeps the final table ratios: first a third over second', () => {
    expect(finalTable).toHaveLength(9);
    expect(finalTable[0] / finalTable[1]).toBeGreaterThan(1.25);
    expect(finalTable[0] / finalTable[1]).toBeLessThan(1.35);
  });

  it('pays the 35K final table 43 to 47 percent and a min cash of one to two buy-ins', () => {
    expect(body).toContain('ELSE power(10.0 / i, 0.9) END AS weight');
    expect(body).toContain('ELSE 109 + 36 * ((i - 109) / 36) END AS band');
    for (const [places, pool] of [
      [208, 64470],
      [225, 52811.5],
    ]) {
      const [share, ...tail] = ladder(places);
      expect(share).toBeGreaterThan(4300);
      expect(share).toBeLessThan(4700);
      const minCash = (tail.at(-1)! / 10000) * pool;
      expect(minCash).toBeGreaterThan(35);
      expect(minCash).toBeLessThan(70);
      for (let i = 1; i < tail.length; i++) expect(tail[i]).toBeLessThanOrEqual(tail[i - 1]);
      expect(tail.at(-1)!).toBeLessThan(tail.at(-2)!);
    }
  });
});
