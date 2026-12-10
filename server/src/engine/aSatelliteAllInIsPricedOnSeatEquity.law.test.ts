/**
 * LAW: A SATELLITE ALL-IN IS PRICED ON SEAT EQUITY, NEVER IN CHIPS (satelliteAllInIsPricedOnSeatEquity, default OFF,
 * read `=== true`; PLO lead-17 worker nlh-phase2, 2026-12-10).
 *
 * WHY. payJumpBubbleFactor declines every satellite, so the Nash call against a lone jam, the tournament all-in call
 * price and the ante-aware open jam priced a satellite all-in at bubble factor 1. The Nash call answers before the V37
 * locked-seat rule is reached. On the 15 Horse-only satellites after the seat-line change (5,581 hands) seats locked
 * by satelliteRead's own definition called 27.7% of the 253 all-ins they faced; 31 of the calls put the seat at risk.
 *
 * WHAT THIS PINS.
 *   1. The defect, with the option off: a seat inside the seats with the blinds covered calls a covering jam with
 *      AQs, TT, A8o and KJs for most of its stack.
 *   2. On: the same seat folds them (the award ladder prices the loss at the cap) and still calls aces.
 *   3. On: a stack below the seat line still calls (its factor stays near 1) and a tiny all-in is still called.
 *   4. On: a locked seat does not open-jam into a stack that covers it; a stack below the line jams as before.
 *   5. The factor itself: undefined out of scope (off, not a satellite, seats decided, two left), null where the
 *      context cannot price it (the caller declines), the cap for a locked seat, about 1 below the line.
 *   6. On, outside a satellite: the decision and the random stream are untouched.
 */
import { describe, expect, it } from 'vitest';
import { buildSpot } from './AShortStackJamPricesThePayJump.test-support.js';
import {
  SATELLITE_SEAT_BUBBLE_CAP,
  satelliteSeatBubbleFactor,
  type HorseGameStateV2,
} from './HorseLogic.js';
import {
  AWARDS,
  FIELD,
  OPTION,
  SATELLITE,
  callSpotOf,
  decideSpot,
  jamSpotOf,
} from './aSatelliteAllInIsPricedOnSeatEquity.test-support.js';

const SEEDS = [1, 2, 3, 4, 5];
const ON = { [OPTION]: true };
/** hero (big blind, seat 9) holds the last seat with the blinds covered; the jammer (seat 6) covers it */
const LOCKED = { ...FIELD, 9: 100_000 };
/** hero is the short stack below the seat line */
const BELOW = { ...FIELD, 9: 24_000, 1: 150_000 };
/** a 2bb all-in into a big locked stack */
const TINY_JAM = { ...FIELD, 6: 13_000, 1: 150_000 };
const actions = (spec: ReturnType<typeof callSpotOf>, opts: Record<string, unknown>) =>
  SEEDS.map((s) => decideSpot(spec, opts, s).action);
const continues = (a: string) => a === 'call' || a === 'all_in';

function factorOf(
  stacks: Record<number, number>,
  tournament: Record<string, unknown> = SATELLITE,
  opts: Record<string, unknown> = ON
) {
  const { gs, hero } = buildSpot(callSpotOf('AQs', stacks, tournament));
  const jammer = (gs.players as Array<{ seat: number; bet: number; user_id: string }>).find(
    (p) => p.seat === 6
  )!;
  return satelliteSeatBubbleFactor(
    gs as HorseGameStateV2,
    opts as never,
    hero.user_id,
    hero.stack,
    Math.min(hero.stack, jammer.bet),
    jammer.user_id
  );
}

const HOLDER = 'satelliteSeatHolderAllInIsPricedOnSeatEquity';
const HOLDER_ON = { [HOLDER]: true };

/**
 * THE SUCCESSOR (satelliteSeatHolderAllInIsPricedOnSeatEquity, default OFF). The first build's one grade failed: the
 * Malmuth-Harville factor is above 1 for a stack under the seat line, so 57% of the recorded calls and 50 first-in
 * jams of stacks under the line became folds, a short stack folding into blinding out. The successor reads the same
 * price only for a stack that holds a seat now; under the line every decision is the off decision.
 */
