/**
 * LAW (satshort24, PLO lead-24, 2026-12-22): satelliteContextReadsThePlanThePoolFundsNow costs no more than the same
 * decision after entry closes. Off, a satellite with entry open skips every tournament reader, so on against off
 * compares a tournament decision with a chip decision; the honest reference is the same spot with its final plan, which
 * the engine already decides today. Both are held with src/testing/relativeCost.ts: at most 1.25 times the finished
 * plan, and at most 2 times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../testing/settledCost.js';
import {
  callSpotOf,
  decideSpot,
  LOCKED,
  openSpotOf,
  SATELLITE,
  SATELLITE_BEFORE_CLOSE,
} from './aSatelliteSeatEquityDecidesBeforeChips.test-support.js';

const OPTION = 'satelliteContextReadsThePlanThePoolFundsNow';
const OPEN = { ...SATELLITE_BEFORE_CLOSE, registrationOpen: false, lateRegistrationOpen: true };
const spots = (tournament: object) => [
  ...['AQs', 'TT', 'A8o', '72o'].map((h) => callSpotOf(h, LOCKED, tournament)),
  ...['A9s', '77', 'K9s'].map((h) => openSpotOf(h, LOCKED, tournament)),
];
const BEFORE = spots(OPEN);
const AFTER = spots(SATELLITE);

describe('LAW: a satellite read on the current pool costs what a satellite decision costs', () => {
  it('every measured spot is one the option reads', () => {
    for (const s of BEFORE)
      expect(decideSpot(s, { [OPTION]: true }).fires.satellite_current_pool_context_seen).toBe(1);
  });
  for (const [name, reference, limit] of [
    ['the finished plan, option off', () => AFTER.forEach((s) => decideSpot(s, {})), 1.25],
    ['the same spots, option off', () => BEFORE.forEach((s) => decideSpot(s, {})), 2],
  ] as const)
    it(`on, against ${name}: at most ${limit}`, () => {
      const cost = measureRelativeCost(
        () => BEFORE.forEach((s) => decideSpot(s, { [OPTION]: true })),
        reference,
        { warmupRounds: 5, rounds: 25, settle: SETTLE_NEAR_LIMIT }
      );
      console.info(`[satellite current pool, against ${name}] ratio ${cost.ratio.toFixed(2)}`);
      console.info(settledCostLine('aSatelliteContextOnTheCurrentPoolIsFast', cost));
      expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
      expect(cost.ratio).toBeLessThan(limit);
    }, 300_000);

  it('a real cost fails it: the finished-plan decisions made once more on the option\u2019s side', () => {
    const cost = measureRelativeCost(
      () => {
        BEFORE.forEach((s) => decideSpot(s, { [OPTION]: true }));
        AFTER.forEach((s) => decideSpot(s, {}));
      },
      () => AFTER.forEach((s) => decideSpot(s, {})),
      { warmupRounds: 5, rounds: 25, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(settledCostLine('aSatelliteContextOnTheCurrentPoolIsFast, added cost', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeGreaterThan(1.25);
  }, 300_000);
});
