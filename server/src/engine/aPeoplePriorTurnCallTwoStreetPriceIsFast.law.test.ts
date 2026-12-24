/**
 * LAW: THE TWO-STREET PRICE OF A TURN CALL THE PEOPLE-MEASURED SHARE ADDS IS CHEAP (PLO/NLH Strategy lane lead-25 worker
 * plo28 2026-12-24, omahaPeoplePriorTurnCallIsPricedOverTwoStreets). It runs only on a heads-up turn call the share adds:
 * two more verdicts on counts the decision has already taken (the exact turn count is memoised per hand). Measured on the
 * real turn decisions of the fixture, the engine's own decide, on against off, telemetry off and on
 * (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { flopCapDecide } from './HorseOmahaFlopPressureCap.test-support.js';
import { loadPeoplePriorTurnNodes } from './HorseOmahaPeoplePriorTurnTwoStreet.test-support.js';

const RATIO = 2;
const OPTION = 'omahaPeoplePriorTurnCallIsPricedOverTwoStreets';

describe('LAW: the two-street price of an added turn call is cheap where it applies', () => {
  const nodes = loadPeoplePriorTurnNodes();
  it('the measured decisions are its spots', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(100);
  });
  for (const telemetry of [false, true])
    it(`its decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes)
            flopCapDecide(n.player, n.gs, { ...n.opts, [OPTION]: true }, 1, telemetry);
        },
        () => {
          for (const n of nodes) flopCapDecide(n.player, n.gs, { ...n.opts }, 1, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[people prior turn two-street telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
