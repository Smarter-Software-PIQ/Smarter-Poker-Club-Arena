import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A CASH CAP PROOF RUNS IN ONE HOUR (2026-12-26).
 *
 * fn_cash_hourly_table_range() with no argument answers from the wall clock. A
 * proof that seeds a floor to that cap and asserts against it later compared
 * two caps when CI crossed 23:00 Chicago (40 tables seeded, a cap of 29). Every
 * native proof that reads the present cap pins the hour first, or replaces the
 * range with its own fixed one.
 */
const DIR = join(process.cwd(), 'scripts/ci');
const READS_PRESENT_CAP = /fn_cash_hourly_table_range\(\)|\bcap\(\)/;
const HOLDS_ONE_CAP =
  /^ *pin_cash_cap_hour\(q\)$|CREATE FUNCTION public\.fn_cash_hourly_table_range\(/m;

const proofs = readdirSync(DIR)
  .filter((name) => /^test-.*\.py$/.test(name))
  .map((name) => ({ name, source: readFileSync(join(DIR, name), 'utf8') }))
  .filter(({ source }) => READS_PRESENT_CAP.test(source));

describe('a cash cap proof runs in one hour', () => {
  it('finds the proofs that read the present cap', () => {
    expect(proofs.map(({ name }) => name)).toContain(
      'test-popular-games-get-the-tables-postgres.py'
    );
    expect(proofs.length).toBeGreaterThanOrEqual(9);
  });

  it.each(proofs)('$name does not follow the wall clock hour', ({ source }) => {
    expect(source).toMatch(HOLDS_ONE_CAP);
  });
});
