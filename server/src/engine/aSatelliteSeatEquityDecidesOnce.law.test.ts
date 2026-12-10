/**
 * LAW: THE SATELLITE SEAT-EQUITY SUCCESSOR MAKES THE GRADED DECISIONS, ONCE (satelliteSeatEquityDecidesOnce, default
 * OFF, read `=== true`; PLO lead-17 worker nlh-sat2, 2026-12-10).
 *
 * WHY. satelliteSeatEquityDecidesBeforeChips passed every decision bar of its one grade and failed speed (median
 * on/off decide time 1.63, bar 1.5; p99 10.8, bar 3; its cost law 2.25 against 2). Profiled at the locked call
 * spots: off 0.42 ms, on 1.12 ms. The production decision there is answered before the all-in call price (the Nash
 * call against a lone jam), so it computes no range equity; the gate added its own full 3,000-draw estimate of the
 * all-in call scenarios (about 0.8 ms) AND asked the whole decision again only for its think time (about 0.4 ms),
 * whose action it then replaced (the think time followed the replaced action: a timing tell). The successor keeps
 * every decision and removes both costs at the source.
 *
 * WHAT THIS PINS.
 *   1. Identity: on every spot below (locked, under the line, a deep stack that keeps its seat, with an overcaller
 *      behind, before entry closes, open spots, with every chip-priced owner on) and every seed, the successor's
 *      action and amount equal the graded option's.
 *   2. Decided once: where the seat verdict answers, HorseLogic.decide runs once (the graded frame ran it twice).
 *   3. The think time is the final action's own: the public action time of the fold it returns, not of the call the
 *      rest of the decision would have made.
 *   4. The settled estimate: run to the end it is exactly holdemRangeEquity's number (the two loops cannot drift),
 *      and where it stops early the full estimate lies inside the interval it stopped on.
 *   5. The graded option is held OFF-ONLY (the record); the successor is switchable and default OFF.
 *   6. Off, and on outside a satellite: identical to off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSpot } from './AShortStackJamPricesThePayJump.test-support.js';
import { seedFastRandom } from './HorseEval.js';
import {
  holdemOpenJamRange,
  holdemRangeEquity,
  holdemRangeEquityUntilSettled,
  holdemTopRange,
} from './HorseHoldemTournamentAllInCall.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { OPTION_SWITCH_OFF_ONLY, OPTION_SWITCH_REGISTRY } from './HorseOptionSwitch.js';
import { horsePublicActionTimeMs, seedHorseTimingRandom } from './horsePublicActionTime.js';
import {
  BELOW,
  LOCKED,
  OPTION as GRADED,
  SATELLITE_BEFORE_CLOSE,
  callSpotOf,
  decideSpot,
  openSpotOf,
} from './aSatelliteSeatEquityDecidesBeforeChips.test-support.js';

const ONCE = 'satelliteSeatEquityDecidesOnce';
const SEEDS = [1, 2, 3];
const CHIP_OWNERS = {
  holdemTournamentAllInCallIsPriced: true,
  nashPushFoldIcm: true,
  holdemTournamentShortStackAndBountyIsPriced: true,
  holdemTournamentBlindDefenceIsPriced: true,
};
const HANDS = [
  'AA',
  'KK',
  'QQ',
  'TT',
  '77',
  '22',
  'AKs',
  'AQs',
  'AJo',
  'A8o',
  'KJs',
  'QTs',
  '76s',
  '72o',
];
type Spec = ReturnType<typeof callSpotOf>;
const SPOTS: Array<[string, (h: string) => Spec]> = [
  ['locked big blind, heads-up', (h) => callSpotOf(h, LOCKED)],
  ['under the line', (h) => callSpotOf(h, BELOW)],
  ['deep stack, small jam', (h) => callSpotOf(h, { ...LOCKED, 9: 400_000, 6: 9_000 })],
  [
    'locked small blind, the big blind behind',
    (h) => ({ ...callSpotOf(h, LOCKED), hero: 8, foldedAfterJam: [7] }),
  ],
  ['before entry closes', (h) => callSpotOf(h, LOCKED, SATELLITE_BEFORE_CLOSE)],
  ['locked open', (h) => openSpotOf(h, { ...LOCKED, 6: 100_000, 9: 240_000 })],
  ['open under the line', (h) => openSpotOf(h, { ...LOCKED, 6: 24_000, 1: 150_000 })],
];

afterEach(() => vi.restoreAllMocks());

describe('LAW: the satellite seat-equity successor makes the graded decisions, once', () => {
  it('1. identity: the same action and amount as the graded option on every spot, owner set and seed', () => {
    let n = 0;
    for (const extra of [{}, CHIP_OWNERS])
      for (const [, spot] of SPOTS)
        for (const h of HANDS)
          for (const s of SEEDS) {
            const graded = decideSpot(spot(h), { ...extra, [GRADED]: true }, s);
            const once = decideSpot(spot(h), { ...extra, [ONCE]: true }, s);
            expect([once.action, once.amount], `${h} seed ${s}`).toEqual([
              graded.action,
              graded.amount,
            ]);
            n++;
          }
    expect(n).toBe(2 * SPOTS.length * HANDS.length * SEEDS.length);
  });

  it('2. decided once: where the seat verdict answers, decide runs once (the graded frame ran it twice)', () => {
    const spy = vi.spyOn(HorseLogic, 'decide');
    const d = decideSpot(callSpotOf('AQs', LOCKED), { [ONCE]: true }, 1);
    expect(d.fires.satellite_seat_equity_fold_seen ?? 0).toBeGreaterThan(0);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockClear();
    decideSpot(callSpotOf('AQs', LOCKED), { [GRADED]: true }, 1);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('3. the think time is the public action time of the final action', () => {
    const opts = { [ONCE]: true, horseActionTimeIsPublicOnly: true };
    // off calls this jam; the gate folds it
    expect(
      decideSpot(callSpotOf('AQs', LOCKED), { horseActionTimeIsPublicOnly: true }, 1).action
    ).not.toBe('fold');
    const { gs, hero } = buildSpot(callSpotOf('AQs', LOCKED));
    seedFastRandom(1);
    HorseMind.reset();
    seedHorseTimingRandom(77);
    const d = HorseLogic.decide(hero, gs, 'balanced' as never, {} as never, opts as never);
    HorseMind.setDecisionScope(null);
    expect(d.action).toBe('fold');
    const timing = (action: string, amount: number | undefined) => {
      seedHorseTimingRandom(77);
      return horsePublicActionTimeMs(
        HorseLogic.publicTimingSpot(
          gs as HorseGameStateV2,
          hero.user_id,
          action,
          amount,
          [1500, 4600],
          {
            useTiming: true,
            useGravity: true,
            hollywoodRaise: false,
            holdemHollywood: true,
          }
        )
      );
    };
    expect(d.thinkTime).toBe(timing('fold', undefined));
  });

  it('4. the settled estimate: complete, it is holdemRangeEquity exactly; stopped, the full estimate is inside', () => {
    const hands = [
      [
        { rank: 'A', suit: 'spades' },
        { rank: 'Q', suit: 'spades' },
      ],
      [
        { rank: 'T', suit: 'hearts' },
        { rank: 'T', suit: 'clubs' },
      ],
      [
        { rank: '7', suit: 'diamonds' },
        { rank: '2', suit: 'clubs' },
      ],
    ] as never[];
    const ranges = [
      [holdemOpenJamRange(3, 12, 0.3)],
      [holdemTopRange(0.08)],
      [holdemTopRange(0.2), holdemTopRange(0.05)],
    ];
    for (const hero of hands)
      for (const r of ranges)
        for (const seed of [11, 12345, 987654321]) {
          const full = holdemRangeEquity(hero, [], r, seed, 3000);
          const never = holdemRangeEquityUntilSettled(hero, [], r, seed, 3000, () => false);
          expect(never.complete).toBe(true);
          expect(never.equity).toBe(full);
          for (const t of [0.2, 0.35, 0.5, 0.65, 0.8]) {
            const s = holdemRangeEquityUntilSettled(
              hero,
              [],
              r,
              seed,
              3000,
              (lo, hi) => lo >= t === hi >= t
            );
            if (s.complete) expect(s.equity).toBe(full);
            else {
              expect(full!).toBeGreaterThanOrEqual(s.lo);
              expect(full!).toBeLessThanOrEqual(s.hi);
              expect(full! >= t).toBe(s.lo >= t);
              expect(s.iterationsRun).toBeLessThan(3000);
            }
          }
        }
  });

  it('5. the graded option is held OFF-ONLY as the record; the successor stays registered (since nlh-sat3 2026-12-10 it is the second record, OFF-ONLY, superseded by satelliteSeatEquityDecidesExactly)', () => {
    expect(Object.hasOwn(OPTION_SWITCH_OFF_ONLY, GRADED)).toBe(true);
    expect(OPTION_SWITCH_OFF_ONLY[ONCE]?.status).toBe('superseded');
    const entry = OPTION_SWITCH_REGISTRY.find((e) => e.name === ONCE);
    expect(entry).toBeDefined();
  });

  it('6. off, and on outside a satellite: identical to off', () => {
    for (const h of ['AQs', 'TT', '72o'])
      for (const s of SEEDS) {
        const off = decideSpot(callSpotOf(h, LOCKED, {}), {}, s);
        const on = decideSpot(callSpotOf(h, LOCKED, {}), { [ONCE]: true }, s);
        expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      }
  });
});
