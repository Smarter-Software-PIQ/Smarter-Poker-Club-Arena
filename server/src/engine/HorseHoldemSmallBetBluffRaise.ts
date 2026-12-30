/**
 * THE BLUFF RAISE OF A SMALL FIRST BET, IN POSITION (PLO/NLH lane worker blockraise28, 2026-12-28; options
 * holdemTournamentSmallBetBluffRaiseIsPriced and holdemCashSmallBetBluffRaiseIsPriced, both default OFF, read
 * `=== true`). Pure: no state, no random draw, no telemetry.
 *
 * WHY. Dan, 2026-12-28: "WHEN A SMALL "BLOCKER BET" IS USED, WHEN THE BOARD FAVORS THE HORSES RANGE IN POSITION, IT
 * SHOULD BE RAISING SOME OF THESE HANDS AS A BLUFF, NOT JUST ALWAYS CALLING". Counted Sep 20 to Dec 17: on boards that
 * favor the Horse it answered 116 small bets of people heads-up in position with 21 raises, none of them a bluff.
 *
 * THE PRICE, against the better of the fold (0) and the CALL (its full equity to showdown, nothing later):
 *   raise = f x pot + c x (q x (pot + his) - (1 - q) x w x A) - r x w x A
 * pot holds his bet; A = every chip the raise puts in; his = what he adds to call; w = what a lost chip weighs (1 in
 * chips, the bubble factor near the money).
 *   f  his fold share: PEOPLE's answers to such raises, one curve in the raise's size, one error LOW, then his own
 *      lifetime record of answering a raise of his bet; then card removal: he folds his weakest hands, and the Horse's
 *      cards move how many of those he holds.
 *   r  the re-raises, one error HIGH: the Horse folds and loses all of A.
 *   q  the chance to hold the best hand after ONE more card against the hands that call. A flop draw that misses the
 *      turn has lost: no second free card, no later bet won.
 * The raise must win by SMALL_BET_RAISE_MARGIN of the pot. No random draw and no fixed frequency: the price, the range
 * test and the value share decide. An all-in is never offered: nine answers of people to one of half the pot or more.
 */
import type { Card } from '../types.js';
import {
  holdemCardId,
  packHoldemBoardBits,
  scoreHoldemPlus2Ids,
  scoreHoldemPlus3Ids,
} from './HorseEval.js';
import {
  holdemEquityOfShare,
  type HoldemPricedRange,
} from './HorseHoldemValueAndCallsArePriced.js';
import { holdemFoldAndCallEquity, holdemFoldCutoff } from './HorseHoldemOpeningIsPriced.js';
import TABLE from './HorseHoldemSmallBetRaiseAnswer.json' with { type: 'json' };

/** The first bets the table holds answers for, as a share of the pot before them. */
export const SMALL_BET_SHARES = Object.freeze({ min: TABLE.bet[0], max: TABLE.bet[1] });
/** The raise sizes offered: what he must add, over the pot after the Horse's call. */
export const SMALL_BET_RAISE_SIZES: readonly number[] = Object.freeze([0.5, 0.65, 0.8, 1]);
/** The raise must beat the best other answer by this share of the pot (the priced Omaha raise's own margin). */
export const SMALL_BET_RAISE_MARGIN = 0.04;
/** A raise of this share of the shorter stack or more is not offered (the V78 line: a re-raise finds it committed). */
export const SMALL_BET_RAISE_STACK_SHARE = 0.4;
/** Deals the public range measure draws here (128 elsewhere): its error, about .008, is then small beside the edge. */
export const SMALL_BET_RAISE_RANGE_SAMPLES = 4096;
/** Answers of people his own record is weighed against (HOLDEM_EMPIRICAL_STREET_FOLD_TO_RAISE.priorStrength). */
export const SMALL_BET_RAISE_RECORD_K = 14;

/** People's fold share to a raise of `size`, one error low, moved by his own record; and that record's weight. */
export function smallBetRaiseFold(size: number, record: { n: number; folds: number }): number {
  const t = TABLE.fold;
  const u = Math.log(Math.min(TABLE.sizes[1], Math.max(TABLE.sizes[0], size)) / TABLE.reference);
  const se = Math.sqrt(Math.max(0, t.cov[0] + 2 * u * t.cov[1] + u * u * t.cov[2]));
  const people = 1 / (1 + Math.exp(-(t.level + t.slope * u - se)));
  const n = Number.isFinite(record.n) ? Math.max(0, record.n) : 0;
  const folds = Number.isFinite(record.folds) ? Math.min(n, Math.max(0, record.folds)) : 0;
  return (folds + SMALL_BET_RAISE_RECORD_K * people) / (n + SMALL_BET_RAISE_RECORD_K);
}

/** People's re-raise share, one error high (one answer added to each side, so a small count is never certain). */
export function smallBetRaiseReraise(): number {
  const { n, count } = TABLE.reraise;
  const p = (count + 1) / (n + 2);
  return p + Math.sqrt((p * (1 - p)) / (n + 2));
}

