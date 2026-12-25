/**
 * LAW (PLO lead-24 worker shortcalls24, 2026-12-21; bars: lane shortcalls24/BARS.md, hashed before the wiring):
 * holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls.
 *
 * Horses' cold calls of all ins near the money lost prize value while holdemTournamentAllInCallIsPriced was on: the lone
 * first-in all in was answered by a chip chart that reads no prize and nobody behind. Where on, the call and the fold are
 * valued in prize money with the players behind, and a call that is worth less than folding becomes a fold.
 *
 * B1 prize values equal an exact recursion and an independent sample; pots are conserved; a closing call equals a hand calculation
 * B2 off is off; only call or re-raise -> fold; every change carries its receipt; where it stands aside
 * B6 the owner's rulings and no identity
 * B7 cost; no clock population
 * B8 one answer whatever the seed, Math.random or the order of the field
 * HARDENING: every input the price needs moves it, and the lone first-in all in is priced at all
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_IN_CALL_PRIZE_BIG_STACK_BB,
  ALL_IN_CALL_PRIZE_SHORT_ALL_IN_BB,
  HorseLogic,
  allInCallPrizeOfLastDecision,
  holdemAllInCallPrize,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { icmEstimatorCacheStats } from './IcmModel.js';
import { PrizeValue } from './HorseHoldemTournamentShortStackOpenJamPrize.js';
import {
  ALL_IN_CALL_WAITING_FULL_BB,
  ALL_IN_CALL_WAITING_NONE_BB,
  ALL_IN_CALL_WAITING_SHARE,
  allInAnswerRate,
  priceAllInCallOnPrize,
  type AllInCallSpot,
} from './HorseHoldemTournamentAllInCallPrize.js';
import { jamByRoleKey, jamByRoleRange } from './HorseHoldemTournamentExactHead.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import { ALL_IN_ANSWER_RATES } from './HorseHoldemTournamentAllInAnswers.data.js';
import {
  BOUNTY_FREEZEOUT,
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
import { SETTLE_NEAR_LIMIT, unsettledCostMessage } from '../testing/settledCost.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import {
  KNOCKOUT_HEAD_OWNER_OPTIONS,
  KNOCKOUT_HEAD_OWNERS_OFF,
} from './testing/knockoutHeadSwitchStates.js';

const OPT = 'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls';
const RECEIPT = 'holdem_tournament_all_in_call_prize';
const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./ABountyOnlyEventKeepsTheReferenceAction.fixture.json', import.meta.url),
    'utf8'
  )
);
const BB = 6000;
const PAYOUT = repositoryPayoutLadder(86);
let BASE: Record<string, unknown> = {};
let ON: Record<string, unknown> = {};
beforeAll(async () => {
  enableBrainTelemetry();
  // The production switch snapshot, with the four knockout head owners stated off by the law (never read from the live
  // file: testing/knockoutHeadSwitchStates.ts). With any of them on this option stands aside in a knockout event; B2
  // states that arm for each of the four.
  BASE = {
    ...(await productionDecideOpts()),
    ...KNOCKOUT_HEAD_OWNERS_OFF,
    telemetry: true,
    observeMind: false,
  };
  ON = { ...BASE, [OPT]: true };
});

const TABLE: Record<number, number> = {
  1: 74_000,
  2: 69_000,
  3: 310_000,
  4: 126_000,
  5: 124_000,
  6: 48_000,
  7: 60_000,
  8: 90_000,
  9: 160_000,
};
const REMOTE = [900_000, 30_000, 25_000, 41_000, 22_000];
function field(
  stacks: Record<number, number>,
  extra: Record<string, unknown> = {},
  remote: number[] = REMOTE
) {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
  const left = Object.keys(stacks).length + remote.length;
  return {
    ...NO_BOUNTY,
    playersLeft: left,
    spotsPaid: 13,
    inMoney: false,
    finalTable: false,
    nearBubble: true,
    payoutPct: PAYOUT,
    stacks: [...Object.values(stacks), ...remote].sort((a, b) => b - a),
    stackByUser: byUser,
    contextStatus: 'complete',
    ...extra,
  };
}
/** Seat 6 (8 bb) is first in, all in, on the bubble (14 left, 13 paid); the Horse is on the button with both blinds behind. */
const buttonSpot = (
  hand: string,
  over: Record<number, number> = {},
  extra: Record<string, unknown> = {}
): SpotSpec => {
  const stacks = { ...TABLE, ...over };
  return { stacks, hero: 7, hand, jammer: 6, tournament: field(stacks, extra) };
};
/** The same all in with the Horse in the big blind, everybody else folded. */
const closingSpot = (
  hand: string,
  over: Record<number, number> = {},
  extra: Record<string, unknown> = {}
): SpotSpec => {
  const stacks = { ...TABLE, 9: 60_000, ...over };
  return {
    stacks,
    hero: 9,
    hand,
    jammer: 6,
    foldedAfterJam: [7, 8],
    tournament: field(stacks, extra),
  };
};

