/**
 * FIRST PLACE IS PAID A THIRD MORE THAN SECOND, NEVER NEARLY DOUBLE.
 *
 * Dan, 2026-12-23: "the payouts in the mtt's are too top heavy ... make the pay
 * jumps a little more meaningful, but don't have 1st place almost double what
 * 2nd place is". Every MTT ladder comes from fn_ca_payout_structure, so this
 * reads the newest migration that defines it.
 *
 * Registry: docs/laws.d/first-place-is-never-nearly-double-second.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const DEFINES =
  /CREATE (?:OR REPLACE )?FUNCTION public\.fn_ca_payout_structure\([\s\S]*?AS (\$\w*\$)([\s\S]*?)\1/;
const body = readdirSync(DIR)
  .filter((name) => name.endsWith('.sql') && name >= '20261022')
  .sort()
  .map((name) => DEFINES.exec(readFileSync(join(DIR, name), 'utf8'))?.[2])
  .filter((text): text is string => Boolean(text))
  .at(-1)!;
const finalTable = (/c_final_table constant numeric\[\] := ARRAY\[([^\]]+)\]/.exec(body)?.[1] ?? '')
  .split(',')
  .map(Number);
const weight = (place: number) => (place <= 9 ? finalTable[place - 1] : Math.pow(10 / place, 0.8));
const jump = (place: number) => weight(place) / weight(place + 1);
const oldWeight = (place: number) => Math.pow(10 / place, 0.8);

describe('the final table pay jumps', () => {
  it('are the nine weights the installed function pays by', () => {
    expect(finalTable).toHaveLength(9);
    expect(body).toContain(
      'CASE WHEN i <= 9 THEN c_final_table[i] ELSE power(10.0 / i, 0.8) END AS weight'
    );
  });

  it('pay first about a third more than second', () => {
    expect(jump(1)).toBeGreaterThan(1.25);
    expect(jump(1)).toBeLessThan(1.35);
  });

  it('grow from every place to the one above it, and are at least ten percent', () => {
    for (let place = 1; place <= 9; place++) {
      expect(jump(place), `jump into place ${place}`).toBeGreaterThanOrEqual(1.0999);
      expect(jump(place), `jump into place ${place}`).toBeGreaterThan(jump(place + 1));
    }
  });

  it('take nothing from the places below the final table', () => {
    const sum = (f: (place: number) => number) =>
      Array.from({ length: 9 }, (_, i) => f(i + 1)).reduce((a, b) => a + b, 0);
    expect(Math.abs(sum(weight) / sum(oldWeight) - 1)).toBeLessThan(0.001);
  });
});
