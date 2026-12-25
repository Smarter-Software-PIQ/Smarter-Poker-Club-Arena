/**
 * ALL-IN-OR-FOLD, PRICED (holdemAllInOrFoldIsPricedOnMeasuredRanges, default OFF; PLO lead-24 worker aof24, 2026-12-22).
 *
 * WHY. Every All-In-Or-Fold decision above 25 big blinds, and every first-in one at any depth, was one fixed strength bar with
 * no range and no price (HorsePreflop.ts). Measured on all 720,118 decisions since the format began (lane aof24/STEP1.md):
 * JJ, QQ, KK and AK folded to an all-in at 16 to 40 big blinds gave up 4.8 to 6.1 big blinds each, folds to two or more
 * all-ins 3.2 each, and the all-ins the bar takes too loosely lost 0.5 each.
 *
 * WHAT. The all-in against the fold, in big blinds, at every depth:
 *   - each player already all in holds the range players of these events really went all in with from his place: first in by
 *     players behind and depth; over one all-in by its size, the first shover's seat and the big blind; over two or more; each without and with an ante;
 *   - each player behind answers at the measured rate of his place, up to three opponents, with every side pot;
 *   - a chip lost weighs more than a chip won: ALL_IN_OR_FOLD_ENTRY_LOSS_WEIGHT while rebuys or entry are open (what a bust
 *     really costs there), and afterwards what the prizes of the real field say.
 * The price is taken twice: against the measured ranges, and against the ranges of a table where every player prices
 * (solved from the measured ones). A shove that wins only because the field now folds too much is not a reason, so an answer
 * must hold both times by ALL_IN_OR_FOLD_CLOSE_BB; anything else keeps the answer the decision had. No draw, no clock, no
 * identity, no unshown card.
 */
import { HOLDEM_CLASSES, holdemClassComboCount } from './HorseHoldemTournamentAllInCall.js';
import { holdemExactClassIndex, holdemExactClassPair } from './HorseHoldemPreflopExactEquity.js';
import { HOLDEM_PREFLOP_EXACT_EQUITY_BOARDS } from './HorseHoldemPreflopExactEquity.data.js';
import {
  ocBandOf,
  ocBranchValue,
  type OcAnswerer,
  type OcSpot,
} from './HorseHoldemTournamentShortStackReshoveOverCalls.js';
import {
  ALL_IN_OR_FOLD_ANSWER_ONE,
  ALL_IN_OR_FOLD_ANSWER_TWO,
  ALL_IN_OR_FOLD_CELL_COUNTS,
  ALL_IN_OR_FOLD_DEPTH_EDGES,
  ALL_IN_OR_FOLD_FIRST_IN,
  ALL_IN_OR_FOLD_SIZE_EDGES,
} from './HorseAllInOrFoldRanges.data.js';
import {
  ALL_IN_OR_FOLD_SOLVED_ANSWER_ONE,
  ALL_IN_OR_FOLD_SOLVED_ANSWER_TWO,
  ALL_IN_OR_FOLD_SOLVED_FIRST_IN,
} from './HorseAllInOrFoldSolved.data.js';

/** The option's name (read by HorseLogic, its law and its grade). */
export const ALL_IN_OR_FOLD_PRICE_OPTION = 'holdemAllInOrFoldIsPricedOnMeasuredRanges' as const;
/** What a lost chip weighs against a won one while rebuys or entry are open: 1.08 to 1.21 by stack and level, measured. */
export const ALL_IN_OR_FOLD_ENTRY_LOSS_WEIGHT = 1.12;
/** An all-in within this many big blinds of the fold, in either price, keeps the answer the decision had. */
export const ALL_IN_OR_FOLD_CLOSE_BB = 0.1;
/** Deeper than any stack the ranges were measured on (two 3,000-chip stacks at level 1 and a double-up): not priced. */
export const ALL_IN_OR_FOLD_MAX_BB = 250;
/** A range or an answer read from fewer players than this is too thin to price on. */
export const ALL_IN_OR_FOLD_MIN_PLAYERS = 30;
/** The opponents one pot is priced against (the multiway table's reach). */
export const ALL_IN_OR_FOLD_MAX_OPPONENTS = 3;
/** The most a lost chip can weigh (a pay jump away from nothing). */
export const ALL_IN_OR_FOLD_LOSS_WEIGHT_MAX = 5;