describe('LAW: only a stack that holds a seat prices a satellite all-in on seat equity', () => {
  it('a seat holder folds the covering jam the chip table calls, and does not open-jam into a covering stack', () => {
    for (const hand of ['AQs', 'TT', 'A8o', 'KJs'])
      expect(actions(callSpotOf(hand, LOCKED), HOLDER_ON), hand).toEqual(SEEDS.map(() => 'fold'));
    expect(actions(callSpotOf('AA', LOCKED), HOLDER_ON).every(continues)).toBe(true);
    for (const hand of ['A9s', '77', 'K9s'])
      expect(actions(jamSpotOf(hand, { ...FIELD, 6: 90_000 }), HOLDER_ON), hand).toEqual(
        SEEDS.map(() => 'fold')
      );
    const d = decideSpot(callSpotOf('AQs', LOCKED), HOLDER_ON);
    expect(d.fires.satellite_seat_holder_all_in_priced_seen ?? 0).toBeGreaterThan(0);
    expect(d.fires.satellite_all_in_seat_priced_seen ?? 0).toBe(0);
  });

  it('under the seat line every decision is the off decision: calls, folds and first-in jams, no receipt', () => {
    const belowJam = { ...FIELD, 6: 24_000, 1: 150_000 };
    for (const hand of ['AQs', 'TT', 'A8o', 'KJs', '72o', 'AA', 'Q7o', 'J9s']) {
      expect(actions(callSpotOf(hand, BELOW), HOLDER_ON), hand).toEqual(
        actions(callSpotOf(hand, BELOW), {})
      );
      expect(actions(jamSpotOf(hand, belowJam), HOLDER_ON), hand).toEqual(
        actions(jamSpotOf(hand, belowJam), {})
      );
      const d = decideSpot(callSpotOf(hand, BELOW), HOLDER_ON);
      expect(d.fires.satellite_seat_holder_all_in_priced_seen ?? 0, hand).toBe(0);
      expect(d.fires.satellite_seat_holder_all_in_price_declined_seen ?? 0, hand).toBe(0);
    }
    expect(factorOf(BELOW, SATELLITE, HOLDER_ON)).toBeUndefined();
    // the first build priced the same stack above 1: the difference between the two options
    expect(factorOf(BELOW, SATELLITE, ON)!).toBeGreaterThan(1);
  });

  it('a seat holder reads the same factor as the first build; out of scope and unpriceable are the same', () => {
    expect(factorOf(LOCKED, SATELLITE, HOLDER_ON)).toBe(SATELLITE_SEAT_BUBBLE_CAP);
    expect(factorOf(TINY_JAM, SATELLITE, HOLDER_ON)).toBe(factorOf(TINY_JAM, SATELLITE, ON));
    expect(factorOf(LOCKED, { ...SATELLITE, satellite: false }, HOLDER_ON)).toBeUndefined();
    expect(factorOf(LOCKED, { ...SATELLITE, stacks: [] }, HOLDER_ON)).toBeNull();
    expect(factorOf(LOCKED, { ...SATELLITE, stackByUser: {} }, HOLDER_ON)).toBeNull();
  });

  it('outside a satellite every decision equals off', () => {
    const regular = {
      ...SATELLITE,
      satellite: false,
      satelliteSeats: 0,
      inMoney: true,
      nearBubble: false,
    };
    for (const stacks of [LOCKED, BELOW, TINY_JAM])
      for (const hand of ['AQs', 'TT', 'A8o', '72o', 'AA'])
        expect(actions(callSpotOf(hand, stacks, regular), HOLDER_ON), hand).toEqual(
          actions(callSpotOf(hand, stacks, regular), {})
        );
  });
});

