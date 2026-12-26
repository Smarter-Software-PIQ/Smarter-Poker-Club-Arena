/**
 * LAW: holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams IS CHEAP (default OFF; PLO/NLH lane worker rejam38,
 * 2026-12-25). The option adds two exact table equities and two all-in call prices at one preflop node, and only when
 * the decision carries the jammer's record; its decisions on cost under twice the same decisions off, measured on
 * against off on this machine (src/testing/relativeCost.ts: a hand-timed bound reads the machine, a ratio does not).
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
import { HOLDEM_TOURNAMENT_JAMMERS_SHOWN_JAMS_OPTION } from './HorseHoldemTournamentJammersShownJams.js';
import {
  clearDecisionShownJams,
  installDecisionShownJams,
} from './opponentHud/ShownJamDecision.js';
import { SHOWN_JAM_FIELDS, shownJamIndex } from './opponentHud/ShownJamRecord.js';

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
        [5, 'raise', 220],
        [6, 'all_in', 0],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'fold', 0],
        [4, 'fold', 0],
      ],
    },
    playersLeft: 60,
    spotsPaid: 9,
  });
  fullRaises(built.gs);
  return { ...built, jammer: built.gs.players.find((p) => p.seat === 6)!.user_id };
}
const WIDE = (() => {
  const r = new Array<number>(SHOWN_JAM_FIELDS).fill(0);
  [2, 2, 20].forEach((n, t) => (r[shownJamIndex(0, 1, t)] = n));
  return r;
})();
const ask = (s: ReturnType<typeof spot>, on: boolean): string => {
  HorseMind.reset();
  seedFastRandom(1);
  // the record is carried either way: the cost measured is the option's own work on it
  installDecisionShownJams({ [s.jammer]: WIDE });
  try {
    return HorseLogic.decide(
      structuredClone(s.player),
      structuredClone(s.gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        decisionTimeMs: BASE_DECISION_TIME_MS,
        holdemTournamentAllInCallIsPriced: true,
        ...(on ? { [HOLDEM_TOURNAMENT_JAMMERS_SHOWN_JAMS_OPTION]: true } : {}),
      } as never
    ).action;
  } finally {
    clearDecisionShownJams();
  }
};

describe('holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams is cheap', () => {
  it('on costs under 2 times the same decisions off (relative cost)', () => {
    const spots = [spot('3d3c', 20), spot('AdTc', 20), spot('KdQd', 20), spot('7d2c', 20)];
    const cost = measureRelativeCost(
      () => spots.forEach((s) => ask(s, true)),
      () => spots.forEach((s) => ask(s, false)),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(
      `[holdemTournamentFoldToAJamIsPricedOnTheJammersOwnShownJams on / off] ratio ${cost.ratio.toFixed(2)}`
    );
    expect(cost.ratio).toBeLessThan(2);
  }, 300_000);
});
