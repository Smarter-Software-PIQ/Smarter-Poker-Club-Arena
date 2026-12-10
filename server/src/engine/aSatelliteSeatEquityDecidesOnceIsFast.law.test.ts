/**
 * LAW: THE SATELLITE SEAT-EQUITY GATE IS BOUNDED IN COST WHERE IT APPLIES (satelliteSeatEquityDecidesOnce; PLO
 * lead-17 worker nlh-sat2, 2026-12-10). Written by nlh-sat for satelliteSeatEquityDecidesBeforeChips with RATIO 2
 * before its grade; that option measured 2.25 (telemetry off) and 2.03 (on), failed, and is held OFF-ONLY (an
 * off-only option can never be switched on and needs no cost law). The same spots, the same ratio and the same
 * measurement now hold its successor, which makes the same decisions: where a seat holder faces an all-in or opens,
 * the option adds the all-in call scenarios (each range-equity estimate stopped once the verdict is settled) or the
 * open's caller range, and a few seat-equity estimates on one fixed draw table; the rest of the decision is not asked
 * again. Measured on those decisions, the engine's own decide, on against off, telemetry off and on, with
 * src/testing/relativeCost.ts: on costs at most RATIO times off. It runs on no other decision.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  LOCKED,
  callSpotOf,
  decideSpot,
  openSpotOf,
} from './aSatelliteSeatEquityDecidesBeforeChips.test-support.js';

const OPTION = 'satelliteSeatEquityDecidesOnce';
const RATIO = 2;
const SPOTS = [
  ...['AQs', 'TT', 'A8o', 'KJs', '72o'].map((h) => callSpotOf(h, LOCKED)),
  ...['A9s', '77', 'K9s'].map((h) => openSpotOf(h, { ...LOCKED, 6: 100_000, 9: 240_000 })),
];

describe('LAW: the satellite seat-equity gate is bounded in cost where it applies', () => {
  it('the measured states are ones the gate actually decides or checks', () => {
    for (const spot of SPOTS.slice(0, 5))
      expect(
        Object.keys(decideSpot(spot, { [OPTION]: true }).fires).some((k) =>
          k.startsWith('satellite_seat_equity_')
        )
      ).toBe(true);
  });
  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const pass = (opts: Record<string, unknown>) => {
        for (const spot of SPOTS) decideSpot(spot, opts, 1, telemetry);
      };
      const cost = measureRelativeCost(
        () => pass({ [OPTION]: true }),
        () => pass({}),
        { warmupRounds: 1, rounds: 5 }
      );
      console.info(
        `[satellite seat equity once, telemetry ${telemetry ? 'on' : 'off'}] ${SPOTS.length} decisions: on ${(cost.subjectMs / SPOTS.length).toFixed(2)} ms, off ${(cost.referenceMs / SPOTS.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
