/**
 * holdemRiverChopBetAndRaiseCallArePriced (PLO lead-20 worker riverraise2, 2026-12-13; default OFF, read `=== true`).
 * Successor of holdemRiverRaiseIsPricedWithTies (PR #13368, graded once, Evidence NOT MET). Keeps its part that won on
 * real hands (a river bet by a hand that can only chop is never a value bet), drops its part that lost (re-raises
 * only with the effective nuts: today's re-raise decisions are untouched here), and folds a strong hand only on
 * evidence that is large enough.
 *
 * THE DEFECT (hand f7bd67ae, 2026-12-06 22:50 Chicago, NLH cash): the board itself was a five-high straight. The Horse
 * bet the pot on the river with a hand whose best five cards were the board, was raised all in, and called 144 bb with
 * a hand that could only tie or lose.
 *
 * 1. BETTING THE RIVER (nothing to call) WITH A HAND THAT CANNOT BEAT ANY HOLDING HE CAN HAVE (a hand that plays the
 *    board is always one): it is never a value bet. As a bluff, against every two-card holding the board and the
 *    Horse's cards leave him (T = the share of them that tie the Horse), chops counted as chops:
 *
 *      a tying holding  folds  (fT): the Horse wins the pot          instead of half of it
 *                       calls      : the pot is split                 (the bet costs only the rake on it)
 *                       raises (rT): the Horse gives up its half and the bet (it is raised off the chop)
 *      a better holding folds only where his measured fold f reaches past every tying holding (his weakest):
 *                       fB = max(0, f - T) / (1 - T); otherwise the bet is lost.
 *
 *      gain = T [ fT P'/2 - (1 - fT - rT) r B - rT (P'/2 + B) ] + (1 - T) [ fB P' - (1 - fB) B ],  P' = P (1 - r)
 *
 *    fT and rT are people's measured play of a tying hand facing a river bet (HorseHoldemRiverChopAndRaiseTables.json,
 *    measured on hands before 2026-12-14, each player once); f is his fold to that size (the read of
 *    holdemRiverBluffIsPricedOnPeople). The bet stands only when gain > 0; otherwise it is a check.
 *
 * 2. FACING A RIVER RAISE (two or more river wagers, the last one his), a call or a fold the brain chose:
 *      value(call) = sum over regions s_r [ win_r (prize - toCall) + tie_r (prize / 2 - toCall) - loss_r toCall ],
 *      prize = (winnable + toCall)(1 - rake): a tie returns half the final pot.
 *    s_r, the share of his raises by region, in this order:
 *      a. HIS OWN shown river raises, once they differ from people's measured shares by more than noise (at least
 *         HOLDEM_RIVER_CR_OWN_MIN_RAISES of them, a not-top share HOLDEM_RIVER_CR_OWN_Z standard errors away);
 *      b. PEOPLE'S measured river-raise showdowns (each player counted once, a cell one player holds over 30% of
 *         refused), ONLY when the cell holds at least HOLDEM_RIVER_CR_MIN_PLAYERS distinct players;
 *      c. otherwise NOTHING: the decision is today's.
 *    A fold becomes a call when value - error > 0; a call becomes a fold when value + error < 0 (error = the sampling
 *    error of the not-top share) - except that on people's table a straight or better that beats at least one holding
 *    is never folded. A re-raise the brain chose is today's decision. The option never makes a raise.
 *
 * Public actions, shown cards and the Horse's own cards only; nothing is keyed on an account or a name, or on whether
 * the opponent is a person or a Horse; pure; no clock; draws nothing from any random stream.
 *
 * SPEED (the first build's replay p99 was 3.39 times off): the full 990-holding showdown is computed only where it
 * prices: a bet is first screened by a scan that stops at the first holding the Horse beats (almost every bet stops
 * within a few holdings); a raise is first looked up for a usable source (none: nothing is computed); a re-raise is
 * never priced. Scores sort as a typed array.
 */
