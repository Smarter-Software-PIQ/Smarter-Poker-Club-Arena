/**
 * LAW (satshort24, PLO lead-24, 2026-12-22): satelliteContextReadsThePlanThePoolFundsNow costs no more than the same
 * decision after entry closes. Off, a satellite with entry open skips every tournament reader, so on against off
 * compares a tournament decision with a chip decision; the honest reference is the same spot with its final plan, which
 * the engine already decides today. Held with src/testing/relativeCost.ts: at most 1.25 times the finished plan.
 *
 * AMENDED 2026-12-28 (bbcall3, with the satellite prize step). The second bound was "at most 2 times off". It held only
 * because the prize step refused every satellite with a left-over place: on and off both ran without it. The step now
 * answers there, as in every tournament, and off (entry open, no stage, a chip decision) still runs none, so that bound
 * compared a prize-weighed decision with one that is not (12 times). Like is now compared with like: an ordinary
 * tournament on the same seven spots, whose prize step runs too, and the limit is 1.25 instead of 2. So that nothing is
 * given up, the step is also COUNTED: once a decision on every one of these spots, on every side. A second run is a
 * second whole cost, and a count does not depend on the machine. (Where Phase 13 brings a candidate of its own, which it
 * does not on these spots, the engine asks the step about that one too, in every tournament alike.) What the option costs
 * over the chip decision it replaces is a question for its own grade.
 */
import { describe, expect, it, vi } from 'vitest';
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

const prizeStep = vi.hoisted(() => ({ runs: 0 }));
vi.mock('./HorseTournamentUtility.js', async (original) => {
  const real = await original<typeof import('./HorseTournamentUtility.js')>();
  return {
    ...real,
    evaluateTournamentUtilityDetailed: (
      ...a: Parameters<typeof real.evaluateTournamentUtilityDetailed>
    ) => {
      prizeStep.runs += 1;
      return real.evaluateTournamentUtilityDetailed(...a);
    },
  };
});

const OPTION = 'satelliteContextReadsThePlanThePoolFundsNow';
const OPEN = { ...SATELLITE_BEFORE_CLOSE, registrationOpen: false, lateRegistrationOpen: true };
/** the same field and the same number of places paid, as an ordinary tournament */
const ORDINARY = {
  ...SATELLITE,
  satellite: false,
  satelliteSeats: 0,
  spotsPaid: SATELLITE.payoutPct.length,
  payoutPct: [26, 19, 15, 12, 9.5, 7.5, 6, 5],
};
const spots = (tournament: object) => [
  ...['AQs', 'TT', 'A8o', '72o'].map((h) => callSpotOf(h, LOCKED, tournament)),
  ...['A9s', '77', 'K9s'].map((h) => openSpotOf(h, LOCKED, tournament)),
];
const BEFORE = spots(OPEN);
const AFTER = spots(SATELLITE);
const OTHER = spots(ORDINARY);

describe('LAW: a satellite read on the current pool costs what a satellite decision costs', () => {
  it('every measured spot is one the option reads', () => {
    for (const s of BEFORE)
      expect(decideSpot(s, { [OPTION]: true }).fires.satellite_current_pool_context_seen).toBe(1);
  });
  it('the prize step runs once a decision on the option, on the finished plan and in an ordinary tournament', () => {
    const runs = (from: typeof BEFORE, opts: Record<string, unknown>) =>
      from.map((s) => {
        prizeStep.runs = 0;
        const { fires } = decideSpot(s, opts);
        return [prizeStep.runs, fires.phase7_tournament_utility ?? 0];
      });
    const once = BEFORE.map(() => [1, 1]);
    expect(runs(BEFORE, { [OPTION]: true })).toEqual(once);
    expect(runs(AFTER, {})).toEqual(once);
    expect(runs(OTHER, {})).toEqual(once);
  });
  for (const [name, reference, limit] of [
    ['the finished plan, option off', () => AFTER.forEach((s) => decideSpot(s, {})), 1.25],
    [
      'an ordinary tournament on the same spots',
      () => OTHER.forEach((s) => decideSpot(s, {})),
      1.25,
    ],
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
