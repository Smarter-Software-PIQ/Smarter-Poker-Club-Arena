/**
 * LAW: THE SATELLITE SEAT-EQUITY SUCCESSOR DECIDES THE SAME, THE HEADS-UP EQUITY EXACT FIRST
 * (satelliteSeatEquityDecidesExactly, default OFF, read `=== true`; PLO lead-17 worker nlh-sat3, 2026-12-10).
 *
 * WHY. satelliteSeatEquityDecidesOnce made the graded decisions on every node of its replay grade and failed only
 * speed: p99 on/off decide time 3.61 against 3. Its tail was the spots the production path answers from the Nash chart
 * with no equity at all (about 0.76 ms over three seeds) while the seat frame's settled estimate still drew up to
 * 3,000 deals (3.1 ms). Here a heads-up estimate is first the EXACT equity of the Horse's two cards against the range,
 * from a 169 x 169 table of integers made by full board enumeration (HorseHoldemPreflopExactEquity); where every value
 * the settled estimate can land on (the exact value +/- 5 of its standard errors) gives one verdict, that verdict is
 * final and nothing is drawn. Elsewhere, and for every multiway estimate, the settled estimate decides as before.
 *
 * WHAT THIS PINS.
 *   1. The table is exact: every cell pair obeys the exact symmetry c(H) S(H,V) + c(V) S(V,H) = 2 P x 1,712,304,
 *      and sampled class pairs re-enumerated here with the engine's own evaluator give the stored integers.
 *   2. Its range equity is the expectation of holdemRangeEquity's draws: on fixed ranges and hands, 20 seeds x
 *      3,000 draws average within 4 standard errors of it, and it matches a direct per-combo sum.
 *   3. Identity: on every spot, hand, owner set and seed below, the action and amount equal
 *      satelliteSeatEquityDecidesOnce's (and the graded option's).
 *   4. Exact first: at the locked call spots the verdict is settled with no draw for clear hands.
 *   5. satelliteSeatEquityDecidesOnce is held OFF-ONLY as the record; this option is switchable and default OFF.
 *   6. Off, and on outside a satellite: identical to off.
 */
import { describe, expect, it } from 'vitest';
import type { Card } from '../types.js';
import { NASH_PUSH_FOLD_V2 } from './HorseNashPushFoldV2.data.js';
import { holdemCardId, packHoldemBoardBits, scoreHoldemPlus2Ids } from './HorseEval.js';
import { holdemExactClassPair, holdemExactHeadsUpEquity } from './HorseHoldemPreflopExactEquity.js';
import {
  holdemOpenJamRange,
  holdemRangeEquity,
  holdemTopRange,
} from './HorseHoldemTournamentAllInCall.js';
import { satelliteExactCounts } from './HorseLogic.js';
import { OPTION_SWITCH_OFF_ONLY, OPTION_SWITCH_REGISTRY } from './HorseOptionSwitch.js';
import {
  BELOW,
  LOCKED,
  OPTION as GRADED,
  SATELLITE_BEFORE_CLOSE,
  callSpotOf,
  decideSpot,
  openSpotOf,
} from './aSatelliteSeatEquityDecidesBeforeChips.test-support.js';

const EXACT = 'satelliteSeatEquityDecidesExactly';
const ONCE = 'satelliteSeatEquityDecidesOnce';
const D = 1712304;
const CLASSES: readonly string[] = NASH_PUSH_FOLD_V2.classes;
const RANKS = 'AKQJT98765432';
const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'] as const;
const combos = (cls: string): Array<[number, number]> => {
  const r1 = RANKS.indexOf(cls[0]);
  const r2 = RANKS.indexOf(cls[1]);
  const out: Array<[number, number]> = [];
  if (cls.length === 2) {
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) out.push([r1 * 4 + i, r2 * 4 + j]);
  } else if (cls.endsWith('s')) for (let s = 0; s < 4; s++) out.push([r1 * 4 + s, r2 * 4 + s]);
  else
    for (let a = 0; a < 4; a++)
      for (let b = 0; b < 4; b++) if (a !== b) out.push([r1 * 4 + a, r2 * 4 + b]);
  return out;
};
const card = (id: number): Card => ({ rank: RANKS[id >> 2], suit: SUITS[id & 3] }) as never;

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

