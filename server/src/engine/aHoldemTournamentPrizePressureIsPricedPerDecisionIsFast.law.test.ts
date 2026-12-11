/**
 * LAW: THE PER-DECISION PRIZE PRICE IS BOUNDED IN COST WHERE IT APPLIES
 * (holdemTournamentPrizePressureIsPricedPerDecision; lane lead-18 worker trn-prize, 2026-12-10). On a stack-off the
 * option builds the table's prize field once per field snapshot (IcmModel's shared clock population, reused by every
 * seat and decision of the hand) and prices the action's outcomes. Measured on first-in decisions of a 14-left and a
 * 214-left field, the engine's own decide, on against off, with src/testing/relativeCost.ts: on costs at most RATIO
 * times off. It runs outside the tournament-utility node, so it adds nothing to that node's tail.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  NO_BOUNTY,
  decideSeeds,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';

const RATIO = 1.5;
const PASSES = 8;
const OPT = 'holdemTournamentPrizePressureIsPricedPerDecision';
const BASE = { holdemTournamentAllInCallIsPriced: true, icmBustPaysPlace: true } as const;
const TABLE = {
  1: 74_332,
  2: 69_856,
  3: 310_173,
  4: 126_232,
  5: 124_308,
  6: 60_000,
  7: 191_640,
  8: 38_469,
  9: 342_381,
};
function payJump(remote: number[], paid: number) {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(TABLE)) byUser[uid(Number(s))] = v;
  remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
  return {
    ...NO_BOUNTY,
    playersLeft: Object.keys(TABLE).length + remote.length,
    spotsPaid: paid,
    inMoney: false,
    finalTable: false,
    nearBubble: true,
    seatsPerTable: 9,
    payoutPct: repositoryPayoutLadder(Math.round(paid / 0.15)),
    stacks: [...Object.values(TABLE), ...remote].sort((a, b) => b - a),
    stackByUser: byUser,
  };
}
const SMALL = [900_000, 30_000, 25_000, 41_000, 22_000];
const LARGE = Array.from({ length: 205 }, (_, i) => 20_000 + ((i * 7919) % 160_000));
const SPOTS: SpotSpec[] = [
  ...['A2o', 'K9o', '55', 'JTo'].map((hand) => ({
    stacks: TABLE,
    hand,
    tournament: payJump(SMALL, 13),
  })),
  ...['A2o', 'K9o', '55', 'JTo'].map((hand) => ({
    stacks: TABLE,
    hand,
    tournament: payJump(LARGE, 160),
  })),
];

describe('LAW: the per-decision prize price is bounded in cost where it applies', () => {
  it('on costs a bounded multiple of off on first-in decisions near the money', () => {
    const pass = (opts: Record<string, unknown>) => {
      for (let k = 0; k < PASSES; k++) for (const spot of SPOTS) decideSeeds(spot, 1, opts);
    };
    const cost = measureRelativeCost(
      () => pass({ ...BASE, [OPT]: true }),
      () => pass(BASE),
      { warmupRounds: 3, rounds: 15 }
    );
    const n = SPOTS.length * PASSES;
    console.info(
      `[prize price per decision] ${n} decisions: on ${(cost.subjectMs / n).toFixed(2)} ms, off ${(cost.referenceMs / n).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
    );
    expect(cost.ratio).toBeLessThan(RATIO);
  }, 300_000);
});