import type { Card } from '../types.js';
import {
  holdemCardId,
  packHoldemBoardBits,
  scoreHoldemFromBoardBits,
  scoreHoldemPlus2Ids,
} from './HorseEval.js';
import {
  HOLDEM_FACING_BET_REGION_FROM,
  HOLDEM_FACING_BET_TOP_REGIONS,
  holdemFacingBetAnchor,
} from './HorseHoldemFacingBetPeoplePrior.js';
import tables from './HorseHoldemRiverChopAndRaiseTables.json' with { type: 'json' };

const R = HOLDEM_FACING_BET_REGION_FROM.length;
const TOP = HOLDEM_FACING_BET_TOP_REGIONS;
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const zeros = (): number[] => new Array<number>(R).fill(0);
const clamp01 = (x: number): number => Math.min(1, Math.max(0, fin(x) ? x : 0));

export interface HoldemRiverCrPeopleCell {
  /** distinct people who made a shown river raise in the cell */
  players: number;
  /** their shown river raises */
  raises: number;
  /** the largest share of those raises one player made */
  maxShare: number;
  /** shares by region with each player counted once (they sum to 1); null when the cell is refused */
  share: readonly number[] | null;
}
interface Tables {
  version: string;
  minPlayers: number;
  maxPlayerShare: number;
  bigFrom: number;
  cells: Record<string, HoldemRiverCrPeopleCell>;
  tie: { fold: number; raise: number };
}
const T = tables as unknown as Tables;
export const HOLDEM_RIVER_CR_VERSION: string = T.version;
/** People's table is read only when the cell holds at least this many distinct players (lead ruling: 30). */
export const HOLDEM_RIVER_CR_MIN_PLAYERS: number = T.minPlayers;
/** A cell is refused when one player made more than this share of its raises. */
export const HOLDEM_RIVER_CR_MAX_PLAYER_SHARE: number = T.maxPlayerShare;
/** Raises at or above this many pots (the raise's increment over the pot after a call) are the big cell. */
export const HOLDEM_RIVER_CR_BIG_FROM: number = T.bigFrom;
/** People's measured fold of a holding that ties the bettor, facing a river bet. */
export const HOLDEM_RIVER_CR_TIE_FOLD: number = clamp01(T.tie.fold);
/** People's measured raise of a holding that ties the bettor, facing a river bet. */
export const HOLDEM_RIVER_CR_TIE_RAISE: number = clamp01(T.tie.raise);
/** His own shown river raises are read from this many on. */
export const HOLDEM_RIVER_CR_OWN_MIN_RAISES = 3;
/** ... and only when his not-top share stands this many standard errors from people's (one-sided 95%). */
export const HOLDEM_RIVER_CR_OWN_Z = 1.645;
/** Pseudo-raises people's shares keep against his own shown raises. */
export const HOLDEM_RIVER_CR_OWN_PRIOR = 4.8;
/** The made category of a straight (scores are category x 2^20 + tiebreak). */
const CAT_STRAIGHT = 5;
const CAT_UNIT = 1 << 20;

export type HoldemRiverCrLine = 'xr' | 'r';
export type HoldemRiverCrSource = 'own' | 'people';

/** The Horse's exact showdown against every holding he can have, by region. */
export interface HoldemRiverCrShowdown {
  holdings: number;
  count: readonly number[];
  win: readonly number[];
  tie: readonly number[];
  loss: readonly number[];
  wins: number;
  ties: number;
  losses: number;
  /** the Horse's best five cards are the board */
  playsBoard: boolean;
  /** the Horse's made category is a straight or better */
  straightOrBetter: boolean;
}