function run(spec: SpotSpec, opts: Record<string, unknown>, seed = 1) {
  const { gs, hero } = buildSpot(spec);
  seedFastRandom(seed);
  HorseMind.reset();
  drainFires();
  const d = HorseLogic.decide(
    hero,
    gs,
    FIXTURE.style as never,
    FIXTURE.mods as never,
    opts as never
  ) as { action: string; amount?: number };
  const note = allInCallPrizeOfLastDecision();
  const fires = drainFires().map((f) => f.feature);
  return { action: d.action, amount: d.amount ?? null, fires, note, next: fastRandom() };
}
const price = (spec: SpotSpec) => {
  const { gs, hero } = buildSpot(spec);
  return holdemAllInCallPrize(hero, gs, BASE as never);
};
const gap = (spec: SpotSpec): number => {
  const p = price(spec);
  if (p === null || p === 'unpriced') throw new Error(`not priced: ${p}`);
  return p.call - p.fold;
};
const HANDS = [
  'AA',
  'QQ',
  '99',
  '66',
  '44',
  '22',
  'AKo',
  'AJo',
  'ATs',
  'A9o',
  'A7s',
  'A5o',
  'KQs',
  'KJo',
  'KTs',
  'QJs',
  'JTs',
  '72o',
];

/** Exact Malmuth-Harville by recursion, written here: not the engine's. */
function exact(stacks: number[], payouts: number[], hero: number): number {
  const live = stacks.map((_, i) => i).filter((i) => stacks[i] > 0);
  if (!live.includes(hero)) return payouts[live.length] ?? 0;
  const memo = new Map<number, number>();
  const rec = (mask: number, place: number): number => {
    const known = memo.get(mask);
    if (known !== undefined) return known;
    let total = 0;
    live.forEach((i, j) => (total += mask & (1 << j) ? 0 : stacks[i]));
    let v = 0;
    live.forEach((i, j) => {
      if (mask & (1 << j)) return;
      v +=
        (stacks[i] / total) *
        (i === hero ? (payouts[place] ?? 0) : rec(mask | (1 << j), place + 1));
    });
    memo.set(mask, v);
    return v;
  };
  return rec(0, 0);
}
/** the engine's figure for the same field, split into fixed players and players of the hand */
function engineEquity(stacks: number[], payouts: number[], hero: number, inHand: number): number {
  const rest = stacks.filter((_, i) => i !== hero);
  const live = stacks.filter((x) => x > 0);
  const mean = live.reduce((a, b) => a + b, 0) / live.length;
  const f = new PrizeValue(rest.slice(inHand), payouts, inHand, mean);
  return f.of(stacks[hero], rest.slice(0, inHand));
}
/** the waiting share at a stack of `bb` big blinds */
const waitingOf = (bb: number) =>
  ALL_IN_CALL_WAITING_SHARE *
  Math.max(
    0,
    Math.min(
      1,
      (ALL_IN_CALL_WAITING_NONE_BB - bb) /
        (ALL_IN_CALL_WAITING_NONE_BB - ALL_IN_CALL_WAITING_FULL_BB)
    )
  );

