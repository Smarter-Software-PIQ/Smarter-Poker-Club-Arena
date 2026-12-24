/**
 * LAW (satshort24, PLO lead-24, 2026-12-21; owner order Dec 21 11:38 AM): with
 * satelliteShortStackAllInIsPricedOnSeatProbability on (default OFF), the four preflop all-in decisions of a No Limit
 * Hold'em satellite are priced in seats, and an all-in that gives fewer seats than the fold is folded. It adds nothing.
 * Root cause: docs/horse-root-causes.d/satellites-had-no-owner-for-short-stack-all-ins.md.
 *  - the chance of a seat equals an independent solution written here, adds up to the seats, grows with the stack, does not
 *    depend on the order of the field, and its numbers sit at the bottom of the loss on the real seat results committed
 *    beside the fit;
 *  - every input the price needs moves it (HARDENING: none can be dropped silently);
 *  - a stack that has a seat by folding does not risk it; a stack that has none keeps the all-ins that win seats;
 *  - off, outside satellites, before entry closes, with one seat, untrusted: exactly as before;
 *  - the owner's ruling on an all-in under 3 big blinds stands; the same answer on every seed; no global draw; the cost.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { buildSpot, type SpotSpec } from './AShortStackJamPricesThePayJump.test-support.js';
import {
  AWARDS,
  callSpotOf,
  decideSpot,
  jamSpotOf,
  SATELLITE,
} from './aSatelliteAllInIsPricedOnSeatEquity.test-support.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, satelliteSeatPriceOfLastDecision } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import type { SeatPlayer } from '../types.js';
import {
  blindTimingChips,
  satelliteJamCall,
  satelliteSeatValue,
} from './HorseSatelliteSeatPrice.js';
import { SATELLITE_SEAT_PRICE_FIT } from './HorseSatelliteSeatPrice.data.js';
import { icmEstimatorCacheStats } from './IcmModel.js';

const OPTION = 'satelliteShortStackAllInIsPricedOnSeatProbability';
/** the live rows that answer these spots today */
const BASE = { holdemTournamentAllInCallIsPriced: true, icmBustPaysPlace: true };
const ON = { ...BASE, [OPTION]: true };
const F = SATELLITE_SEAT_PRICE_FIT;

/** The closed form solved another way: c by a secant on the log scale over the raw definition. */
function reference(stacks: number[], timing: number[], seats: number, hero: number): number {
  const live = stacks.filter((s) => s > 0);
  if (!(stacks[hero] > 0)) return live.length < seats ? 1 : 0;
  if (live.length <= seats) return 1;
  const mean = live.reduce((a, b) => a + b, 0) / live.length;
  const e = stacks.map((s, i) =>
    s > 0
      ? (s + timing[i]) / mean +
        F.meanStackShare * (seats - 1) * (live.length - seats) ** F.bustsPower
      : 0
  );
  const b = 1 + F.spread * (seats - 1);
  const p = (x: number) => e.map((v) => (v > 0 ? 1 / (1 + Math.exp(x - b * Math.log(v))) : 0));
  const over = (x: number) => p(x).reduce((a, v) => a + v, 0) - seats;
  let lo = -200;
  let hi = 200;
  while (hi - lo > 1e-12) {
    const m = (lo + hi) / 2;
    if (over(m) > 0) lo = m;
    else hi = m;
    if (m === lo && m === hi) break;
    if (Math.abs(hi - lo) < 1e-11) break;
  }
  return p((lo + hi) / 2)[hero];
}
const seatsOf = (
  stacks: number[],
  hero: number,
  seats: number,
  leftOverShare = 0,
  timing?: number[]
) =>
  satelliteSeatValue(
    { stacks, timing: timing ?? stacks.map(() => 0), seats, leftOverShare },
    hero
  )!;

