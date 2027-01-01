/**
 * LAW: holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay IS CHEAP (default OFF; PLO/NLH lane worker huopen28,
 * 2026-12-27). The option adds one comparison of two public stacks before the push/fold chart is asked; where it moves
 * the line the chart answers in place of the deep opening routine. Its decisions on cost under twice the same decisions
 * off, measured on against off on this machine (src/testing/relativeCost.ts: a ratio, not a hand-timed bound).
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

const OPTION = 'holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay';
function spot(heroCards: string, mine: number, his: number) {
  return buildSpot({
    bb: 100,
    seats: [1, 2],
    dealer: 1,
    hero: 1,
    heroCards,
    stacks: { 1: mine, 2: his },
    streets: { preflop: [] },
    playersLeft: 2,
    spotsPaid: 1,
  });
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
      ...(on ? { [OPTION]: true } : {}),
    } as never
  ).action;
};

describe('holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay is cheap', () => {
  it('on costs under 2 times the same decisions off (relative cost)', () => {
    const spots = [
      spot('Kd3d', 3000, 1100),
      spot('Ad3c', 2800, 1350),
      spot('9d8c', 2500, 1500),
      spot('Td7c', 3000, 900),
      spot('AdAc', 3000, 1100),
      spot('7d2c', 3000, 1100),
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