describe('LAW: a call of an all in is priced on prize value with the players still behind', () => {
  it('ships dark, with its per-hand rule receipt and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[`${RECEIPT}_fold`]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentAllInCallIsPricedOnPrizeAndOverCalls.law.test.ts'
    );
  });

  it('B1: the prize value equals an exact recursion on small fields, whatever the stacks and the ladder', () => {
    const probes: Array<[number[], number[]]> = [
      [
        [40, 120, 95, 60, 30, 210, 70, 55],
        [40, 25, 15, 10, 6, 4],
      ],
      [
        [3, 300, 140, 60, 22, 75],
        [50, 30, 20],
      ],
      [
        [12, 50, 33],
        [65, 35],
      ],
      [
        [500, 5, 5, 5, 5],
        [30, 30, 20, 20],
      ],
      [
        [10, 10, 10, 10],
        [25, 25, 25, 25],
      ],
    ];
    for (const [stacks, payouts] of probes)
      for (let hero = 0; hero < stacks.length; hero++)
        for (const inHand of [0, 1, 2])
          expect(
            Math.abs(engineEquity(stacks, payouts, hero, inHand) - exact(stacks, payouts, hero)),
            `${stacks} hero ${hero}`
          ).toBeLessThanOrEqual(0.1); // 1e-3 of a ladder that sums to 100
    // a bust finishes behind everyone still alive
    expect(engineEquity([0, 30, 20], [50, 30, 20], 0, 1)).toBe(20);
    expect(engineEquity([0, 30, 20], [70, 30], 0, 1)).toBe(0);
  });

  it('B1: on a 300-player field it matches an independent sample within its 99.9% error', () => {
    const stacks = Array.from({ length: 300 }, (_, i) => 20 + ((i * 7919) % 180));
    const payouts = repositoryPayoutLadder(450).slice(0, 45);
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) + 0.5) / 2147483648;
    const T = 20_000;
    let sum = 0;
    let sq = 0;
    for (let t = 0; t < T; t++) {
      const mine = -Math.log(rnd()) / stacks[0];
      let place = 0;
      for (let i = 1; i < 300; i++) if (-Math.log(rnd()) / stacks[i] < mine) place++;
      const x = payouts[place] ?? 0;
      sum += x;
      sq += x * x;
    }
    const mean = sum / T;
    const se = Math.sqrt((sq / T - mean * mean) / T);
    expect(Math.abs(engineEquity(stacks, payouts, 0, 4) - mean)).toBeLessThanOrEqual(3.3 * se);
  });

  const small = (over: Partial<AllInCallSpot> = {}): AllInCallSpot => ({
    hero: cardsOf('AJo') as never,
    heroTotal: 100,
    heroBet: 0,
    level: 80,
    pot: 80 + 15 + 10,
    bigBlind: 10,
    orbitChips: 25,
    kind: 'first',
    inPot: [{ total: 80, bet: 80, role: 'open', jam: { role: 'open', depthBB: 8, behind: 3 } }],
    behind: [],
    field: [150, 60, 45, 300],
    payouts: [50, 30, 20],
    bountyPerChip: 0,
    ...over,
  });

  it('B1: a call that closes the action equals a hand calculation', () => {
    const s = small();
    const p = priceAllInCallOnPrize(s)!;
    const range = jamByRoleRange(jamByRoleKey('open', 8, 3)!)!;
    const e = equityVsRange(s.hero, range)!;
    // no waiting cost at these depths would hide an error, so the same reading is applied on both sides
    const v = (mine: number, theirs: number) => {
      const w = waitingOf(mine / 10);
      const at = (x: number) => exact([x, theirs, ...s.field], [...s.payouts], 0);
      return mine > 0 ? at(mine) - w * (at(mine) - at(Math.max(mine - 25, mine * 0.02))) : at(0);
    };
    expect(p.equity).toBeCloseTo(e, 12);
    expect(p.overCalled).toBe(0);
    expect(p.call).toBeCloseTo(e * v(20 + 80 + 105, 0) + (1 - e) * v(20, 185), 1);
    expect(p.fold).toBeCloseTo(v(100, 105), 1);
  });

  it('B1: every pot is conserved: with one prize the value of a call is its expected share of the chips', () => {
    // one prize: the prize value of a stack is its share of all chips, so a chip lost or made up anywhere shows
    const range = jamByRoleRange(jamByRoleKey('open', 8, 3)!)!;
    const e = equityVsRange(cardsOf('AJo') as never, range)!;
    const wait = (x: number) => x - waitingOf(x / 10) * (x - Math.max(x - 25, x * 0.02));
    const s = small({ payouts: [100] });
    const total = 100 + 80 + 25 + 555;
    const p = priceAllInCallOnPrize(s)!;
    expect(p.call).toBeCloseTo((100 * (e * wait(205) + (1 - e) * wait(20))) / total, 1);
    expect(p.fold).toBeCloseTo((100 * wait(100)) / total, 1);
    // side pots: a short all in, a covering caller behind him, the Horse shorter than the caller; deep blinds (no waiting)
    for (const heroTotal of [60, 90, 200]) {
      const m = small({
        payouts: [100],
        bigBlind: 1,
        orbitChips: 0,
        heroTotal,
        level: 90,
        pot: 40 + 90 + 20,
        inPot: [
          { total: 90, bet: 90, role: 'open', jam: { role: 'open', depthBB: 90, behind: 3 } },
          { total: 40, bet: 40, role: 'open', jam: null },
        ],
      });
      const q = priceAllInCallOnPrize(m)!;
      const chips = heroTotal + 130 + 20 + 555;
      const put = Math.min(heroTotal, 90);
      // the Horse's chips lie between losing everything it put in and winning everything it can reach
      expect(q.call).toBeGreaterThan((100 * (heroTotal - put)) / chips);
      expect(q.call).toBeLessThan((100 * (heroTotal + 40 + put + 20)) / chips);
      expect(q.fold).toBeCloseTo((100 * heroTotal) / chips, 1);
    }
  });

  it('B1: with players behind the call is the mixture over who over-calls, at the measured rates', () => {
    const behind = [{ total: 200, bet: 10, role: 'bb' as const }];
    const s = small({ behind, pot: 105, orbitChips: 0 });
    const p = priceAllInCallOnPrize(s)!;
    const r = allInAnswerRate(1, 'first', 'bb', 7, 19).rate;
    expect(p.overCalled).toBeCloseTo(r, 12);
    // folding: the big blind may fight the all in without the Horse, and one of the two then leaves the field or shrinks
    expect(p.fold).not.toBeCloseTo(priceAllInCallOnPrize(small({ orbitChips: 0 }))!.fold, 6);
    // more players behind who can over-call never raise the value of the call
    const more = priceAllInCallOnPrize(
      small({
        orbitChips: 0,
        behind: [{ total: 200, bet: 0, role: 'open' }, ...behind],
        field: [150, 60, 45, 100],
      })
    )!;
    expect(more.overCalled).toBeGreaterThan(p.overCalled);
  });

  it('B2: off is off; on, only chips put in against the all in become a fold, with its receipt; the global stream is not touched', () => {
    let changed = 0;
    let kept = 0;
    for (const spec of [
      ...HANDS.map((h) => buttonSpot(h)),
      ...HANDS.map((h) => closingSpot(h)),
      ...HANDS.map((h) => buttonSpot(h, { 7: 40_000 })),
    ])
      for (const seed of [1, 7, 42]) {
        const absent = run(spec, BASE, seed);
        const off = run(spec, { ...BASE, [OPT]: false }, seed);
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
        const on = run(spec, ON, seed);
        expect(on.next).toBe(off.next);
        if (on.action !== off.action) {
          changed++;
          expect(['call', 'raise', 'all_in']).toContain(off.action);
          expect(on.action).toBe('fold');
          expect(on.note?.changed).toBe(true);
          expect(on.fires).toContain(`${RECEIPT}_fold`);
        } else {
          expect(on.amount).toBe(off.amount);
          expect(on.fires).not.toContain(`${RECEIPT}_fold`);
          if (on.note?.status === 'priced') kept++;
        }
      }
    expect(changed).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
  }, 300_000);

  it('B2: it is not blanket: aces call on the bubble, and the same hand folds or calls by its price', () => {
    for (const spot of [buttonSpot, closingSpot]) {
      expect(run(spot('AA'), ON).action).not.toBe('fold');
      expect(gap(spot('AA'))).toBeGreaterThan(gap(spot('A9o')));
      expect(gap(spot('A9o'))).toBeGreaterThan(gap(spot('72o')));
    }
  });

  it('B2: where it stands aside', () => {
    expect(price(buttonSpot('AJo'))).not.toBeNull();
    expect(price(buttonSpot('AJo', {}, { satellite: true }))).toBeNull();
    for (const open of ['reentryOpen', 'rebuyOpen', 'lateRegistrationOpen'])
      expect(price(buttonSpot('AJo', {}, { [open]: true })), open).toBeNull();
    // untrusted context
    expect(
      price(buttonSpot('AJo', {}, { schemaVersion: 1, contextStatus: 'incomplete' }))
    ).toBeNull();
    // deeper than the live price reads
    expect(price(buttonSpot('AJo', { 6: 200_000, 7: 220_000 }))).toBeNull();
    // the Horse has already raised: the re-raise option's spot
    const own = buildSpot(buttonSpot('AJo'));
    own.gs.actionHistory!.splice(5, 0, {
      ...own.gs.actionHistory![0],
      seat: 7,
      userId: uid(7),
      action: 'raise',
      amount: 13_000,
    } as never);
    expect(holdemAllInCallPrize(own.hero, own.gs, BASE as never)).toBeNull();
    // a knockout event: a covered all in carries a head (the bounty options' spot); one who covers the Horse is priced
    const heads = { ...BOUNTY_FREEZEOUT };
    expect(price(buttonSpot('AJo', {}, heads))).toBeNull();
    const covered = price(buttonSpot('AJo', { 7: 40_000 }, heads));
    expect(covered === null || covered === 'unpriced').toBe(false);
    // a mystery event: before its chests open the whole bounty pool is in play, once they are gone none of it
    const mystery = (mysteryBountyStage: string, bountyPoolCents: number) =>
      price(
        buttonSpot('AJo', { 7: 40_000 }, {
          ...heads,
          isPko: false,
          isBounty: true,
          isMysteryBounty: true,
          mysteryBountyStage,
          mysteryChestsLeft: 0,
          mysteryMeanCents: 0,
          prizePoolCents: 100_000,
          bountyPoolCents,
        } as never)
      ) as { call: number; fold: number };
    const gone = mystery('complete', 100_000);
    const waiting = mystery('pending', 100_000);
    expect(gone.fold).toBeGreaterThan(0);
    expect(waiting.fold).toBeGreaterThan(gone.fold);
    expect(mystery('pending', 0).fold).toBeCloseTo(gone.fold, 9);
    const { gs, hero } = buildSpot(buttonSpot('AJo', { 7: 40_000 }, heads));
    // the same covered call with every head owner off is priced; with any one of them on, the bounty options own the
    // knockout event and this option stands aside (holdemBountyPriceOptionOn)
    const ownersOff = holdemAllInCallPrize(hero, gs, BASE as never);
    expect(ownersOff === null || ownersOff === 'unpriced').toBe(false);
    for (const owner of KNOCKOUT_HEAD_OWNER_OPTIONS)
      expect(holdemAllInCallPrize(hero, gs, { ...BASE, [owner]: true } as never), owner).toBeNull();
    // outside a knockout event a head owner changes nothing here
    const regular = buildSpot(buttonSpot('AJo', { 7: 40_000 }));
    const regularOff = holdemAllInCallPrize(regular.hero, regular.gs, BASE as never);
    expect(regularOff === null || regularOff === 'unpriced').toBe(false);
    for (const owner of KNOCKOUT_HEAD_OWNER_OPTIONS)
      expect(
        holdemAllInCallPrize(regular.hero, regular.gs, { ...BASE, [owner]: true } as never),
        owner
      ).toEqual(regularOff);
  });

  it('B6: rulings: 20+ bb always calls an all in of under 3 bb, and is never made to fold to one of 8 bb or less', () => {
    expect(ALL_IN_CALL_PRIZE_BIG_STACK_BB).toBe(20);
    expect(ALL_IN_CALL_PRIZE_SHORT_ALL_IN_BB).toBe(8);
    for (const hand of ['72o', '83o', 'T2o', 'J4o', '95o', 'K3o', 'A4o'])
      for (const jam of [15_000, 17_000, 30_000, 48_000])
        for (const seed of [1, 7]) {
          for (const spec of [
            closingSpot(hand, { 6: jam, 9: 150_000 }),
            buttonSpot(hand, { 6: jam, 7: 125_000 }),
          ]) {
            const a = run(spec, BASE, seed);
            const b = run(spec, ON, seed);
            expect([b.action, b.amount], `${hand} ${jam}`).toEqual([a.action, a.amount]);
            if (jam < 3 * BB) expect(b.action, `${hand} ${jam}`).not.toBe('fold');
          }
        }
  }, 300_000);

  it('B6: who is a person changes nothing', () => {
    for (const hand of ['AJo', '66', 'KQs']) {
      const a = buildSpot(buttonSpot(hand));
      const b = buildSpot(buttonSpot(hand));
      for (const p of b.gs.players) (p as { is_horse?: boolean }).is_horse = p.seat === 7;
      (b.gs as { humanUserIds?: string[] }).humanUserIds = b.gs.players
        .filter((p) => p.seat !== 7)
        .map((p) => p.user_id);
      expect(holdemAllInCallPrize(b.hero, b.gs, BASE as never)).toEqual(
        holdemAllInCallPrize(a.hero, a.gs, BASE as never)
      );
    }
  });

  it('B7: no clock population is built, and the work of one price is bounded on a big field', () => {
    const before = icmEstimatorCacheStats().builds;
    const sample = JSON.parse(
      readFileSync(
        new URL('./aBigFieldPrizePressureWorkIsBounded.sample.json', import.meta.url),
        'utf8'
      )
    ) as { fields: Array<{ playersLeft: number; payoutPct: number[]; stacks: number[] }> };
    expect(sample.fields.map((f) => f.playersLeft)).toEqual([102, 289, 505, 801]);
    for (const f of sample.fields) {
      const [heroTotal, jam, a, b, c, d, e, ...rest] = f.stacks;
      const bb = [...f.stacks].sort((x, y) => x - y)[Math.floor(f.stacks.length / 2)] / 20;
      const level = Math.min(jam, 10 * bb);
      const p = priceAllInCallOnPrize({
        hero: cardsOf('AJo') as never,
        heroTotal,
        heroBet: 0,
        level,
        pot: level + 2.5 * bb,
        bigBlind: bb,
        orbitChips: 2.5 * bb,
        kind: 'first',
        inPot: [
          { total: level, bet: level, role: 'open', jam: { role: 'open', depthBB: 10, behind: 6 } },
        ],
        behind: [
          { total: a, bet: 0, role: 'open' },
          { total: b, bet: 0, role: 'open' },
          { total: c, bet: 0, role: 'open' },
          { total: d, bet: bb / 2, role: 'sb' },
          { total: e, bet: bb, role: 'bb' },
        ],
        field: rest,
        payouts: f.payoutPct,
        bountyPerChip: 0,
      })!;
      expect(p.work, `${f.playersLeft} left`).toBeLessThanOrEqual(6_000_000);
    }
    expect(icmEstimatorCacheStats().builds).toBe(before);
  });

  /**
   * The cost of a decision against the option-off decision, hand by hand: every hand is timed alternately on and off after its
   * own warm-up, the fastest run of each side is kept, and the hands are added up. One hand takes about 0.4 ms, so a stall of
   * the machine spoils one run of one hand. The whole list timed as one 8 ms block read 1.19 to 1.73 on the same code.
   */
  const costOf = (subject: (spec: SpotSpec, hand: string) => unknown): number => {
    let on = 0;
    let off = 0;
    for (const hand of HANDS) {
      const spec = buttonSpot(hand);
      const cost = measureRelativeCost(
        () => subject(spec, hand),
        () => run(spec, BASE),
        { warmupRounds: 5, rounds: 40, settle: SETTLE_NEAR_LIMIT }
      );
      expect(cost.settled, `${hand}: ${unsettledCostMessage(cost)}`).toBe(true);
      on += cost.subjectMs;
      off += cost.referenceMs;
    }
    console.info(
      `[aHoldemTournamentAllInCallIsPricedOnPrizeAndOverCalls] every hand settled: ratio ${(on / off).toFixed(3)}`
    );
    return on / off;
  };

  it('B7: costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    expect(costOf((spec) => run(spec, ON))).toBeLessThanOrEqual(1.5);
  }, 300_000);

  // mergetrain26 2026-12-22: the second mutant priced three times and read 1.66 to 1.68 on the lane Mac but 1.454 on a
  // hosted runner (one more price costs about 0.22 of a decision here, about 0.12 there), so the law failed on the
  // measurement's own machine and not on the code. Seven prices read 2.5 here and stay clear of the limit there. The
  // limit itself (1.5, the law above) is not touched.
  it('B7: the measurement sees a cost that grows: a decision that is made twice, or prices seven times, is over the limit', () => {
    expect(
      costOf((spec) => {
        run(spec, ON);
        run(spec, ON);
      })
    ).toBeGreaterThan(1.5);
    const built = new Map(HANDS.map((hand) => [hand, buildSpot(buttonSpot(hand))]));
    expect(
      costOf((spec, hand) => {
        run(spec, ON);
        const { gs, hero } = built.get(hand)!;
        for (let i = 0; i < 6; i++) holdemAllInCallPrize(hero, gs, BASE as never);
      })
    ).toBeGreaterThan(1.5);
  }, 300_000);

  it('PrizeValue.at is PrizeValue.of whatever outcomes were asked before it', () => {
    const payouts = repositoryPayoutLadder(120).slice(0, 18);
    const others = Array.from({ length: 90 }, (_, i) => 15 + ((i * 7919) % 260));
    const field = new PrizeValue(others, payouts, 4, 120);
    const total = payouts.reduce((a, b) => a + b, 0);
    for (const table of [
      [90, 160, 48, 12],
      [90, 160, 48],
      [90, 160],
      [90, 160, 0, 200],
      [],
      [48, 90, 160, 12],
    ])
      for (const hero of [60, 0.3, 240, 0, 12])
        expect(
          Math.abs(field.at(hero, table) - new PrizeValue(others, payouts, 4, 120).of(hero, table)),
          `${hero} beside ${table}`
        ).toBeLessThanOrEqual(1e-12 * total);
    expect(() => field.at(60, [1, 2, 3, 4, 5])).toThrow();
  });

  it('B8: one price whatever the seed, Math.random or the order of the field', () => {
    for (const hand of HANDS.slice(3, 14)) {
      const spec = buttonSpot(hand);
      const first = price(spec);
      const rnd = Math.random;
      Math.random = () => 0.999;
      try {
        expect(price(spec)).toEqual(first);
      } finally {
        Math.random = rnd;
      }
      for (let k = 0; k < 6; k++) {
        const s = structuredClone(spec);
        const t = s.tournament as { stacks: number[] };
        // a deterministic shuffle of the field vector
        t.stacks = t.stacks
          .map((v, i) => [v, (i * 7919 + k * 104_729) % 101] as const)
          .sort((a, b) => a[1] - b[1])
          .map((x) => x[0]);
        const again = price(s);
        expect(again).toEqual(first);
      }
      const seeds = [1, 2, 3, 7, 42];
      if (new Set(seeds.map((x) => run(spec, BASE, x).action)).size === 1)
        expect(new Set(seeds.map((x) => run(spec, ON, x).action)).size).toBe(1);
    }
  }, 300_000);
});

