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
 *  B2 (satprov27, PLO lead-27, 2026-12-26) the same while a rebuy offer is open. The issue list is the one the REAL
 *     deriveContext writes for a player row with an open prompt and no stack: `live_field_recovery_pending` AND
 *     `live_field_stack_cardinality_mismatch`, always both. This law used to hand the stage a list with the first
 *     alone, a list no satellite context can carry, so it passed while 777 of 8,336 hands on Dec 25 had no stage.
 *     The companion is declared only as that pair, in a satellite, with fewer stacks than players
 *  B3 (sat29, PLO lead-27, 2026-12-26) the missing stacks are EXACTLY the open offers. "Fewer stacks than players" is
 *     also a field with a stack that failed to load: the real deriveContext now carries the loader's count
 *     (`pendingRecoveryPlayers`), and a gap larger or smaller than it, or a context without it, refuses
 *  D  (sat29) the decision's own completion (HorseLogic.satelliteDecisionContext, behind satellite options that are all
 *     OFF) follows the same rule: it never completed a context with an offer open, because it allowed the pending
 *     answer and not the companion the real context always names with it
 *  C  satelliteContextReadsThePlanThePoolFundsNow: off, the decision reads what it read before; on, it reads a complete
 *     context with no bubble and no seat lock while entry is open, and nothing outside such a satellite changes
 */
import { describe, expect, it } from 'vitest';
import type { TournamentBrainContext } from '../services/TournamentBrainContext.js';
import { deriveContext, satelliteProvisionalPlan } from '../services/TournamentBrainContext.js';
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
  satelliteDecisionContext,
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

const PENDING = 'live_field_recovery_pending';
const GAP = 'live_field_stack_cardinality_mismatch';
const NOW_MS = Date.parse('2026-12-25T07:30:00.000Z');
/** A rebuy satellite 30 minutes in, entry open, no award plan yet: the row the engine reads. */
const rebuySatelliteRow = {
  format_contract: 'mtt-v1',
  effective_max_players: 400,
  tournament_type: 'MTT',
  status: 'RUNNING',
  game_type: 'NLH',
  variant: 'satellite',
  max_players: 400,
  table_size: 8,
  payout_structure: null,
  prize_pool: 31 * 18,
  bounty_pool: 0,
  buy_in_amount: 18,
  buy_in_fee: 2,
  starting_chips: 5000,
  rebuy_cost: 20,
  rebuy_chips: 5000,
  is_pko: false,
  is_bounty: false,
  is_mystery_bounty: false,
  blind_structure: JSON.stringify([
    { level: 1, smallBlind: 50, bigBlind: 100, ante: 10, durationMinutes: 10 },
    { level: 2, smallBlind: 100, bigBlind: 200, ante: 20, durationMinutes: 10 },
    { level: 3, smallBlind: 150, bigBlind: 300, ante: 30, durationMinutes: 10 },
    { level: 4, smallBlind: 200, bigBlind: 400, ante: 40, durationMinutes: 10 },
    { level: 5, smallBlind: 300, bigBlind: 600, ante: 60, durationMinutes: 10 },
    { level: 6, smallBlind: 400, bigBlind: 800, ante: 80, durationMinutes: 10 },
  ]),
  current_level: 2,
  level_started_at: new Date(NOW_MS - 2 * 60_000).toISOString(),
  started_at: new Date(NOW_MS - 22 * 60_000).toISOString(),
  late_reg_mins: 0,
  late_reg_levels: 0,
  is_reentry: false,
  max_reentries: 0,
  is_rebuy: true,
  rebuy_levels: 6,
  max_rebuys: 2,
  add_on_available: false,
  addon_cost: 0,
  addon_chips: 0,
  addon_levels: 0,
  addon_period_triggered: false,
  addon_period_started_at: null,
  addon_period_ends_at: null,
  prize_pool_finalized: false,
  on_break: false,
  accelerated_mtt: false,
  big_blind_ante: true,
  authorized_to_register: true,
  satellite_seats: 2,
  satellite_target_id: '05d8b904-2264-4627-9bb2-811111016e07',
  satellite_target: null,
};
/**
 * The context the REAL deriveContext writes, called the way its loader calls it (TournamentBrainContext.ts, the row
 * loop of the cached read): `playersLeft` counts every player with a stack plus every zero stack whose rebuy prompt is
 * open, `stacks` holds the positive stacks only, and `pendingRecoveryPlayers` is the number of open prompts.
 */
