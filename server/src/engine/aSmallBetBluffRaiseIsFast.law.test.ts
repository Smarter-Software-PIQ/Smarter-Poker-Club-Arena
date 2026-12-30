/**
 * LAW: THE BLUFF RAISE OF A SMALL BET IS AFFORDABLE (holdemTournamentSmallBetBluffRaiseIsPriced and
 * holdemCashSmallBetBluffRaiseIsPriced, default OFF; PLO/NLH lane worker blockraise28, 2026-12-28).
 *
 * Its price reads his line range twice, one more card against every holding, and, only for a raise that priced, 4,096
 * deals of the public range measure and the Horse's own range. Measured on against off on this machine
 * (src/testing/relativeCost.ts) over the spots it acts on, all of them priced and half of them raised: the worst case.
 */
import { describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { TOURNAMENT, ask, spot } from './aSmallBetBluffRaise.test-support.js';

describe('the bluff raise of a small bet is affordable', () => {
  it('on costs under 2.5 times the same decisions off, on spots it always prices (relative cost)', () => {
    const spots = ['JcTc', 'Jh9h', '7c6d', 'Ac4s'].map((cards) => spot({ cards }));
    // a new board each round: the range measure keeps its answers per board and would be free the second time
    let round = 0;
    const run = (on: boolean) => {
      round++;
      for (const s of spots) {
        const g = structuredClone(s);
        const last = g.gs.communityCards![3];
        g.gs.communityCards![3] = { ...last, rank: '3459'[round % 4] } as typeof last;
        ask(g, on ? { [TOURNAMENT]: true } : {});
      }
      HorseMind.reset();
    };
    const cost = measureRelativeCost(
      () => run(true),
      () => run(false),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[${TOURNAMENT} on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(2.5);
  }, 300_000);
});
