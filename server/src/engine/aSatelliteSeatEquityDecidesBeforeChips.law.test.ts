/**
 * LAW: A SATELLITE SEAT HOLDER IS DECIDED ON SEAT EQUITY BEFORE ANY CHIP PATH, AND THE SATELLITE CONTEXT IS COMPLETE
 * FROM HAND 1 (satelliteSeatEquityDecidesBeforeChips, default OFF, read `=== true`; PLO lead-17 worker nlh-sat,
 * 2026-12-10).
 *
 * WHY. (1) A satellite's award plan is frozen only when entry closes (60 to 80 minutes in); until then the context is
 * incomplete (`satellite_award_depth_unavailable`) and no satellite read runs: 4,713 of the 5,581 hands of the 15
 * Horse-only satellites after the seat-line change. (2) The Nash call against a lone jam and the tournament all-in
 * call price answered a locked seat's call in chips, before or over the V37 locked-seat rule: locked seats called
 * 27.7% of 253 all-ins, 31 calls put the seat at risk. The successor option priced the factor but left those paths
 * answering, and folded only 24 of 34 seat-at-risk calls (5 answered by the Nash table, 4 by the all-in call price,
 * 1 by a later path over the price's fold; 9 of the 10 multiway; Malmuth-Harville has no blind runway).
 *
 * WHAT THIS PINS.
 *   1. The defect, off: a locked big blind calls a covering jam with AQs, TT, A8o and KJs.
 *   2. On: the seat-equity gate answers first and folds them, whichever chip-priced owners are also on (the Nash ICM
 *      table, the all-in call price, the short-stack/bounty price, the priced blind defence): none answers first.
 *   3. On: a stack under the seat line is out of the gate's scope: decisions identical to off, no gate receipt.
 *   4. On: a locked seat's open jam that puts the seat at risk is folded unless seat equity beats the fold.
 *   5. Context: where the frozen award plan is the only gap, the decision context is complete with the plan the pool
 *      funds now, and the gate acts from that hand; any other gap leaves it incomplete.
 *   6. The provisional plan is the materializer's arithmetic: min(field, max(configured, floor(pool / ticket))) seats,
 *      the left over to the next place.
 *   7. Seat equity: a bust pays the place, a stack under the runway finishes behind those above it, a seat is 1.
 *   8. Off, or on outside a satellite: decisions untouched.
 */
import { describe, expect, it } from 'vitest';
import { satelliteProvisionalPlan } from '../services/TournamentBrainContext.js';
import { buildSpot } from './AShortStackJamPricesThePayJump.test-support.js';
import { satelliteDecisionContext, type HorseGameStateV2 } from './HorseLogic.js';
import { satelliteSeatEquity } from './HorseSatelliteSeatEquity.js';
import {
  AWARDS,
  BELOW,
  LOCKED,
  OPTION,
  SATELLITE,
  SATELLITE_BEFORE_CLOSE,
  callSpotOf,
  decideSpot,
  openSpotOf,
} from './aSatelliteSeatEquityDecidesBeforeChips.test-support.js';

const SEEDS = [1, 2, 3];
const ON = { [OPTION]: true };
const CHIP_OWNERS = {
  holdemTournamentAllInCallIsPriced: true,
  nashPushFoldIcm: true,
  holdemTournamentShortStackAndBountyIsPriced: true,
  holdemTournamentBlindDefenceIsPriced: true,
};
const continues = (a: string) => a === 'call' || a === 'all_in';
const actions = (spec: ReturnType<typeof callSpotOf>, opts: Record<string, unknown>) =>
  SEEDS.map((s) => decideSpot(spec, opts, s).action);

