/**
 * LAW: holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate IS CHEAP (default OFF; PLO/NLH lane worker maniacjam28,
 * 2026-12-27). The option adds one record lookup, at most three exact table equities and one all-in call price at
 * a preflop node against one opponent; its decisions on cost under twice the same decisions off, measured on against
 * off on this machine (src/testing/relativeCost.ts: a hand-timed bound reads the machine, a ratio does not).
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
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import { OPPONENT_JAM_RATE_OPTION } from './HorseHoldemTournamentOpponentJamRate.js';

const H = '00000000-0000-4000-8066-000000000001';
const V = '00000000-0000-4000-8066-000000000002';
function fullRaises(gs: { actionHistory?: unknown }): void {
  for (const a of (gs.actionHistory ?? []) as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
}
function spot(heroCards: string, preflop: readonly Act[], dealer: number) {
  const built = buildSpot({
    bb: 100,
    seats: [1, 2],
    dealer,
    hero: 1,
    heroCards,
    stacks: { 1: 1600, 2: 1600 },
    streets: { preflop },
    playersLeft: 2,
    spotsPaid: 1,
  });
  fullRaises(built.gs);
  return built;
}
const a = (userId: string, action: string, amount: number, forced = false) => ({
  userId,
  action,
  amount,
  stage: 'preflop',
  origin: forced ? 'forced' : 'player',
});
/** The record is learned either way (by the real producer): the cost measured is the option's own work on it. */
function learn(): void {
  for (let i = 0; i < 6; i++) {
    HorseMind.observeHandComplete(
      `cost-table:${i}`,
      [
        a(H, 'sb', 50, true),
        a(V, 'bb', 100, true),
        a(H, 'raise', 220),
        a(V, 'all_in', 1600),
        a(H, 'fold', 0),
      ] as never,
      100,
      null,
      'holdem:hu'
    );
    HorseMind.observeHandComplete(
      `cost-table:${100 + i}`,
      [a(V, 'sb', 50, true), a(H, 'bb', 100, true), a(V, 'all_in', 1600), a(H, 'fold', 0)] as never,
      100,
      null,
      'holdem:hu'
    );
  }
}
const ask = (s: ReturnType<typeof spot>, on: boolean): string => {
  HorseMind.reset();
  learn();
  seedFastRandom(1);
  return HorseLogic.decide(
    structuredClone(s.player),
    structuredClone(s.gs),
    BASE_STYLE as never,
    BASE_MODS as never,
    {
      decisionTimeMs: BASE_DECISION_TIME_MS,
      holdemTournamentAllInCallIsPriced: true,
      ...(on ? { [OPPONENT_JAM_RATE_OPTION]: true } : {}),
    } as never
  ).action;
};

describe('holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate is cheap', () => {
  it('on costs under 2 times the same decisions off (relative cost)', () => {
    const rejam: readonly Act[] = [
      [1, 'raise', 220],
      [2, 'all_in', 0],
    ];
    const spots = [
      spot('Ad3c', rejam, 1),
      spot('9d8c', rejam, 1),
      spot('KdQd', [[2, 'all_in', 0]], 2),
      spot('7d2c', [[2, 'all_in', 0]], 2),
      spot('Td7c', [], 1),
      spot('AdAc', [], 1),
    ];
    const cost = measureRelativeCost(
      () => spots.forEach((s) => ask(s, true)),
      () => spots.forEach((s) => ask(s, false)),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(
      `[holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate on / off] ratio ${cost.ratio.toFixed(2)}`
    );
    expect(cost.ratio).toBeLessThan(2);
  }, 300_000);
});
