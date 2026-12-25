/**
 * LAW: holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange IS CHEAP (default OFF; PLO/NLH lane worker nlh32,
 * 2026-12-25). The option adds one exact table equity and one all-in call price at one preflop node; its decisions on
 * cost under twice the same decisions off, measured on against off on this machine (src/testing/relativeCost.ts: a
 * hand-timed bound reads the machine, a ratio does not).
 */
import { describe, expect, it } from 'vitest';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import { THREE_BETTOR_ALL_IN_FOUR_BET_OPTION } from './HorseHoldemTournamentThreeBettorAllInFourBet.js';

/** The live action history marks every full raise (isFullRaise); the preflop reference counts raises by it. */
function fullRaises(gs: { actionHistory?: unknown }): void {
  for (const a of (gs.actionHistory ?? []) as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
}
function spot(heroCards: string, bbs: number) {
  const stacks: Record<number, number> = {};
  for (const s of [1, 2, 3, 4, 5, 6]) stacks[s] = bbs * 100;
  const built = buildSpot({
    bb: 100,
    seats: [1, 2, 3, 4, 5, 6],
    dealer: 1,
    hero: 5,
    heroCards,
    stacks,
    streets: {
      preflop: [
        [4, 'raise', 220],
        [5, 'raise', 700],
        [6, 'fold', 0],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'fold', 0],
        [4, 'all_in', 0],
      ],
    },
    playersLeft: 60,
    spotsPaid: 9,
  });
  fullRaises(built.gs);
  return built;
}
const ask = (s: ReturnType<typeof spot>, on: boolean): string => {
  HorseMind.reset();
  seedFastRandom(1);
  return HorseLogic.decide(
    structuredClone(s.player),
    structuredClone(s.gs),
    BASE_STYLE as never,
    BASE_MODS as never,
    {
      decisionTimeMs: BASE_DECISION_TIME_MS,
      holdemTournamentAllInCallIsPriced: true,
      ...(on ? { [THREE_BETTOR_ALL_IN_FOUR_BET_OPTION]: true } : {}),
    } as never
  ).action;
};

describe('holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange is cheap', () => {
  it('on costs under 2 times the same decisions off (relative cost)', () => {
    const spots = [spot('JdJc', 32), spot('AdQc', 28), spot('9d9c', 38), spot('7d2c', 32)];
    const cost = measureRelativeCost(
      () => spots.forEach((s) => ask(s, true)),
      () => spots.forEach((s) => ask(s, false)),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(
      `[holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange on / off] ratio ${cost.ratio.toFixed(2)}`
    );
    expect(cost.ratio).toBeLessThan(2);
  }, 300_000);
});
