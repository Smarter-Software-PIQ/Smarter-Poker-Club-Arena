/**
 * LAW (cost) aTurnCallAgainstAnAllInIsFinalIsFast (option omahaTurnCallAgainstAnAllInIsFinal, default OFF; PLO lead-18
 * worker turn-gap 2026-12-10; named in HorseOptionCostProof). The option is one pass over the seats when the facing-bet
 * spot is built; where it acts (a turn call nobody can bet after) the final verdict skips the realization work and one
 * telemetry-only verdict names the receipt. On real PLO4/PLO5 nodes, and the same turn nodes with the bettor all in:
 * total decide time ON / OFF < 3, telemetry off and on. The worst case and the slow tail are
 * aTurnCallAgainstAnAllInIsFinalHasNoSlowTail, on the same nodes: together they ran 188 s in one file, alone on one
 * machine (2026-12-31).
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  ALL_IN,
  BASE,
  NODES,
  ON,
  REAL,
} from './aTurnCallAgainstAnAllInIsFinalCost.test-support.js';
import { turnPotDecide } from './HorseOmahaTurnPotPrior.test-support.js';

const RATIO = 3;

describe('LAW aTurnCallAgainstAnAllInIsFinalIsFast', () => {
  it('measures real PLO4/PLO5 nodes and the all-in turn spots made from them', () => {
    expect(REAL.length).toBeGreaterThanOrEqual(300);
    expect(ALL_IN.length).toBeGreaterThanOrEqual(20);
  });

  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs under ${RATIO}x off in total`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of NODES) turnPotDecide(n, ON, false, 1, telemetry);
        },
        () => {
          for (const n of NODES) turnPotDecide(n, BASE, false, 1, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[omahaTurnCallAgainstAnAllInIsFinal telemetry ${telemetry ? 'on' : 'off'}] ${NODES.length} decisions ratio ${cost.ratio.toFixed(2)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 600_000);
});