describe('LAW: a satellite all-in is priced on seat equity, never in chips', () => {
  it('the defect, option off: a locked seat calls a covering jam with ordinary strong hands', () => {
    for (const hand of ['AQs', 'TT', 'A8o', 'KJs'])
      expect(actions(callSpotOf(hand, LOCKED), {}).every(continues), hand).toBe(true);
  });

  it('on: the locked seat folds them, keeps aces, and the receipt names the seat price', () => {
    for (const hand of ['AQs', 'TT', 'A8o', 'KJs'])
      expect(actions(callSpotOf(hand, LOCKED), ON), hand).toEqual(SEEDS.map(() => 'fold'));
    expect(actions(callSpotOf('AA', LOCKED), ON).every(continues)).toBe(true);
    const d = decideSpot(callSpotOf('AQs', LOCKED), ON);
    expect(d.fires.satellite_all_in_seat_priced_seen ?? 0).toBeGreaterThan(0);
    expect(
      decideSpot(callSpotOf('AQs', LOCKED), {}).fires.satellite_all_in_seat_priced_seen ?? 0
    ).toBe(0);
  });

  it('on: a stack below the seat line still calls, and a tiny all-in is still called', () => {
    for (const hand of ['AQs', 'TT', 'A8o', 'KJs']) {
      expect(actions(callSpotOf(hand, BELOW), ON), hand).toEqual(
        actions(callSpotOf(hand, BELOW), {})
      );
      expect(actions(callSpotOf(hand, TINY_JAM), ON), hand).toEqual(
        actions(callSpotOf(hand, TINY_JAM), {})
      );
      expect(actions(callSpotOf(hand, BELOW), ON).every(continues), hand).toBe(true);
    }
  });

  it('on: a locked seat does not open-jam into a stack that covers it; below the line the jam stands', () => {
    const lockedJam = { ...FIELD, 6: 90_000 };
    const belowJam = { ...FIELD, 6: 24_000, 1: 150_000 };
    for (const hand of ['A9s', '77', 'K9s']) {
      expect(actions(jamSpotOf(hand, lockedJam), {}), hand).toEqual(SEEDS.map(() => 'all_in'));
      expect(actions(jamSpotOf(hand, lockedJam), ON), hand).toEqual(SEEDS.map(() => 'fold'));
      expect(actions(jamSpotOf(hand, belowJam), ON), hand).toEqual(
        actions(jamSpotOf(hand, belowJam), {})
      );
    }
  });

  it('the factor: the cap for a locked seat, near 1 below the line and for a tiny all-in', () => {
    expect(factorOf(LOCKED)).toBe(SATELLITE_SEAT_BUBBLE_CAP);
    const below = factorOf(BELOW)!;
    expect(below).toBeGreaterThanOrEqual(1);
    expect(below).toBeLessThan(2);
    const tiny = factorOf(TINY_JAM)!;
    expect(tiny).toBeGreaterThanOrEqual(1);
    expect(tiny).toBeLessThan(1.5);
  });

  it('the factor: undefined out of scope, null where the context cannot price it', () => {
    expect(factorOf(LOCKED, SATELLITE, {})).toBeUndefined();
    expect(factorOf(LOCKED, { ...SATELLITE, satellite: false })).toBeUndefined();
    // seats decided: nine left, nine seats
    expect(factorOf(LOCKED, { ...SATELLITE, satelliteSeats: 9, spotsPaid: 9 })).toBeUndefined();
    expect(factorOf(LOCKED, { ...SATELLITE, playersLeft: 2 })).toBeUndefined();
    expect(factorOf(LOCKED, { ...SATELLITE, stacks: [] })).toBeNull();
    expect(factorOf(LOCKED, { ...SATELLITE, payoutPct: [] })).toBeNull();
    expect(factorOf(LOCKED, { ...SATELLITE, stackByUser: {} })).toBeNull();
    expect(AWARDS.length).toBe(8);
  });

  it('on, unpriceable: the chip table declines (receipt) and the decision is not a chip call', () => {
    const noStacks = { ...SATELLITE, stacks: [], stackByUser: {} };
    const d = decideSpot(callSpotOf('AQs', LOCKED, noStacks), ON);
    expect(d.fires.satellite_all_in_seat_price_declined_seen ?? 0).toBeGreaterThan(0);
    expect(d.fires.nash_call_vs_jam ?? 0).toBe(0);
  });

  it('on, outside a satellite: every decision equals off', () => {
    const regular = {
      ...SATELLITE,
      satellite: false,
      satelliteSeats: 0,
      inMoney: true,
      nearBubble: false,
    };
    for (const stacks of [LOCKED, BELOW, TINY_JAM])
      for (const hand of ['AQs', 'TT', 'A8o', '72o', 'AA']) {
        expect(actions(callSpotOf(hand, stacks, regular), ON), hand).toEqual(
          actions(callSpotOf(hand, stacks, regular), {})
        );
        expect(
          decideSpot(callSpotOf(hand, stacks, regular), ON).fires
            .satellite_all_in_seat_priced_seen ?? 0
        ).toBe(0);
      }
    for (const hand of ['A9s', '77', '72o'])
      expect(actions(jamSpotOf(hand, { ...FIELD, 6: 90_000 }, regular), ON), hand).toEqual(
        actions(jamSpotOf(hand, { ...FIELD, 6: 90_000 }, regular), {})
      );
  });
});