interface Packed {
  bits: ReturnType<typeof packHoldemBoardBits>;
  dead: Uint8Array;
  mine: number;
  board: number;
}
function pack(hero: readonly Card[], board: readonly Card[]): Packed | null {
  if (hero.length !== 2 || board.length !== 5) return null;
  const dead = new Uint8Array(64);
  const ids = new Uint8Array(5);
  for (let i = 0; i < 5; i++) {
    const id = holdemCardId(board[i] as Card);
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
    ids[i] = id;
  }
  const h0 = holdemCardId(hero[0] as Card);
  const h1 = holdemCardId(hero[1] as Card);
  if (h0 < 0 || h1 < 0 || h0 === h1 || dead[h0] || dead[h1]) return null;
  const bits = packHoldemBoardBits(ids, 5);
  const mine = scoreHoldemPlus2Ids(bits, h0, h1, false);
  dead[h0] = 1;
  dead[h1] = 1;
  return { bits, dead, mine, board: scoreHoldemFromBoardBits(bits, false) };
}

/**
 * True when the Horse beats at least one holding he can have. Stops at the first such holding: a hand above the
 * board's own score beats almost every holding, so the scan is a few evaluations for nearly every bet. Null when the
 * cards do not make a river.
 */
export function holdemRiverCrBeatsAny(
  hero: readonly Card[],
  board: readonly Card[]
): boolean | null {
  const p = pack(hero, board);
  if (p === null) return null;
  // every holding scores at least the board: a hand that plays the board beats none
  if (p.mine === p.board) return false;
  const { bits, dead, mine } = p;
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      if (scoreHoldemPlus2Ids(bits, a, b, false) < mine) return true;
    }
  }
  return false;
}

/**
 * A straight or better that beats at least one holding: on people's table such a call is never folded, so its price
 * is not computed (the screen stops at the first holding it beats).
 */
export function holdemRiverCrStrongOnPeople(
  hero: readonly Card[],
  board: readonly Card[]
): boolean {
  const p = pack(hero, board);
  if (p === null || Math.floor(p.mine / CAT_UNIT) < CAT_STRAIGHT) return false;
  return holdemRiverCrBeatsAny(hero, board) === true;
}

// The last showdown, by its seven cards: a node decided more than once (several seeds, a shadow re-decision) scores
// its 990 holdings once. Same cards, same answer: a cache of one entry, never a different result.
let lastKey = -1;
let lastShowdown: HoldemRiverCrShowdown | null = null;
function cardsKey(hero: readonly Card[], board: readonly Card[]): number {
  let k = 0;
  for (const c of board) k = k * 52 + holdemCardId(c);
  for (const c of hero) k = k * 52 + holdemCardId(c);
  return k;
}

/** The full showdown. Null when the cards do not make a river. */
export function holdemRiverCrShowdown(
  hero: readonly Card[],
  board: readonly Card[]
): HoldemRiverCrShowdown | null {
  if (hero.length !== 2 || board.length !== 5) return null;
  const key = cardsKey(hero, board);
  if (key === lastKey && lastShowdown !== null) return lastShowdown;
  const sd = showdownOf(hero, board);
  if (sd !== null) {
    lastKey = key;
    lastShowdown = sd;
  }
  return sd;
}

