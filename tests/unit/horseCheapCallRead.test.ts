// tests/unit/horseCheapCallRead.test.ts
// HOW A CHEAP CALL THAT KEEPS LOSING IS READ (scripts/ops/horse-cheap-call-read-lib.mjs, 2026-12-25). On Dec 24 the PLO
// lane booked "equity 0 in 10 of 10, -33.4 +/- 6.9 bb" as a measured leak for ten river calls at a mean price of 0.09.
// The re-count on 17 decisions held one win of 357 bb and read -9.7 +/- 23.4. These hold the arithmetic of both reads:
// ten losses in ten at that price is what a break-even call does 4 times in 10, the mean of the losses says nothing
// about the win that pays for them, and the measured case is "not shown".
import { describe, expect, it } from 'vitest';
import {
  binomialAtMost,
  callsBeforeNoWinMeansLosing,
  cheapCallRead,
} from '../../scripts/ops/horse-cheap-call-read-lib.mjs';
import { parseCheapCallArgs, runCheapCallRead } from '../../scripts/ops/horse-cheap-call-read.mjs';

/** The 17 recorded river decisions of the re-count (Dec 20-23): [to call bb, pot bb, realised bb]. */
const RECOUNT: [number, number, number][] = [
  [80.4, 425.4, -52.0],
  [24.5, 254.4, -24.5],
  [25.1, 478.2, -25.1],
  [34.0, 174.5, -15.6],
  [30.5, 360.9, -30.5],
  [19.9, 310.8, -19.9],
  [38.7, 252.6, -38.7],
  [37.5, 255.0, -37.5],
  [19.2, 236.7, -19.2],
  [63.3, 394.8, -36.8],
  [66.0, 385.5, -66.0],
  [0.3, 24.3, -0.3],
  [72.7, 594.2, -72.7],
  [88.3, 517.3, -27.0],
  [329.7, 678.7, -49.0],
  [125.9, 363.9, -6.5],
  [41.0, 360.5, 356.8],
];
const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
const se = (x: number[]) => {
  const m = mean(x);
  return Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / (x.length - 1) / x.length);
};

