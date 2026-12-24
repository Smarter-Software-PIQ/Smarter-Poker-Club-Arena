// tests/unit/horseGradeBarPower.test.ts
// THE POWER OF A GRADE BAR (scripts/ops/horse-grade-bar-power-lib.mjs, 2026-12-24). The one grade of
// holdemTournamentBigBlindCallIsPricedAtEffectiveDepth failed "realised - 2 SE > 0" on one day at +0.313 +/- 0.211
// while seven fresh days read +0.751 +/- 0.095. These hold the arithmetic that says so before a grade is run:
// the measured days of that case, the window that would have been enough, and that a short window is reported.
import { describe, expect, it } from 'vitest';
import {
  barPowerStatement,
  daysForPower,
  normalCdf,
  passProbability,
  seOfDays,
} from '../../scripts/ops/horse-grade-bar-power-lib.mjs';
import { parseBarPowerArgs, runBarPower } from '../../scripts/ops/horse-grade-bar-power.mjs';

/** The eight days measured for the root-cause record: [realised value of the weighted calls, its standard error]. */
const DAYS: [number, number][] = [
  [0.833, 0.251],
  [0.525, 0.257],
  [0.778, 0.26],
  [0.969, 0.268],
  [0.389, 0.213],
  [0.616, 0.193],
  [1.175, 0.241],
  [0.32, 0.238],
];

describe('the power of a grade bar is arithmetic that can be stated before the grade', () => {
  it('the normal distribution is right at the usual points', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4);
    expect(normalCdf(-2)).toBeCloseTo(0.02275, 4);
    expect(normalCdf(3)).toBeCloseTo(0.99865, 4);
  });

  it('the measured case: two of the eight one-day grades fail a price whose seven-day value is +0.75', () => {
    const failed = DAYS.filter(([m, se]) => !(m - 2 * se > 0));
    expect(failed).toHaveLength(2);
    const sePerDay = DAYS.reduce((a, [, se]) => a + se, 0) / DAYS.length;
    expect(sePerDay).toBeGreaterThan(0.2);
    expect(sePerDay).toBeLessThan(0.27);
    // one day: a right price (+0.70) passes about four times in five, far under a 0.95 floor
    const one = passProbability({ effect: 0.7, se: sePerDay });
    expect(one).toBeGreaterThan(0.7);
    expect(one).toBeLessThan(0.9);
    // three days: over 0.99; and a true zero still fails about 39 times in 40
    expect(passProbability({ effect: 0.7, se: seOfDays(sePerDay, 3) })).toBeGreaterThan(0.99);
    expect(passProbability({ effect: 0, se: seOfDays(sePerDay, 3) })).toBeLessThan(0.025);
  });

  it('the window needed is found, and it grows as the true effect shrinks', () => {
    const big = daysForPower({ effect: 0.7, sePerDay: 0.24 })!;
    const small = daysForPower({ effect: 0.45, sePerDay: 0.24 })!;
    expect(big).toBe(2);
    expect(small).toBeGreaterThan(big);
    expect(passProbability({ effect: 0.45, se: seOfDays(0.24, small) })).toBeGreaterThanOrEqual(
      0.95
    );
    expect(passProbability({ effect: 0.45, se: seOfDays(0.24, small - 1) })).toBeLessThan(0.95);
    expect(daysForPower({ effect: 0.001, sePerDay: 0.24 })).toBeNull();
  });

  it('a window too short for its bar is reported as such, with the days it needs; the bar is never loosened', () => {
    const short = barPowerStatement({ bar: 'B5', effect: 0.7, sePerDay: 0.24, days: 1 });
    expect(short.ok).toBe(false);
    expect(short.daysNeeded).toBe(2);
    expect(short.text).toMatch(/under 0\.95: 2 days needed/);
    const long = barPowerStatement({ bar: 'B5', effect: 0.7, sePerDay: 0.24, days: 3 });
    expect(long.ok).toBe(true);
    expect(long.text).not.toMatch(/under/);
  });

  it('bad input is refused, never read as a pass', () => {
    expect(() => passProbability({ effect: 0.5, se: 0 })).toThrow(/se must be a positive number/);
    expect(() => passProbability({ effect: Number.NaN, se: 0.2 })).toThrow(
      /effect must be a number/
    );
    expect(() => seOfDays(0.2, 0)).toThrow(/days must be a positive number/);
    expect(() => daysForPower({ effect: 0.5, sePerDay: 0.2, power: 1 })).toThrow(
      /power must be between/
    );
  });

  it('the command: 0 enough, 1 too short, 2 unknown or missing arguments', () => {
    const out: string[] = [];
    const w = (s: string) => void out.push(s);
    expect(
      runBarPower(['--bar', 'B5', '--effect', '0.70', '--se-per-day', '0.24', '--days', '3'], w)
    ).toBe(0);
    expect(
      runBarPower(['--bar', 'B5', '--effect', '0.70', '--se-per-day', '0.24', '--days', '1'], w)
    ).toBe(1);
    expect(
      runBarPower(['--effect', '0.70', '--se-per-day', '0.24', '--days', '1', '--plan', 'x'], w)
    ).toBe(2);
    expect(runBarPower(['--effect', '0.70', '--days', '1'], w)).toBe(2);
    expect(runBarPower(['--effect', 'much', '--se-per-day', '0.24', '--days', '1'], w)).toBe(2);
    expect(out[1]).toMatch(/B5: at 1 day \(SE 0\.240\)/);
    expect(out[2]).toMatch(/unknown argument --plan/);
    expect(
      parseBarPowerArgs(['--effect', '1', '--se-per-day', '0.5', '--days', '2'])
    ).toMatchObject({
      effect: 1,
      sePerDay: 0.5,
      days: 2,
      k: 2,
      floor: 0.95,
    });
  });
});
