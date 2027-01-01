/**
 * LAW: THE PRICES FACING A RE-RAISE ARE CHEAP (lane sweepC, 2026-12-25).
 *
 * omahaPreflopJamFacingReraiseIsPriced took p50 90 / p95 112 ms where it applied and omahaReraisedCallVsRaisePriced p50
 * 32 / p95 33 ms (docs/ops/horse-option-cost.md, run of 2026-11-26): over the 10 ms p95 bar, and the first over the live
 * shadow breaker's 50 ms, so neither could be staged. Both were registered before a cost proof was asked for
 * (OPTION_COST_GRANDFATHERED), so nothing said so. They now draw on card ids and sample each part of the measured range
 * once a decision (same numbers: anOmahaReraisePriceIsUnchangedOnIds.law.test.ts).
 *
 * Measured against the code replaced, on the same spots, in alternating rounds, the fastest round of each kept
 * (src/testing/relativeCost.ts): never a wall-clock limit.
 */
import { describe, expect, it } from 'vitest';
import type { Card } from '../types.js';
import { omahaPreflopPercentile } from './HorseEval.js';
import {
  omahaReraisedEquity,
  omahaReraisedEquityAgainst,
  omahaReraisedEquityAgainstDraws,
  omahaReraisedEquityOfDraws,
} from './HorseOmahaReraisedPot.js';
import {
  omahaMeasuredRangeEquity,
  OMAHA_THREE_WAY_SAMPLES_PER_PART,
  RERAISE_RAISE_EQUITY_SAMPLES,
  type OmahaSampledPart,
} from './HorseOmahaReraisedRaisePriced.js';
import {
  frozenMeasuredRangeEquity,
  seededCards,
} from './HorseOmahaReraisePriceOnIds.test-support.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const HOLES: Card[][] = [4, 5, 4, 5].map((size, i) => seededCards(700 + i, size));
const LEVELS = [2, 3, 4];
/** measured on Apple Silicon, 2026-12-25: 0.056, 0.069 and 0.093 (133 to 7.4, 43 to 2.9 and 51 to 4.8 ms a decision) */
const RATIO_THREE_WAY = 0.15;
const RATIO_HEADS_UP = 0.2;
const RATIO_JOINT = 0.25;

const report = (what: string, c: { subjectMs: number; referenceMs: number; ratio: number }) =>
  console.info(
    `[${what}] ids ${(c.subjectMs / HOLES.length).toFixed(2)} ms, Cards ${(c.referenceMs / HOLES.length).toFixed(2)} ms a decision, ratio ${c.ratio.toFixed(3)}`
  );

describe('LAW: the prices facing a re-raise are cheap', () => {
  it('omahaPreflopJamFacingReraiseIsPriced: the three levels of one decision', () => {
    const cost = measureRelativeCost(
      () => {
        for (const h of HOLES) {
          const reused = new Map<string, OmahaSampledPart>();
          for (const k of LEVELS)
            omahaMeasuredRangeEquity(h, [], k, 0.1, OMAHA_THREE_WAY_SAMPLES_PER_PART, reused);
        }
      },
      () => {
        for (const h of HOLES)
          for (const k of LEVELS)
            frozenMeasuredRangeEquity(h, [], k, 0.1, OMAHA_THREE_WAY_SAMPLES_PER_PART);
      },
      { warmupRounds: 1, rounds: 3 }
    );
    report('three-way price', cost);
    expect(cost.ratio).toBeLessThan(RATIO_THREE_WAY);
  }, 300_000);

  it('omahaReraisedCallVsRaisePriced: heads-up and with another player in the hand', () => {
    const N = RERAISE_RAISE_EQUITY_SAMPLES;
    const headsUp = measureRelativeCost(
      () => {
        for (const h of HOLES) omahaReraisedEquityOfDraws(h, [], (d) => d.percentile() >= 0.8, N);
      },
      () => {
        for (const h of HOLES)
          omahaReraisedEquity(h, [], [], (d) => omahaPreflopPercentile([...d], false) >= 0.8, N);
      },
      { warmupRounds: 1, rounds: 3 }
    );
    report('call or raise, heads-up', headsUp);
    expect(headsUp.ratio).toBeLessThan(RATIO_HEADS_UP);
    const joint = measureRelativeCost(
      () => {
        for (const h of HOLES)
          omahaReraisedEquityAgainstDraws(
            h,
            [],
            [(d) => d.percentile() >= 0.8, (d) => d.percentile() >= 0.4],
            N
          );
      },
      () => {
        for (const h of HOLES)
          omahaReraisedEquityAgainst(
            h,
            [],
            [
              (d) => omahaPreflopPercentile([...d], false) >= 0.8,
              (d) => omahaPreflopPercentile([...d], false) >= 0.4,
            ],
            N
          );
      },
      { warmupRounds: 1, rounds: 3 }
    );
    report('call or raise, another player in', joint);
    expect(joint.ratio).toBeLessThan(RATIO_JOINT);
  }, 300_000);
});