const DECK_IDS = Array.from({ length: 13 }, (_, r) => r).flatMap((r) =>
  ['spades', 'hearts', 'diamonds', 'clubs'].map((suit) =>
    holdemCardId({ rank: '23456789TJQKA'[r], suit } as Card)
  )
);

/** The Horse's chance (ties half) to hold the best hand after every possible next card, per combination of `range`. */
export function nextCardEquities(
  range: HoldemPricedRange,
  hero: readonly Card[],
  board: readonly Card[]
): number[] {
  const ids = Uint8Array.from(board, holdemCardId);
  const bits = packHoldemBoardBits(ids, ids.length);
  const h0 = holdemCardId(hero[0]);
  const h1 = holdemCardId(hero[1]);
  const dead = new Set([...ids, h0, h1]);
  const next = DECK_IDS.filter((c) => !dead.has(c));
  const mine = next.map((c) => scoreHoldemPlus3Ids(bits, c, h0, h1, false));
  const out: number[] = new Array(range.combos.length).fill(0);
  for (const i of range.order) {
    const a = holdemCardId(range.combos[i][0]);
    const b = holdemCardId(range.combos[i][1]);
    let won = 0;
    let n = 0;
    for (let k = 0; k < next.length; k++) {
      const c = next[k];
      if (c === a || c === b) continue;
      const o = scoreHoldemPlus3Ids(bits, c, a, b, false);
      won += mine[k] > o ? 1 : mine[k] === o ? 0.5 : 0;
      n++;
    }
    out[i] = n > 0 ? won / n : 0;
  }
  return out;
}

/** 3 a flush draw or eight straight cards, 2 a gutshot with an overcard, 1 anything else; `outs` orders inside it. */
export function drawTier(
  hand: readonly Card[],
  board: readonly Card[]
): { tier: number; outs: number } {
  const order = '23456789TJQKA';
  const all = [...hand, ...board];
  const flush = hand.some((c) => all.filter((x) => x.suit === c.suit).length === 4);
  const has = new Set(all.map((c) => order.indexOf(c.rank)));
  const straight = (s: Set<number>): boolean => {
    for (let top = 12; top >= 3; top--) {
      let ok = true;
      for (let k = 0; k < 5 && ok; k++) ok = s.has(top - k === -1 ? 12 : top - k);
      if (ok) return true;
    }
    return false;
  };
  const boardOnly = new Set(board.map((c) => order.indexOf(c.rank)));
  let ranks = 0;
  if (!straight(has))
    for (let r = 0; r < 13; r++)
      if (!has.has(r) && straight(new Set([...has, r])) && !straight(new Set([...boardOnly, r])))
        ranks++;
  const outs = (flush ? 9 : 0) + ranks * (flush ? 3 : 4);
  const over = hand.some((c) => order.indexOf(c.rank) > Math.max(...boardOnly));
  return { tier: flush || ranks >= 2 ? 3 : ranks === 1 && over ? 2 : 1, outs };
}

/** The share of all other holdings this hand beats now (ties half). */
export function madeHandShare(hand: readonly Card[], board: readonly Card[]): number {
  const ids = Uint8Array.from(board, holdemCardId);
  const bits = packHoldemBoardBits(ids, ids.length);
  const h0 = holdemCardId(hand[0]);
  const h1 = holdemCardId(hand[1]);
  const mine = scoreHoldemPlus2Ids(bits, h0, h1, false);
  const dead = new Set([...ids, h0, h1]);
  const live = DECK_IDS.filter((c) => !dead.has(c));
  let won = 0;
  let n = 0;
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++) {
      const o = scoreHoldemPlus2Ids(bits, live[i], live[j], false);
      won += mine > o ? 1 : mine === o ? 0.5 : 0;
      n++;
    }
  return won / n;
}

export interface SmallBetRaiseSpot {
  /** the pot now, his bet in it */
  pot: number;
  toCall: number;
  /** the share of a pot won that is kept (1 less the rake) */
  keep: number;
  /** what a lost chip weighs against a won one (1, or the bubble factor) */
  lossWeight: number;
  record: { n: number; folds: number };
}
export interface SmallBetRaiseSize {
  to: number;
  /** every chip the raise puts in now */
  add: number;
  /** what he must add to call */
  his: number;
}
export interface SmallBetRaisePrice extends SmallBetRaiseSize {
  ev: number;
  fold: number;
  reraise: number;
  calledEquity: number;
}

/**
 * Every offered raise priced beside the call. `range`: his line range without the Horse's cards, equities to showdown
 * filled; `next`: nextCardEquities of it; `base`: his line range with only the board removed.
 */
