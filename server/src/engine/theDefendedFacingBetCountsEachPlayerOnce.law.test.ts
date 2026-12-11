/**
 * LAW: THE DEFENDED FACING-BET PRICE COUNTS EACH PLAYER ONCE, SHRINKS NOBODY AND DRAWS NOTHING (2026-12-10, PLO
 * lead-17 worker defend-v1; option omahaFacingBetIsDefendedAtIndifference, default OFF; HorseOmahaDefendPrior.ts).
 *
 * Three failures this option exists to end, each pinned here so it cannot come back:
 *  1. ONE PLAYER IS THE TABLE. The pooled people tables were 60 to 74% one player's old play. A cell's estimator caps
 *     every player's weight so nobody exceeds OMAHA_DEFEND_TOP_WEIGHT; a cell that cannot satisfy it, or is too thin,
 *     is refused and its parent answers. Every served cell of the shipped table obeys it.
 *  2. SHRINKING MADE RAISES LOOK BLUFFY. The per-player tables shrank each player toward the group and raise lines
 *     came out bluffier. Here a player's own share enters at its raw value, and a raise never reads a bet cell.
 *  3. A COIN FLIP IS NOT A DECISION. Inside the band the continuing hands are chosen from the top of the range by rank:
 *     a pure function, monotone in strength, the same answer every time.
 * Plus the per-player step: his lifetime record moves nothing below 30 shown wagers or inside 2 standard errors.
 */
import { describe, expect, it } from 'vitest';
import { OMAHA_DEFEND_PRIOR_DATA } from './HorseOmahaDefendPrior.data.js';
import {
  OMAHA_DEFEND_BAND_SE,
  OMAHA_DEFEND_MIN_PLAYERS,
  OMAHA_DEFEND_MIN_SHOWN,
  OMAHA_DEFEND_RECORD_MIN_SHOWN,
  OMAHA_DEFEND_TOP_WEIGHT,
  omahaDefendCappedWeights,
  omahaDefendCell,
  omahaDefendCellFit,
  omahaDefendCellKeys,
  omahaDefendDecide,
  omahaDefendEstimate,
  omahaDefendFrequency,
  omahaDefendLineOf,
  omahaDefendRangeRank,
  omahaDefendRangeRow,
  omahaDefendRecordRead,
} from './HorseOmahaDefendPrior.js';

/** one person with 300 shown wagers, all value, and twenty people with two each, all non-value */
const DOMINATED = [{ n: 300, k: [0] }, ...Array.from({ length: 20 }, () => ({ n: 2, k: [2] }))];

describe('LAW: the defended facing-bet price counts each player once', () => {
  it('caps every player at the top weight, whatever he showed', () => {
    const w = omahaDefendCappedWeights(DOMINATED.map((p) => p.n))!;
    const sum = w.reduce((a, b) => a + b, 0);
    expect(Math.max(...w) / sum).toBeLessThanOrEqual(OMAHA_DEFEND_TOP_WEIGHT + 1e-9);
    // the cap is the largest that satisfies it: the dominant player sits AT the limit, the others keep every wager
    expect(Math.max(...w) / sum).toBeGreaterThan(OMAHA_DEFEND_TOP_WEIGHT - 1e-6);
    expect(w.slice(1).every((x) => x === 2)).toBe(true);
  });

  it('the dominated fixture is 70% the twenty small players, not 88% the one big one', () => {
    const fit = omahaDefendCellFit(DOMINATED, 1)!;
    // pooled by wagers the share would be 40 / 340 = 0.118; each player once it is 0.7
    expect(fit.share[0]).toBeCloseTo(0.7, 6);
    expect(fit.topWeight).toBeLessThanOrEqual(OMAHA_DEFEND_TOP_WEIGHT + 1e-9);
    expect(fit.se[0]).toBeGreaterThan(0);
  });

  it('refuses a cell that cannot satisfy the cap or is too thin', () => {
    // three players can never all sit at or below 30%
    expect(omahaDefendCappedWeights([50, 40, 30])).toBeNull();
    expect(
      omahaDefendCellFit(
        [50, 40, 30].map((n) => ({ n, k: [n / 2] })),
        1
      )
    ).toBeNull();
    // enough players for the cap, too few for the minimum
    expect(
      omahaDefendCellFit(
        Array.from({ length: OMAHA_DEFEND_MIN_PLAYERS - 1 }, () => ({ n: 20, k: [5] })),
        1
      )
    ).toBeNull();
    // enough players, too few shown wagers
    expect(
      omahaDefendCellFit(
        Array.from({ length: OMAHA_DEFEND_MIN_PLAYERS }, () => ({ n: 1, k: [0] })),
        1
      )
    ).toBeNull();
    expect(OMAHA_DEFEND_MIN_PLAYERS * 1).toBeLessThan(OMAHA_DEFEND_MIN_SHOWN);
  });

  it('every served cell of the shipped table obeys the cap and the minimums', () => {
    const cells = Object.entries(OMAHA_DEFEND_PRIOR_DATA.cells);
    expect(cells.length).toBeGreaterThanOrEqual(20);
    for (const [key, c] of cells) {
      expect(c.topWeight, key).toBeLessThanOrEqual(OMAHA_DEFEND_TOP_WEIGHT + 1e-9);
      expect(c.players, key).toBeGreaterThanOrEqual(OMAHA_DEFEND_MIN_PLAYERS);
      expect(c.shown, key).toBeGreaterThanOrEqual(OMAHA_DEFEND_MIN_SHOWN);
      expect(c.se, key).toBeGreaterThan(0);
    }
    for (const [key, c] of Object.entries(OMAHA_DEFEND_PRIOR_DATA.record))
      expect(c.topWeight, key).toBeLessThanOrEqual(OMAHA_DEFEND_TOP_WEIGHT + 1e-9);
  });

  it('a refused cell falls back to its parent, and a table cell above the cap is never served', () => {
    const row = { players: 9, shown: 60, topWeight: 0.3, nonValue: 0.4, se: 0.05 };
    const cells = {
      'turn|first|big': { ...row, topWeight: 0.62 },
      'turn|first|all': { ...row, nonValue: 0.33 },
    };
    const served = omahaDefendCell('turn', 'first', 0.9, cells)!;
    expect(served.key).toBe('turn|first|all');
    expect(served.level).toBe(1);
    expect(
      omahaDefendCell('turn', 'first', 0.9, { 'turn|first|big': cells['turn|first|big'] })
    ).toBeNull();
  });
});