describe('LAW: the satellite seat-equity successor decides the same, the heads-up equity exact first', () => {
  it('1. the table is exact: symmetry on every cell pair, and re-enumerated pairs give the stored integers', () => {
    for (let h = 0; h < 169; h++)
      for (let v = h; v < 169; v++) {
        const a = holdemExactClassPair(h, v);
        const b = holdemExactClassPair(v, h);
        const ch = combos(CLASSES[h]).length;
        const cv = combos(CLASSES[v]).length;
        expect(a.combos * ch).toBe(b.combos * cv);
        expect(ch * a.sum + cv * b.sum).toBe(2 * a.combos * ch * D);
      }
    const bits = {
      once: 0,
      twice: 0,
      thrice: 0,
      four: 0,
      sm0: 0,
      sm1: 0,
      sm2: 0,
      sm3: 0,
      sc0: 0,
      sc1: 0,
      sc2: 0,
      sc3: 0,
      count: 0,
    };
    const ev = Array.from({ length: 52 }, (_, id) => holdemCardId(card(id)));
    // a pair against a pair (one compatible combo) and an off-suit hand against a suited one (a lower-triangle cell)
    for (const [hc, vc] of [
      ['QQ', '55'],
      ['T9s', 'AKo'],
    ]) {
      const h = CLASSES.indexOf(hc);
      const v = CLASSES.indexOf(vc);
      const [a, b] = combos(hc)[0];
      const vill = combos(vc).filter(([x, y]) => x !== a && x !== b && y !== a && y !== b);
      const deck = Array.from({ length: 52 }, (_, i) => i).filter((i) => i !== a && i !== b);
      const board = new Uint8Array(5);
      let sum = 0;
      const n = deck.length;
      for (let i1 = 0; i1 < n; i1++)
        for (let i2 = i1 + 1; i2 < n; i2++)
          for (let i3 = i2 + 1; i3 < n; i3++)
            for (let i4 = i3 + 1; i4 < n; i4++)
              for (let i5 = i4 + 1; i5 < n; i5++) {
                const d = [deck[i1], deck[i2], deck[i3], deck[i4], deck[i5]];
                for (let k = 0; k < 5; k++) board[k] = ev[d[k]];
                packHoldemBoardBits(board, 5, bits as never);
                const hs = scoreHoldemPlus2Ids(bits as never, ev[a], ev[b], false);
                for (const [x, y] of vill) {
                  if (d.includes(x) || d.includes(y)) continue;
                  const vs = scoreHoldemPlus2Ids(bits as never, ev[x], ev[y], false);
                  sum += hs > vs ? 2 : hs === vs ? 1 : 0;
                }
              }
      expect(holdemExactClassPair(h, v)).toEqual({ sum, combos: vill.length });
    }
  }, 300_000);

  it('2. its range equity is the expectation of the seeded draws, and the per-combo sum', () => {
    const hands: Card[][] = [
      [card(1), card(5)], // A diamonds, K diamonds
      [card(4 * 4 + 0), card(4 * 4 + 2)], // T hearts, T clubs
      [card(7 * 4 + 1), card(12 * 4 + 2)], // 7 diamonds, 2 clubs
    ];
    const ranges = [holdemOpenJamRange(3, 12, 0.3), holdemTopRange(0.08), holdemTopRange(0.35)];
    for (const hero of hands)
      for (const r of ranges) {
        const ex = holdemExactHeadsUpEquity(hero, r) as number;
        expect(ex).not.toBeNull();
        // per-combo: each compatible combo weighted by its class weight
        let num = 0;
        let den = 0;
        const hid = hero.map(
          (c) => RANKS.indexOf(String(c.rank)) * 4 + SUITS.indexOf(c.suit as never)
        );
        const hClass = CLASSES.findIndex((cls) =>
          combos(cls).some(
            ([x, y]) => (x === hid[0] && y === hid[1]) || (x === hid[1] && y === hid[0])
          )
        );
        for (let v = 0; v < 169; v++) {
          if (!(r[v] > 0)) continue;
          const { sum, combos: c } = holdemExactClassPair(hClass, v);
          num += r[v] * sum;
          den += r[v] * c;
        }
        expect(ex).toBeCloseTo(num / (2 * D * den), 12);
        let mean = 0;
        const seeds = 20;
        for (let s = 0; s < seeds; s++)
          mean += holdemRangeEquity(hero, [], [r], 1000 + s, 3000) as number;
        mean /= seeds;
        const se = Math.sqrt((ex * (1 - ex)) / (3000 * seeds));
        expect(Math.abs(mean - ex)).toBeLessThan(4 * se + 1e-9);
      }
    // where holdemRangeEquity cannot place a card (a rank written '10'), the exact equity is null too
    const ten = [{ rank: '10', suit: 'hearts' }, card(0)] as never as Card[];
    expect(holdemRangeEquity(ten, [], [ranges[0]], 1, 3000)).toBeNull();
    expect(holdemExactHeadsUpEquity(ten, ranges[0])).toBeNull();
  }, 120_000);

  it('3. identity: the same action and amount as satelliteSeatEquityDecidesOnce on every spot, owner set and seed', () => {
    let n = 0;
    for (const extra of [{}, CHIP_OWNERS])
      for (const [, spot] of SPOTS)
        for (const h of HANDS)
          for (const s of SEEDS) {
            const once = decideSpot(spot(h), { ...extra, [ONCE]: true }, s);
            const exact = decideSpot(spot(h), { ...extra, [EXACT]: true }, s);
            expect([exact.action, exact.amount], `${h} seed ${s}`).toEqual([
              once.action,
              once.amount,
            ]);
            n++;
          }
    expect(n).toBe(2 * SPOTS.length * HANDS.length * SEEDS.length);
    // every class at the locked call and the locked open, against the graded option too
    for (const h of CLASSES)
      for (const spot of [
        callSpotOf(h, LOCKED),
        openSpotOf(h, { ...LOCKED, 6: 100_000, 9: 240_000 }),
      ]) {
        const exact = decideSpot(spot, { [EXACT]: true }, 1);
        const once = decideSpot(spot, { [ONCE]: true }, 1);
        const graded = decideSpot(spot, { [GRADED]: true }, 1);
        expect([exact.action, exact.amount], h).toEqual([once.action, once.amount]);
        expect([exact.action, exact.amount], h).toEqual([graded.action, graded.amount]);
      }
  }, 300_000);

  it('4. exact first: clear hands at the locked call are settled with no draw; a close one is drawn', () => {
    const run = (h: string) => {
      const before = { ...satelliteExactCounts };
      const d = decideSpot(callSpotOf(h, LOCKED), { [EXACT]: true }, 1);
      expect(Object.keys(d.fires).some((k) => k.startsWith('satellite_seat_equity_'))).toBe(true);
      return [satelliteExactCounts.exact - before.exact, satelliteExactCounts.drawn - before.drawn];
    };
    for (const h of ['AA', 'TT', 'AKs', '72o', '32o']) expect(run(h), h).toEqual([1, 0]);
    // KK against this jam lies within 5 standard errors of the verdict line: the settled estimate decides it
    expect(run('KK')).toEqual([0, 1]);
  });

  it('5. satelliteSeatEquityDecidesOnce is held OFF-ONLY as the record; this option is switchable, default OFF', () => {
    expect(Object.hasOwn(OPTION_SWITCH_OFF_ONLY, ONCE)).toBe(true);
    expect(Object.hasOwn(OPTION_SWITCH_OFF_ONLY, GRADED)).toBe(true);
    expect(Object.hasOwn(OPTION_SWITCH_OFF_ONLY, EXACT)).toBe(false);
    expect(OPTION_SWITCH_REGISTRY.find((e) => e.name === EXACT)).toBeDefined();
  });

  it('6. off, and on outside a satellite: identical to off', () => {
    for (const h of ['AQs', 'TT', '72o'])
      for (const s of SEEDS) {
        const off = decideSpot(callSpotOf(h, LOCKED, {}), {}, s);
        const on = decideSpot(callSpotOf(h, LOCKED, {}), { [EXACT]: true }, s);
        expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      }
  });
});
