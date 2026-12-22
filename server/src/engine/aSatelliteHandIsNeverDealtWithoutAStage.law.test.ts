/**
 * LAW (satshort24, PLO lead-24, 2026-12-22): a satellite hand is never dealt without a stage.
 *
 * Root cause: docs/horse-root-causes.d/a-satellite-hand-had-no-stage-until-entry-closed.md. A satellite's award plan is
 * written when entry closes, and until then its context was "incomplete", its public stage empty and every tournament
 * reader stood aside: 95,291 of 115,333 satellite hands, Dec 4-22. Known since 2026-12-10, but the repair lived inside an option that was
 * shelved for its speed.
 *  A  the context of a satellite with entry open always carries the plan the pool funds now, at every field size
 *  B  the public stage of that hand declares it (provisional, never "captured"), names the missing input, and gives no
 *     provisional stage over any other missing input
 *  C  satelliteContextReadsThePlanThePoolFundsNow: off, the decision reads what it read before; on, it reads a complete
 *     context with no bubble and no seat lock while entry is open, and nothing outside such a satellite changes
 */
import { describe, expect, it } from 'vitest';
import type { TournamentBrainContext } from '../services/TournamentBrainContext.js';
import { satelliteProvisionalPlan } from '../services/TournamentBrainContext.js';
import type { HandConfig } from '../types.js';
import { buildSpot } from './AShortStackJamPricesThePayJump.test-support.js';
import {
  callSpotOf,
  decideSpot,
  LOCKED,
  SATELLITE,
  SATELLITE_BEFORE_CLOSE,
} from './aSatelliteSeatEquityDecidesBeforeChips.test-support.js';
import { jamSpotOf } from './aSatelliteAllInIsPricedOnSeatEquity.test-support.js';
import {
  satelliteContextOnTheCurrentPool,
  satelliteRead,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { captureHorsePublicTournamentStage } from './HorsePublicTournamentStage.js';

const OPTION = 'satelliteContextReadsThePlanThePoolFundsNow';
const ON = { [OPTION]: true };
const PLAN = 'satellite_award_depth_unavailable';
const UMBRELLA = 'TOURNAMENT_CONTEXT_INCOMPLETE';

const config = {
  tableId: 'stage',
  handNumber: 1,
  gameVariant: 'nlh',
  isTournament: true,
  smallBlind: 10,
  bigBlind: 20,
  ante: 0,
  rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
} as unknown as HandConfig;
const context = (over: object = {}) =>
  ({
    schemaVersion: 1,
    contextStatus: 'incomplete',
    contextIssues: [UMBRELLA, PLAN],
    format: 'mtt',
    entrants: 31,
    playersLeft: 28,
    spotsPaid: 2,
    currentLevel: 3,
    registrationOpen: true,
    lateRegistrationOpen: true,
    reentryOpen: true,
    rebuyOpen: false,
    satellite: true,
    satelliteSeats: 2,
    satelliteProvisional: satelliteProvisionalPlan({
      configuredSeats: 2,
      ticketValue: 75,
      pool: 31 * 18,
      field: 31,
      playersLeft: 28,
    }),
    ...over,
  }) as unknown as TournamentBrainContext;
const stageOf = (c: TournamentBrainContext, issues: string[] = c.contextIssues) =>
  captureHorsePublicTournamentStage(config, () => ({
    context: c,
    status: 'incomplete',
    issues,
    ageMs: 500,
  })) as Record<string, any>;

describe('LAW: a satellite hand is never dealt without a stage', () => {
  it('A: a satellite with a ticket value and a pool always has a plan, from the first two players on', () => {
    for (const configured of [1, 2, 5, 10])
      for (const ticket of [5, 40, 75, 1000])
        for (let field = 2; field <= 120; field += 7) {
          const plan = satelliteProvisionalPlan({
            configuredSeats: configured,
            ticketValue: ticket,
            pool: Math.max(configured * ticket, field * 18),
            field,
            playersLeft: field,
          });
          expect(plan, `${configured} ${ticket} ${field}`).not.toBeNull();
          expect(plan!.seats).toBe(
            Math.min(
              field,
              Math.max(configured, Math.floor(Math.max(configured * ticket, field * 18) / ticket))
            )
          );
        }
  });
  it('B: the public stage declares the plan the pool funds now, and is not a captured stage', () => {
    const s = stageOf(context());
    expect(s.status).toBe('unavailable');
    expect(s.reason).toBe('context_incomplete');
    expect(s.issues).toEqual([PLAN]);
    // 31 x 18 = 558: seven tickets of 75, not the two configured seats
    expect(s.provisional).toMatchObject({
      rules: 'tournament-stage-provisional-v1',
      satellite: true,
      satelliteSeats: 7,
      spotsPaid: 7,
      playersLeft: 28,
      entrants: 31,
      reentryOpen: true,
    });
    expect(s.provisional).not.toHaveProperty('inMoney');
    expect(s.provisional).not.toHaveProperty('nearBubble');
    for (const pending of ['live_field_recovery_pending', 'level_timing_paused'])
      expect(
        stageOf(context({ contextIssues: [UMBRELLA, PLAN, pending] })).provisional
      ).toBeDefined();
  });
  it('B: a hand running through the break declares its stage; any other missing input only names itself', () => {
    const mtt = { satellite: false, satelliteSeats: 0, spotsPaid: 5, satelliteProvisional: null };
    const paused = stageOf(context({ ...mtt, contextIssues: [UMBRELLA, 'level_timing_paused'] }));
    expect(paused.provisional).toMatchObject({ satellite: false, spotsPaid: 5, playersLeft: 28 });
    for (const [c, issue] of [
      [
        context({ contextIssues: [UMBRELLA, PLAN, 'live_stack_distribution_missing'] }),
        'live_stack_distribution_missing',
      ],
      [context({ contextIssues: [UMBRELLA, 'level_timing_stale'] }), 'level_timing_stale'],
      [context({ satelliteProvisional: null }), PLAN],
    ] as const) {
      const s = stageOf(c);
      expect(s.reason).toBe('context_incomplete');
      expect(s.issues).toContain(issue);
      expect(s.provisional).toBeUndefined();
    }
  });
  const open = { ...SATELLITE_BEFORE_CLOSE, registrationOpen: false, lateRegistrationOpen: true };
  const gsOf = (t: object) =>
    buildSpot(callSpotOf('A8o', LOCKED, t)).gs as unknown as HorseGameStateV2;
  it('C: on, the context is complete on the pool so far, with no bubble and no lock while entry is open', () => {
    const gs = gsOf(open);
    const read = satelliteContextOnTheCurrentPool(gs);
    expect(read).not.toBe(gs);
    expect(read.tournament).toMatchObject({
      contextStatus: 'complete',
      contextIssues: [],
      satelliteSeats: 7,
      spotsPaid: 7,
      inMoney: false,
      nearBubble: false,
      handForHand: false,
      satelliteEntryStillOpen: true,
    });
    const { hero } = buildSpot(callSpotOf('A8o', LOCKED, open));
    expect(satelliteRead(read, hero as never, 17).active).toBe(false);
    // entry closed and the plan not cached yet: the seat bubble is real again
    const closed = satelliteContextOnTheCurrentPool(
      gsOf({ ...open, lateRegistrationOpen: false, reentryOpen: false, rebuyOpen: false })
    );
    expect(closed.tournament!.satelliteEntryStillOpen).toBeUndefined();
    expect(closed.tournament!.nearBubble).toBe(true);
    expect(satelliteRead(closed, hero as never, 17).active).toBe(true);
  });
  it('C: any other gap, another tournament or a complete satellite is left exactly as it was', () => {
    for (const t of [
      SATELLITE,
      { ...open, satellite: false },
      { ...open, satelliteProvisional: null },
      { ...open, contextIssues: [UMBRELLA, PLAN, 'live_stack_distribution_missing'] },
      { ...open, contextIssues: [UMBRELLA, 'level_timing_stale'] },
    ]) {
      const gs = gsOf(t);
      expect(satelliteContextOnTheCurrentPool(gs)).toBe(gs);
    }
  });
  it('C: off (unset or false) the decision and its receipts are unchanged; on, the completed context is read', () => {
    for (const hand of ['A8o', '77', 'KQs', '72o'])
      for (const spec of [callSpotOf(hand, LOCKED, open), jamSpotOf(hand, LOCKED, open)]) {
        const off = decideSpot(spec, {});
        expect(decideSpot(spec, { [OPTION]: false })).toEqual(off);
        expect(off.fires.satellite_current_pool_context_seen ?? 0).toBe(0);
        const on = decideSpot(spec, ON);
        expect(on.fires.satellite_current_pool_context_seen).toBe(1);
        expect(on.fires.satellite_current_pool_context_decided).toBe(1);
        expect(on.fires.v37_sat_locked ?? 0).toBe(0);
        // a finished plan is not touched
        const done = decideSpot({ ...spec, tournament: SATELLITE as never }, {});
        expect(decideSpot({ ...spec, tournament: SATELLITE as never }, ON)).toEqual(done);
      }
  });
});