const FIELDS: Array<[number[], number]> = [
  [[18, 30, 150, 160, 170, 150, 180, 140, 240], 7],
  [[4, 9, 12, 15, 15, 18, 22, 22, 25, 31, 36, 40, 44, 52, 60, 88], 11],
  [[20, 45, 90], 2],
  [Array.from({ length: 48 }, (_, i) => 3 + ((i * 37) % 61)), 17],
];

/** Nine at one table are the whole field, seven seats. Seats 1 and 2 are the short stacks. */
const LOCKED: Record<number, number> = {
  1: 18_000,
  2: 30_000,
  3: 150_000,
  4: 160_000,
  5: 170_000,
  6: 150_000,
  7: 180_000,
  8: 140_000,
  9: 145_000,
};
/** The big blind (seat 9) is the shortest of nine and has no seat by folding. */
const SHORTEST: Record<number, number> = { ...LOCKED, 1: 150_000, 2: 155_000, 9: 30_000 };

describe('LAW: the price of a satellite seat', () => {
  it('equals an independent solution of the same curve, and the chances add up to the seats', () => {
    for (const [stacks, seats] of FIELDS) {
      const timing = stacks.map((_, i) => ((i % 5) - 2) * 0.4);
      let sum = 0;
      for (let h = 0; h < stacks.length; h++) {
        const v = seatsOf(stacks, h, seats, 0, timing);
        expect(v).toBeCloseTo(reference(stacks, timing, seats, h), 8);
        sum += v;
      }
      expect(sum).toBeCloseTo(seats, 7);
    }
  });
  it('more chips never make a seat less likely, and everyone left has one when the seats go round', () => {
    for (const [stacks, seats] of FIELDS) {
      const order = stacks.map((_, h) => h).sort((a, b) => stacks[a] - stacks[b]);
      for (let k = 1; k < order.length; k++)
        expect(seatsOf(stacks, order[k], seats)).toBeGreaterThanOrEqual(
          seatsOf(stacks, order[k - 1], seats)
        );
      const more = stacks.slice();
      more[0] *= 1.5;
      expect(seatsOf(more, 0, seats)).toBeGreaterThan(seatsOf(stacks, 0, seats));
    }
    expect(seatsOf([10, 25], 0, 2)).toBe(1);
  });
  it('gives the left-over place its share of a seat, and a bust the place below everyone still in', () => {
    // three left, two seats: whoever misses gets the left-over place
    expect(seatsOf([10, 20, 30], 0, 2, 0.4)).toBeCloseTo(
      0.6 * seatsOf([10, 20, 30], 0, 2) + 0.4,
      9
    );
    expect(seatsOf([0, 20, 30], 0, 2, 0.4)).toBe(0.4);
    expect(seatsOf([0, 20, 30, 40], 0, 2, 0.4)).toBe(0);
    expect(seatsOf([0, 20], 0, 2, 0.4)).toBe(1);
  });
  it('is the same number whatever order the rest of the field comes in', () => {
    for (const [stacks, seats] of FIELDS) {
      const v = seatsOf(stacks, 0, seats, 0.3);
      const rest = stacks.slice(1);
      for (let k = 1; k < 6; k++) {
        const turned = [...rest.slice(k), ...rest.slice(0, k)].reverse();
        expect(seatsOf([stacks[0], ...turned], 0, seats, 0.3)).toBe(v);
      }
    }
  });
  it('sits at the bottom of the loss on real seat results, and is right on average in every tenth', () => {
    const text = readFileSync(
      join(__dirname, '../../scripts/satellite-seat-price-fit/seat-outcomes.csv'),
      'utf8'
    );
    const rows = text
      .split('\n')
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => {
        const [, seats, next, hands, table, players] = l.split(',');
        const parsed = players.split(' ').map((p) => /^(\d+)([+-])(\d*)$/.exec(p)!);
        return {
          seats: Number(seats),
          stacks: parsed.map((m) => Number(m[1]) / 10),
          won: parsed.map((m) => (m[2] === '+' ? 1 : 0)),
          timing: parsed.map((m) =>
            m[3] === ''
              ? 0
              : blindTimingChips({
                  handsUntilBigBlind: Number(m[3]),
                  dealt: Number(table),
                  orbitChips: 2.5,
                  nextOrbitChips: 2.5 * Number(next),
                  handsLeftAtLevel: Number(hands),
                })
          ),
        };
      });
    expect(rows.length).toBeGreaterThan(400);
    const fit = SATELLITE_SEAT_PRICE_FIT as unknown as Record<string, number>;
    const loss = (): { loss: number; bins: number[][] } => {
      let l = 0;
      let n = 0;
      const bins = Array.from({ length: 10 }, () => [0, 0, 0]);
      for (const r of rows)
        r.stacks.forEach((_, h) => {
          const p = seatsOf(r.stacks, h, r.seats, 0, r.timing);
          const q = Math.min(0.998, Math.max(0.002, p));
          l -= Math.log(r.won[h] ? q : 1 - q);
          n++;
          const b = bins[Math.min(9, Math.floor(p * 10))];
          b[0]++;
          b[1] += p;
          b[2] += r.won[h];
        });
      return { loss: l / n, bins };
    };
    const at = loss();
    for (const [n, p, y] of at.bins)
      if (n >= 200) expect(Math.abs(p / n - y / n)).toBeLessThan(0.07);
    for (const k of ['spread', 'meanStackShare', 'bustsPower'])
      for (const by of [0.7, 1.4]) {
        const was = fit[k];
        fit[k] = was * by;
        try {
          expect(loss().loss, `${k} x ${by}`).toBeGreaterThan(at.loss);
        } finally {
          fit[k] = was;
        }
      }
  }, 60_000);
  it('the measured answers to a jam: fewer calls the deeper it is, and fewer behind a caller', () => {
    for (const role of ['bb', 'sb', 'open'] as const) {
      expect(satelliteJamCall(role, 3, false)).toBeGreaterThan(satelliteJamCall(role, 8, false));
      for (const d of [3, 6, 9, 12, 16, 30])
        expect(satelliteJamCall(role, d, true)).toBeLessThan(satelliteJamCall(role, d, false));
    }
  });
});