describe('LAW: the defended facing-bet price shrinks nobody', () => {
  it("a player's own share enters at its raw value", () => {
    // six players of equal weight: five show only value, one only non-value: exactly one sixth, no pull to any mean
    const players = [{ n: 10, k: [10] }, ...Array.from({ length: 5 }, () => ({ n: 10, k: [0] }))];
    expect(omahaDefendCellFit(players, 1)!.share[0]).toBeCloseTo(1 / 6, 9);
    // a player with two shown wagers, both non-value, counts as 100% non-value at his weight (no pseudo-counts)
    const thin = [{ n: 2, k: [2] }, ...Array.from({ length: 9 }, () => ({ n: 2, k: [0] }))];
    expect(omahaDefendCellFit(thin, 1)!.share[0]).toBeCloseTo(0.1, 9);
  });

  it('a raise never reads a bet cell and a bet never reads a raise cell', () => {
    for (const street of ['turn', 'river'] as const) {
      for (const line of ['raise', 'checkraise'] as const)
        for (const key of omahaDefendCellKeys(street, line, 0.8))
          expect(key).toMatch(/\|(raise|checkraise|anyraise)\|/);
      for (const line of ['first', 'again'] as const)
        for (const key of omahaDefendCellKeys(street, line, 0.8))
          expect(key).toMatch(/\|(first|again|anybet)\|/);
    }
    // with only bet cells measured, a raise is not priced at all
    const bets = {
      'turn|anybet|all': { players: 9, shown: 60, topWeight: 0.3, nonValue: 0.4, se: 0.05 },
    };
    expect(omahaDefendCell('turn', 'raise', 1, bets)).toBeNull();
    expect(omahaDefendCell('turn', 'checkraise', 1, bets)).toBeNull();
  });

  it('reads the line from the public log: check-raise, raise, fires again, first bet', () => {
    const h = [
      { stage: 'flop', seat: 2, action: 'bet', amount: 4 },
      { stage: 'flop', seat: 5, action: 'call', amount: 4 },
      { stage: 'turn', seat: 5, action: 'check', amount: 0 },
      { stage: 'turn', seat: 2, action: 'bet', amount: 9 },
    ];
    expect(omahaDefendLineOf(h, 'turn', 2, false)).toBe('again');
    expect(omahaDefendLineOf(h, 'turn', 5, true)).toBe('checkraise');
    expect(omahaDefendLineOf(h, 'turn', 5, false)).toBe('first');
    expect(omahaDefendLineOf(h, 'river', 5, true)).toBe('raise');
  });

  it('his own lifetime record moves nothing below the sample or inside two standard errors', () => {
    const refs = { 'turn|bet': { nonValue: 0.5, se: 0.03 } };
    // far from people, but too few shown wagers
    const few = omahaDefendRecordRead(
      'turn',
      'bet',
      { shown: OMAHA_DEFEND_RECORD_MIN_SHOWN - 1, strong: 29 },
      refs
    );
    expect(few.read).toBe(false);
    expect(few.ratio).toBe(1);
    // many shown wagers, inside two standard errors
    const near = omahaDefendRecordRead('turn', 'bet', { shown: 100, strong: 45 }, refs);
    expect(Math.abs(near.z)).toBeLessThan(OMAHA_DEFEND_BAND_SE);
    expect(near.read).toBe(false);
    expect([near.ratio, near.lo, near.hi]).toEqual([1, 1, 1]);
    // many shown wagers, far beyond two standard errors: his RAW rate over people's, never a blend
    const far = omahaDefendRecordRead('turn', 'bet', { shown: 100, strong: 90 }, refs);
    expect(far.read).toBe(true);
    expect(far.ratio).toBeCloseTo(0.1 / 0.5, 9);
    expect(far.lo).toBeLessThan(far.ratio);
    expect(far.hi).toBeGreaterThan(far.ratio);
    // no record, or no reference for the kind: nothing
    expect(omahaDefendRecordRead('turn', 'bet', null, refs).read).toBe(false);
    expect(omahaDefendRecordRead('river', 'raise', { shown: 100, strong: 90 }, refs).read).toBe(
      false
    );
    // the estimate without a read is the cell and its own band, untouched
    const cell = {
      key: 'k',
      level: 0,
      players: 9,
      shown: 60,
      topWeight: 0.3,
      nonValue: 0.4,
      se: 0.05,
    };
    const est = omahaDefendEstimate(cell, near);
    expect([est.mean, est.lo, est.hi]).toEqual([0.4, 0.4 - 2 * 0.05, 0.4 + 2 * 0.05]);
  });
});

