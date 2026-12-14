/**
 * LAW: A SATELLITE STACK UNDER THE SEAT LINE THAT CAN FOLD INTO A SEAT STOPS STACKING OFF BELOW ITS SEAT-EQUITY PRICE,
 * AND A STACK THAT MUST GAMBLE KEEPS EVERY SPOT IT HAD (satelliteSeatEquityReachesEveryStack, default OFF, read
 * `=== true`; PLO lead-18 worker trn-bubble, 2026-12-10; owner order 2026-12-10 5:14 PM Chicago: Horses aware of the
 * bubble and of the goal of making the money).
 *
 * WHY. The seat frame of satelliteSeatEquityDecidesExactly prices a seat HOLDER only; a stack under the seat line kept
 * its chip paths. Measured on 10 days of real satellites (trn-bubble job/an_sat.py, the Horse's real cards, all-in
 * equity against the real calling hand): stacks under the line that could fold into a seat (their chips outlast the
 * blinds until the seats are reached) lost 0.26 +/- 0.12 % of the seat pool per first-in jam within 1.2 times the seats
 * (n 314) even against folding every hand until the seats while paying every blind; stacks that could not fold in
 * gained by jamming (+3.0 +/- 0.4, n 25).
 *
 * WHAT THIS PINS.
 *   1. Off (absent or false): every decision identical to the option absent; no frame receipt.
 *   2. On, for a seat holder: the decisions of satelliteSeatEquityDecidesExactly exactly (action, amount).
 *   3. On, a stack under the line with chips above the runway facing a covering jam: priced (receipt), and where the
 *      seat frame folds, the off arm continued (the stop is the only change), never the reverse.
 *   4. On, a stack under the line below its runway (must gamble): every decision identical to off.
 *   5. On, a stack under the line never gains a call or a jam the off arm did not make.
 *   6. Registered off-only (owner preflop range hold) with a registry entry.
 */
import { describe, expect, it } from 'vitest';
import { OPTION_SWITCH_OFF_ONLY, OPTION_SWITCH_REGISTRY } from './HorseOptionSwitch.js';
import {
  FIELD,
  LOCKED,
  callSpotOf,
  decideSpot,
  openSpotOf,
} from './aSatelliteSeatEquityDecidesBeforeChips.test-support.js';

const OPTION = 'satelliteSeatEquityReachesEveryStack';
const EXACT = 'satelliteSeatEquityDecidesExactly';
const SEEDS = [1, 2, 3];
const ON = { [OPTION]: true };
const continues = (a: string) => a === 'call' || a === 'all_in' || a === 'raise' || a === 'bet';
/** hero (big blind, seat 9) is eighth of nine with seven seats, its chips well above the 90,000 runway: it reaches a
 *  seat by folding unless it is one of the next bust (the 18,000 stack under its runway goes first) */
const UNDER_ABOVE_RUNWAY = { ...FIELD, 9: 140_000, 8: 150_000, 2: 160_000 };
/** hero is under the line AND under its runway: it cannot fold into a seat (must gamble) */
const UNDER_BELOW_RUNWAY = { ...FIELD, 9: 60_000, 2: 150_000 };
const CALL_HANDS = ['AA', 'AKs', 'AQs', 'TT', '99', 'A8o', 'KJs', 'K9s', '76s', '72o'];
const OPEN_HANDS = ['AA', 'AJs', 'A9s', '77', '55', 'K9s', 'QJo', 'T8s', '72o'];
const underOpen = (stacks: Record<number, number>) => ({ ...stacks, 6: stacks[9], 9: stacks[6] });

