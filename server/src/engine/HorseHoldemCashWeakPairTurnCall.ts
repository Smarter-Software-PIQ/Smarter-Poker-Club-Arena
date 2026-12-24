/**
 * A WEAK PAIR'S CALL OF A TURN WAGER IN A CASH GAME IS PRICED (holdemCashWeakPairTurnCallIsPriced, default OFF; PLO/NLH
 * lane worker cashtwo25, 2026-12-22).
 *
 * WHY. On the turn of a No Limit Hold'em cash hand the reference decides a call from the hand's equity against a
 * generic range and the pot odds; nothing reads what a wager of THAT size on THAT line holds. Measured on Horse-only
 * hands with every card known (Dec 4 - Dec 21 2026): a turn bet of 0.7 to 1.1 pots is in the top fifth of holdings 66%
 * of the time (77% when the bettor also made the flop's last wager), a bet under 0.4 pot 30%. A weak pair (one pair
 * below the top board card) that called 3/4 pot or more lost 17 +/- 4.5 big blinds a call (n 200), facing a raise 34
 * +/- 9; the same hand calling under 0.4 pot earned
 * (docs/horse-root-causes.d/the-weak-pair-turn-call-never-read-the-wager.md).
 *
 * WHAT. One node: the turn, two players live, the Horse holds a weak pair and faces the street's first bet or a raise
 * of its own bet. A CALL the decision would make is priced:
 *     value = realization x equity x (pot after the call) - the call
 * equity = sum over six regions of (the measured share of such wagers from the region) x (the Horse's exact equity
 * against the holdings of that region, every river card dealt out). The shares come from
 * HorseHoldemCashTurnWagerRanges.json (scripts/ops/holdem-cash-turn-wager-range-fit.mjs): the bettor's actual holding
 * by where it stood on the turn, by kind of wager (bet / raise), size, his flop line and the pot type, each cell pulled
 * toward its parent with 20 pseudo wagers. realization is the measured share of raw equity that weak-pair calls turned
 * into chips with the river still to be bet, by whether the hand also has a strong draw and whether it acts last; a
 * call that closes the betting all in realizes its own measured share. value at or under 0: the call becomes a fold.
 *
 * It never turns a fold into a call and never touches a raise; a hand that is not a weak pair is not its node. The
 * regions and the equities are the ones holdemFacingBetIsTwoSidedAndRecencyPriced reads; this rule answers after it.
 * One table for every bettor: nothing here reads who he is. Pure: no clock, no draw, no I/O.
 */
import type { Card } from '../types.js';
import { holdemCardId, packHoldemBoardBits, scoreHoldemPlus2Ids } from './HorseEval.js';
import { holdemTurnDrawOuts } from './HorseHoldemCashAdaptationParity.js';
import {
  HOLDEM_FACING_BET_REGION_FROM,
  holdemFacingBetSizeCell,
  type HoldemFacingBetLine,
  type HoldemFacingBetPot,
} from './HorseHoldemFacingBetPeoplePrior.js';
import { holdemTurnFacingWagerRegionEquities } from './HorseHoldemFacingBetTwoSided.js';
import tables from './HorseHoldemCashTurnWagerRanges.json' with { type: 'json' };

const T = tables as unknown as {
  version: string;
  rule: { shrinkWagers: number; shrinkCalls: number; drawOuts: number };
  regions: { from: readonly number[] };
  cells: Readonly<Record<string, readonly number[]>>;
  realization: Readonly<Record<string, { n: number; won: number; priced: number }>>;
};
export const CASH_TURN_WAGER_RANGES_VERSION: string = T.version;
export const CASH_TURN_WAGER_RULE = T.rule;
const R = HOLDEM_FACING_BET_REGION_FROM.length;
if (
  T.regions.from.length !== R ||
  T.regions.from.some((x, i) => x !== HOLDEM_FACING_BET_REGION_FROM[i])
)
  throw new Error('HorseHoldemCashTurnWagerRanges.json: its regions are not the engine regions');

const RANK: Readonly<Record<string, number>> = {
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
};

export type TurnWagerKind = 'bet' | 'raise';
export interface WeakPair {
  /** A flush draw or eight or more straight outs with the pair (holdemTurnDrawOuts). */
  readonly draw: boolean;
}

/**
 * The Horse's hand on a four-card board when it is a WEAK PAIR: exactly one pair made with a hole card (or a pocket
 * pair), below the highest board card, and nothing better (no second own pair, no trips, no straight, no flush, no
 * board that pairs twice or trips). Null for every other hand.
 */
