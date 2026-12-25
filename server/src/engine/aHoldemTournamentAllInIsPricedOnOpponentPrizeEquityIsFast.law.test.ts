/**
 * LAW: THE OPPONENT PRIZE-EQUITY PRICE IS BOUNDED IN COST WHERE IT APPLIES
 * (holdemTournamentAllInIsPricedOnOpponentPrizeEquity; PLO lead-17 worker nlh-icm, 2026-12-10). At a pay jump the
 * option computes one pairwise Malmuth-Harville factor per reader (three prize equities; a decision's repeats are
 * memoised for the decision), in place of the field-wide factor icmRisk already computed. Measured on pay-jump
 * all-in decisions of a 14-left and a 214-left field, the engine's own decide, on against off, with
 * src/testing/relativeCost.ts: on costs at most RATIO times off. Away from a pay jump it computes nothing.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../testing/settledCost.js';
import {
  CALL_STACKS,
  NO_BOUNTY,
  callSpot,
  decideSeeds,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';

const RATIO = 1.5;
const PASSES = 8;
const OPT = 'holdemTournamentAllInIsPricedOnOpponentPrizeEquity';
const BASE = { holdemTournamentAllInCallIsPriced: true, icmBustPaysPlace: true } as const;
function payJump(stacks: Record<number, number>, remote: number[], paid: number) {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
  return {
    ...NO_BOUNTY,
    playersLeft: Object.keys(stacks).length + remote.length,
    spotsPaid: paid,
    inMoney: false,
    finalTable: false,
    nearBubble: true,
    payoutPct: repositoryPayoutLadder(Math.round(paid / 0.15)),
    stacks: [...Object.values(stacks), ...remote].sort((a, b) => b - a),
    stackByUser: byUser,
  };
}
const COVERED = { ...CALL_STACKS, 6: 300_000, 9: 60_000 };
const SMALL = [900_000, 30_000, 25_000, 41_000, 22_000];
const LARGE = Array.from({ length: 205 }, (_, i) => 20_000 + ((i * 7919) % 160_000));
const SPOTS: SpotSpec[] = [
  ...['A9o', 'KTo', 'QJs', '66'].map((h) =>
    callSpot(h, { stacks: COVERED, tournament: payJump(COVERED, SMALL, 13) })
  ),
  ...['A9o', 'KTo', 'QJs', '66'].map((h) =>
    callSpot(h, { stacks: COVERED, tournament: payJump(COVERED, LARGE, 160) })
  ),
];

describe('LAW: the opponent prize-equity price is bounded in cost where it applies', () => {
  it('on costs a bounded multiple of off on pay-jump all-in decisions', () => {
    // each pass decides every spot PASSES times: one decision is about 0.5 ms, so a pass of 8 decisions sat near the
    // clock and scheduler resolution and a hosted runner read 1.53 where the Mac read 0.98 (CI, PR #13072)
    const pass = (opts: Record<string, unknown>) => {
      for (let k = 0; k < PASSES; k++) for (const spot of SPOTS) decideSeeds(spot, 1, opts);
    };
    const cost = measureRelativeCost(
      () => pass({ ...BASE, [OPT]: true }),
      () => pass(BASE),
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    const n = SPOTS.length * PASSES;
    console.info(
      `[opponent prize equity] ${n} decisions: on ${(cost.subjectMs / n).toFixed(2)} ms, off ${(cost.referenceMs / n).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
    );
    console.info(
      settledCostLine('aHoldemTournamentAllInIsPricedOnOpponentPrizeEquityIsFast', cost)
    );
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThan(RATIO);
  }, 300_000);

  it('a real cost fails it: the option-off decisions made once more on the option\u2019s side', () => {
    const pass = (opts: Record<string, unknown>) => {
      for (let k = 0; k < PASSES; k++) for (const spot of SPOTS) decideSeeds(spot, 1, opts);
    };
    const cost = measureRelativeCost(
      () => {
        pass({ ...BASE, [OPT]: true });
        pass(BASE);
      },
      () => {
        pass(BASE);
      },
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(
      settledCostLine('aHoldemTournamentAllInIsPricedOnOpponentPrizeEquityIsFast, added cost', cost)
    );
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeGreaterThan(RATIO);
  }, 300_000);
});
