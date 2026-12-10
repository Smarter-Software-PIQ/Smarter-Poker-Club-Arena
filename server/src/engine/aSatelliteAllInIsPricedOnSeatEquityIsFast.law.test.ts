/**
 * LAW: THE SATELLITE SEAT PRICE IS BOUNDED IN COST WHERE IT APPLIES (satelliteAllInIsPricedOnSeatEquity; PLO lead-17
 * worker nlh-phase2, 2026-12-10). Where a satellite all-in is priced, the option adds three prize-equity estimates on
 * one shared sample of the field. Measured on satellite all-in decisions where it prices (receipt
 * satellite_all_in_seat_priced_seen), the engine's own decide, on against off, telemetry off and on, with
 * src/testing/relativeCost.ts: on costs at most RATIO times off. It runs on no other decision.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  FIELD,
  OPTION,
  callSpotOf,
  decideSpot,
  jamSpotOf,
} from './aSatelliteAllInIsPricedOnSeatEquity.test-support.js';

const RATIO = 1.5;
const HOLDER = 'satelliteSeatHolderAllInIsPricedOnSeatEquity';
const SPOTS = [
  ...['AQs', 'TT', 'A8o', 'KJs', '72o'].map((h) => callSpotOf(h, { ...FIELD, 9: 100_000 })),
  ...['AQs', 'TT', 'A8o'].map((h) => callSpotOf(h, { ...FIELD, 9: 24_000, 1: 150_000 })),
  ...['A9s', '77', 'K9s'].map((h) => jamSpotOf(h, { ...FIELD, 6: 90_000 })),
];

describe('LAW: the satellite seat price is bounded in cost where it applies', () => {
  it('the measured states are ones the option actually prices', () => {
    for (const spot of SPOTS)
      expect(
        decideSpot(spot, { [OPTION]: true }).fires.satellite_all_in_seat_priced_seen ?? 0
      ).toBeGreaterThan(0);
  });

  it('the successor (seat holders only) is bounded on the same states', () => {
    const pass = (opts: Record<string, unknown>) => {
      for (const spot of SPOTS) decideSpot(spot, opts, 1, false);
    };
    const cost = measureRelativeCost(
      () => pass({ [HOLDER]: true }),
      () => pass({}),
      { warmupRounds: 1, rounds: 5 }
    );
    console.info(`[satellite seat holder price] ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`);
    expect(cost.ratio).toBeLessThan(RATIO);
  }, 300_000);

  for (const telemetry of [false, true])
    it(`priced satellite all-in, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const pass = (opts: Record<string, unknown>) => {
        for (const spot of SPOTS) decideSpot(spot, opts, 1, telemetry);
      };
      const cost = measureRelativeCost(
        () => pass({ [OPTION]: true }),
        () => pass({}),
        { warmupRounds: 1, rounds: 5 }
      );
      console.info(
        `[satellite seat price, telemetry ${telemetry ? 'on' : 'off'}] ${SPOTS.length} decisions: on ${(cost.subjectMs / SPOTS.length).toFixed(2)} ms, off ${(cost.referenceMs / SPOTS.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
