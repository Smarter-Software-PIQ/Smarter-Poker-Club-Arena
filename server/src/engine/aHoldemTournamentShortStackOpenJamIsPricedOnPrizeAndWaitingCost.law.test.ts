/**
 * LAW (PLO lead-24 workers shortstack24 and shortfix24, 2026-12-21; bars: lane shortfix24/BARS-AMEND-1.md, hashed before the
 * code): holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.
 *
 * Owner order (Dec 21 11:38 AM): the shorter Horse stacks must understand the value and position they are in, how
 * important it is to finish in the money, and protect their stack. Where on, the first-in all in of a Horse at 20 bb or
 * less is compared with folding in exact prize value, the fold charged what waiting costs.
 *
 * B1  the prize value equals an exact Malmuth-Harville recursion written here (ten players or fewer) and a brute
 *     integration (300 players); the next hand's forced bets equal what the engine's own HandController posts, for every
 *     seat of every table of two to nine, with a dead small blind, a dead button, each ante kind and a new level.
 * B2  off is off (absent = false); on, a decision changes only from all in to fold (check where free), never adds a jam, and
 *     fires its per-hand rule receipt exactly when it changes; facing a raise or an all in nothing changes; cash untouched.
 * B6  rulings: a 20+ bb stack facing an all in of under 3 bb answers exactly as off; no early-position open shove of
 *     20-35 bb is produced; a shove the tournament cap turns into a raise is never folded.
 * B7  no clock population, bounded work on four real big fields, relative cost at most 1.5x the option-off decision.
 * B8  the same answer on a seed twice, with Math.random replaced, and in any order of the field; nothing drawn.
 * PAIR the answer stands when horsePreflopIsPricedNeverRolled is on too.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  shortOpenJamPrizeOfLastDecision,
  shortOpenJamPrizeRead,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HandController } from './HandController.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { icmEstimatorCacheStats, withIcmBustPaysPlace } from './IcmModel.js';
import { deadButtonPositions } from './deadButton.js';
import { headsUpButtonSeat } from './headsUpButton.js';
import {
  nextHandForcedBets,
  PrizeValue,
  shortOpenJamPrizeWork,
  shortStackOpenJamPrize,
  type ShortOpenJamPrizeInput,
} from './HorseHoldemTournamentShortStackOpenJamPrize.js';
import {
  NO_BOUNTY,
  buildSpot,
  cardsOf,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import type { Card, HandConfig, SeatPlayer } from '../types.js';

const OPT = 'holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost';
const RECEIPT = 'holdem_tournament_short_open_jam_prize';
/** The live base: production's switch snapshot (docs/horse-option-switch-state.json) mapped by this build, telemetry on. */
let BASE: Record<string, unknown> = {};
let ON: Record<string, unknown> = {};
const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./ABountyOnlyEventKeepsTheReferenceAction.fixture.json', import.meta.url),
    'utf8'
  )
);
const PAYOUT = repositoryPayoutLadder(86);
const REMOTE = [900_000, 30_000, 25_000, 41_000, 22_000];

beforeAll(async () => {
  enableBrainTelemetry();
  BASE = { ...(await productionDecideOpts()), telemetry: true, observeMind: false };
  delete BASE[OPT];
  ON = { ...BASE, [OPT]: true };
});

/** A field around the table: `remote` players at other tables. */
function field(
  stacks: Record<number, number>,
  left: number,
  paid: number,
  remote = REMOTE,
  extra: Record<string, unknown> = {}
) {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
  return {
    ...NO_BOUNTY,
    playersLeft: left,
    spotsPaid: paid,
    inMoney: left <= paid,
    finalTable: false,
    nearBubble: left <= paid + 1,
    payoutPct: PAYOUT,
    stacks: [...Object.values(stacks), ...remote].sort((a, b) => b - a),
    stackByUser: byUser,
    contextStatus: 'complete',
    ...extra,
  };
}
const TABLE = {
  1: 74_332,
  2: 69_856,
  3: 310_173,
  4: 126_232,
  5: 124_308,
  6: 48_000,
  7: 191_640,
  8: 38_469,
  9: 342_381,
};
/** Folded to the cutoff (seat 6, 8 bb) on the bubble: 14 left, 13 paid. */
const bubbleSpot = (hand: string, heroChips = 48_000): SpotSpec => {
  const stacks = { ...TABLE, 6: heroChips };
  return { stacks, hand, tournament: field(stacks, 9 + REMOTE.length, 13) };
};
/** The same table far from the money: 60 left, 13 paid. */
const farSpot = (hand: string): SpotSpec => {
  const remote = Array.from({ length: 51 }, (_, i) => 60_000 + 7_000 * (i % 9));
  return { stacks: TABLE, hand, tournament: field(TABLE, 60, 13, remote) };
};