describe('LAW: a satellite all-in is folded where the fold gives more seats', () => {
  it('a stack with a seat by folding folds the covering jam and does not jam into covering stacks', () => {
    for (const hand of ['AQs', 'TT', 'KQs', 'A8o']) {
      const off = decideSpot(callSpotOf(hand, LOCKED), BASE);
      const on = decideSpot(callSpotOf(hand, LOCKED), ON);
      expect(on.action, hand).toBe('fold');
      if (off.action !== 'fold') expect(on.fires.satellite_seat_price_fold).toBe(1);
      const r = satelliteSeatPriceOfLastDecision()!;
      expect(r.node).toBe('call');
      expect(r.answer).toBe('fold');
    }
    let changed = 0;
    for (const hand of ['A9s', '77', 'K9s', 'A5o', 'QJs']) {
      const spec = jamSpotOf(hand, { ...LOCKED, 6: 72_000 });
      const off = decideSpot(spec, BASE);
      const on = decideSpot(spec, ON);
      if (off.action === 'all_in') {
        expect(on.action, hand).toBe('fold');
        expect(on.fires.satellite_seat_price_fold).toBe(1);
        changed++;
      }
    }
    expect(changed).toBeGreaterThan(0);
  });
  it('a stack with no seat by folding keeps the all-ins that win seats', () => {
    for (const hand of ['AA', 'KK', 'QQ', 'AKs']) {
      expect(decideSpot(callSpotOf(hand, SHORTEST), BASE).action, hand).not.toBe('fold');
      expect(decideSpot(callSpotOf(hand, SHORTEST), ON).action, hand).not.toBe('fold');
    }
    for (const hand of ['AA', 'KK', 'QQ', 'AKs', 'JJ']) {
      const spec = jamSpotOf(hand, { ...LOCKED, 1: 150_000, 2: 155_000, 6: 30_000 });
      expect(decideSpot(spec, BASE).action, hand).toBe('all_in');
      expect(decideSpot(spec, ON).action, hand).toBe('all_in');
    }
  });
  it('a call that cannot cost a seat is never folded by the price (a big stack still knocks a short one out)', () => {
    // seat 9 has 40 big blinds and the jam is 5: losing it leaves the seat where it was
    const stacks = { ...LOCKED, 6: 30_000, 1: 40_000, 2: 45_000, 9: 900_000 };
    for (const hand of ['A9o', 'KJo', '55', 'QTs']) {
      const off = decideSpot(callSpotOf(hand, stacks), BASE);
      const on = decideSpot(callSpotOf(hand, stacks), ON);
      expect(on.action, hand).toBe(off.action);
    }
  });
  it('a call whose loss costs less than the price can tell is kept, however early the answer settles', () => {
    let kept = 0;
    for (const deep of [360_000, 420_000, 500_000])
      for (const jam of [40_000, 55_000, 70_000])
        for (const hand of ['A9o', 'KTo', '66', 'QJs', 'A5s', 'K8s']) {
          const spec = callSpotOf(hand, { ...LOCKED, 1: 22_000, 6: jam, 9: deep });
          const on = decideSpot(spec, ON);
          const { fold } = satelliteSeatPriceOfLastDecision()!;
          const after = { ...LOCKED, 1: 22_000, 6: jam, 9: deep };
          // losing: the seat's chance with the jam's chips gone to the jammer
          after[9] -= jam;
          after[6] += jam;
          const lost = seatsOf(Object.values(after), 8, 7, AWARDS[7] / AWARDS[0]);
          if (fold - lost > 0.004) continue;
          kept++;
          expect(on.action, `${hand} ${jam} ${deep}`).toBe(decideSpot(spec, BASE).action);
          expect(on.fires.satellite_seat_price_fold ?? 0).toBe(0);
        }
    expect(kept).toBeGreaterThan(20);
  });
  it('adds nothing: every answer is the off answer, or a fold of an all-in', () => {
    const hands = ['72o', '32s', 'J4o', 'Q7o', 'T8s', '66', 'A2s', 'KTo', 'AJo', '99', 'AKo'];
    for (const stacks of [LOCKED, SHORTEST, { ...LOCKED, 6: 60_000, 9: 66_000 }])
      for (const hand of hands)
        for (const spec of [callSpotOf(hand, stacks), jamSpotOf(hand, stacks)])
          for (const seed of [1, 7, 42]) {
            const off = decideSpot(spec, BASE, seed);
            const on = decideSpot(spec, ON, seed);
            if (on.action === off.action && on.amount === off.amount) continue;
            expect(on.action).toBe('fold');
            expect(['call', 'all_in', 'raise']).toContain(off.action);
          }
  });
  it('the owner ruling stands: 20 big blinds or more facing an all-in under 3 answers as with the option off', () => {
    for (const hand of ['72o', '83o', 'J3o', 'A9o', 'KK']) {
      const spec = callSpotOf(hand, { ...LOCKED, 6: 15_000 });
      expect(decideSpot(spec, ON).action, hand).toBe(decideSpot(spec, BASE).action);
      expect(decideSpot(spec, ON).action, hand).not.toBe('fold');
    }
  });
  it('off (unset or false) and out of scope: exactly as before, and no receipt', () => {
    const cases: Array<[string, object]> = [
      ['not a satellite', { ...SATELLITE, satellite: false, satelliteSeats: 0 }],
      ['one seat', { ...SATELLITE, satelliteSeats: 1, spotsPaid: 1, payoutPct: [90, 10] }],
      ['re-entry open', { ...SATELLITE, reentryOpen: true }],
      ['rebuy open', { ...SATELLITE, rebuyOpen: true }],
      ['late registration open', { ...SATELLITE, lateRegistrationOpen: true }],
      ['untrusted', { ...SATELLITE, schemaVersion: 1, contextStatus: 'incomplete' }],
    ];
    for (const hand of ['AQs', 'TT', 'KQs', 'A8o'])
      for (const spec of [
        (t: object) => callSpotOf(hand, LOCKED, t),
        (t: object) => jamSpotOf(hand, { ...LOCKED, 6: 72_000 }, t),
      ]) {
        const a = decideSpot(spec(SATELLITE), BASE);
        const b = decideSpot(spec(SATELLITE), { ...BASE, [OPTION]: false });
        expect(b).toEqual(a);
        for (const [why, t] of cases) {
          const off = decideSpot(spec(t), BASE);
          const on = decideSpot(spec(t), ON);
          expect([on.action, on.amount], why).toEqual([off.action, off.amount]);
          expect(
            Object.keys(on.fires).filter((k) => k.startsWith('satellite_seat_price')),
            why
          ).toEqual([]);
        }
      }
  });
  it('one answer on every seed and with Math.random replaced; no finishing-order population is built', () => {
    const builds = icmEstimatorCacheStats().builds;
    const spec = callSpotOf('AQs', LOCKED);
    const first = decideSpot(spec, ON, 1).action;
    for (const seed of [2, 7, 42, 99, 2026]) expect(decideSpot(spec, ON, seed).action).toBe(first);
    const random = Math.random;
    Math.random = () => 0.999;
    try {
      expect(decideSpot(spec, ON, 1).action).toBe(first);
    } finally {
      Math.random = random;
    }
    expect(icmEstimatorCacheStats().builds).toBe(builds);
  });
  it('costs at most 1.5x the option-off decision (src/testing/relativeCost.ts)', () => {
    const specs: SpotSpec[] = ['AQs', 'TT', 'A8o', 'KJs', '72o'].flatMap((h) => [
      callSpotOf(h, LOCKED),
      jamSpotOf(h, { ...LOCKED, 6: 72_000 }),
    ]);
    const pass = (opts: Record<string, unknown>) => () => {
      for (const s of specs) decideSpot(s, opts, 1, false);
    };
    const cost = measureRelativeCost(pass(ON), pass(BASE), { warmupRounds: 3, rounds: 15 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});

/** HARDENING: the leak lived because the satellite all-in read none of these. Each one must move the price. */
describe('LAW: the satellite all-in price reads every input it needs (none can be dropped silently)', () => {
  const foldSeats = (spec: SpotSpec): number => {
    decideSpot(spec, ON);
    const r = satelliteSeatPriceOfLastDecision();
    expect(r).not.toBeNull();
    return r!.fold;
  };
  const base = callSpotOf('AQs', LOCKED);
  const f0 = foldSeats(base);
  const changed = (t: Record<string, unknown>, more: Partial<SpotSpec> = {}): SpotSpec => ({
    ...structuredClone(base),
    ...more,
    tournament: { ...structuredClone(SATELLITE), ...t },
  });
  const moves = (spec: SpotSpec, why: string) =>
    expect(Math.abs(foldSeats(spec) - f0), why).toBeGreaterThan(1e-6);
  it('the seats against the players left', () => {
    moves(changed({ satelliteSeats: 5, spotsPaid: 5, payoutPct: AWARDS.slice(3) }), 'seats');
  });
  it('the other stacks in the field, shorter and longer', () => {
    moves(changed({}, { stacks: { ...LOCKED, 1: 90_000 } }), 'a shorter stack');
    moves(changed({}, { stacks: { ...LOCKED, 5: 70_000 } }), 'a longer stack');
  });
  it('the left-over place', () => {
    moves(changed({ payoutPct: AWARDS.slice(0, 7) }), 'the left-over place');
  });
  it('the time to the next big blind (the cost of waiting)', () => {
    const { gs } = buildSpot(base);
    const dealt = gs.players.length;
    const at = (hands: number, left = Number.POSITIVE_INFINITY) =>
      blindTimingChips({
        handsUntilBigBlind: hands,
        dealt,
        orbitChips: 15_000,
        nextOrbitChips: 20_000,
        handsLeftAtLevel: left,
      });
    expect(at(0)).toBeLessThan(at(4));
    expect(at(4)).toBeLessThan(at(8));
    // the level clock: a big blind that comes after the level ends is posted at the next level's price
    expect(at(8, 3)).not.toBe(at(8));
    const posts = (smallBlind: number | null, bigBlind: number, dealerSeat: number) =>
      foldSeats(changed({}, { gs: { blindSeats: { smallBlind, bigBlind }, dealerSeat } }));
    expect(Math.abs(posts(2, 3, 1) - f0), 'the blind seats').toBeGreaterThan(1e-6);
    // the turn is read from the seat that POSTED the big blind: a dead small blind or a dead button moves nobody's turn
    // (counting from the button read 1.6% of the satellite hands one seat wrong)
    expect(posts(null, 9, 8), 'a dead small blind').toBe(f0);
    expect(posts(null, 9, 7), 'a dead button').toBe(f0);
  });
  it('the raiser is the seat that raised, never a flat caller with the same chips in', () => {
    const read = (reversed: boolean) => {
      const { gs } = buildSpot({
        stacks: { ...LOCKED, 1: 150_000, 2: 155_000, 3: 60_000 },
        dealer: 4,
        sb: 5,
        bb: 6,
        hero: 3,
        hand: 'AA',
        foldedBefore: [7, 9, 2],
        tournament: SATELLITE,
      });
      const bet = 15_000;
      for (const p of gs.players as SeatPlayer[])
        if (p.seat === 8 || p.seat === 1) {
          p.stack -= bet - p.bet;
          p.totalInvested += bet - p.bet;
          p.bet = bet;
        }
      gs.currentBet = bet;
      gs.pot = (gs.players as SeatPlayer[]).reduce((a, p) => a + p.totalInvested, 0);
      const hero = (gs.players as SeatPlayer[]).find((p) => p.seat === 3)!;
      Object.assign(gs, {
        toCall: bet,
        lastRaise: 9_000,
        minRaise: 9_000,
        minRaiseTo: 24_000,
        maxRaiseTo: hero.stack,
        contestablePot: gs.pot,
        pots: [{ amount: gs.pot, eligiblePlayers: gs.players.map((p) => p.user_id) }],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
      });
      const said = (seat: number, action: string, amount: number, k: number) => ({
        action,
        amount,
        origin: 'horse_policy',
        seat,
        stage: 'preflop',
        timestamp: 1794465271353 + k * 1000,
        userId: gs.players.find((p) => p.seat === seat)!.user_id,
      });
      gs.actionHistory = [
        said(7, 'fold', 0, 0),
        said(8, 'raise', bet, 1),
        said(9, 'fold', 0, 2),
        said(1, 'call', bet, 3),
        said(2, 'fold', 0, 4),
      ] as never;
      if (reversed) gs.players.reverse();
      seedFastRandom(1);
      HorseMind.reset();
      const d = HorseLogic.decide(hero, gs, 'balanced' as never, {} as never, ON as never);
      HorseMind.setDecisionScope(null);
      return [d.action, satelliteSeatPriceOfLastDecision()] as const;
    };
    const [action, r] = read(false);
    expect(action).toBe('all_in');
    expect(r!.node).toBe('reshove');
    expect(read(true)[1]).toEqual(r);
  });
  it('the level clock reaches the decision', () => {
    const at = (nextBlindInMin: number) =>
      foldSeats(
        changed({ nextBlindInMin, nextBigBlind: 12_000, nextSmallBlind: 6_000, nextAnte: 12_000 })
      );
    expect(Math.abs(at(0.5) - at(30))).toBeGreaterThan(1e-6);
  });
  it('who is all in and for how much', () => {
    const r = (stacks: Record<number, number>) => {
      decideSpot(callSpotOf('AQs', stacks), ON);
      return satelliteSeatPriceOfLastDecision()!;
    };
    expect(r(LOCKED).answer).toBe('fold');
    expect(r({ ...LOCKED, 6: 30_000 }).answer).not.toBe('fold');
  });
});