export function weakPairOnTurn(hero: readonly Card[], board: readonly Card[]): WeakPair | null {
  if (hero.length !== 2 || board.length !== 4) return null;
  const h = hero.map((c) => RANK[String(c.rank)] ?? 0);
  const b = board.map((c) => RANK[String(c.rank)] ?? 0);
  if (h.some((x) => !x) || b.some((x) => !x)) return null;
  const boardCount = new Map<number, number>();
  for (const r of b) boardCount.set(r, (boardCount.get(r) ?? 0) + 1);
  let boardPairs = 0;
  for (const n of boardCount.values()) {
    if (n >= 3) return null;
    if (n === 2) boardPairs += 1;
  }
  if (boardPairs >= 2) return null;
  const pocket = h[0] === h[1];
  let own: number;
  if (pocket) {
    if (boardCount.has(h[0])) return null; // a set or better
    own = h[0];
  } else {
    const hit0 = boardCount.get(h[0]) ?? 0;
    const hit1 = boardCount.get(h[1]) ?? 0;
    if ((hit0 > 0 && hit1 > 0) || hit0 >= 2 || hit1 >= 2) return null; // two own pairs, or trips
    if (hit0 === 0 && hit1 === 0) return null; // no pair of its own
    own = hit0 > 0 ? h[0] : h[1];
  }
  if (!(own < Math.max(...b))) return null; // top pair or an overpair
  // a made flush or straight with a hole card
  const all = [...hero, ...board];
  for (const suit of new Set(all.map((c) => c.suit)))
    if (all.filter((c) => c.suit === suit).length >= 5) return null;
  const ranks = new Set([...h, ...b]);
  if (ranks.has(14)) ranks.add(1);
  for (let hi = 14; hi >= 5; hi--) {
    let run = true;
    for (let k = 0; k < 5; k++) if (!ranks.has(hi - k)) run = false;
    if (run) return null;
  }
  return { draw: holdemTurnDrawOuts(hero, board) >= T.rule.drawOuts };
}

const zeros = (): number[] => new Array<number>(R).fill(0);
const sum = (c: readonly number[]): number => c.reduce((a, x) => a + x, 0);

/**
 * The shares by region (they sum to 1) of a heads-up turn wager of this kind, size (in pots before it), flop line and
 * pot type: the finest cell pulled toward its parents (kind and size and line -> kind and size -> kind) with
 * `shrinkWagers` pseudo wagers each. n: the wagers of the finest cell.
 */
export function cashTurnWagerShares(
  kind: TurnWagerKind,
  ratio: number,
  line: HoldemFacingBetLine,
  pot: HoldemFacingBetPot
): { share: number[]; n: number } {
  const k = T.rule.shrinkWagers;
  const size = holdemFacingBetSizeCell(ratio);
  const leaves = Object.entries(T.cells);
  const pooled = (prefix: string): number[] => {
    const out = zeros();
    for (const [key, c] of leaves)
      if (key === prefix || key.startsWith(`${prefix}|`))
        for (let i = 0; i < R; i++) out[i] += c[i];
    return out;
  };
  const top = pooled(kind);
  const topN = sum(top);
  let p = topN > 0 ? top.map((x) => x / topN) : zeros().map(() => 1 / R);
  let n = topN;
  for (const prefix of [
    `${kind}|${size}`,
    `${kind}|${size}|${line}`,
    `${kind}|${size}|${line}|${pot}`,
  ]) {
    const c = pooled(prefix);
    n = sum(c);
    p = c.map((x, i) => (x + k * p[i]) / (n + k));
  }
  return { share: p, n };
}

export type TurnCallSeat = 'allIn' | 'last' | 'first';
/** The measured share of raw equity a weak pair's turn call realizes: the cell pulled toward every call. */
export function cashTurnCallRealization(draw: boolean, seat: TurnCallSeat): number {
  const cell = T.realization[seat === 'allIn' ? 'allIn' : `${draw ? 'draw' : 'made'}|${seat}`];
  const all = T.realization.all;
  const base = all && all.priced > 0 ? all.won / all.priced : 1;
  if (!cell || !(cell.priced > 0)) return base;
  const k = T.rule.shrinkCalls;
  const own = cell.won / cell.priced;
  return (cell.n * own + k * base) / (cell.n + k);
}

