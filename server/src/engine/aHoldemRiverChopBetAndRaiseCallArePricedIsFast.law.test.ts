/**
 * LAW: holdemRiverChopBetAndRaiseCallArePriced IS CHEAP WHERE IT RUNS (PLO lead-20 riverraise2, 2026-12-13).
 *
 * WHY. Its predecessor (holdemRiverRaiseIsPricedWithTies, PR #13368) cost 3.39 times off at the 99th percentile of
 * the replay's priced nodes: it scored all 990 holdings at every heads-up river bet and every river raise. This option
 * removes that cost at its source: a bet is screened by a scan that stops at the first holding the Horse beats (a hand
 * that plays the board stops at once), the full pass runs only for a hand that beats nothing, a raise is first looked
 * up for a usable source (none: nothing is computed), a re-raise is never priced, and the scores sort as a typed
 * array. This law holds it to the tail bars of the staged tail law on heads-up NLH cash river spots where it runs
 * (HorseHoldemRiverChopAndRaise.test-support.ts: facing a raise by a raiser with and without a record, and first to
 * act, boards that play and boards that do not, 100 to 200 bb), measured per node in the live order (off then on,
 * paired, each node judged on its fastest reading, thread CPU less the major collection, bytes allocated;
 * src/testing/tailCost.ts), and to a whole-fixture quotient (src/testing/relativeCost.ts). Bars are quotients, never
 * milliseconds: tail <= 2, max <= 3, alloc <= 1.5, allocTail <= 2; the fixture as a whole at most 1.5 times off.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { measureTailCost, tailCostGaps, type TailBars } from '../testing/tailCost.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { holdemBetReadNoteRaise, holdemBetReadReset } from './HorseHoldemBetRead.js';
import {
  RAISER,
  riverChopAndRaiseCostSpots,
  type RiverSpot,
} from './HorseHoldemRiverChopAndRaise.test-support.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';

const BARS: TailBars = { tail: 2, max: 3, alloc: 1.5, allocTail: 2 };
const RATIO = 1.5;
const SPOTS = riverChopAndRaiseCostSpots();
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
        ...(on ? { holdemRiverChopBetAndRaiseCallArePriced: true } : {}),
      } as never
    )
  );
};
const RUNS = /^holdem_river_(chop_bet|raised)_/;

beforeEach(() => {
  // a raiser whose shown river raises are mostly air: his own record differs from people's, so raises are priced
  for (const region of [5, 5, 5, 4, 5]) holdemBetReadNoteRaise(RAISER, 1, region);
});
afterEach(() => {
  drainFires();
  holdemBetReadReset();
  HorseMind.reset();
});

describe('LAW: holdemRiverChopBetAndRaiseCallArePriced is cheap where it runs', () => {
  enableBrainTelemetry();
  const runs = (): RiverSpot[] =>
    SPOTS.filter((n) => [...decide(n, true, true).fired].some((k) => RUNS.test(k)));

  it('the measured spots are spots where it runs, the full pass included', () => {
    expect(SPOTS.length).toBeGreaterThanOrEqual(30);
    expect(runs().length).toBeGreaterThanOrEqual(15);
  });

  for (const telemetry of [false, true])
    it(`tail, max and allocation within the bars (telemetry ${telemetry ? 'on' : 'off'})`, () => {
      const p = runs();
      const m = measureTailCost(
        p,
        (n) => decide(n, false, telemetry),
        (n) => decide(n, true, telemetry),
        { rounds: 21 }
      );
      const r = tailCostGaps(m, BARS);
      console.info(
        `[holdemRiverChopBetAndRaiseCallArePriced telemetry ${telemetry ? 'on' : 'off'}] ${p.length} spots of ${SPOTS.length}: tail ${r.tail.toFixed(2)} max ${r.max.toFixed(2)}`
      );
      expect(r.gaps).toEqual([]);
    }, 300_000);

  it('the fixture as a whole costs at most RATIO times off (relativeCost.ts)', () => {
    const p = runs();
    const cost = measureRelativeCost(
      () => {
        for (const n of p) decide(n, true, false);
      },
      () => {
        for (const n of p) decide(n, false, false);
      },
      { warmupRounds: 1, rounds: 5 }
    );
    console.info(
      `[holdemRiverChopBetAndRaiseCallArePriced] ${p.length} spots: on ${(cost.subjectMs / p.length).toFixed(2)} ms, off ${(cost.referenceMs / p.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)}`
    );
    expect(cost.ratio).toBeLessThan(RATIO);
  }, 300_000);
});
