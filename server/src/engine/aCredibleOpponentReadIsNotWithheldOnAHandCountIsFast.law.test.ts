/**
 * LAW: opponentReadIsNotWithheldOnAHandCount IS CHEAP (default OFF; PLO/NLH lane worker gate28, 2026-12-27). The option
 * replaces one comparison by one Beta tail per read; its decisions on cost under 1.5 times the same decisions off,
 * measured on against off on this machine (src/testing/relativeCost.ts: a ratio, not a hand-timed bound).
 */
import { describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import { medianCostLine, medianCostOf } from '../testing/medianCost.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { raiser } from './maniacReadGrid.test-support.js';
import {
  decide,
  install,
  preflopJam,
  preflopOpen,
  preflopThreeBet,
  turnPotBet,
} from './HorseOpponentStyle.contexts.test-support.js';

describe('opponentReadIsNotWithheldOnAHandCount is cheap', () => {
  it('on costs under 1.5 times the same decisions off (relative cost)', () => {
    const spots = [
      preflopOpen('tournament'),
      preflopThreeBet('tournament'),
      preflopJam('tournament'),
      turnPotBet('tournament'),
    ];
    const run = (on: boolean) => {
      for (const s of spots) {
        install(
          {
            stats: { hands: 10, aggr: 10, passive: 0 },
            counters: raiser({ hands: 9, pfr: 1, rfi: 1 }),
          },
          'tournament'
        );
        decide(structuredClone(s), {
          holdemManiacSampleGate: true,
          ...(on ? { opponentReadIsNotWithheldOnAHandCount: true } : {}),
        });
      }
      HorseMind.reset();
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
    console.info(medianCostLine('opponentReadIsNotWithheldOnAHandCount on / off', cost));
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