export interface WeakPairTurnCallPrice {
  readonly equity: number;
  readonly realization: number;
  readonly value: number;
  readonly answer: 'call' | 'fold';
  readonly share: readonly number[];
}

/**
 * The price of the call. winnable: the pot the call can win (the wager in it); toCall: the call; fees: the share of the
 * pot the table takes. Null where the cards do not make a turn.
 */
export function weakPairTurnCallPrice(
  hero: readonly Card[],
  board: readonly Card[],
  spot: {
    kind: TurnWagerKind;
    ratio: number;
    line: HoldemFacingBetLine;
    pot: HoldemFacingBetPot;
    winnable: number;
    toCall: number;
    fees: number;
    seat: TurnCallSeat;
    draw: boolean;
  }
): WeakPairTurnCallPrice | null {
  if (!(spot.winnable > 0) || !(spot.toCall > 0) || !(spot.fees >= 0) || spot.fees >= 1)
    return null;
  const wins = holdemTurnFacingWagerRegionEquities(hero, board);
  if (wins === null) return null;
  const { share } = cashTurnWagerShares(spot.kind, spot.ratio, spot.line, spot.pot);
  let equity = 0;
  for (let i = 0; i < R; i++) equity += share[i] * (wins.wins[i] as number);
  const realization = cashTurnCallRealization(spot.draw, spot.seat);
  const value =
    realization * equity * (spot.winnable + spot.toCall) * (1 - spot.fees) - spot.toCall;
  if (!Number.isFinite(value)) return null;
  return { equity, realization, value, answer: value > 0 ? 'call' : 'fold', share };
}

// ------------------------------------------------------------------------------------------- for the fit and the law
/**
 * The region (0 = nut .. 5 = bottom) one holding stands in on this turn among every two-card holding the board and the
 * facing player's cards leave, exactly as holdemTurnFacingBetRegionEquities cuts them. Null when the cards do not make
 * a turn or the holding shares a card with them.
 */
export function turnHoldingRegion(
  facing: readonly Card[],
  board: readonly Card[],
  holding: readonly Card[]
): number | null {
  if (facing.length !== 2 || board.length !== 4 || holding.length !== 2) return null;
  const dead = new Uint8Array(64);
  const ids = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    const id = holdemCardId(board[i] as Card);
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
    ids[i] = id;
  }
  for (const c of facing) {
    const id = holdemCardId(c);
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
  }
  const v0 = holdemCardId(holding[0] as Card);
  const v1 = holdemCardId(holding[1] as Card);
  if (v0 < 0 || v1 < 0 || v0 === v1 || dead[v0] || dead[v1]) return null;
  const bits4 = packHoldemBoardBits(ids, 4);
  const mine = scoreHoldemPlus2Ids(bits4, v0, v1, false);
  let below = 0;
  let equal = 0;
  let n = 0;
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      const s = scoreHoldemPlus2Ids(bits4, a, b, false);
      n += 1;
      if (s < mine) below += 1;
      else if (s === mine) equal += 1;
    }
  }
  if (n < 2) return null;
  // the holdings tied with it sit at sorted places below .. below + equal - 1: their middle, as the engine ranks ties
  const p = (below + (below + equal - 1)) / 2 / (n - 1);
  for (let r = 0; r < R; r++) if (p >= (HOLDEM_FACING_BET_REGION_FROM[r] as number)) return r;
  return R - 1;
}

/** The exact equity of `hero` against `villain` on this turn (every river card, ties half). Null on bad cards. */
export function turnEquityAgainst(
  hero: readonly Card[],
  board: readonly Card[],
  villain: readonly Card[]
): number | null {
  if (hero.length !== 2 || board.length !== 4 || villain.length !== 2) return null;
  const dead = new Uint8Array(64);
  const ids = new Uint8Array(5);
  const all = [...board, ...hero, ...villain].map((c) => holdemCardId(c));
  for (const id of all) {
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
  }
  for (let i = 0; i < 4; i++) ids[i] = all[i];
  let w = 0;
  let n = 0;
  for (let c = 0; c < 52; c++) {
    if (dead[c]) continue;
    ids[4] = c;
    const bits5 = packHoldemBoardBits(ids, 5);
    const a = scoreHoldemPlus2Ids(bits5, all[4], all[5], false);
    const b = scoreHoldemPlus2Ids(bits5, all[6], all[7], false);
    w += a > b ? 1 : a === b ? 0.5 : 0;
    n += 1;
  }
  return n > 0 ? w / n : null;
}