function run(spec: SpotSpec, opts: Record<string, unknown>, seed = 1) {
  const { gs, hero } = buildSpot(spec);
  seedFastRandom(seed);
  HorseMind.reset();
  drainFires();
  const d = withIcmBustPaysPlace(true, () =>
    HorseLogic.decide(hero, gs, FIXTURE.style as never, FIXTURE.mods as never, opts as never)
  ) as { action: string; amount?: number };
  const fires = drainFires().map((f) => f.feature);
  const next = fastRandom();
  return { action: d.action, amount: d.amount ?? null, fires, next };
}

const HANDS = [
  'K7o',
  'Q8s',
  'A2o',
  '44',
  'J9s',
  'T8o',
  '96s',
  'K2s',
  'Q9o',
  'A5o',
  'JTo',
  '22',
  'K9o',
  '87s',
  'QTo',
  'A8o',
];

// ---------- independent exact Malmuth-Harville (not the engine's) ----------
function exactEquity(stacks: number[], payouts: number[], hero: number): number {
  const live = stacks.map((s, i) => [s, i] as const).filter(([s]) => s > 0);
  const n = live.length;
  const memo = new Map<number, number>();
  const rec = (mask: number, place: number): number => {
    if (place >= n) return 0;
    const key = mask * 16 + place;
    const k = memo.get(key);
    if (k !== undefined) return k;
    let tot = 0;
    for (let j = 0; j < n; j++) if (!(mask & (1 << j))) tot += live[j][0];
    let e = 0;
    for (let j = 0; j < n; j++) {
      if (mask & (1 << j)) continue;
      const p = live[j][0] / tot;
      e += p * (live[j][1] === hero ? (payouts[place] ?? 0) : rec(mask | (1 << j), place + 1));
    }
    memo.set(key, e);
    return e;
  };
  return live.some(([, i]) => i === hero) ? rec(0, 0) : (payouts[n] ?? 0);
}
const valueOf = (stacks: number[], payouts: number[], tableSeats: number) => {
  const live = stacks.filter((s) => s > 0);
  const mean = live.reduce((a, b) => a + b, 0) / live.length;
  return new PrizeValue(stacks.slice(1 + tableSeats), payouts, tableSeats, mean).of(
    stacks[0],
    stacks.slice(1, 1 + tableSeats)
  );
};
/** What each seat posts when the engine deals the hand after one whose blinds sat at `last`. */
function engineNextHandPosts(
  seats: number[],
  last: { smallBlind: number; bigBlind: number },
  level: { smallBlind: number; bigBlind: number; ante: number },
  bigBlindAnte: boolean
): Map<number, number> {
  const players = seats.map(
    (seat) =>
      ({
        seat,
        user_id: `u${seat}`,
        username: `P${seat}`,
        stack: 1_000_000,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as unknown as SeatPlayer
  );
  const dead = deadButtonPositions(seats, last);
  const button = dead ? dead.button : headsUpButtonSeat(seats, last.bigBlind)!;
  const config = {
    tableId: 't1',
    handNumber: 2,
    gameVariant: 'nlh',
    smallBlind: level.smallBlind,
    bigBlind: level.bigBlind,
    ante: level.ante,
    bigBlindAnte,
    rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
    ...(dead ? { blindSeats: { smallBlind: dead.smallBlind, bigBlind: dead.bigBlind } } : {}),
  } as unknown as HandConfig;
  const hand = new HandController(config, players, button);
  hand.start();
  const state = (hand as unknown as { state: { players: SeatPlayer[] } }).state;
  return new Map(state.players.map((p) => [p.seat, p.totalInvested]));
}

describe('LAW: a short stack folded to prices its jam on prize value and the cost of waiting', () => {
  it('ships dark, with its per-hand rule receipt and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[`${RECEIPT}_fold`]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      `engine/aHoldemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.law.test.ts`
    );
  });

  it('B1: the prize value equals an exact Malmuth-Harville recursion on fields of ten or fewer', () => {
    const fields: Array<[number[], number[]]> = [
      [
        [40, 120, 95, 60, 30, 210, 70, 55, 80, 44],
        [40, 25, 15, 10, 6, 4],
      ],
      [
        [18, 300, 140, 60, 22, 75, 90],
        [50, 30, 20],
      ],
      [
        [1, 50, 33, 80],
        [65, 35],
      ],
      [
        [500, 3, 7, 11, 2],
        [30, 25, 20, 15, 10],
      ],
      [
        [0, 50, 33, 80],
        [40, 30, 20, 10],
      ],
    ];
    for (const [stacks, payouts] of fields)
      for (const tableSeats of [2, 3]) {
        const exact = exactEquity(stacks, payouts, 0);
        expect(Math.abs(valueOf(stacks, payouts, tableSeats) - exact)).toBeLessThanOrEqual(
          1e-6 * exact
        );
      }
  });

  it('B1: on a 300-player field the prize value equals a brute integration of the same model', () => {
    const stacks = Array.from({ length: 300 }, (_, i) => 20 + ((i * 7919) % 180));
    stacks[0] = 25;
    const payouts = repositoryPayoutLadder(450).slice(0, 45);
    const total = stacks.reduce((a, b) => a + b, 0);
    let brute = 0;
    const step = 0.03;
    for (let z = Math.log(1e-5 / total); z < Math.log(40 / stacks[0]); z += step) {
      const t = Math.exp(z);
      const dist = new Float64Array(payouts.length);
      dist[0] = 1;
      for (let i = 1; i < stacks.length; i++) {
        const p = 1 - Math.exp(-stacks[i] * t);
        for (let k = payouts.length - 1; k > 0; k--) dist[k] = dist[k] * (1 - p) + dist[k - 1] * p;
        dist[0] *= 1 - p;
      }
      const prize = dist.reduce((a, d, k) => a + d * payouts[k], 0);
      brute += stacks[0] * t * Math.exp(-stacks[0] * t) * prize * step;
    }
    expect(Math.abs(valueOf(stacks, payouts, 7) - brute) / brute).toBeLessThanOrEqual(1e-5);
  });

  it('B1: the shove and the fold equal a hand calculation where one player is behind', () => {
    // small blind (18 left after 2 posted) against the big blind, nobody else at the table, four left, two paid
    const input: ShortOpenJamPrizeInput = {
      cards: cardsOf('A8o') as unknown as Card[],
      heroChips: 20,
      heroBet: 1,
      pot: 5,
      behind: [{ chips: 60, bet: 2, kind: 'bb' }],
      folded: [],
      otherTables: [30, 50],
      payouts: [65, 35],
      bigBlind: 2,
      anteBB: 1,
      orbitChips: 5,
      nextHandChips: 4,
      payoutWeight: 1,
    };
    const read = shortStackOpenJamPrize(input)!;
    const v = (hero: number, opp: number) => exactEquity([hero, opp, 30, 50], [65, 35], 0) / 100;
    const free = v(19, 58 + 5);
    expect(read.foldFree).toBeCloseTo(free, 5);
    expect(read.fold).toBeCloseTo(free - 0.45 * (free - v(14, 63)) - 0.2 * (free - v(15, 63)), 5);
    const call = 1 - read.uncalled;
    const won = v(20 + 20 + 2, 40);
    const steal = v(19 + 5, 58);
    // the shove is the mix of a steal, a won and a lost showdown: solve the equity it implies and check it is A8o's
    const equity = (read.shove - read.uncalled * steal) / call / won;
    expect(call).toBeGreaterThan(0.2);
    expect(equity).toBeGreaterThan(0.45);
    expect(equity).toBeLessThan(0.65);
  });

  it("B1: the next hand's forced bets are what the engine then posts: every seat, two to nine players, dead blinds, ante kinds, a new level", () => {
    const tables = [
      [4, 6],
      [1, 5, 9],
      [2, 3, 6, 8],
      [1, 2, 4, 7, 9],
      [1, 2, 3, 5, 6, 8],
      [2, 3, 4, 6, 7, 8, 9],
      [1, 2, 3, 4, 5, 6, 7, 8],
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
    ];
    const levels = [
      { smallBlind: 300, bigBlind: 600, ante: 0 },
      { smallBlind: 500, bigBlind: 1000, ante: 1000 },
      { smallBlind: 500, bigBlind: 1000, ante: 125 },
    ];
    let probes = 0;
    let deadProbes = 0;
    for (const seats of tables)
      for (const bigBlind of seats)
        for (const dead of [false, true]) {
          if (dead && seats.length === 2) continue;
          const at = seats.indexOf(bigBlind);
          const before = seats[(at - 1 + seats.length) % seats.length];
          // a dead small blind sat on an empty seat between the button and the big blind
          const empty = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((s) => !seats.includes(s));
          if (dead && empty === undefined) continue;
          const lastSmall = dead ? empty! : before;
          for (const level of levels)
            for (const bigBlindAnte of [true, false]) {
              if (!bigBlindAnte && level.ante > level.bigBlind / 2) continue;
              const posts = engineNextHandPosts(
                seats,
                { smallBlind: lastSmall, bigBlind },
                level,
                bigBlindAnte
              );
              for (const seat of seats) {
                const got = nextHandForcedBets({
                  seats,
                  seat,
                  posted: { smallBlind: dead ? null : lastSmall, bigBlind },
                  level,
                  bigBlindAnte,
                });
                expect(got, `${seats} bb${bigBlind} dead ${dead} seat ${seat}`).toBe(
                  posts.get(seat)
                );
                probes++;
                if (dead) deadProbes++;
              }
            }
        }
    expect(probes).toBeGreaterThan(400);
    expect(deadProbes).toBeGreaterThan(100);
  });

  it('B1: hand e3c3a73e (dead small blind): the seat after the big blind owes the next big blind, the one after it nothing', () => {
    const seats = [2, 3, 4, 6, 7, 8, 9];
    const owed = (seat: number) =>
      nextHandForcedBets({
        seats,
        seat,
        posted: { smallBlind: null, bigBlind: 6 },
        level: { smallBlind: 2500, bigBlind: 5000, ante: 5000 },
        bigBlindAnte: true,
      });
    expect([owed(6), owed(7), owed(8), owed(9)]).toEqual([2500, 10_000, 0, 0]);
    // the engine reads it from the hand's posted blinds, not from the button
    const { gs, hero } = buildSpot({
      ...bubbleSpot('K7o'),
      gs: { dealerSeat: 5, blindSeats: { smallBlind: null, bigBlind: 9 } },
      hero: 1,
      foldedBefore: [],
      stacks: { ...TABLE, 1: 48_000, 6: 74_332 },
      tournament: field({ ...TABLE, 1: 48_000, 6: 74_332 }, 14, 13),
    });
    expect(shortOpenJamPrizeRead(gs, hero, {} as never)!.nextHandChips).toBe(12_000);
  });

  it('B2: off is off; on, only all in -> fold/check changes, never a jam added, every change carries the receipt', () => {
    let changed = 0;
    let priced = 0;
    for (const spec of [
      ...HANDS.map((h) => bubbleSpot(h)),
      ...HANDS.map((h) => bubbleSpot(h, 30_000)),
      ...HANDS.map((h) => farSpot(h)),
    ])
      for (const seed of [1, 7, 42]) {
        const absent = run(spec, BASE, seed);
        const off = run(spec, { ...BASE, [OPT]: false }, seed);
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
        const on = run(spec, ON, seed);
        if (on.fires.includes(`${RECEIPT}_priced_seen`)) priced++;
        const ruled = on.fires.includes(`${RECEIPT}_fold`);
        if (on.action !== off.action) {
          changed++;
          expect(off.action).toBe('all_in');
          expect(['fold', 'check']).toContain(on.action);
          expect(ruled).toBe(true);
        }
        expect(ruled).toBe(on.action !== off.action);
        expect(on.action === 'all_in' && off.action !== 'all_in').toBe(false);
        // B8: the option draws nothing from the global stream
        expect(on.next).toBe(off.next);
      }
    expect(priced).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
  }, 300_000);

  it('B2: facing a raise or an all in, and at a cash table, nothing changes and nothing is priced', () => {
    for (const hand of HANDS) {
      const stacks = { ...TABLE, 6: 60_000, 9: 60_000 };
      const call: SpotSpec = {
        stacks,
        hero: 9,
        hand,
        jammer: 6,
        foldedAfterJam: [7, 8],
        tournament: field(stacks, 14, 13),
      };
      const a = run(call, BASE);
      const b = run(call, ON);
      expect([b.action, b.amount]).toEqual([a.action, a.amount]);
      expect(b.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
      const cash = bubbleSpot(hand);
      cash.tournament = null;
      cash.gs = { gameMode: 'cash', format: undefined };
      const c = run(cash, BASE);
      const d = run(cash, ON);
      expect([d.action, d.amount]).toEqual([c.action, c.amount]);
      expect(d.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
    }
  }, 300_000);

  it('B6: a 20+ bb stack facing an all in of under 3 bb answers exactly as with the option off', () => {
    for (const hand of ['72o', '83o', 'T2o', 'J4o', '95o', 'K3o']) {
      const stacks = { ...TABLE, 6: 15_000, 9: 150_000 };
      const spec: SpotSpec = {
        stacks,
        hero: 9,
        hand,
        jammer: 6,
        foldedAfterJam: [7, 8],
        tournament: field(stacks, 14, 13),
      };
      for (const seed of [1, 7]) {
        const a = run(spec, BASE, seed);
        const b = run(spec, ON, seed);
        expect([b.action, b.amount], hand).toEqual([a.action, a.amount]);
      }
    }
  }, 300_000);

  it('B6: no early-position open shove of 20-35 bb is produced', () => {
    for (const hand of ['A9o', 'KJo', 'QTs', '77', 'A5s', 'KQo']) {
      const stacks = { ...TABLE, 1: 150_000 };
      const spec: SpotSpec = {
        stacks,
        hero: 1,
        foldedBefore: [],
        hand,
        tournament: field(stacks, 14, 13),
      };
      for (const seed of [1, 7, 42]) {
        const a = run(spec, BASE, seed);
        const b = run(spec, ON, seed);
        expect(b.action === 'all_in' && a.action !== 'all_in', hand).toBe(false);
        expect([b.action, b.amount]).toEqual([a.action, a.amount]);
      }
    }
  }, 300_000);

  it('B8: where the chip answer jams on every seed, the option gives one answer on every seed', () => {
    let checked = 0;
    for (const spec of [
      ...HANDS.map((h) => bubbleSpot(h)),
      ...HANDS.map((h) => bubbleSpot(h, 30_000)),
    ]) {
      const seeds = [1, 2, 3, 4, 5, 6, 7, 42];
      const off = seeds.map((s) => run(spec, BASE, s).action);
      if (!off.every((a) => a === 'all_in')) continue;
      checked++;
      const on = new Set(seeds.map((s) => run(spec, ON, s).action));
      expect(on.size).toBe(1);
    }
    expect(checked).toBeGreaterThan(0);
  }, 300_000);
  it('B6: a shove the tournament cap turns into a raise is never folded', () => {
    for (const hand of ['K7o', 'Q8s', 'A2o', 'J9s']) {
      const stacks = { ...TABLE, 1: 84_000 };
      const spec: SpotSpec = {
        stacks,
        hero: 1,
        foldedBefore: [],
        hand,
        tournament: field(stacks, 14, 13),
      };
      for (const seed of [1, 7, 42]) {
        const a = run(spec, BASE, seed);
        const b = run(spec, ON, seed);
        expect([b.action, b.amount], hand).toEqual([a.action, a.amount]);
      }
    }
  }, 300_000);
  it('B8: the same answer on a seed twice and with Math.random replaced', () => {
    for (const hand of HANDS.slice(0, 8)) {
      const spec = bubbleSpot(hand);
      for (const seed of [1, 7, 42]) {
        const x = run(spec, ON, seed);
        const y = run(spec, ON, seed);
        const rnd = Math.random;
        Math.random = () => 0.999;
        let z;
        try {
          z = run(spec, ON, seed);
        } finally {
          Math.random = rnd;
        }
        expect([y.action, y.amount]).toEqual([x.action, x.amount]);
        expect([z.action, z.amount]).toEqual([x.action, x.amount]);
      }
    }
  }, 300_000);

  it('PAIR: with horsePreflopIsPricedNeverRolled on as well, every shove the price rejects is folded', () => {
    let folds = 0;
    for (const spec of [
      ...HANDS.map((h) => bubbleSpot(h)),
      ...HANDS.map((h) => bubbleSpot(h, 60_000)),
    ])
      for (const seed of [1, 7]) {
        const rolled = { ...BASE, horsePreflopIsPricedNeverRolled: true };
        const alone = run(spec, rolled, seed);
        const both = run(spec, { ...rolled, [OPT]: true }, seed);
        if (alone.action !== 'all_in') {
          expect([both.action, both.amount]).toEqual([alone.action, alone.amount]);
          continue;
        }
        const read = shortOpenJamPrizeOfLastDecision()!;
        expect(read).not.toBeNull();
        expect(both.action).toBe(read.folds ? 'fold' : 'all_in');
        if (read.folds) folds++;
      }
    expect(folds).toBeGreaterThan(0);
  }, 300_000);

  it('B8: the order of the field never moves the price or the answer', () => {
    for (const hand of HANDS) {
      const spec = bubbleSpot(hand);
      const { gs, hero } = buildSpot(spec);
      const read = (order: (s: number[]) => number[]) => {
        const g = structuredClone(gs) as HorseGameStateV2;
        g.tournament!.stacks = order(g.tournament!.stacks!.slice());
        return shortOpenJamPrizeRead(g, hero, {} as never)!;
      };
      const a = read((s) => s);
      let seed = 7;
      for (let k = 0; k < 6; k++) {
        const b = read((s) => {
          for (let i = s.length - 1; i > 0; i--) {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            const j = seed % (i + 1);
            [s[i], s[j]] = [s[j], s[i]];
          }
          return s;
        });
        expect(b.folds).toBe(a.folds);
        expect(Math.abs(b.fold - b.shove - (a.fold - a.shove))).toBeLessThan(1e-12);
      }
    }
  });

  it('a shove of 15 to 20 big blinds is priced; one above 20 is not', () => {
    const at = (chips: number) => {
      const stacks = { ...TABLE, 7: chips };
      const { gs, hero } = buildSpot({
        stacks,
        hero: 7,
        foldedBefore: [1, 2, 3, 4, 5, 6],
        hand: 'A2o',
        tournament: field(stacks, 14, 13),
      });
      return shortOpenJamPrizeRead(gs, hero, {} as never);
    };
    expect(at(108_000)!.folds).toBe(true);
    expect(at(126_000)).toBeNull();
  });

  it('B7: no clock population and bounded work on four real big fields', () => {
    const sample = JSON.parse(
      readFileSync(
        new URL('./aBigFieldPrizePressureWorkIsBounded.sample.json', import.meta.url),
        'utf8'
      )
    ) as { fields: Array<{ stacks: number[]; payoutPct: number[] }> };
    const builds = icmEstimatorCacheStats().builds;
    for (const f of sample.fields) {
      const before = shortOpenJamPrizeWork();
      const table = f.stacks.slice(-9);
      const read = shortStackOpenJamPrize({
        cards: cardsOf('K9o') as unknown as Card[],
        heroChips: table[8],
        heroBet: 0,
        pot: table[8] / 4,
        behind: table.slice(0, 8).map((chips, i) => ({
          chips,
          bet: i === 7 ? table[8] / 10 : 0,
          kind: i === 7 ? ('bb' as const) : ('open' as const),
        })),
        folded: [],
        otherTables: f.stacks.slice(0, -9),
        payouts: f.payoutPct,
        bigBlind: table[8] / 10,
        anteBB: 1,
        orbitChips: table[8] / 4,
        nextHandChips: 0,
        payoutWeight: 1,
      });
      expect(read).not.toBeNull();
      expect(shortOpenJamPrizeWork() - before).toBeLessThanOrEqual(3_000_000);
    }
    expect(icmEstimatorCacheStats().builds).toBe(builds);
  });

  it('B7: costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    const specs = HANDS.map((h) => bubbleSpot(h));
    const runAll = (opts: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, opts);
    };
    const cost = measureRelativeCost(runAll(ON), runAll(BASE), { warmupRounds: 3, rounds: 15 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});

/**
 * HARDENING (root cause: docs/horse-root-causes.d/short-stack-open-jam-read-no-prize-input.md). The short stack's jam was
 * mispriced because its reader took the chips alone. This law enumerates every input the priced jam must read and fails if
 * any one stops moving the price.
 */
describe('LAW: the tournament short-stack jam reads every input it needs (none can be dropped silently)', () => {
  const read = (spec: SpotSpec) => {
    const { gs, hero } = buildSpot(spec);
    return shortOpenJamPrizeRead(gs, hero, {} as never);
  };
  const edge = (spec: SpotSpec): number | null => {
    const r = read(spec);
    return r === null ? null : r.fold - r.shove;
  };
  const base = bubbleSpot('K7o', 48_000);
  const e0 = () => edge(base)!;
  const moved = (spec: SpotSpec, why: string) => {
    const e = edge(spec);
    expect(e, why).not.toBeNull();
    expect(Math.abs(e! - e0()), why).toBeGreaterThan(1e-6);
  };
  const tournament = (s: SpotSpec) => s.tournament as Record<string, unknown>;
  it('on the bubble the probe is folded, far from the money with the same table it is not', () => {
    expect(e0()).toBeGreaterThan(0);
    expect(edge(farSpot('K7o'))!).toBeLessThan(e0());
  });
  it('the ladder: places paid and the pay jumps', () => {
    const paid = structuredClone(base);
    tournament(paid).payoutPct = repositoryPayoutLadder(70);
    moved(paid, 'places paid');
    const flat = structuredClone(base);
    tournament(flat).payoutPct = PAYOUT.map(() => 100 / PAYOUT.length);
    moved(flat, 'ladder');
  });
  it('shorter stacks alive at other tables make the fold worth more', () => {
    const s = structuredClone(base);
    s.tournament = field(s.stacks!, 14, 13, [900_000, 300_000, 250_000, 410_000, 220_000]);
    moved(s, 'shorter stacks elsewhere');
    expect(edge(s)!).toBeLessThan(e0());
  });
  it('who covers whom among the players behind', () => {
    const s = structuredClone(base);
    s.stacks = { ...s.stacks!, 9: 30_000, 7: 33_000 };
    s.tournament = field(s.stacks, 14, 13);
    moved(s, 'cover');
  });
  it('the cards', () => {
    expect(edge(bubbleSpot('AA'))!).toBeLessThan(0);
    expect(edge(bubbleSpot('72o'))!).toBeGreaterThan(e0());
  });
  it('position: the players behind it, by the blinds really posted', () => {
    const s = structuredClone(base);
    s.hero = 4;
    s.foldedBefore = [1, 2, 3];
    s.stacks = { ...s.stacks!, 4: 48_000, 6: 126_232 };
    s.tournament = field(s.stacks, 14, 13);
    moved(s, 'position');
    const dead = structuredClone(base);
    dead.gs = { blindSeats: { smallBlind: null, bigBlind: 9 } };
    moved(dead, 'a dead small blind');
  });
  it('the cost of waiting: its next hand, the orbit, and a level due before the next hand', () => {
    const s = structuredClone(base);
    s.hero = 1;
    s.foldedBefore = [];
    s.stacks = { ...s.stacks!, 1: 48_000, 6: 74_332 };
    s.tournament = field(s.stacks, 14, 13);
    const now = read(s)!;
    expect([now.nextHandChips, now.orbitChips]).toEqual([12_000, 15_000]);
    expect(now.fold).toBeLessThan(now.foldFree);
    expect(read(base)!.nextHandChips).toBe(0);
    const due = structuredClone(s);
    Object.assign(tournament(due), {
      nextBlindInMin: 0.2,
      nextSmallBlind: 4000,
      nextBigBlind: 8000,
      nextAnte: 8000,
    });
    expect([read(due)!.nextHandChips, read(due)!.nextHandBigBlind]).toEqual([16_000, 8_000]);
    expect(read(due)!.fold).toBeLessThan(now.fold);
    tournament(due).nextBlindInMin = 4;
    expect(read(due)!.nextHandChips).toBe(12_000);
  });
  it('an open field, a satellite, no ante, two left, or an untrusted context is not priced', () => {
    for (const k of ['reentryOpen', 'rebuyOpen', 'lateRegistrationOpen', 'satellite']) {
      const s = structuredClone(base);
      tournament(s)[k] = true;
      expect(read(s), k).toBeNull();
    }
    expect(read({ ...base, gs: { ante: 0, bigBlindAnte: false } })).toBeNull();
    const two = structuredClone(base);
    tournament(two).playersLeft = 2;
    expect(read(two)).toBeNull();
    const s = structuredClone(base);
    Object.assign(tournament(s), { schemaVersion: 1, contextStatus: 'incomplete' });
    expect(read(s)).toBeNull();
    tournament(s).contextStatus = 'complete';
    expect(read(s)).not.toBeNull();
  });
  it('the bounty share of the award moves the price toward chips', () => {
    const s = structuredClone(base);
    Object.assign(tournament(s), {
      isBounty: true,
      prizePoolCents: 50_000,
      bountyPoolCents: 50_000,
      bountyFactor: 0.5,
    });
    moved(s, 'bounty share');
    expect(edge(s)!).toBeLessThan(e0());
  });
});

export type { HorseGameStateV2 };