const SHOVER_GROUPS = 5;
const nDepth = ALL_IN_OR_FOLD_DEPTH_EDGES.length + 1;
const nSize = ALL_IN_OR_FOLD_SIZE_EDGES.length + 1;
const bucket = (x: number, edges: readonly number[]): number => {
  let i = 0;
  while (i < edges.length && x > edges[i]!) i++;
  return i;
};
const shoverGroup = (behind: number): number =>
  behind <= 1 ? 0 : behind === 2 ? 1 : behind === 3 ? 2 : behind <= 5 ? 3 : 4;

/** One cell: how often each of the 169 classes goes all in from this place. */
export interface AofCell {
  readonly rate: Float64Array;
  readonly band: number;
  /** players the cell was measured on */
  readonly players: number;
  /** by hero class: the hero's equity against the all-in hands, and the share of all hands that go all in */
  readonly against: Array<{ equity: number; share: number } | undefined>;
}
export interface AofTables {
  readonly firstIn: readonly AofCell[];
  readonly answerOne: readonly AofCell[];
  readonly answerTwo: readonly AofCell[];
}

const pairEquity = new Float64Array(169 * 169);
const pairCombos = new Float64Array(169 * 169);
let pairsLoaded = false;
function loadPairs(): void {
  if (pairsLoaded) return;
  for (let h = 0; h < 169; h++)
    for (let v = 0; v < 169; v++) {
      const p = holdemExactClassPair(h, v);
      pairEquity[h * 169 + v] = p.sum / (2 * HOLDEM_PREFLOP_EXACT_EQUITY_BOARDS);
      pairCombos[h * 169 + v] = p.combos;
    }
  pairsLoaded = true;
}
/** The compatible combos of two cards against the hero's two: C(50, 2). */
const VILLAIN_COMBOS = 1225;
function against(cell: AofCell, hero: number): { equity: number; share: number } {
  const known = cell.against[hero];
  if (known) return known;
  loadPairs();
  let num = 0;
  let den = 0;
  for (let v = 0; v < 169; v++) {
    const w = cell.rate[v]!;
    if (!(w > 0)) continue;
    num += w * pairEquity[hero * 169 + v]!;
    den += w * pairCombos[hero * 169 + v]!;
  }
  const out = { equity: den > 0 ? num / den : 0.5, share: Math.min(1, den / VILLAIN_COMBOS) };
  cell.against[hero] = out;
  return out;
}

/** Cells from one byte a class (0 to 250 = never to always), base64. */
export function aofCells(bytes: string, players: readonly number[] | null): AofCell[] {
  const buf = Buffer.from(bytes, 'base64');
  if (buf.length % 169 !== 0) throw new Error('all-in-or-fold: a table is not 169 classes wide');
  return Array.from({ length: buf.length / 169 }, (_, c) => {
    const rate = Float64Array.from({ length: 169 }, (_, k) => buf[c * 169 + k]! / 250);
    return {
      rate,
      band: ocBandOf(rate),
      players: players === null ? Number.POSITIVE_INFINITY : players[c]!,
      against: new Array(169),
    };
  });
}
export const ALL_IN_OR_FOLD_MEASURED: AofTables = {
  firstIn: aofCells(ALL_IN_OR_FOLD_FIRST_IN, ALL_IN_OR_FOLD_CELL_COUNTS.firstIn),
  answerOne: aofCells(ALL_IN_OR_FOLD_ANSWER_ONE, ALL_IN_OR_FOLD_CELL_COUNTS.answerOne),
  answerTwo: aofCells(ALL_IN_OR_FOLD_ANSWER_TWO, ALL_IN_OR_FOLD_CELL_COUNTS.answerTwo),
};
export const ALL_IN_OR_FOLD_SOLVED: AofTables = {
  firstIn: aofCells(ALL_IN_OR_FOLD_SOLVED_FIRST_IN, null),
  answerOne: aofCells(ALL_IN_OR_FOLD_SOLVED_ANSWER_ONE, null),
  answerTwo: aofCells(ALL_IN_OR_FOLD_SOLVED_ANSWER_TWO, null),
};
/** Every hand: a player the blinds or the ante put all in chose nothing. */
const ANY_TWO: AofCell = {
  rate: new Float64Array(169).fill(1),
  band: 1,
  players: Number.POSITIVE_INFINITY,
  against: new Array(169),
};

