/**
 * LAW: horsePreflopIsPricedNeverRolled IS BOUNDED IN COST WHERE IT APPLIES (lead-20 nocoin3, 2026-12-13).
 * The option adds one node hash, a stream save / seed / restore, a range-EV evaluation of each size function over its
 * own band (eleven candidates) and, at a mix, an exact class-table or seeded Omaha equity. Measured on real people-
 * present preflop decisions (the older preflop option's recorded nodes, read as data), the engine's own decide, on
 * against off, telemetry off and on (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadPreflopDeterministicNodes,
  preflopDeterministicDecide,
} from './HorsePreflopDecisionIsDeterministic.test-support.js';

const RATIO = 4;
const ON = { horsePreflopIsPricedNeverRolled: true };

describe('LAW: horsePreflopIsPricedNeverRolled is fast where it applies (ratio <= 4)', () => {
  const nodes = loadPreflopDeterministicNodes();
  it('the measured decisions are preflop draw sites', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(240);
  });
  for (const telemetry of [false, true])
    it(`preflop decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs at most 4x off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) preflopDeterministicDecide(n, ON, 1, false, telemetry);
        },
        () => {
          for (const n of nodes) preflopDeterministicDecide(n, {}, 1, false, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[preflop priced telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThanOrEqual(RATIO);
    }, 300_000);
});
