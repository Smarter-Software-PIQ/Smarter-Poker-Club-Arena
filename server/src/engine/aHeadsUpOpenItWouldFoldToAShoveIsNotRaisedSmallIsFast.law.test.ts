/**
 * LAW: holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall IS CHEAP (default OFF; PLO/NLH lane worker
 * huopen28, 2026-12-27). The option adds one seeded range equity (3,000 deals) and one comparison of values the
 * decision already computed, at a first-in node of the last two players; its decisions on cost under twice the same
 * decisions off, measured on against off on this machine (src/testing/relativeCost.ts: a ratio, not a hand-timed bound).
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

const OPTION = 'holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall';
function spot(heroCards: string, mine: number, his: number) {
  const built = buildSpot({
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
  Object.assign(built.gs.tournament as unknown as Record<string, unknown>, {
    nearBubble: false,
    inMoney: false,
  });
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
      ...(on ? { [OPTION]: true } : {}),
    } as never
  ).action;
};

describe('holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall is cheap', () => {
  it('on costs under 2 times the same decisions off (relative cost)', () => {
    const spots = [
      spot('Kd3d', 3000, 1000),
      spot('Ad3c', 2800, 1250),
      spot('9d8c', 2500, 1400),
      spot('Td7c', 3000, 800),
      spot('AdAc', 3000, 1000),
      spot('7d2c', 3000, 1000),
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