function showdownOf(hero: readonly Card[], board: readonly Card[]): HoldemRiverCrShowdown | null {
  const p = pack(hero, board);
  if (p === null) return null;
  const { bits, dead, mine } = p;
  const scores = new Int32Array(990);
  let n = 0;
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      scores[n++] = scoreHoldemPlus2Ids(bits, a, b, false);
    }
  }
  if (n < 2) return null;
  const sorted = scores.subarray(0, n).sort();
  const count = zeros();
  const win = zeros();
  const tie = zeros();
  const loss = zeros();
  const from = HOLDEM_FACING_BET_REGION_FROM;
  let wins = 0;
  let ties = 0;
  let losses = 0;
  for (let i = 0; i < n; ) {
    let j = i;
    const v = sorted[i] as number;
    while (j + 1 < n && sorted[j + 1] === v) j++;
    const pos = (i + j) / 2 / (n - 1);
    let region = R - 1;
    for (let r = 0; r < R; r++)
      if (pos >= (from[r] as number)) {
        region = r;
        break;
      }
    const m = j - i + 1;
    count[region] = (count[region] as number) + m;
    if (mine > v) {
      win[region] = (win[region] as number) + m;
      wins += m;
    } else if (mine === v) {
      tie[region] = (tie[region] as number) + m;
      ties += m;
    } else {
      loss[region] = (loss[region] as number) + m;
      losses += m;
    }
    i = j + 1;
  }
  for (let r = 0; r < R; r++) {
    const c = count[r] as number;
    if (c > 0) {
      win[r] = (win[r] as number) / c;
      tie[r] = (tie[r] as number) / c;
      loss[r] = (loss[r] as number) / c;
    }
  }
  return {
    holdings: n,
    count,
    win,
    tie,
    loss,
    wins,
    ties,
    losses,
    playsBoard: mine === p.board,
    straightOrBetter: Math.floor(mine / CAT_UNIT) >= CAT_STRAIGHT,
  };
}

/**
 * His shares moved off the regions no holding stands in on this board: to the nearest populated region of the same
 * group (top fifth / the rest), else the nearest populated region of the other group. Sums are kept.
 */
export function holdemRiverCrSharesOnBoard(
  share: readonly number[],
  count: readonly number[]
): number[] {
  const out = zeros();
  const nearest = (r: number, lo: number, hi: number): number => {
    for (let d = 1; d < R; d++) {
      const down = r + d;
      const up = r - d;
      if (down < hi && down >= lo && (count[down] as number) > 0) return down;
      if (up >= lo && up < hi && (count[up] as number) > 0) return up;
    }
    return -1;
  };
  for (let r = 0; r < R; r++) {
    const s = fin(share[r]) && (share[r] as number) > 0 ? (share[r] as number) : 0;
    if (!(s > 0)) continue;
    if ((count[r] as number) > 0) {
      out[r] = (out[r] as number) + s;
      continue;
    }
    const own = r < TOP ? nearest(r, 0, TOP) : nearest(r, TOP, R);
    const to = own >= 0 ? own : nearest(r, 0, R);
    if (to >= 0) out[to] = (out[to] as number) + s;
  }
  return out;
}

export interface HoldemRiverCrPrice {
  win: number;
  tie: number;
  loss: number;
  /** the value of the call in chips, counted from the decision (a fold is 0) */
  value: number;
  /** one standard error of that value from the sampling error of the not-top share */
  error: number;
}

/**
 * The call of `toCall` to win `winnable` (the pot as it stands, less any part of his raise the Horse cannot match)
 * against raises of `share` by region standing on `n`; `rake` the marginal share of the final pot the house takes.
 */
export function holdemRiverCrCallPrice(
  sd: HoldemRiverCrShowdown,
  share: readonly number[],
  n: number,
  winnable: number,
  toCall: number,
  rake: number
): HoldemRiverCrPrice | null {
  if (!(winnable > 0) || !(toCall > 0) || !fin(rake) || rake < 0 || rake >= 1) return null;
  const s = holdemRiverCrSharesOnBoard(share, sd.count);
  let total = 0;
  for (let r = 0; r < R; r++) total += s[r] as number;
  if (!(total > 0)) return null;
  const prize = (winnable + toCall) * (1 - rake);
  const of = (r: number): number =>
    (sd.win[r] as number) * (prize - toCall) +
    (sd.tie[r] as number) * (prize / 2 - toCall) -
    (sd.loss[r] as number) * toCall;
  let win = 0;
  let tie = 0;
  let loss = 0;
  let value = 0;
  let top = 0;
  let topValue = 0;
  for (let r = 0; r < R; r++) {
    const w = (s[r] as number) / total;
    win += w * (sd.win[r] as number);
    tie += w * (sd.tie[r] as number);
    loss += w * (sd.loss[r] as number);
    value += w * of(r);
    if (r < TOP) {
      top += w;
      topValue += w * of(r);
    }
  }
  const q = Math.min(1, Math.max(0, 1 - top));
  const vTop = top > 0 ? topValue / top : 0;
  const vRest = q > 0 ? (value - topValue) / q : vTop;
  const se = Math.sqrt((q * (1 - q)) / Math.max(1, n));
  const error = Math.abs(vRest - vTop) * se;
  if (!fin(value) || !fin(error)) return null;
  return { win, tie, loss, value, error };
}

