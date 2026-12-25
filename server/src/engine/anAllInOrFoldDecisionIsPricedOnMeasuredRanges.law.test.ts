/**
 * LAW (aof24, PLO lead-24, 2026-12-22): holdemAllInOrFoldIsPricedOnMeasuredRanges prices every All-In-Or-Fold decision, at every depth.
 *
 * Root cause: docs/horse-root-causes.d/all-in-or-fold-had-one-bar-and-no-price.md. The format was one fixed strength bar with no range
 * (HorsePreflop.ts) and the priced all-in call stopped at 25 big blinds, so a Horse folded KK, QQ and AK at 20 to 40 big blinds and
 * folded winners to two all-ins, while it called short ones too loosely. This law fails if the price stops matching an independent
 * calculation, stops reading any input it needs, leaves a depth without a price, moves in one direction only, or touches another table.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom, variantInfo } from './HorseEval.js';
import {
  allInOrFoldOfLastDecision,
  allInOrFoldPriceRead,
  HorseLogic,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  OPTION_SWITCH_NAMES,
  OPTION_SWITCH_OFF_ONLY_NAMES,
  OPTION_SWITCH_ON_OFF_NAMES,
  OPTION_SWITCH_ON_SHADOW_NAMES,
  OPTION_SWITCH_REGISTRY,
  OPTION_SWITCH_SHADOW_NAMES,
  optionSwitchArmFrom,
  optionSwitchArmStrict,
  optionSwitchDecisionOpts,
  optionSwitchOffOnly,
  optionSwitchShadowFlip,
  optionSwitchShadowOptions,
  optionSwitchStatesFrom,
  optionSwitchStatesOf,
} from './HorseOptionSwitch.js';
import {
  OPTION_SWITCH_APPROVED_UNLOCKS,
  OPTION_SWITCH_MIGRATIONS_DIR,
  optionSwitchRowStates,
  optionSwitchWhitelistFromMigrations,
} from './HorseOptionSwitchMigrationLists.js';

import {
  ALL_IN_OR_FOLD_CLOSE_BB,
  ALL_IN_OR_FOLD_ENTRY_LOSS_WEIGHT,
  ALL_IN_OR_FOLD_MEASURED,
  ALL_IN_OR_FOLD_MIN_PLAYERS,
  ALL_IN_OR_FOLD_SOLVED,
  aofAllInValue,
  aofCellIndex,
  aofClassIndex,
  aofPrice,
  aofShare,
  type AofSpot,
} from './HorseAllInOrFoldPrice.js';
import { holdemExactClassPair } from './HorseHoldemPreflopExactEquity.js';
import { HOLDEM_PREFLOP_EXACT_EQUITY_BOARDS } from './HorseHoldemPreflopExactEquity.data.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import type { Card, SeatPlayer } from '../types.js';

const OPT = 'holdemAllInOrFoldIsPricedOnMeasuredRanges';
let BASE: Record<string, unknown> = {};
beforeAll(async () => {
  enableBrainTelemetry();
  BASE = { ...(await productionDecideOpts()), telemetry: true, observeMind: false };
});

const card = (rank: string, suit: string): Card => ({ rank, suit }) as Card;
const cardsOf = (cls: string): Card[] =>
  cls.endsWith('s')
    ? [card(cls[0]!, 'spades'), card(cls[1]!, 'spades')]
    : [card(cls[0]!, 'spades'), card(cls[1]!, 'hearts')];

interface Table {
  /** chips before the hand by seat; the button is seat 1 (seats in order), then the small and the big blind */
  stacks: number[];
  /** the answers so far from the first seat to act, 'f' or 'a' */
  before?: string;
  hand: string;
  bb?: number;
  /** the first three levels have no ante */
  noAnte?: boolean;
  tournament?: Record<string, unknown>;
  state?: Record<string, unknown>;
}
/** Nine-handed or fewer: seat 1 button, 2 small blind, 3 big blind, 4 first to act. */
function table(t: Table): { gs: HorseGameStateV2; hero: SeatPlayer } {
  const bb = t.bb ?? 100;
  const n = t.stacks.length;
  const ante = t.noAnte ? 0 : bb;
  const players = t.stacks.map((chips, i) => {
    const live = n === 2 ? (i === 0 ? bb / 2 : bb) : i === 1 ? bb / 2 : i === 2 ? bb : 0;
    const dead = (n === 2 ? i === 1 : i === 2) ? Math.min(ante, Math.max(0, chips - live)) : 0;
    const bet = Math.min(live, chips);
    return {
      seat: i + 1,
      user_id: `u${i + 1}`,
      username: `p${i + 1}`,
      stack: chips - bet - dead,
      bet,
      totalInvested: bet + dead,
      deadInvested: dead,
      cards: [] as Card[],
      is_folded: false,
      is_all_in: chips - bet - dead <= 0,
      is_sitting_out: false,
      is_horse: true,
      is_dealer: i === 0,
    } as unknown as SeatPlayer;
  });
  const order = Array.from({ length: n }, (_, k) => (n === 2 ? k : (k + 3) % n));
  const history: Record<string, unknown>[] = [];
  let currentBet = bb;
  const acts = [...(t.before ?? '')];
  acts.forEach((a, k) => {
    const p = players[order[k]!]!;
    if (a === 'f') p.is_folded = true;
    else {
      (p as { totalInvested: number }).totalInvested += p.stack;
      p.bet += p.stack;
      p.stack = 0;
      p.is_all_in = true;
      currentBet = Math.max(currentBet, p.bet);
    }
    history.push({
      seat: p.seat,
      userId: p.user_id,
      action: a === 'f' ? 'fold' : 'all_in',
      amount: a === 'f' ? 0 : p.bet,
      stage: 'preflop',
      timestamp: k + 1,
    });
  });
  const hero = players[order[acts.length]!]!;
  const pot = players.reduce(
    (s, p) => s + ((p as { totalInvested?: number }).totalInvested ?? 0),
    0
  );
  const gs = {
    players,
    dealtSeatIds: players.map((p) => p.seat),
    blindSeats: n === 2 ? { smallBlind: 1, bigBlind: 2 } : { smallBlind: 2, bigBlind: 3 },
    dealerSeat: 1,
    heroSeat: hero.seat,
    currentPlayerSeat: hero.seat,
    communityCards: [],
    pot,
    currentBet,
    minRaise: bb,
    lastRaise: bb,
    stage: 'preflop',
    gameVariant: 'nlh',
    smallBlind: bb / 2,
    bigBlind: bb,
    toCall: Math.max(0, currentBet - hero.bet),
    legalActions: currentBet > hero.bet ? ['fold', 'all_in'] : ['check', 'all_in'],
    actionHistory: history,
    gameMode: 'tournament',
    format: 'mtt',
    ante,
    bigBlindAnte: true,
    allInOrFold: true,
    boardCount: 1,
    tournament: {
      schemaVersion: 1,
      contextStatus: 'complete',
      contextIssues: [],
      playersLeft: 400,
      spotsPaid: 70,
      entrants: 470,
      rebuyOpen: true,
      payoutPct: [14, 8, 6, 5, 4, 3],
      ...t.tournament,
    },
    ...t.state,
  } as unknown as HorseGameStateV2;
  return { gs, hero: { ...hero, cards: cardsOf(t.hand) } as SeatPlayer };
}
const read = (t: Table) => {
  const { gs, hero } = table(t);
  return allInOrFoldPriceRead(gs, hero, variantInfo('nlh'));
};
function decide(t: Table, on: boolean | undefined, seed = 1) {
  const { gs, hero } = table(t);
  seedFastRandom(seed);
  HorseMind.reset();
  drainFires();
  const d = HorseLogic.decide(
    hero,
    gs,
    'balanced' as never,
    {} as never,
    {
      ...BASE,
      ...(on === undefined ? {} : { [OPT]: on }),
    } as never
  ) as { action: string; amount?: number };
  const fires = Object.fromEntries(drainFires().map((r) => [r.feature, r.fires]));
  HorseMind.setDecisionScope(null);
  return { action: d.action, fires, last: allInOrFoldOfLastDecision() };
}
const even = (bbs: number, n = 9) => Array.from({ length: n }, () => bbs * 100);

