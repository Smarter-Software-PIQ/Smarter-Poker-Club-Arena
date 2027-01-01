/**
 * LAW: holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice IS CHEAP (default OFF; PLO/NLH lane worker huopen3,
 * 2026-12-28). The option adds one range and one table equity to a fold of the heads-up big blind. Its decisions on cost
 * under twice the same decisions off, measured on against off on this machine (src/testing/relativeCost.ts).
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
  buildRaiseDefenceSpot,
} from './HorseHoldemTournamentRaiseDefence.spots.js';

const OPTION = 'holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice';
const spot = (heroCards: string, mine: number) =>
  buildRaiseDefenceSpot({
    bb: 100,
    seats: [1, 2],
    dealer: 1,
    hero: 2,
    heroCards,
    stacks: { 1: 4000, 2: mine },
    preflop: [[1, 'raise', 210]],
    ante: 'none',
    playersLeft: 2,
    spotsPaid: 1,
    format: 'sng',
  });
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
      ...(on ? { [OPTION]: true } : {}),
    } as never
  ).action;
};

describe('holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice is cheap', () => {
  it('on costs under 2 times the same decisions off (relative cost)', () => {
    const spots = [
      spot('Kc7d', 1000),
      spot('Jc9d', 1200),
      spot('6c5c', 1400),
      spot('7c2d', 900),
      spot('Qc9d', 1300),
      spot('AcAd', 1200),
    ];
    const cost = measureRelativeCost(
      () => spots.forEach((s) => ask(s, true)),
      () => spots.forEach((s) => ask(s, false)),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[${OPTION} on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(2);
  }, 300_000);
});