describe('LAW: a satellite seat holder is decided on seat equity before any chip path', () => {
  it('1. the defect, off: a locked big blind calls a covering jam', () => {
    let calls = 0;
    for (const h of ['AQs', 'TT', 'A8o', 'KJs'])
      calls += actions(callSpotOf(h, LOCKED), {}).filter(continues).length;
    expect(calls).toBeGreaterThan(0);
  });

  it('2. on: the gate answers first and folds them, whatever chip-priced owners are on', () => {
    for (const extra of [
      {},
      CHIP_OWNERS,
      { holdemTournamentAllInCallIsPriced: true },
      { nashPushFoldIcm: true },
    ])
      for (const h of ['AQs', 'TT', 'A8o', 'KJs'])
        for (const s of SEEDS) {
          const d = decideSpot(callSpotOf(h, LOCKED), { ...extra, ...ON }, s);
          expect(d.action).toBe('fold');
          expect(d.fires.satellite_seat_equity_fold_seen ?? 0).toBeGreaterThan(0);
        }
  });

  it('2b. on: a locked stack still calls where losing cannot cost the seat (a tiny all-in into a big stack)', () => {
    const big = { ...LOCKED, 9: 400_000, 6: 9_000 };
    const d = decideSpot(callSpotOf('KQs', big), ON, 1);
    expect(d.fires.satellite_seat_equity_call_seen ?? 0).toBeGreaterThan(0);
    expect(continues(d.action)).toBe(true);
  });

  it('3. on: a stack under the seat line is out of scope (identical decisions, no gate receipt)', () => {
    for (const h of ['AQs', 'TT', 'A8o', 'K9s', '76s'])
      for (const s of SEEDS) {
        const off = decideSpot(callSpotOf(h, BELOW), {}, s);
        const on = decideSpot(callSpotOf(h, BELOW), ON, s);
        expect(on.action).toBe(off.action);
        expect(on.amount).toBe(off.amount);
        for (const k of Object.keys(on.fires))
          expect(k.startsWith('satellite_seat_equity_')).toBe(false);
      }
  });

  it('4. on: a locked open jam that risks the seat is folded unless seat equity beats the fold', () => {
    const lockedOpen = { ...LOCKED, 6: 100_000, 9: 240_000 };
    for (const h of ['A9s', '77', 'K9s', 'QJo'])
      for (const s of SEEDS) {
        const on = decideSpot(openSpotOf(h, lockedOpen), ON, s);
        if (on.fires.satellite_seat_equity_open_folded_seen)
          expect(['fold', 'check']).toContain(on.action);
        if (on.action === 'all_in' || on.action === 'raise')
          expect(on.fires.satellite_seat_equity_open_kept_seen ?? 0).toBeGreaterThan(0);
      }
  });

  it('5. context: complete from the provisional plan where the frozen plan is the only gap, and the gate acts', () => {
    const { gs } = buildSpot(callSpotOf('AQs', LOCKED, SATELLITE_BEFORE_CLOSE));
    const t0 = (gs as HorseGameStateV2).tournament!;
    expect(t0.schemaVersion).toBe(1);
    const off = satelliteDecisionContext(gs as HorseGameStateV2, {} as never);
    expect(off).toBe(gs);
    const on = satelliteDecisionContext(gs as HorseGameStateV2, ON as never);
    expect(on.tournament!.contextStatus).toBe('complete');
    expect(on.tournament!.satelliteSeats).toBe(7);
    expect(on.tournament!.payoutPct!.length).toBe(AWARDS.length);
    const d = decideSpot(callSpotOf('AQs', LOCKED, SATELLITE_BEFORE_CLOSE), ON, 1);
    expect(d.fires.satellite_provisional_context_seen ?? 0).toBeGreaterThan(0);
    expect(d.action).toBe('fold');
    // another gap (a stale level clock) leaves the context as it was
    const other = buildSpot(
      callSpotOf('AQs', LOCKED, {
        ...SATELLITE_BEFORE_CLOSE,
        contextIssues: [...SATELLITE_BEFORE_CLOSE.contextIssues, 'blind_level_cache_lag'],
      })
    ).gs as HorseGameStateV2;
    expect(satelliteDecisionContext(other, ON as never)).toBe(other);
  });

  it('6. the provisional plan is the materializer arithmetic', () => {
    const a = satelliteProvisionalPlan({
      configuredSeats: 1,
      ticketValue: 40,
      pool: 171,
      field: 19,
      playersLeft: 12,
    })!;
    expect(a.seats).toBe(4);
    expect(a.payoutPct.length).toBe(5);
    expect(a.payoutPct[4]).toBeCloseTo((100 * 11) / 171, 6);
    const b = satelliteProvisionalPlan({
      configuredSeats: 1,
      ticketValue: 200,
      pool: 2841,
      field: 40,
      playersLeft: 30,
    })!;
    expect(b.seats).toBe(14);
    const c = satelliteProvisionalPlan({
      configuredSeats: 3,
      ticketValue: 200,
      pool: 100,
      field: 9,
      playersLeft: 9,
    })!;
    expect(c.seats).toBe(3); // the configured promise is the floor
    expect(
      satelliteProvisionalPlan({
        configuredSeats: 0,
        ticketValue: 40,
        pool: 171,
        field: 19,
        playersLeft: 12,
      })
    ).toBeNull();
    expect(
      satelliteProvisionalPlan({
        configuredSeats: 1,
        ticketValue: 0,
        pool: 171,
        field: 19,
        playersLeft: 12,
      })
    ).toBeNull();
  });

  it('7. seat equity: a bust pays its place, the runway orders, a certain seat is 1', () => {
    const pays = [25, 25, 25, 25];
    expect(satelliteSeatEquity([0, 100, 100, 100, 100], 0, pays, 0)).toBe(0);
    expect(satelliteSeatEquity([1000, 1, 1, 1, 1], 0, pays, 0)!).toBeGreaterThan(0.999);
    const above = satelliteSeatEquity([100, 100, 100, 100, 10], 4, pays, 0)!;
    const under = satelliteSeatEquity([100, 100, 100, 100, 10], 4, pays, 20)!;
    expect(under).toBeLessThan(above);
    expect(satelliteSeatEquity([100, 100, 100, 100, 10], 4, pays, 20)).toBe(under); // deterministic
  });

  it('8. off, and on outside a satellite: identical', () => {
    for (const h of ['AQs', 'TT', '72o'])
      for (const s of SEEDS) {
        const off = decideSpot(callSpotOf(h, LOCKED, {}), {}, s);
        const on = decideSpot(callSpotOf(h, LOCKED, {}), ON, s);
        expect(on.action).toBe(off.action);
        expect(on.amount).toBe(off.amount);
      }
    void SATELLITE;
  });
});