/**
 * HARDENING (docs/horse-root-causes.d/the-all-in-call-price-read-no-prize-and-no-over-callers.md). The leak was an option
 * that was on and priced, yet read nothing at the spot that lost: the lone first-in all in went to a chip chart and the
 * price stood aside. These laws fail if that spot is ever unpriced again, or if any input stops moving the price.
 */
describe('LAW: the all-in call price reads every input it needs', () => {
  const g0 = gap(buttonSpot('AJo'));
  const moves = (spec: SpotSpec, why: string) =>
    expect(Math.abs(gap(spec) - g0), why).toBeGreaterThan(1e-4);
  it('the lone first-in all in, the re-jam and the all in with callers are all priced', () => {
    for (const spec of [buttonSpot('AJo'), closingSpot('AJo')]) {
      const p = price(spec);
      expect(p === null || p === 'unpriced').toBe(false);
    }
    // a raise, then an all in over it: the raiser is still behind the Horse
    const { gs, hero } = buildSpot(buttonSpot('AJo'));
    const raiser = gs.players.find((p) => p.seat === 5)!;
    raiser.is_folded = false;
    raiser.stack -= 13_000;
    raiser.bet = 13_000;
    gs.pot = (gs.pot ?? 0) + 13_000;
    const i = gs.actionHistory!.findIndex((a) => a.seat === 5);
    gs.actionHistory![i] = { ...gs.actionHistory![i], action: 'raise', amount: 13_000 } as never;
    const over = holdemAllInCallPrize(hero, gs, BASE as never);
    expect(over === null || over === 'unpriced').toBe(false);
    expect((over as { overCalled: number }).overCalled).toBeGreaterThan(
      (price(buttonSpot('AJo')) as { overCalled: number }).overCalled
    );
  });
  it('places paid, the ladder and the stacks at other tables', () => {
    moves(buttonSpot('AJo', {}, { payoutPct: repositoryPayoutLadder(60) }), 'places paid');
    moves(buttonSpot('AJo', {}, { payoutPct: PAYOUT.map(() => 100 / 13) }), 'ladder');
    const s = buttonSpot('AJo');
    s.tournament = field(s.stacks!, {}, [900_000, 300_000, 250_000, 410_000, 220_000]);
    moves(s, 'stacks elsewhere');
  });
  it('the players behind: how many, how deep, and that a deeper pot of them costs the call', () => {
    const nobody = { ...buttonSpot('AJo'), foldedAfterJam: [8, 9] };
    expect(gap(nobody)).toBeGreaterThan(g0);
    moves(buttonSpot('AJo', { 8: 9_000 }), 'a short player behind');
  });
  it('cover, the all in, the depth and the cost of waiting', () => {
    moves(buttonSpot('AJo', { 7: 40_000 }), 'covered');
    moves(buttonSpot('AJo', { 6: 36_000 }), 'size of the all in');
    const { gs, hero } = buildSpot(buttonSpot('AJo'));
    gs.ante = 0;
    const p = holdemAllInCallPrize(hero, gs, BASE as never) as { call: number; fold: number };
    expect(Math.abs(p.call - p.fold - g0)).toBeGreaterThan(1e-5);
  });
  it('the measured answers: a called all in is called again (no cell of the table is a guess)', () => {
    for (const [k, c] of Object.entries(ALL_IN_ANSWER_RATES)) {
      expect(c.rate, k).toBeGreaterThanOrEqual(0);
      expect(c.rate, k).toBeLessThanOrEqual(1);
      expect(c.players, k).toBeGreaterThanOrEqual(30);
    }
    for (const role of ['open', 'sb', 'bb', 'raiser', 'caller'] as const)
      for (const nc of [0, 1, 2])
        for (const kind of ['first', 'over'] as const)
          for (const add of [1, 4, 8, 12, 20, 40])
            expect(allInAnswerRate(nc, kind, role, add, add * 2).rate).toBeGreaterThanOrEqual(0);
  });
});