describe('LAW: an All-In-Or-Fold decision is priced on measured ranges', () => {
  it('a closing call equals pot odds against exact equity', () => {
    // everyone folds to the button, who is all in; the small blind folded; the big blind closes
    const t: Table = { stacks: even(20), before: 'ffffffaf', hand: 'A9o' };
    const { gs, hero } = table(t);
    const r = read(t)!;
    const cell =
      ALL_IN_OR_FOLD_MEASURED.firstIn[
        aofCellIndex({ kind: 'first', behind: 2, depthBB: 20 }, true)
      ]!;
    let num = 0;
    let den = 0;
    for (let v = 0; v < 169; v++) {
      const p = holdemExactClassPair(aofClassIndex('A9o'), v);
      num += cell.rate[v]! * p.sum;
      den += cell.rate[v]! * p.combos;
    }
    const equity = num / (2 * HOLDEM_PREFLOP_EXACT_EQUITY_BOARDS * den);
    // the big blind has posted 1 and an ante of 1: 19 of his 20 can still go in, the shover's 20th comes back
    const pot = (gs.pot - 100) / 100;
    const call = hero.stack / 100;
    const lost = (1 - equity) * call;
    const expected = equity * (pot + call) - call - (ALL_IN_OR_FOLD_ENTRY_LOSS_WEIGHT - 1) * lost;
    expect(r.measured).toBeCloseTo(expected, 6);
  });

  it('a first-in shove equals an independent play-out of the same answers', () => {
    // three behind, one of them short: each answers in turn at his cell, hands dealt from a deck, a board drawn
    const spot: AofSpot = {
      heroClass: aofClassIndex('QJs'),
      stackBB: 15,
      inBB: 0,
      potBB: 2.5,
      ante: true,
      allIn: [],
      shoverBehind: 0,
      behind: [
        { stackBB: 25, inBB: 0, bigBlind: false },
        { stackBB: 7, inBB: 0.5, bigBlind: false },
        { stackBB: 18, inBB: 1, bigBlind: true },
      ],
      lossWeight: 1,
    };
    let seed = 12345;
    const rand = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const RANKS = 'AKQJT98765432';
    const classIndex = (a: number, b: number) => {
      const [hi, lo] = [Math.min(a >> 2, b >> 2), Math.max(a >> 2, b >> 2)];
      const label = RANKS[hi]! + RANKS[lo]! + (hi === lo ? '' : (a & 3) === (b & 3) ? 's' : 'o');
      return HOLDEM_CLASSES.indexOf(label);
    };
    // seven cards: the best five by plain counting
    const strength = (cards: number[]): number => {
      const count = new Array(13).fill(0) as number[];
      const suits: number[][] = [[], [], [], []];
      for (const c of cards) {
        count[12 - (c >> 2)]!++;
        suits[c & 3]!.push(12 - (c >> 2));
      }
      const straight = (ranks: Set<number>): number => {
        for (let h = 12; h >= 4; h--)
          if ([0, 1, 2, 3, 4].every((k) => ranks.has(h - k))) return h + 1;
        return [12, 0, 1, 2, 3].every((k) => ranks.has(k)) ? 4 : 0;
      };
      const code = (kind: number, ranks: number[]) =>
        ranks.reduce((s, r) => s * 14 + r + 1, kind) * 14 ** (5 - ranks.length);
      const flush = suits.find((s) => s.length >= 5);
      if (flush) {
        const st = straight(new Set(flush));
        if (st) return code(8, [st]);
      }
      const by = (k: number) =>
        [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0].filter((r) => count[r] === k);
      const quads = by(4);
      const trips = by(3);
      const pairs = by(2);
      const left = (used: number[], k: number) =>
        [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
          .filter((r) => count[r]! > 0 && !used.includes(r))
          .slice(0, k);
      if (quads.length) return code(7, [quads[0]!, ...left([quads[0]!], 1)]);
      if (trips.length && (trips.length > 1 || pairs.length))
        return code(6, [trips[0]!, Math.max(trips[1] ?? -1, pairs[0] ?? -1)]);
      if (flush) return code(5, [...flush].sort((a, b) => b - a).slice(0, 5));
      const st = straight(new Set(left([], 13)));
      if (st) return code(4, [st]);
      if (trips.length) return code(3, [trips[0]!, ...left([trips[0]!], 2)]);
      if (pairs.length > 1) return code(2, [pairs[0]!, pairs[1]!, ...left(pairs.slice(0, 2), 1)]);
      if (pairs.length) return code(1, [pairs[0]!, ...left([pairs[0]!], 3)]);
      return code(0, left([], 5));
    };
    const DEALS = 120_000;
    let sum = 0;
    let squares = 0;
    for (let n = 0; n < DEALS; n++) {
      const deck = new Set([4 * 2, 4 * 3]); // the queen and the jack of one suit
      const draw = () => {
        let c;
        do c = Math.floor(rand() * 52);
        while (deck.has(c));
        deck.add(c);
        return c;
      };
      const hands = spot.behind.map(() => [draw(), draw()]);
      const inHand: number[] = [];
      spot.behind.forEach((p, i) => {
        const size = Math.min(p.stackBB, spot.stackBB);
        const place =
          inHand.length === 0
            ? ({ kind: 'one', shoverBehind: 3, sizeBB: size, bigBlind: p.bigBlind } as const)
            : ({ kind: 'two', sizeBB: size, bigBlind: p.bigBlind } as const);
        const t =
          place.kind === 'one'
            ? ALL_IN_OR_FOLD_MEASURED.answerOne
            : ALL_IN_OR_FOLD_MEASURED.answerTwo;
        if (rand() < t[aofCellIndex(place, true)]!.rate[classIndex(hands[i]![0]!, hands[i]![1]!)]!)
          inHand.push(i);
      });
      let result = spot.potBB;
      if (inHand.length > 0) {
        const board = [draw(), draw(), draw(), draw(), draw()];
        const mine = strength([8, 12, ...board]);
        const theirs = inHand.map((i) => strength([...hands[i]!, ...board]));
        const put = inHand.map((i) => Math.min(spot.stackBB, spot.behind[i]!.stackBB));
        const dead = spot.potBB - inHand.reduce((a, i) => a + spot.behind[i]!.inBB, 0);
        const levels = [...new Set(put)].sort((a, b) => a - b);
        let won = 0;
        let below = 0;
        levels.forEach((level, k) => {
          const against = inHand.map((_, j) => j).filter((j) => put[j]! >= level);
          const size = (level - below) * (1 + against.length) + (k === 0 ? dead : 0);
          const best = Math.max(mine, ...against.map((j) => theirs[j]!));
          if (mine === best) won += size / (1 + against.filter((j) => theirs[j] === best).length);
          below = level;
        });
        result = won - Math.max(...put);
      }
      sum += result;
      squares += result * result;
    }
    const mean = sum / DEALS;
    const se = Math.sqrt((squares / DEALS - mean * mean) / DEALS);
    expect(se).toBeLessThan(0.04);
    expect(Math.abs(aofAllInValue(spot, ALL_IN_OR_FOLD_MEASURED)! - mean)).toBeLessThan(
      3 * se + 0.08
    );
  });

  it('both directions: big hands stop folding at 20 to 40 big blinds, loose all-ins stop, deep junk stays folded', () => {
    for (const hand of ['KK', 'QQ', 'AKs'])
      for (const bbs of [18, 25, 35])
        expect(read({ stacks: even(bbs), before: 'fffffa', hand })?.answer, `${hand} ${bbs}`).toBe(
          'all_in'
        );
    // two all in ahead at 12 big blinds: AQs and 99 were folded a third of the time and more
    for (const hand of ['AQs', 'TT'])
      expect(read({ stacks: even(12), before: 'ffffaa', hand })?.answer, hand).toBe('all_in');
    for (const hand of ['K9o', 'A2o', 'QTo'])
      expect(read({ stacks: even(20), before: 'ffa', hand })?.answer, hand).toBe('fold');
    // 60 big blinds against an early shove: JJ is not a call against this field
    expect(read({ stacks: even(60), before: 'a', hand: 'JJ', noAnte: true })?.answer).not.toBe(
      'all_in'
    );
    expect(read({ stacks: even(60), before: '', hand: '72o', noAnte: true })?.answer).toBe('fold');
  });

  it('a profit that is there only because the field folds too much is not enough: both readings must agree', () => {
    // from the button at 60 big blinds nearly any hand steals today (a shove is answered 1 to 2% of the time)
    const steal = read({ stacks: even(60), before: 'ffffff', hand: 'J7o', noAnte: true })!;
    expect(steal.measured).toBeGreaterThan(steal.solved);
    expect(steal.answer).not.toBe('all_in');
    let split = 0;
    for (const hand of HOLDEM_CLASSES)
      for (const bbs of [10, 30, 60]) {
        const r = read({ stacks: even(bbs), before: 'fffff', hand, noAnte: bbs > 25 })!;
        const up = Math.min(r.measured, r.solved) > ALL_IN_OR_FOLD_CLOSE_BB;
        const down = Math.max(r.measured, r.solved) < -ALL_IN_OR_FOLD_CLOSE_BB;
        expect(r.answer).toBe(up ? 'all_in' : down ? 'fold' : 'close');
        if (!up && !down) split++;
      }
    expect(split).toBeGreaterThan(0);
  });

  it('has a price at every depth, first in and facing one, two or three all-ins', () => {
    // the levels without an ante are 60, 30 and 20 big blinds deep (an add-on or a double-up, twice that); the levels with
    // one are 35 and less. Under 4 big blinds the big blind's last chip was answered by too few players to price.
    const depths = [
      ...Array.from({ length: 24 }, (_, i) => [i + 4, false] as const),
      ...[20, 30, 40, 60, 90, 120].map((bbs) => [bbs, true] as const),
    ];
    for (const [bbs, noAnte] of depths)
      for (const before of ['', 'fff', 'ffffff', 'a', 'fffa', 'ffffffa', 'aa', 'fafa', 'afafa'])
        for (const hand of ['AKo', '76s'])
          expect(
            read({ stacks: even(bbs), before, hand, noAnte }),
            `${bbs} ${noAnte ? 'no ante' : 'ante'} ${before}`
          ).not.toBeNull();
  });

  it('reads every input it needs', () => {
    const base: AofSpot = {
      heroClass: aofClassIndex('AJo'),
      stackBB: 20,
      inBB: 0,
      potBB: 22.5,
      ante: true,
      allIn: [{ place: { kind: 'first', behind: 6, depthBB: 20 }, stackBB: 20 }],
      shoverBehind: 6,
      behind: [
        { stackBB: 20, inBB: 0, bigBlind: false },
        { stackBB: 20, inBB: 1, bigBlind: true },
      ],
      lossWeight: 1.12,
    };
    const at = aofPrice(base)!;
    const moved = (change: Partial<AofSpot>, why: string) => {
      const p = aofPrice({ ...base, ...change })!;
      expect(p, why).not.toBeNull();
      expect(Math.abs(p.measured - at.measured), why).toBeGreaterThan(0.01);
      expect(Math.abs(p.solved - at.solved), why).toBeGreaterThan(0.01);
    };
    moved({ heroClass: aofClassIndex('ATo') }, 'the hand');
    moved({ potBB: 24.5 }, 'the pot');
    moved({ ante: false }, 'whether there is an ante');
    moved({ lossWeight: 1.5 }, 'what a lost chip weighs');
    moved({ stackBB: 9 }, 'the stack at risk');
    moved({ behind: base.behind.slice(1) }, 'who is behind');
    moved(
      { allIn: [{ place: { kind: 'first', behind: 2, depthBB: 20 }, stackBB: 20 }] },
      "the shover's seat"
    );
    moved(
      { allIn: [{ place: { kind: 'first', behind: 6, depthBB: 35 }, stackBB: 20 }] },
      'the depth he shoved at'
    );
    const first: AofSpot = { ...base, allIn: [], shoverBehind: 0, potBB: 2.5 };
    const shove = aofPrice(first)!;
    const nobody = aofPrice({ ...first, behind: [{ stackBB: 20, inBB: 1, bigBlind: true }] })!;
    expect(Math.abs(shove.measured - nobody.measured)).toBeGreaterThan(0.01);
  });

  it('near the money a lost chip weighs more, and the price follows the real field', () => {
    const others = Array.from({ length: 63 }, (_, i) => 2_000 + 150 * (i % 40));
    const seats = [...even(12, 9)];
    const field = {
      rebuyOpen: false,
      playersLeft: 72,
      spotsPaid: 70,
      payoutPct: Array.from({ length: 70 }, (_, i) => 14 / (i + 1) ** 0.8 / 4),
      stacks: [...others, ...seats],
      stackByUser: Object.fromEntries(seats.map((s, i) => [`u${i + 1}`, s])),
    };
    const t: Table = { stacks: seats, before: 'ffffa', hand: 'ATo' };
    const bubble = read({ ...t, tournament: field })!;
    const open = read(t)!;
    expect(open.lossWeight).toBe(ALL_IN_OR_FOLD_ENTRY_LOSS_WEIGHT);
    expect(bubble.lossWeight).toBeGreaterThan(1.4);
    expect(bubble.measured).toBeLessThan(open.measured);
    // the same field in another order: the same price
    const shuffled = [...field.stacks].reverse();
    expect(read({ ...t, tournament: { ...field, stacks: shuffled } })!.measured).toBe(
      bubble.measured
    );
    // entry closed and the field is not to be trusted: no price
    expect(read({ ...t, tournament: { ...field, contextStatus: 'incomplete' } })).toBeNull();
  });

  it('stands aside where it has no price: other tables, satellites, bounty events, the ruling on tiny all-ins, thin cells', () => {
    const t: Table = { stacks: even(20), before: 'ffa', hand: 'QQ' };
    expect(read(t)).not.toBeNull();
    expect(read({ ...t, state: { allInOrFold: false } })).toBeNull();
    expect(read({ ...t, state: { gameMode: 'cash', format: 'cash' } })).toBeNull();
    expect(read({ ...t, tournament: { satellite: true } })).toBeNull();
    expect(read({ ...t, tournament: { isPko: true } })).toBeNull();
    const stacks = even(30);
    stacks[3] = 250;
    expect(read({ stacks, before: 'a', hand: '94o' })).toBeNull();
    // an answer nobody measured: a player who is not the big blind behind a small blind's shove
    expect(
      aofPrice({
        heroClass: 0,
        stackBB: 20,
        inBB: 0.5,
        potBB: 2.5,
        ante: true,
        allIn: [],
        shoverBehind: 0,
        behind: [{ stackBB: 20, inBB: 0, bigBlind: false }],
        lossWeight: 1,
      })
    ).toBeNull();
    expect(ALL_IN_OR_FOLD_MIN_PLAYERS).toBeGreaterThanOrEqual(30);
  });

  it('off is off, on is the price, on every seed, with a receipt on every change and nothing on another table', () => {
    const spots: Table[] = [];
    for (const hand of ['KK', 'QQ', 'AKo', 'AQs', 'QTs', '99', '77', 'KQo', 'A5s', 'K9o', '72o'])
      for (const [bbs, before] of [
        [6, 'fffff'],
        [12, 'ffaa'],
        [20, 'fffa'],
        [24, 'ffff'],
        [30, 'fffa'],
        [30, ''],
      ] as const)
        spots.push({ stacks: even(bbs), before, hand, noAnte: bbs > 25 });
    let up = 0;
    let down = 0;
    for (const t of spots) {
      const off = decide(t, undefined);
      expect(decide(t, false).action).toBe(off.action);
      const on = [1, 7, 42].map((s) => decide(t, true, s));
      const r = read(t)!;
      for (const d of on) {
        if (r.answer === 'all_in') expect(d.action).toBe('all_in');
        if (r.answer === 'fold') expect(['fold', 'check']).toContain(d.action);
      }
      expect(on[0]!.last?.answer).toBe(r.answer);
      if (on[0]!.last?.changed) {
        const key =
          r.answer === 'all_in' ? 'all_in_or_fold_priced_all_in' : 'all_in_or_fold_priced_fold';
        expect(on[0]!.fires[key]).toBe(1);
        if (r.answer === 'all_in') up++;
        else down++;
      } else {
        expect(on[0]!.fires.all_in_or_fold_priced_all_in).toBeUndefined();
        expect(on[0]!.fires.all_in_or_fold_priced_fold).toBeUndefined();
      }
      const open = { ...t, state: { allInOrFold: false, legalActions: undefined } };
      expect(decide(open, true).action).toBe(decide(open, undefined).action);
    }
    expect(up).toBeGreaterThan(0);
    expect(down).toBeGreaterThan(0);
  }, 120_000);

  it('draws no random number', () => {
    const real = Math.random;
    Math.random = () => {
      throw new Error('the price drew a random number');
    };
    try {
      expect(read({ stacks: even(20), before: 'ffa', hand: 'AQo' })).not.toBeNull();
    } finally {
      Math.random = real;
    }
  });

  it('the solved table is the answer of a table where everyone prices: tighter shoves deep, wider answers', () => {
    const deep = { kind: 'first', behind: 8, depthBB: 60 } as const;
    expect(aofShare(ALL_IN_OR_FOLD_SOLVED.firstIn[aofCellIndex(deep, false)]!)).toBeLessThan(
      aofShare(ALL_IN_OR_FOLD_MEASURED.firstIn[aofCellIndex(deep, false)]!)
    );
    const bigBlind = { kind: 'one', shoverBehind: 1, sizeBB: 60, bigBlind: true } as const;
    expect(
      aofShare(ALL_IN_OR_FOLD_SOLVED.answerOne[aofCellIndex(bigBlind, false)]!)
    ).toBeGreaterThan(aofShare(ALL_IN_OR_FOLD_MEASURED.answerOne[aofCellIndex(bigBlind, false)]!));
  });

  it('costs at most half again the decision', () => {
    const others = Array.from({ length: 340 }, (_, i) => 1_000 + 97 * (i % 131));
    const seats = even(14);
    const closed = {
      rebuyOpen: false,
      playersLeft: 349,
      payoutPct: Array.from({ length: 70 }, (_, i) => 14 / (i + 1) ** 0.8 / 4),
      stacks: [...others, ...seats],
      stackByUser: Object.fromEntries(seats.map((s, i) => [`u${i + 1}`, s])),
    };
    const spots: Table[] = [
      { stacks: even(20), before: '', hand: 'KQo' },
      { stacks: even(20), before: 'ffa', hand: 'AQo' },
      { stacks: seats, before: 'ff', hand: 'A9s', tournament: closed },
      { stacks: seats, before: 'fffa', hand: 'JJ', tournament: closed },
    ];
    const run = (on: boolean) => () => {
      for (const t of spots) decide(t, on);
    };
    expect(
      measureRelativeCost(run(true), run(false), { warmupRounds: 3, rounds: 15 }).ratio
    ).toBeLessThanOrEqual(1.5);
  }, 300_000);
});

/**
 * THE OWNER HOLD ON ALL-IN-OR-FOLD WIDENING COVERS THIS OPTION (land30, 2026-12-24). The code ships dark: no switch row, in
 * any state, from any writer, can make a Horse play it, in the engine or in the database, until the owner lifts the hold by
 * name. Whoever lifts it changes this law in the same change; nothing else may.
 */
describe('LAW: the owner hold on All-In-Or-Fold widening covers this option', () => {
  const ACTIVE = ['on', 'on_shadow', 'shadow'] as const;

  it('the engine registry holds it off-only, and off is its only state', () => {
    expect(optionSwitchOffOnly(OPT)?.status).toBe('hold');
    expect(optionSwitchOffOnly(OPT)?.source).toBe('owner hold: All-In-Or-Fold widening');
    expect(optionSwitchOffOnly(OPT)?.reason).toBe('held until the owner lifts it by name');
    expect(OPTION_SWITCH_NAMES).toContain(OPT);
    expect(OPTION_SWITCH_OFF_ONLY_NAMES).toContain(OPT);
    expect(optionSwitchStatesOf(OPT)).toEqual(['off']);
    expect(OPTION_SWITCH_REGISTRY.find((e) => e.name === OPT)?.releaseDefault).toBe('off');
    for (const names of [
      OPTION_SWITCH_ON_OFF_NAMES,
      OPTION_SWITCH_SHADOW_NAMES,
      OPTION_SWITCH_ON_SHADOW_NAMES,
    ])
      expect(names).not.toContain(OPT);
  });

  it('every other All-In-Or-Fold option is held the same way, so no sibling opens the format', () => {
    const format = OPTION_SWITCH_NAMES.filter((n) => /all[-_]?in[-_]?or[-_]?fold|^aof/i.test(n));
    expect(format).toContain(OPT);
    expect(format.length).toBeGreaterThan(1);
    for (const n of format) expect(optionSwitchStatesOf(n), n).toEqual(['off']);
  });

  it('a delivered row that is not off is refused, and never reaches a decision or a watch', () => {
    for (const state of ACTIVE) {
      expect(optionSwitchStatesFrom({ [OPT]: state }), state).toBeNull();
      const forced = { [OPT]: state } as never;
      expect(optionSwitchDecisionOpts(forced)[OPT], state).not.toBe(true);
      expect(optionSwitchShadowOptions(forced), state).toEqual([]);
      expect(optionSwitchShadowFlip(OPT, {}, state), state).toBeNull();
      const arm = optionSwitchArmFrom({ [OPT]: state });
      expect(arm.states[OPT], state).toBeUndefined();
      expect(arm.dropped.map((d) => d.option)).toEqual([OPT]);
      expect(() => optionSwitchArmStrict({ [OPT]: state })).toThrow(/not applied as declared/);
    }
    expect(optionSwitchStatesFrom({ [OPT]: 'off' })).toEqual({ [OPT]: 'off' });
  });

  it('a Horse whose switches ask for it plays exactly as without it, where the price would answer otherwise', () => {
    const asked = optionSwitchDecisionOpts({ [OPT]: 'on' } as never)[OPT];
    let priced = 0;
    for (const before of ['', 'ffa', 'aa', 'ffffff'])
      for (const hand of ['KK', 'AQo', 'A5s', 'K9o', '72o'])
        for (const bbs of [12, 20, 34, 60]) {
          const t: Table = { stacks: even(bbs), before, hand };
          const off = decide(t, undefined);
          const held = decide(t, asked);
          expect(held.action).toBe(off.action);
          expect(held.fires).toEqual(off.fires);
          expect(held.last).toBeNull();
          if (decide(t, true).action !== off.action) priced++;
        }
    // the spots are ones the option changes when a test forces it, so equal answers above are the hold at work
    expect(priced).toBeGreaterThan(0);
  }, 120_000);

  it('the database holds it off-only too, and no migration lifts or widens it', () => {
    const dir = new URL(`../../../${OPTION_SWITCH_MIGRATIONS_DIR}/`, import.meta.url);
    const files = readdirSync(dir)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => ({ name, text: readFileSync(new URL(name, dir), 'utf8') }));
    const { whitelist, explicit } = optionSwitchWhitelistFromMigrations(files);
    const row = whitelist.get(OPT)!;
    expect(row.kind).toBe('plain');
    expect(row.lockedBy).toHaveLength(1);
    expect(row.shadow).toBe('none');
    expect(optionSwitchRowStates(row)).toEqual(['off']);
    expect(explicit.filter((e) => e.endsWith(`:${OPT}`))).toEqual([]);
    expect(OPTION_SWITCH_APPROVED_UNLOCKS.filter((e) => e.includes(OPT))).toEqual([]);
  }, 120_000);
});