describe('LAW: a satellite stack under the seat line that can fold into a seat stops stacking off below its price', () => {
  it('1. off (absent or false): identical decisions, no frame receipt', () => {
    for (const spot of [
      callSpotOf('AQs', UNDER_ABOVE_RUNWAY),
      callSpotOf('TT', LOCKED),
      openSpotOf('A9s', underOpen(UNDER_ABOVE_RUNWAY)),
    ])
      for (const s of SEEDS) {
        const a = decideSpot(spot, {}, s);
        const b = decideSpot(spot, { [OPTION]: false }, s);
        expect(b.action).toBe(a.action);
        expect(b.amount).toBe(a.amount);
        for (const k of Object.keys(b.fires))
          expect(k.startsWith('satellite_seat_equity_')).toBe(false);
      }
  });

  it('2. on, a seat holder: the decisions of satelliteSeatEquityDecidesExactly exactly', () => {
    for (const h of CALL_HANDS)
      for (const s of SEEDS) {
        const ex = decideSpot(callSpotOf(h, LOCKED), { [EXACT]: true }, s);
        const on = decideSpot(callSpotOf(h, LOCKED), ON, s);
        expect(on.action).toBe(ex.action);
        expect(on.amount).toBe(ex.amount);
        expect(on.fires.satellite_seat_equity_under_line_seen ?? 0).toBe(0);
      }
    const lockedOpen = { ...LOCKED, 6: 100_000, 9: 240_000 };
    for (const h of OPEN_HANDS)
      for (const s of SEEDS) {
        const ex = decideSpot(openSpotOf(h, lockedOpen), { [EXACT]: true }, s);
        const on = decideSpot(openSpotOf(h, lockedOpen), ON, s);
        expect(on.action).toBe(ex.action);
        expect(on.amount).toBe(ex.amount);
      }
  });

  it('3. on, under the line above its runway: priced, and the only change is a stop of a stack-off', () => {
    let stops = 0;
    for (const h of CALL_HANDS)
      for (const s of SEEDS) {
        const off = decideSpot(callSpotOf(h, UNDER_ABOVE_RUNWAY), {}, s);
        const on = decideSpot(callSpotOf(h, UNDER_ABOVE_RUNWAY), ON, s);
        expect(on.fires.satellite_seat_equity_under_line_seen ?? 0).toBeGreaterThan(0);
        if (on.action !== off.action) {
          expect(continues(off.action)).toBe(true);
          expect(on.action).toBe('fold');
          expect(on.fires.satellite_seat_equity_fold_seen ?? 0).toBeGreaterThan(0);
          stops++;
        }
      }
    expect(stops).toBeGreaterThan(0);
  });

  it('4. on, under the line below its runway (must gamble): identical to off', () => {
    for (const h of CALL_HANDS)
      for (const s of SEEDS) {
        const off = decideSpot(callSpotOf(h, UNDER_BELOW_RUNWAY), {}, s);
        const on = decideSpot(callSpotOf(h, UNDER_BELOW_RUNWAY), ON, s);
        expect(on.action).toBe(off.action);
        expect(on.amount).toBe(off.amount);
      }
    for (const h of OPEN_HANDS)
      for (const s of SEEDS) {
        const off = decideSpot(openSpotOf(h, underOpen(UNDER_BELOW_RUNWAY)), {}, s);
        const on = decideSpot(openSpotOf(h, underOpen(UNDER_BELOW_RUNWAY)), ON, s);
        expect(on.action).toBe(off.action);
        expect(on.amount).toBe(off.amount);
      }
  });

  it('5. on, under the line: never a call or a jam the off arm did not make', () => {
    for (const stacks of [UNDER_ABOVE_RUNWAY, UNDER_BELOW_RUNWAY]) {
      for (const h of CALL_HANDS)
        for (const s of SEEDS) {
          const off = decideSpot(callSpotOf(h, stacks), {}, s);
          const on = decideSpot(callSpotOf(h, stacks), ON, s);
          if (continues(on.action)) expect(on.action).toBe(off.action);
        }
      for (const h of OPEN_HANDS)
        for (const s of SEEDS) {
          const off = decideSpot(openSpotOf(h, underOpen(stacks)), {}, s);
          const on = decideSpot(openSpotOf(h, underOpen(stacks)), ON, s);
          if (continues(on.action)) {
            expect(on.action).toBe(off.action);
            expect(on.amount).toBe(off.amount);
          }
        }
    }
  });

  it('6. registered off-only (owner preflop range hold)', () => {
    expect(OPTION_SWITCH_REGISTRY.find((e) => e.name === OPTION)).toBeDefined();
    expect(Object.hasOwn(OPTION_SWITCH_OFF_ONLY, OPTION)).toBe(true);
  });
});