/** Where a player who is all in stood when he put it in. */
export type AofPlace =
  | { readonly kind: 'blind' }
  /** first in: live players behind him; the big blinds he and the deepest of the others could contest */
  | { readonly kind: 'first'; readonly behind: number; readonly depthBB: number }
  /** over one all-in: the players behind the first shover, what he had to match (capped by his own stack), the big blind */
  | {
      readonly kind: 'one';
      readonly shoverBehind: number;
      readonly sizeBB: number;
      readonly bigBlind: boolean;
    }
  | { readonly kind: 'two'; readonly sizeBB: number; readonly bigBlind: boolean };

/** The cell of a place; the tables hold the hands without an ante first, then the hands with one. */
export function aofCellIndex(place: Exclude<AofPlace, { kind: 'blind' }>, ante: boolean): number {
  const half = ante ? 1 : 0;
  if (place.kind === 'first')
    return (
      half * 8 * nDepth +
      (Math.max(1, Math.min(8, place.behind)) - 1) * nDepth +
      bucket(place.depthBB, ALL_IN_OR_FOLD_DEPTH_EDGES)
    );
  const size = bucket(place.sizeBB, ALL_IN_OR_FOLD_SIZE_EDGES);
  const bb = place.bigBlind ? 1 : 0;
  return place.kind === 'one'
    ? ((half * SHOVER_GROUPS + shoverGroup(place.shoverBehind)) * nSize + size) * 2 + bb
    : (half * nSize + size) * 2 + bb;
}
function cellOf(t: AofTables, place: AofPlace, ante: boolean): AofCell {
  if (place.kind === 'blind') return ANY_TWO;
  const i = aofCellIndex(place, ante);
  return (place.kind === 'first' ? t.firstIn : place.kind === 'one' ? t.answerOne : t.answerTwo)[
    i
  ]!;
}
if (
  ALL_IN_OR_FOLD_MEASURED.firstIn.length !== 16 * nDepth ||
  ALL_IN_OR_FOLD_MEASURED.answerOne.length !== SHOVER_GROUPS * nSize * 4 ||
  ALL_IN_OR_FOLD_MEASURED.answerTwo.length !== nSize * 4 ||
  ALL_IN_OR_FOLD_SOLVED.firstIn.length !== 16 * nDepth ||
  ALL_IN_OR_FOLD_SOLVED.answerOne.length !== SHOVER_GROUPS * nSize * 4 ||
  ALL_IN_OR_FOLD_SOLVED.answerTwo.length !== nSize * 4
)
  throw new Error('all-in-or-fold: a table does not have its cells');

/** One decision, in big blinds. Stacks are the chips a player can put in this hand (behind plus live; no dead ante). */
export interface AofSpot {
  /** the Horse's hand class (HOLDEM_CLASSES order), its chips and what it has in */
  readonly heroClass: number;
  readonly stackBB: number;
  readonly inBB: number;
  /** everything in the pot now, antes and blinds included */
  readonly potBB: number;
  /** whether the hand has an ante: an all-in of the same size is answered far more often where there is one */
  readonly ante: boolean;
  /** the players all in, in the order they went in */
  readonly allIn: ReadonlyArray<{ readonly place: AofPlace; readonly stackBB: number }>;
  /** players behind the first shover when he shoved (0 where nobody has chosen to) */
  readonly shoverBehind: number;
  /** the players still to act, in order */
  readonly behind: ReadonlyArray<{
    readonly stackBB: number;
    readonly inBB: number;
    readonly bigBlind: boolean;
  }>;
  /** what a lost chip weighs against a won one (1 = chips) */
  readonly lossWeight: number;
}

