/**
 * LAW: holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall IS CHEAP (default OFF; PLO/NLH lane worker gate3,
 * 2026-12-28). It adds two comparisons at one rule; its decisions on cost under 1.5 times the same decisions off, measured
 * on against off on this machine (src/testing/relativeCost.ts).
 */
import { describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { OPTION, ask, spot } from './aPostflopReadPricedCall.test-support.js';

describe('holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall is cheap', () => {
  it('on costs under 1.5 times the same decisions off (relative cost)', () => {
    const spots = ['As4s', 'Ah6s', '7h7d', 'QhJh'].map((c) => spot('flop', 'Ks8d3c', c, 20));
    const run = (on: boolean) => {
      for (const s of spots) ask(s, 0.95, on ? { [OPTION]: true } : {});
      HorseMind.reset();
    };
    const cost = measureRelativeCost(
      () => run(true),
      () => run(false),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[${OPTION} on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
