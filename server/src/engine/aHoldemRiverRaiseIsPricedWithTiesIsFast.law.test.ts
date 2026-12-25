/**
 * LAW: holdemRiverRaiseIsPricedWithTies IS CHEAP WHERE IT PRICES (PLO lead-20 nlh-riverraise, 2026-12-13).
 *
 * WHY. The option runs at the end of every heads-up NLH cash river decision that faces a raise or makes a bet. Its
 * work is one exact pass over the holdings the board and the Horse's cards leave the opponent (at most 990 scores of
 * seven cards from packed board bits, one sort), a table read and a sum over six regions: no equity sampling, no
 * range build. This law holds it to the tail bars of the staged tail law on river spots where that pass runs
 * (HorseHoldemRiverRaiseWithTies.test-support.ts: facing a raise and first to act, boards that play and boards that
 * do not, 100 to 200 bb), measured per node in the live order (off then on, paired, each node judged on its fastest
 * reading, thread CPU less the major collection, bytes allocated; src/testing/tailCost.ts), and to a whole-fixture
 * quotient (src/testing/relativeCost.ts). Bars are quotients, never milliseconds: tail <= 2, max <= 3, alloc <= 1.5,
 * allocTail <= 2; the fixture as a whole at most 1.5 times off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../testing/settledCost.js';
import { measureTailCost, tailCostGaps, type TailBars } from '../testing/tailCost.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { holdemBetReadReset } from './HorseHoldemBetRead.js';
import {
  riverRaiseCostSpots,
  type RiverSpot,
} from './HorseHoldemRiverRaiseWithTies.test-support.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';

const BARS: TailBars = { tail: 2, max: 3, alloc: 1.5, allocTail: 2 };
const RATIO = 1.5;
const SPOTS = riverRaiseCostSpots();
const decide = (n: RiverSpot, on: boolean, telemetry: boolean) => {
  const player = structuredClone(n.hero);
  const gs = structuredClone(n.gs);
  gs.players[0] = player as never;
  HorseMind.reset();
  seedFastRandom(1);
  return withDecisionFireScope(() =>
    HorseLogic.decide(
      player,
      gs,
      'grinder' as never,
      {} as never,
      {
        mind: true,
        telemetry,
        holdemRiverBluffIsPricedOnPeople: true,
        holdemRiverFacingBetPriorIsPeopleMeasured: true,
        ...(on ? { holdemRiverRaiseIsPricedWithTies: true } : {}),
      } as never
    )
  );
};
const PRICED = /^holdem_river_(raise|bet)_ties_/;

afterEach(() => {
  drainFires();
  holdemBetReadReset();
  HorseMind.reset();
});

describe('LAW: holdemRiverRaiseIsPricedWithTies is cheap where it prices', () => {
  enableBrainTelemetry();
  const priced = (): RiverSpot[] =>
    SPOTS.filter((n) => [...decide(n, true, true).fired].some((k) => PRICED.test(k)));

  it('the measured spots are spots where it prices', () => {
    expect(SPOTS.length).toBeGreaterThanOrEqual(30);
    expect(priced().length).toBeGreaterThanOrEqual(15);
  });

  for (const telemetry of [false, true])
    it(`tail, max and allocation within the bars (telemetry ${telemetry ? 'on' : 'off'})`, () => {
      const p = priced();
      const m = measureTailCost(
        p,
        (n) => decide(n, false, telemetry),
        (n) => decide(n, true, telemetry),
        { rounds: 21 }
      );
      const r = tailCostGaps(m, BARS);
      console.info(
        `[holdemRiverRaiseIsPricedWithTies telemetry ${telemetry ? 'on' : 'off'}] ${p.length} priced spots of ${SPOTS.length}: tail ${r.tail.toFixed(2)} max ${r.max.toFixed(2)}`
      );
      expect(r.gaps).toEqual([]);
    }, 300_000);

  it('the priced fixture as a whole costs at most RATIO times off (relativeCost.ts)', () => {
    const p = priced();
    const cost = measureRelativeCost(
      () => {
        for (const n of p) decide(n, true, false);
      },
      () => {
        for (const n of p) decide(n, false, false);
      },
      { warmupRounds: 3, rounds: 9, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(
      `[holdemRiverRaiseIsPricedWithTies] ${p.length} priced spots: on ${(cost.subjectMs / p.length).toFixed(2)} ms, off ${(cost.referenceMs / p.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)}`
    );
    console.info(settledCostLine('aHoldemRiverRaiseIsPricedWithTiesIsFast', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThan(RATIO);
  }, 300_000);

  it('a real cost fails it: the option-off decisions made once more on the option\u2019s side', () => {
    const p = priced();
    const cost = measureRelativeCost(
      () => {
        for (const n of p) decide(n, true, false);
        for (const n of p) decide(n, false, false);
      },
      () => {
        for (const n of p) decide(n, false, false);
      },
      { warmupRounds: 3, rounds: 9, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(settledCostLine('aHoldemRiverRaiseIsPricedWithTiesIsFast, added cost', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeGreaterThan(RATIO);
  }, 300_000);
});