const realContext = (playersLeft: number, stacks: number, openOffers: number, row: object = {}) => {
  const live = Array.from({ length: stacks }, (_, i) => 5_000 + i);
  return deriveContext(
    { ...rebuySatelliteRow, ...row } as never,
    playersLeft,
    31,
    live.reduce((sum, v) => sum + v, 0),
    live,
    [],
    [],
    75,
    {},
    NOW_MS,
    undefined,
    { pendingRecoveryPlayers: openOffers }
  );
};
const namedIssues = (c: TournamentBrainContext) =>
  c.contextIssues.filter((i) => i !== UMBRELLA).sort();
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
    expect(
      stageOf(context({ contextIssues: [UMBRELLA, PLAN, 'level_timing_paused'] })).provisional
    ).toBeDefined();
  });
  it('B2: the real context of a satellite with entry open and no offer open names the plan alone (control)', () => {
    const c = realContext(28, 28, 0);
    expect(c.satellite).toBe(true);
    expect(c.contextStatus).toBe('incomplete');
    expect(namedIssues(c)).toEqual([PLAN]);
    expect(stageOf(c).provisional).toMatchObject({
      playersLeft: 28,
      satelliteSeats: 7,
      spotsPaid: 7,
    });
  });
  it('B2: an open rebuy offer always names the pending answer AND the missing stack, and the stage is still declared', () => {
    for (const openOffers of [1, 2, 5]) {
      // 28 in the count: 28 - openOffers stacks and openOffers busted players who have not answered yet
      const c = realContext(28, 28 - openOffers, openOffers);
      expect(namedIssues(c), `${openOffers} open`).toEqual([GAP, PENDING, PLAN].sort());
      expect(c.playersLeft).toBe(28);
      expect(c.stacks).toHaveLength(28 - openOffers);
      const s = stageOf(c);
      expect(s.status).toBe('unavailable');
      expect(s.reason).toBe('context_incomplete');
      expect([...s.issues].sort()).toEqual([GAP, PENDING, PLAN].sort());
      expect(s.provisional, `${openOffers} open`).toMatchObject({
        rules: 'tournament-stage-provisional-v1',
        satellite: true,
        satelliteSeats: 7,
        spotsPaid: 7,
        playersLeft: 28,
        entrants: 31,
        rebuyOpen: true,
      });
      expect(s.provisional).not.toHaveProperty('inMoney');
      expect(s.provisional).not.toHaveProperty('nearBubble');
    }
  });
  it('B2: a field that does not count with no offer open is still refused', () => {
    // one stack missing and nobody holding an offer: the real context names the gap alone
    const c = realContext(28, 27, 0);
    expect(namedIssues(c)).toEqual([GAP, PLAN].sort());
    const s = stageOf(c);
    expect(s.issues).toContain(GAP);
    expect(s).not.toHaveProperty('provisional');
  });
  it('B2: more stacks than players is refused even while an offer is open', () => {
    const c = realContext(28, 29, 1);
    expect(namedIssues(c)).toEqual([GAP, PENDING, PLAN].sort());
    expect(c.stacks.length).toBeGreaterThan(c.playersLeft);
    expect(stageOf(c)).not.toHaveProperty('provisional');
    // and stacks equal to players with the gap named anyway (a list no loader writes) is refused too
    const even = { ...realContext(28, 27, 1), playersLeft: 27 } as TournamentBrainContext;
    expect(stageOf(even)).not.toHaveProperty('provisional');
  });
  it('B2: the pair is declared for a satellite only, and never covers a third missing input', () => {
    const c = realContext(28, 27, 1);
    expect(stageOf({ ...c, satellite: false } as TournamentBrainContext)).not.toHaveProperty(
      'provisional'
    );
    for (const other of ['payout_or_ticket_structure_missing', 'player_population_invalid'])
      expect(
        stageOf({ ...c, contextIssues: [...c.contextIssues, other] } as TournamentBrainContext),
        other
      ).not.toHaveProperty('provisional');
    // the stacks are not readable: nothing says the gap is the open offer
    expect(
      stageOf({ ...c, stacks: undefined } as unknown as TournamentBrainContext)
    ).not.toHaveProperty('provisional');
  });
  it('B3: the real context carries the number of open offers, and only when one is open', () => {
    for (const openOffers of [1, 2, 5]) {
      const c = realContext(28, 28 - openOffers, openOffers);
      expect(c.pendingRecoveryPlayers, `${openOffers} open`).toBe(openOffers);
      expect(c.playersLeft - c.stacks.length).toBe(c.pendingRecoveryPlayers);
    }
    expect(realContext(28, 28, 0)).not.toHaveProperty('pendingRecoveryPlayers');
    expect(realContext(28, 27, 0)).not.toHaveProperty('pendingRecoveryPlayers');
  });
  it('B3: a gap larger than the open offers is refused (a stack is missing for another reason)', () => {
    for (const [stacks, openOffers] of [
      [26, 1],
      [25, 1],
      [20, 5],
    ] as const) {
      const c = realContext(28, stacks, openOffers);
      expect(namedIssues(c)).toEqual([GAP, PENDING, PLAN].sort());
      expect(c.playersLeft - c.stacks.length).toBeGreaterThan(openOffers);
      const s = stageOf(c);
      expect(s.issues).toContain(GAP);
      expect(s, `${stacks} stacks, ${openOffers} open`).not.toHaveProperty('provisional');
    }
  });
  it('B3: a gap smaller than the open offers is refused (an offer is counted that the field does not hold)', () => {
    for (const [stacks, openOffers] of [
      [27, 2],
      [26, 5],
    ] as const) {
      const c = realContext(28, stacks, openOffers);
      expect(namedIssues(c)).toEqual([GAP, PENDING, PLAN].sort());
      expect(c.playersLeft - c.stacks.length).toBeLessThan(openOffers);
      expect(stageOf(c), `${stacks} stacks, ${openOffers} open`).not.toHaveProperty('provisional');
    }
  });
  it('B3: a context without the count, or with a count that is not a whole positive number, is refused', () => {
    const c = realContext(28, 27, 1);
    expect(stageOf(c).provisional).toBeDefined();
    const uncounted = Object.fromEntries(
      Object.entries(c).filter(([k]) => k !== 'pendingRecoveryPlayers')
    ) as unknown as TournamentBrainContext;
    expect(uncounted).not.toHaveProperty('pendingRecoveryPlayers');
    expect(stageOf(uncounted)).not.toHaveProperty('provisional');
    for (const count of [0, -1, 1.5, Number.NaN, '1', null])
      expect(
        stageOf({ ...c, pendingRecoveryPlayers: count } as unknown as TournamentBrainContext),
        String(count)
      ).not.toHaveProperty('provisional');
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
  /** The projection the table engine hands a decision for `c` (ServerTableEngineTurns: the fields pass through). */
  const projected = (c: TournamentBrainContext, over: object = {}) =>
    gsOf({
      ...open,
      rebuyOpen: true,
      contextIssues: [...c.contextIssues],
      playersLeft: c.playersLeft,
      stacks: [...c.stacks],
      ...(c.pendingRecoveryPlayers ? { pendingRecoveryPlayers: c.pendingRecoveryPlayers } : {}),
      ...over,
    });
  const SEAT_OPTIONS = [
    'satelliteSeatEquityDecidesBeforeChips',
    'satelliteSeatEquityDecidesOnce',
    'satelliteSeatEquityDecidesExactly',
    'satelliteSeatEquityReachesEveryStack',
  ] as const;
  it('D: with an offer open the decision context is completed only when the missing stacks are exactly the open offers', () => {
    for (const openOffers of [1, 2, 5]) {
      const c = realContext(28, 28 - openOffers, openOffers);
      const gs = projected(c);
      expect(gs.tournament!.contextIssues).toEqual(expect.arrayContaining([GAP, PENDING, PLAN]));
      for (const option of SEAT_OPTIONS) {
        const read = satelliteDecisionContext(gs, { [option]: true });
        expect(read, `${option}, ${openOffers} open`).not.toBe(gs);
        expect(read.tournament).toMatchObject({
          contextStatus: 'complete',
          contextIssues: [],
          satelliteSeats: 7,
          spotsPaid: 7,
          playersLeft: 28,
        });
        expect(read.tournament!.stacks).toHaveLength(28 - openOffers);
      }
      expect(satelliteContextOnTheCurrentPool(gs).tournament).toMatchObject({
        contextStatus: 'complete',
        satelliteEntryStillOpen: true,
      });
    }
  });
  it('D: a larger gap, a smaller gap, no open offer, no count or a third missing input keep the context closed', () => {
    const exact = realContext(28, 27, 1);
    const closed: Array<[string, HorseGameStateV2]> = [
      ['gap 3, 1 open', projected(realContext(28, 25, 1))],
      ['gap 1, 2 open', projected(realContext(28, 27, 2))],
      ['gap 1, none open', projected(realContext(28, 27, 0))],
      ['more stacks than players', projected(realContext(28, 29, 1))],
      ['no count on the projection', projected(exact, { pendingRecoveryPlayers: undefined })],
      ['a count that is not whole', projected(exact, { pendingRecoveryPlayers: 1.5 })],
      ['not a satellite', projected(exact, { satellite: false })],
      [
        'a third missing input',
        projected(exact, { contextIssues: [...exact.contextIssues, 'level_timing_stale'] }),
      ],
    ];
    for (const [name, gs] of closed) {
      for (const option of SEAT_OPTIONS)
        expect(satelliteDecisionContext(gs, { [option]: true }), `${name}: ${option}`).toBe(gs);
      expect(satelliteContextOnTheCurrentPool(gs), name).toBe(gs);
    }
  });
  it('D: with every satellite option off the context is returned untouched, offer open or not', () => {
    for (const gs of [projected(realContext(28, 27, 1)), projected(realContext(28, 28, 0))]) {
      expect(satelliteDecisionContext(gs, {})).toBe(gs);
      expect(
        satelliteDecisionContext(gs, Object.fromEntries(SEAT_OPTIONS.map((o) => [o, false])))
      ).toBe(gs);
    }
  });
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