/** The size cell of a raise laying `toCall` to win `winnable`: its increment over the pot after a call. */
export function holdemRiverCrSizeCell(toCall: number, winnable: number): 'sm' | 'bg' {
  const d = winnable - toCall;
  const ratio = toCall > 0 && d > 0 ? toCall / d : Infinity;
  return ratio >= HOLDEM_RIVER_CR_BIG_FROM ? 'bg' : 'sm';
}

function usable(
  cell: HoldemRiverCrPeopleCell | undefined
): cell is HoldemRiverCrPeopleCell & { share: readonly number[] } {
  return (
    !!cell &&
    Array.isArray(cell.share) &&
    cell.share.length === R &&
    cell.players >= HOLDEM_RIVER_CR_MIN_PLAYERS &&
    cell.maxShare <= HOLDEM_RIVER_CR_MAX_PLAYER_SHARE + 1e-12
  );
}

/**
 * People's measured shares of a river raise on this line and of this size: the finest cell that holds at least
 * HOLDEM_RIVER_CR_MIN_PLAYERS distinct players and no player over the cap (line x size -> line -> all); null when
 * none does.
 */
export function holdemRiverCrPeopleShares(
  line: HoldemRiverCrLine,
  size: 'sm' | 'bg',
  cells: Record<string, HoldemRiverCrPeopleCell> = T.cells
): { share: readonly number[]; n: number; cell: string } | null {
  for (const key of [`${line}|${size}`, `${line}|all`, 'all|all']) {
    const c = cells[key];
    if (usable(c)) return { share: c.share, n: c.players, cell: key };
  }
  return null;
}

/**
 * The yardstick his own raises are tested against: people's finest measured cell no player dominates, whatever its
 * player count (a yardstick, not a price), else the equilibrium anchor of the price laid.
 */
function reference(
  line: HoldemRiverCrLine,
  size: 'sm' | 'bg',
  anchorRatio: number,
  cells: Record<string, HoldemRiverCrPeopleCell>
): { share: readonly number[]; n: number } {
  for (const key of [`${line}|${size}`, `${line}|all`, 'all|all']) {
    const c = cells[key];
    if (
      c &&
      Array.isArray(c.share) &&
      c.share.length === R &&
      c.players >= 1 &&
      c.maxShare <= HOLDEM_RIVER_CR_MAX_PLAYER_SHARE + 1e-12
    )
      return { share: c.share, n: c.players };
  }
  return { share: holdemFacingBetAnchor(anchorRatio), n: 20 };
}

export interface HoldemRiverCrShares {
  share: readonly number[];
  /** the raises (or players) the shares stand on */
  n: number;
  source: HoldemRiverCrSource;
}

/**
 * The shares a river raise is priced on: his own shown river raises (`own`, counts by region) once they differ from
 * people's by more than noise; else people's measured cell when it holds enough distinct players; else null (the
 * decision is today's).
 */
