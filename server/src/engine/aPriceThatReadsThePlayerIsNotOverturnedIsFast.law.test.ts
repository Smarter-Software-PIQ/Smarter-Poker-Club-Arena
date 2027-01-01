/**
 * LAW: holdemTournamentAllInPriceKeepsTheOpponentReadCall IS CHEAP (default OFF; PLO/NLH lane worker gate28,
 * 2026-12-27). The option adds two comparisons at one rule; its decisions on cost under 1.5 times the same decisions
 * off, measured on against off on this machine (src/testing/relativeCost.ts).
 */
import { describe, expect, it } from 'vitest';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { medianCostLine, medianCostOf } from '../testing/medianCost.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { raiser } from './maniacReadGrid.test-support.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';

const V = '00000000-0000-4000-8066-000000000002';
function spot(heroCards: string) {
  const preflop: readonly Act[] = [
    [1, 'raise', 220],
    [2, 'all_in', 0],
  ];
  const built = buildSpot({
    bb: 100,
    seats: [1, 2],
    dealer: 1,
    hero: 1,
    heroCards,
    stacks: { 1: 1200, 2: 1200 },
    streets: { preflop },
    playersLeft: 2,
    spotsPaid: 1,
  });
  for (const a of (built.gs.actionHistory ?? []) as unknown as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
  return built;
}
function know(): void {
  HorseMind.reset();
  const counters = raiser({
    hands: 10,
    pfr: 1,
    rfi: 1,
    rfiShare: 0.5,
    threeBetOpp: 5,
    threeBet: 5,
  });
  counters.fThreeBetOpp = 5;
  counters.fThreeBet = 5;
  HorseMind.importDurableOpponentProfiles([
    {
      user_id: V,
      variant: 'nlh',
      mode: 'tournament',
      size: 'hu',
      observed_hands: 10,
      initialized: true,
      public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
      counters,
    } as never,
  ]);
}
describe('holdemTournamentAllInPriceKeepsTheOpponentReadCall is cheap', () => {
  it('on costs under 1.5 times the same decisions off (relative cost)', () => {
    const spots = ['Ad3c', '9d8c', 'KdQd', '7d2c', 'Qd4d'].map(spot);
    const run = (on: boolean) => {
      for (const s of spots) {
        know();
        seedFastRandom(1);
        HorseLogic.decide(
          structuredClone(s.player),
          structuredClone(s.gs),
          BASE_STYLE as never,
          BASE_MODS as never,
          {
            decisionTimeMs: BASE_DECISION_TIME_MS,
            holdemTournamentAllInCallIsPriced: true,
            holdemManiacSampleGate: true,
            opponentReadIsNotWithheldOnAHandCount: true,
            ...(on ? { holdemTournamentAllInPriceKeepsTheOpponentReadCall: true } : {}),
          } as never
        );
      }
      HorseMind.reset();
      HorseMind.setDecisionScope(null);
    };
    // many short blocks, the middle quotient (src/testing/medianCost.ts): one block of nine rounds read 1.537 on a busy
    // runner and refused an unrelated pull request (#14839, 2026-12-28)
    const cost = medianCostOf(() =>
      measureRelativeCost(
        () => run(true),
        () => run(false),
        { warmupRounds: 1, rounds: 3 }
      )
    );
    console.info(
      medianCostLine('holdemTournamentAllInPriceKeepsTheOpponentReadCall on / off', cost)
    );
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
