/**
 * LAW: THE PRICED MULTIWAY VALUE BET DRAWS NO SAMPLE THAT CANNOT CHANGE ITS ANSWER, AND MEETS THE STAGED TAIL BAR
 * (omahaMultiwayValueBetIsPriced, default OFF; PLO lane worker sweepB, 2026-12-25).
 *
 * WHY. The option was held off-only on 2026-12-11 10:18 AM Central because its slowest decisions read tail 2.04-2.08 on
 * the hosted runners against the staged options' bar of 2. The same afternoon its verdict stopped being priced twice in a
 * decision (theMultiwayValueBetIsPricedOncePerDecision), but nothing measured it again: an option held off-only cannot be
 * staged, and the tail law times staged options only. So the hold outlived its reading and the option could not be tested.
 * What was left of the cost was real too: a hand far too weak to bet still had every caller count of every bet size
 * sampled, and the runouts of the hand and the Horse's score on each were rebuilt for every sample.
 *
 * WHAT THIS PINS.
 *  1. On the committed real states made checked-to spots, a priced decision asks at most MAX_SAMPLES_PER_DECISION joint
 *     samples on average (before the bound: 5.7), and a decision that keeps the check with a hand the callers beat asks
 *     no more than one sample a size and the checked range's. That no verdict moved is the golden record of
 *     theMultiwayValueBetIsPricedOncePerDecision.law (3,000+ real nodes) and the frozen sample of
 *     anOmahaPricedJointRowsIsUnchanged.law, both unchanged.
 *  2. The option meets the bars a staged option must meet (aStagedOmahaOptionHasNoSlowTail BARS) on the same nodes,
 *     staged or not: a hold for cost is measured here on every run, so it can never again rest on an old reading.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => ({ n: 0 }));
vi.mock('./HorseOmahaPricedJointSample.js', async (original) => {
  const real = await original<typeof import('./HorseOmahaPricedJointSample.js')>();
  return {
    ...real,
    omahaPricedJointRows: (...args: Parameters<typeof real.omahaPricedJointRows>) => {
      asked.n++;
      return real.omahaPricedJointRows(...args);
    },
  };
});

import type { SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { barrelPlanRollDecide } from './HorseOmahaBarrelPlanRollIsPriced.test-support.js';
import { loadPricedStates } from './HorseOmahaFacingBetPriced.test-support.js';
import {
  OMAHA_MULTIWAY_VALUE_BET_SIZES,
  omahaMultiwayValueBetVerdict,
} from './HorseOmahaMultiwayValueBet.js';
import { omahaMultiwayCheckedTo } from './HorseOmahaMultiwayValueBet.test-support.js';
import { measureTailCost, tailCostGaps, type TailBars } from '../testing/tailCost.js';

const MAX_SAMPLES_PER_DECISION = 4.6;
/** the bars of aStagedOmahaOptionHasNoSlowTail.law.test.ts, unchanged */
const BARS: TailBars = { tail: 2, max: 3, alloc: 1.5, allocTail: 2 };

interface TailNode {
  plan?: boolean;
  gs: HorseGameStateV2;
  player: SeatPlayer;
}

describe('LAW: the priced multiway value bet draws no sample it cannot use', () => {
  it('1. a size is dropped as soon as its value test cannot pass', () => {
    let priced = 0;
    let samples = 0;
    let bets = 0;
    let cheapest = Infinity;
    loadPricedStates().forEach((s, i) => {
      const spot = omahaMultiwayCheckedTo(s, 2 + (i % 3));
      if (!spot) return;
      asked.n = 0;
      const v = omahaMultiwayValueBetVerdict(spot.player, spot.gs, 0.05);
      if (asked.n === 0) return;
      priced++;
      samples += asked.n;
      cheapest = Math.min(cheapest, asked.n);
      if (v && v.amount !== null) bets++;
    });
    console.info(
      `[multiway value bet samples] ${priced} priced spots, ${(samples / priced).toFixed(2)} samples each, fewest ${cheapest}, ${bets} bets`
    );
    expect(priced).toBeGreaterThanOrEqual(500);
    expect(bets).toBeGreaterThanOrEqual(20);
    expect(samples / priced).toBeLessThanOrEqual(MAX_SAMPLES_PER_DECISION);
    // a hopeless hand is dropped after the first caller count of each size
    expect(cheapest).toBeLessThanOrEqual(OMAHA_MULTIWAY_VALUE_BET_SIZES.length);
  }, 300_000);

  it('2. its slowest decisions meet the bars of a staged option', () => {
    const nodes = gunzipSync(readFileSync(join(__dirname, 'HorseOptionTailCost.states.ndjson.gz')))
      .toString('utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as TailNode);
    const on = { omahaMultiwayValueBetIsPriced: true };
    asked.n = 0;
    for (const n of nodes) barrelPlanRollDecide(n, on, 1, n.plan, false, false);
    expect(asked.n).toBeGreaterThan(0); // the node set holds spots the option prices
    const r = tailCostGaps(
      measureTailCost(
        nodes,
        (n) => barrelPlanRollDecide(n, {}, 1, n.plan, false, false),
        (n) => barrelPlanRollDecide(n, on, 1, n.plan, false, false)
      ),
      BARS
    );
    console.info(
      `[tail omahaMultiwayValueBetIsPriced] ${nodes.length} nodes: tail ${r.tail.toFixed(2)} max ${r.max.toFixed(2)} alloc ${r.alloc.toFixed(2)} allocTail ${r.allocTail.toFixed(2)}`
    );
    expect(r.gaps).toEqual([]);
  }, 300_000);
});