export function holdemRiverCrShares(
  line: HoldemRiverCrLine,
  toCall: number,
  winnable: number,
  own: readonly number[] | null | undefined,
  cells: Record<string, HoldemRiverCrPeopleCell> = T.cells
): HoldemRiverCrShares | null {
  const size = holdemRiverCrSizeCell(toCall, winnable);
  const people = holdemRiverCrPeopleShares(line, size, cells);
  const base: HoldemRiverCrShares | null = people
    ? { share: people.share, n: people.n, source: 'people' }
    : null;
  if (!own || own.length !== R) return base;
  let m = 0;
  let ownTop = 0;
  for (let r = 0; r < R; r++) {
    const v = fin(own[r]) && (own[r] as number) > 0 ? (own[r] as number) : 0;
    m += v;
    if (r < TOP) ownTop += v;
  }
  if (!(m >= HOLDEM_RIVER_CR_OWN_MIN_RAISES)) return base;
  const d = winnable - toCall;
  const ref = base ?? reference(line, size, toCall > 0 && d > 0 ? toCall / d : 0, cells);
  let refTop = 0;
  for (let r = 0; r < TOP; r++) refTop += ref.share[r] as number;
  const q0 = Math.min(1, Math.max(0, 1 - refTop));
  const q = 1 - ownTop / m;
  const se = Math.sqrt(Math.max(1e-9, q0 * (1 - q0)) * (1 / m + 1 / Math.max(1, ref.n)));
  if (!(Math.abs(q - q0) >= HOLDEM_RIVER_CR_OWN_Z * se)) return base;
  const k = HOLDEM_RIVER_CR_OWN_PRIOR;
  const share = zeros();
  for (let r = 0; r < R; r++) {
    const v = fin(own[r]) && (own[r] as number) > 0 ? (own[r] as number) : 0;
    share[r] = (v + k * (ref.share[r] as number)) / (m + k);
  }
  const kEff = (k * ref.n) / (k + ref.n);
  return { share, n: m + kEff, source: 'own' };
}

export type HoldemRiverCrVerdict = 'fold' | 'call' | 'stands';

/**
 * What the price does to a call or a fold the brain chose. A fold becomes a call only when the value clears its error;
 * a call a fold only when it is below zero by its error, and never, on people's table, for a straight or better that
 * beats at least one holding.
 */
export function holdemRiverCrVerdict(
  price: HoldemRiverCrPrice,
  soFar: 'fold' | 'call',
  source: HoldemRiverCrSource,
  sd: Pick<HoldemRiverCrShowdown, 'straightOrBetter' | 'wins'>
): HoldemRiverCrVerdict {
  if (soFar === 'fold') return price.value - price.error > 0 ? 'call' : 'stands';
  if (!(price.value + price.error < 0)) return 'stands';
  if (source === 'people' && sd.straightOrBetter && sd.wins > 0) return 'stands';
  return 'fold';
}

/**
 * The gain over the check of a river bet of `bet` (matched) into `pot` by a hand that beats no holding he can have,
 * his measured fold `fold` to a bet of that size, a tying holding's fold `tieFold` and raise `tieRaise`; `rake` the
 * marginal share of the final pot the house takes. Chops are chops: a tying holding that calls splits the pot.
 */
export function holdemRiverCrChopBetGain(
  sd: Pick<HoldemRiverCrShowdown, 'holdings' | 'ties'>,
  pot: number,
  bet: number,
  fold: number,
  tieFold: number,
  tieRaise: number,
  rake: number
): number {
  const t = sd.holdings > 0 ? sd.ties / sd.holdings : 0;
  const f = clamp01(fold);
  const fT = clamp01(tieFold);
  const rT = Math.min(1 - fT, clamp01(tieRaise));
  const cT = Math.max(0, 1 - fT - rT);
  const rk = fin(rake) && rake >= 0 && rake < 1 ? rake : 0;
  const pp = pot * (1 - rk);
  const fB = t < 1 ? Math.max(0, f - t) / (1 - t) : 0;
  return (
    t * (fT * (pp / 2) - cT * rk * bet - rT * (pp / 2 + bet)) + (1 - t) * (fB * pp - (1 - fB) * bet)
  );
}