describe('LAW: the defended facing-bet price draws nothing', () => {
  const row = omahaDefendRangeRow('plo5', 'river', 'bet');

  it('the shipped range rows are ordered quantiles', () => {
    expect(row).not.toBeNull();
    for (const r of Object.values(OMAHA_DEFEND_PRIOR_DATA.range)) {
      expect(r).toHaveLength(101);
      for (let i = 1; i < r.length; i++) expect(r[i]!).toBeGreaterThanOrEqual(r[i - 1]!);
    }
  });

  it('the band decides when both edges agree, whatever the rank', () => {
    for (const rank of [0, 0.5, 1, null])
      for (const f of [0, 0.5, 1, null]) {
        expect(omahaDefendDecide(true, true, rank, f)).toEqual({ call: true, how: 'band_call' });
        expect(omahaDefendDecide(false, false, rank, f)).toEqual({ call: false, how: 'band_fold' });
      }
  });

  it('a straddle continues from the top of the range down to the price-indifference frequency, deterministically', () => {
    // a pot-sized bet: the bluff risks 1 to win 1, so half the range continues
    const f = omahaDefendFrequency(10, 20, 0)!;
    expect(f).toBeCloseTo(0.5, 9);
    // a raise to 30 over the Horse's bet of 10 into 20: risks 30 to win 30
    expect(omahaDefendFrequency(20, 60, 10)).toBeCloseTo(0.5, 9);
    // a third-pot bet is defended more than a two-times-pot bet
    expect(omahaDefendFrequency(1, 4, 0)!).toBeGreaterThan(omahaDefendFrequency(2, 3, 0)!);
    let calls = 0;
    let last = true;
    for (let i = 100; i >= 0; i--) {
      const strength = row![i]!;
      const rank = omahaDefendRangeRank(strength, row);
      const a = omahaDefendDecide(false, true, rank, f)!;
      const b = omahaDefendDecide(false, true, omahaDefendRangeRank(strength, row), f)!;
      // the same hand at the same node: the same answer, every time
      expect(a).toEqual(b);
      // top down: once a hand folds, no weaker hand calls
      if (!last) expect(a.call).toBe(false);
      last = a.call;
      if (a.call) calls++;
    }
    // about the frequency of the range continues (quantile steps of 1%)
    expect(calls / 101).toBeGreaterThan(f - 0.03);
    expect(calls / 101).toBeLessThan(f + 0.03);
    // the rank is monotone in strength
    expect(omahaDefendRangeRank(0.9, row)!).toBeLessThan(omahaDefendRangeRank(0.3, row)!);
    // a straddle that cannot be ranked is left to the standing verdict
    expect(omahaDefendDecide(false, true, null, f)).toBeNull();
    expect(omahaDefendDecide(false, true, 0.2, null)).toBeNull();
  });

  it('the module holds no random source and no clock', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./HorseOmahaDefendPrior.ts', import.meta.url), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/Math\.random|Date\.now|new Date|fastRandom|seedFastRandom/);
  });
});