/** The all-in minus the fold against one set of tables, in big blinds; null where a cell it reads is too thin. */
export function aofAllInValue(s: AofSpot, tables: AofTables): number | null {
  const chosen = s.allIn.filter((p) => p.place.kind !== 'blind').length;
  const top = Math.max(s.stackBB, ...s.allIn.map((p) => p.stackBB));
  const answerer = (
    first: { equity: number; band: number },
    over: { equity: number; band: number },
    stackBB: number,
    inBB: number
  ): OcAnswerer => ({
    fold: 0,
    overCall: 0,
    equityFirst: first.equity,
    equityOver: over.equity,
    bandFirst: first.band,
    bandOver: over.band,
    capBB: stackBB,
    betBB: inBB,
    bubble: s.lossWeight,
  });
  let thin = false;
  const read = (place: AofPlace) => {
    const cell = cellOf(tables, place, s.ante);
    if (cell.players < ALL_IN_OR_FOLD_MIN_PLAYERS) thin = true;
    return { ...against(cell, s.heroClass), band: cell.band };
  };
  const inPot = s.allIn.map((p) => {
    const r = read(p.place);
    return { a: answerer(r, r, p.stackBB, p.stackBB), over: false };
  });
  const behind = s.behind.map((p) => {
    // the Horse's all-in is the first one he faces, or one more
    const first = read(
      chosen === 0
        ? {
            kind: 'one',
            shoverBehind: s.behind.length,
            sizeBB: Math.min(p.stackBB, s.stackBB),
            bigBlind: p.bigBlind,
          }
        : { kind: 'two', sizeBB: Math.min(p.stackBB, top), bigBlind: p.bigBlind }
    );
    const over = read({ kind: 'two', sizeBB: Math.min(p.stackBB, top), bigBlind: p.bigBlind });
    return { first: first.share, over: over.share, a: answerer(first, over, p.stackBB, p.inBB) };
  });
  if (thin) return null;
  const spot: OcSpot = {
    potBB: s.potBB,
    callBB: 0,
    equityCall: 0,
    realisation: 1,
    bubbleCall: s.lossWeight,
    heroClass: s.heroClass,
    heroAllInBB: s.stackBB,
    heroBetBB: s.inBB,
    answerers: null,
  };
  let total = 0;
  const walk = (k: number, chance: number, callers: Array<{ a: OcAnswerer; over: boolean }>) => {
    if (!(chance > 0)) return;
    // the last player, three opponents, or a branch too rare to follow: valued as it stands
    if (
      k === behind.length ||
      callers.length === ALL_IN_OR_FOLD_MAX_OPPONENTS ||
      chance < BRANCH_MIN_CHANCE
    ) {
      total += chance * ocBranchValue(spot, callers);
      return;
    }
    const p = behind[k]!;
    // the first to answer the Horse's own shove, unless somebody chose to be all in before him
    const over = chosen > 0 || callers.length > inPot.length;
    const calls = over ? p.over : p.first;
    walk(k + 1, chance * (1 - calls), callers);
    walk(k + 1, chance * calls, [...callers, { a: p.a, over }]);
  };
  walk(0, 1, inPot);
  return total;
}
/** A branch of answers rarer than this is not followed further. */
const BRANCH_MIN_CHANCE = 1e-5;

export interface AofPrice {
  /** the all-in minus the fold: against the ranges measured, and against a table that prices */
  readonly measured: number;
  readonly solved: number;
  readonly answer: 'all_in' | 'fold' | 'close';
}
/** The price of one decision; null where it is not to be had (too deep, too many all in, a cell too thin). */
export function aofPrice(s: AofSpot): AofPrice | null {
  if (!(s.heroClass >= 0) || !(s.stackBB > s.inBB) || !(s.potBB > 0)) return null;
  if (s.stackBB > ALL_IN_OR_FOLD_MAX_BB || !(s.lossWeight >= 1)) return null;
  if (s.allIn.length > ALL_IN_OR_FOLD_MAX_OPPONENTS || s.allIn.length + s.behind.length === 0)
    return null;
  const measured = aofAllInValue(s, ALL_IN_OR_FOLD_MEASURED);
  const solved = aofAllInValue(s, ALL_IN_OR_FOLD_SOLVED);
  if (measured === null || solved === null) return null;
  const answer =
    Math.min(measured, solved) > ALL_IN_OR_FOLD_CLOSE_BB
      ? 'all_in'
      : Math.max(measured, solved) < -ALL_IN_OR_FOLD_CLOSE_BB
        ? 'fold'
        : 'close';
  return { measured, solved, answer };
}

/** The class index of the Horse's own two cards, or -1. */
export const aofHandClass = holdemExactClassIndex;
/** The class index of a label (tests and the lane's grade). */
export const aofClassIndex = (cls: string): number => HOLDEM_CLASSES.indexOf(cls);
/** The share of all hands a cell goes all in with (tests and receipts). */
export function aofShare(cell: AofCell): number {
  let sum = 0;
  for (let k = 0; k < 169; k++) sum += cell.rate[k]! * holdemClassComboCount(HOLDEM_CLASSES[k]!);
  return sum / 1326;
}