export function priceSmallBetRaise(
  spot: SmallBetRaiseSpot,
  range: HoldemPricedRange,
  next: number[],
  base: HoldemPricedRange,
  sizes: readonly SmallBetRaiseSize[]
): { call: number; raises: SmallBetRaisePrice[] } {
  const w = Math.max(1, spot.lossWeight);
  const e = holdemEquityOfShare(range, 1).equity;
  const call = e * spot.pot * spot.keep - (1 - e) * w * spot.toCall;
  const oneCard: HoldemPricedRange = { ...range, equity: next };
  const reraise = smallBetRaiseReraise();
  const raises = sizes.map((s) => {
    const people = smallBetRaiseFold(s.his / (spot.pot + spot.toCall), spot.record);
    const fold = Math.min(
      1 - reraise,
      holdemFoldAndCallEquity(range, holdemFoldCutoff(base, people)).fold
    );
    const calls = 1 - fold - reraise;
    const q = calls > 0 ? holdemEquityOfShare(oneCard, calls, 'top', reraise).equity : 0;
    const ev =
      fold * spot.pot * spot.keep +
      calls * (q * (spot.pot + s.his) * spot.keep - (1 - q) * w * s.add) -
      reraise * w * s.add;
    return { ...s, ev, fold, reraise, calledEquity: q };
  });
  return { call, raises };
}

/** The best raise, when it beats the fold and the call by the margin; the smaller of two equal ones. */
export function bestSmallBetRaise(
  spot: SmallBetRaiseSpot,
  priced: { call: number; raises: readonly SmallBetRaisePrice[] }
): SmallBetRaisePrice | null {
  let best: SmallBetRaisePrice | null = null;
  for (const r of priced.raises) if (!best || r.ev > best.ev + 1e-9) best = r;
  return best && best.ev > Math.max(0, priced.call) + SMALL_BET_RAISE_MARGIN * spot.pot
    ? best
    : null;
}

/**
 * HOW MANY BLUFFS: for each hand of the Horse's own range that raises for value (it beats more than half of the hands
 * that continue), he / (pot + A) bluffs, the share at which calling and folding are worth the same to him. They are the
 * Horse's weak hands (under half of all holdings) that would raise rather than call, best draws first, then the least
 * showdown value. True when this hand is among them. A weak hand of the range is priced here on its outs alone (one
 * card for the raise, all cards to come for the call): one that would call takes no place.
 */
export function withinValueShare(
  hand: readonly Card[],
  board: readonly Card[],
  mine: HoldemPricedRange,
  base: HoldemPricedRange,
  spot: SmallBetRaiseSpot,
  raise: SmallBetRaisePrice
): boolean {
  const cut = holdemFoldCutoff(base, raise.fold);
  const goOn: Array<[number, number]> = [];
  let total = 0;
  for (const i of base.order) {
    const s = base.strength[i];
    const w = base.weight[i] * (s < cut.cut ? 0 : s === cut.cut ? 1 - cut.frac : 1);
    if (w > 0) {
      goOn.push([s, w]);
      total += w;
    }
  }
  if (!(total > 0) || !(mine.total > 0)) return false;
  // the strength that beats half of what continues
  goOn.sort((a, b) => a[0] - b[0]);
  let run = 0;
  let middle = Infinity;
  for (const [s, w] of goOn) {
    run += w;
    if (run > total / 2) {
      middle = s;
      break;
    }
  }
  const ids = Uint8Array.from(board, holdemCardId);
  const bits = packHoldemBoardBits(ids, ids.length);
  const made = (c: readonly Card[]): number =>
    scoreHoldemPlus2Ids(bits, holdemCardId(c[0]), holdemCardId(c[1]), false);
  const dead = new Set(ids);
  const all: number[] = [];
  const live = DECK_IDS.filter((c) => !dead.has(c));
  for (let i = 0; i < live.length; i++)
    for (let j = i + 1; j < live.length; j++)
      all.push(scoreHoldemPlus2Ids(bits, live[i], live[j], false));
  all.sort((a, b) => a - b);
  const half = all[all.length >> 1];
  const raisesOnItsOuts = (outs: number): boolean => {
    const unseen = 52 - 2 - board.length;
    const q = outs / unseen;
    const e = board.length === 3 ? 1 - (1 - q) * (1 - outs / (unseen - 1)) : q;
    const w = Math.max(1, spot.lossWeight);
    const up =
      raise.fold * spot.pot * spot.keep +
      (1 - raise.fold - raise.reraise) *
        (q * (spot.pot + raise.his) * spot.keep - (1 - q) * w * raise.add) -
      raise.reraise * w * raise.add;
    const down = Math.max(0, e * spot.pot * spot.keep - (1 - e) * w * spot.toCall);
    return up > down + SMALL_BET_RAISE_MARGIN * spot.pot;
  };
  let value = 0;
  let better = 0;
  const own = drawTier(hand, board);
  const ownMade = made(hand);
  for (const i of mine.order) {
    const c = mine.combos[i];
    if (mine.strength[i] > middle) value += mine.weight[i];
    const m = made(c);
    if (m >= half) continue;
    const t = drawTier(c, board);
    if (!raisesOnItsOuts(t.outs)) continue;
    const ahead =
      t.tier !== own.tier
        ? t.tier > own.tier
        : t.outs !== own.outs
          ? t.outs > own.outs
          : m < ownMade;
    if (ahead) better += mine.weight[i];
  }
  return better < (value * raise.his) / (spot.pot + raise.add);
}