describe('a cheap call is read on its wins against its price', () => {
  it('the binomial tail is exact at the usual points', () => {
    expect(binomialAtMost(0, 10, 0.5)).toBeCloseTo(1 / 1024, 12);
    expect(binomialAtMost(1, 10, 0.5)).toBeCloseTo(11 / 1024, 12);
    expect(binomialAtMost(10, 10, 0.3)).toBe(1);
    expect(binomialAtMost(0, 10, 0.088)).toBeCloseTo(0.912 ** 10, 12);
    expect(binomialAtMost(2, 5, 0.25)).toBeCloseTo(
      0.75 ** 5 + 5 * 0.25 * 0.75 ** 4 + 10 * 0.25 ** 2 * 0.75 ** 3,
      12
    );
  });

  it('the booked case: ten losses in ten at a price of 0.09 is what a break-even call does 4 times in 10', () => {
    const r = cheapCallRead({ n: 10, wins: 0, price: 0.088 });
    expect(r.breakEven).toBeGreaterThan(0.39);
    expect(r.breakEven).toBeLessThan(0.41);
    expect(r.losing).toBe(false);
    expect(r.verdict).toBe('not shown');
    // no win says "losing" only from 41 calls at that price
    expect(r.noWinNeeds).toBe(41);
    expect(callsBeforeNoWinMeansLosing(0.088)).toBe(41);
    expect(cheapCallRead({ n: 41, wins: 0, price: 0.088 }).losing).toBe(true);
    expect(cheapCallRead({ n: 40, wins: 0, price: 0.088 }).losing).toBe(false);
    expect(r.text).toMatch(/NOT SHOWN \(no win says losing only from 41 calls\)/);
  });

  it('the mean of the losses hides the win that pays for them: the same 17 decisions with and without their one win', () => {
    const real = RECOUNT.map((r) => r[2]);
    const losses = real.filter((x) => x < 0);
    // sixteen losses alone look like a certain leak (the booked row read -33.4 +/- 6.9 on ten of them)
    expect(mean(losses)).toBeLessThan(-30);
    expect(mean(losses) + 4 * se(losses)).toBeLessThan(0);
    // with the one win in the sample the same calls are inside one standard error of zero
    expect(Math.abs(mean(real))).toBeLessThan(se(real));
    expect(se(real)).toBeGreaterThan(3 * se(losses));
    const price = mean(RECOUNT.map(([c, p]) => c / (p + c)));
    expect(price).toBeGreaterThan(0.12);
    expect(price).toBeLessThan(0.14);
    const r = cheapCallRead({ n: 17, wins: 1, price });
    expect(r.winShare).toBeCloseTo(1 / 17, 12);
    expect(r.breakEven).toBeGreaterThan(0.3);
    expect(r.verdict).toBe('not shown');
  });

  it('the rule that made the calls is read against the win share it claimed, apart from the price', () => {
    // the facing-bet verdict priced those calls on a win share near 0.25 (replay): 1 of 17 is at the edge, not past it
    const r = cheapCallRead({ n: 17, wins: 1, price: 0.128, claimed: 0.25 });
    expect(r.atClaim).toBeGreaterThan(0.04);
    expect(r.atClaim).toBeLessThan(0.06);
    expect(r.claimRefuted).toBe(false);
    // at 60 calls a win share of 0.10 refutes a claim of 0.25 and still does not show a loss at a price of 0.128
    const more = cheapCallRead({ n: 60, wins: 6, price: 0.128, claimed: 0.25 });
    expect(more.claimRefuted).toBe(true);
    expect(more.losing).toBe(false);
    expect(more.verdict).toBe('claim refuted, loss not shown');
    // and a real leak is named: 1 win in 60 at that price
    expect(cheapCallRead({ n: 60, wins: 1, price: 0.128 }).verdict).toBe('losing');
  });

  it('bad inputs are refused, never read as a result', () => {
    expect(() => cheapCallRead({ n: 0, wins: 0, price: 0.1 })).toThrow();
    expect(() => cheapCallRead({ n: 5, wins: 6, price: 0.1 })).toThrow();
    expect(() => cheapCallRead({ n: 5, wins: 1, price: 0 })).toThrow();
    expect(() => cheapCallRead({ n: 5, wins: 1, price: 1 })).toThrow();
    expect(() => cheapCallRead({ n: 5.5, wins: 1, price: 0.1 })).toThrow();
    expect(() => cheapCallRead({ n: 5, wins: 1, price: 0.1, claimed: 1.2 })).toThrow();
  });

  it('the command refuses unknown arguments and exits 1 only on a shown loss', () => {
    expect(parseCheapCallArgs(['--n', '17', '--wins', '1', '--price', '0.128'])).toEqual({
      n: 17,
      wins: 1,
      price: 0.128,
    });
    expect(() => parseCheapCallArgs(['--n', '17', '--wins', '1'])).toThrow(/missing --price/);
    expect(() => parseCheapCallArgs(['--n', '17', '--win', '1', '--price', '0.1'])).toThrow(
      /unknown argument --win/
    );
    expect(() => parseCheapCallArgs(['--n', 'x', '--wins', '1', '--price', '0.1'])).toThrow();
    const out: string[] = [];
    expect(
      runCheapCallRead(['--n', '17', '--wins', '1', '--price', '0.128'], (s) => out.push(s))
    ).toBe(0);
    expect(out.join('')).toMatch(/NOT SHOWN/);
    expect(runCheapCallRead(['--n', '60', '--wins', '1', '--price', '0.128'], () => {})).toBe(1);
    expect(runCheapCallRead(['--bogus', '1'], (s) => out.push(s))).toBe(2);
    expect(out.join('')).toMatch(/unknown argument --bogus/);
  });
});
