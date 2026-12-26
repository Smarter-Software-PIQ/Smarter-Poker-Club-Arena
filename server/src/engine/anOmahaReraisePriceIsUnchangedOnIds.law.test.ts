/**
 * LAW: THE FACING-A-RE-RAISE PRICES ON CARD IDS COMPUTE THE SAME NUMBERS (lane sweepC, 2026-12-25).
 *
 * omahaPreflopJamFacingReraiseIsPriced (p95 112 ms a decision) and omahaReraisedCallVsRaisePriced (p95 33 ms) were over
 * the decision speed bar: their rejection samplers built and ranked Card objects per drawn hand, and the three-way price
 * sampled its aces and kings parts again at every raise level with the same seed. The id samplers and the per-decision
 * reuse must change no number, or a stored grade of either option would describe another option:
 *   1. omahaReraisedEquityOfDraws equals omahaReraisedEquity, sample by sample, for every range test the prices use;
 *   2. omahaReraisedEquityAgainstDraws equals omahaReraisedEquityAgainst, showdown score by showdown score;
 *   3. omahaMeasuredRangeEquity equals the implementation it replaced (frozen in the test support), with the parts
 *      reused across the levels of one decision and without.
 */
import { describe, expect, it } from 'vitest';
import type { Card } from '../types.js';
import { omahaPreflopPercentile } from './HorseEval.js';
import {
  omahaDrawnRankCount,
  omahaReraisedEquity,
  omahaReraisedEquityAgainst,
  omahaReraisedEquityAgainstDraws,
  omahaReraisedEquityOfDraws,
  type OmahaDrawnHand,
} from './HorseOmahaReraisedPot.js';
import {
  omahaMeasuredRangeEquity,
  type OmahaSampledPart,
} from './HorseOmahaReraisedRaisePriced.js';
import {
  frozenMeasuredRangeEquity,
  seededCards,
} from './HorseOmahaReraisePriceOnIds.test-support.js';

const count = (h: readonly Card[], r: string): number => h.filter((c) => c.rank === r).length;
const RANGES: [string, (h: readonly Card[]) => boolean, (h: OmahaDrawnHand) => boolean][] = [
  ['two aces', (h) => count(h, 'A') >= 2, (h) => omahaDrawnRankCount(h, 14) >= 2],
  [
    'two kings, not two aces',
    (h) => count(h, 'K') >= 2 && count(h, 'A') < 2,
    (h) => omahaDrawnRankCount(h, 13) >= 2 && omahaDrawnRankCount(h, 14) < 2,
  ],
  [
    'a percentile floor',
    (h) => omahaPreflopPercentile([...h], false) >= 0.85,
    (h) => h.percentile() >= 0.85,
  ],
  [
    'a percentile floor, as one cut in the raw score',
    (h) => omahaPreflopPercentile([...h], false) >= 0.93,
    (h) => h.atLeast(0.93),
  ],
  ['any hand', () => true, () => true],
];

describe('LAW: the facing-a-re-raise prices on card ids compute the same numbers', () => {
  it('the heads-up sampler draws, accepts and scores the same hands', () => {
    for (const size of [4, 5])
      for (let seed = 1; seed <= 6; seed++) {
        const dealt = seededCards(seed * 31 + size, size + 2);
        const hole = dealt.slice(0, size);
        const dead = seed % 2 ? dealt.slice(size) : [];
        for (const [name, onCards, onIds] of RANGES) {
          const a: number[] = [];
          const b: number[] = [];
          const was = omahaReraisedEquity(hole, [], dead, onCards, 120, (_o, r) => a.push(r));
          const now = omahaReraisedEquityOfDraws(hole, dead, onIds, 120, (r) => b.push(r));
          expect(now, `${name}, ${size} cards, seed ${seed}`).toBe(was);
          expect(b).toEqual(a);
          expect(a.length).toBeGreaterThan(0);
        }
      }
  });

  it('the joint sampler draws the same opponents and reads the same showdown scores', () => {
    for (const size of [4, 5])
      for (let seed = 1; seed <= 6; seed++) {
        const dealt = seededCards(seed * 57 + size, size + 1);
        const hole = dealt.slice(0, size);
        for (const n of [1, 2, 3]) {
          const bands = [0.8, 0.4, 0].slice(0, n);
          const a: number[][] = [];
          const b: number[][] = [];
          const was = omahaReraisedEquityAgainst(
            hole,
            dealt.slice(size),
            bands.map((lo) => (h: readonly Card[]) => omahaPreflopPercentile([...h], false) >= lo),
            100,
            (m, o) => a.push([m, ...o])
          );
          const now = omahaReraisedEquityAgainstDraws(
            hole,
            dealt.slice(size),
            bands.map((lo) => (h: OmahaDrawnHand) => h.percentile() >= lo),
            100,
            (m, o) => b.push([m, ...o])
          );
          expect(now).toBe(was);
          expect(b).toEqual(a);
          expect(a.length).toBe(100);
        }
      }
  });

  it('the measured range equity is the one it was, reused across the levels of a decision or not', () => {
    let priced = 0;
    for (const size of [4, 5])
      for (let seed = 1; seed <= 8; seed++) {
        const hole = seededCards(seed * 91 + size, size);
        const reused = new Map<string, OmahaSampledPart>();
        for (const level of [2, 3, 4, 5])
          for (const rate of [0.046, 0.3]) {
            const was = frozenMeasuredRangeEquity(hole, [], level, rate, 80);
            if (was) priced++;
            expect(omahaMeasuredRangeEquity(hole, [], level, rate, 80)).toEqual(was);
            expect(omahaMeasuredRangeEquity(hole, [], level, rate, 80, reused)).toEqual(was);
          }
      }
    expect(priced).toBeGreaterThan(80);
  });
});
