/**
 * LAW: plo6ReadsItsOwnEquityScale COSTS NOTHING TO SPEAK OF (default OFF; sweepF, 2026-12-25). It reads one table instead of
 * another. Its decisions on cost under 1.25 times the same decisions off, measured on against off on this machine
 * (src/testing/relativeCost.ts).
 */
import { describe, expect, it } from 'vitest';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { MULTIWAY_BASE, multiwayFlop } from '../testing/plo6MultiwayFlops.js';

describe('plo6ReadsItsOwnEquityScale is cheap', () => {
  it('on costs under 1.25 times the same decisions off (relative cost)', () => {
    const spots = Array.from({ length: 24 }, (_, k) => multiwayFlop('plo6', k));
    const run = (on: boolean): void =>
      spots.forEach((s, k) => {
        HorseMind.reset();
        seedFastRandom(k + 1);
        HorseLogic.decide(s.player, s.gs, MULTIWAY_BASE.style, MULTIWAY_BASE.mods, {
          decisionTimeMs: MULTIWAY_BASE.decisionTimeMs,
          ...(on ? { plo6ReadsItsOwnEquityScale: true } : {}),
        });
      });
    const cost = measureRelativeCost(
      () => run(true),
      () => run(false),
      { rounds: 11, settle: true }
    );
    console.info(`[plo6ReadsItsOwnEquityScale on / off] ratio ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThan(1.25);
  }, 300_000);
});
