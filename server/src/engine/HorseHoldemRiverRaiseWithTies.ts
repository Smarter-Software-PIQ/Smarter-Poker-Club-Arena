/**
 * holdemRiverRaiseIsPricedWithTies (PLO lead-20 worker nlh-riverraise, 2026-12-13; default OFF, read `=== true`).
 *
 * THE DEFECT (hand f7bd67ae, 2026-12-06 22:50 Chicago, NLH cash): the board itself was a five-high straight. The Horse
 * bet the pot on the river with a hand whose best five cards were the board, was raised all in, and called 144 bb with
 * a hand that could only tie or lose. Two gaps let it through:
 *  1. No live option priced a call facing a RAISE on the river for a raiser without a record of his own: the river
 *     facing-bet option on in production prices the first bet only, and the own-evidence option leaves an unread
 *     raiser to the brain.
 *  2. The river bluff was priced on people's measured fold with the folds taken from the weakest of his holdings, and
 *     on that board his weakest holdings TIE the Horse: the price counted them as folding a losing hand.
 *
 * THE PRICE, FACING A RIVER RAISE (heads-up at the wager, NLH cash):
 *   every two-card holding the board and the Horse's cards leave the raiser is scored exactly; a holding stands in one
 *   of six regions by the share of holdings it beats (ties half): nut, strong, good, upper middle, lower middle,
 *   bottom (the regions of the river bet prior). Against each region the Horse has an exact WIN share, TIE share and
 *   LOSS share. A region no holding stands in on this board gives its share of his raises to the nearest region of
 *   its own group that holds holdings (top fifth with top fifth, the rest with the rest), then to the other group.
 *
 *     value(call) = sum over regions  s_r x [ win_r x (prize - toCall) + tie_r x (prize / 2 - toCall) - loss_r x toCall ]
 *     prize       = (winnable + toCall) x (1 - rake)
 *
 *   a tie returns only the Horse's half of the final pot; a fold is 0. s_r, the share of his raises from region r, in
 *   this order:
 *     1. HIS OWN shown river raises, once they differ from people's by more than noise: at least
 *        HOLDEM_RIVER_RAISE_OWN_MIN_RAISES of them and a not-top share HOLDEM_RIVER_RAISE_OWN_Z standard errors from
 *        people's. Then his counts against K_own pseudo-raises of people's shares.
 *     2. PEOPLE'S measured river raises (HorseHoldemRiverRaisePeopleTables.json: shown river raises by people, each
 *        player counted once, by the raise's line and size; a cell fewer than four players hold, or in which one
 *        player made over 30% of the raises, is refused and its parent read: line x size -> line -> all -> refused).
 *     3. EQUILIBRIUM: the raise bluffs the share that leaves the call indifferent at the price laid.
 *   The decision so far changes only when the value clears the error of the not-top share it was priced on, the way of
 *   the change: a fold becomes a call when value - error > 0, a call becomes a fold when value + error < 0. A re-raise
 *   the brain made is kept only with the effective nuts (no holding beats the Horse and it beats at least one);
 *   otherwise it becomes the call (value > 0) or the fold.
 *
 * THE PRICE OF A RIVER BET BY A HAND THAT CAN ONLY CHOP (it beats no holding he can have and ties at least one: a
 * hand that plays the board is always one):
 *   it is never a value bet. As a bluff it gains only from folds. His holdings that tie it are the weakest he has, and
 *   no public record can measure how often a person folds a hand that ties (a folded hand is never shown): their fold
 *   is the equilibrium one, at which the bet gains nothing from them. So the measured fold f counts only where it
 *   reaches past the tying share T into holdings that beat the Horse:
 *
 *     gain(bet B into P) = max(0, f - T) x P x (1 - rake)            (a better hand folds: the whole pot)
 *                          - (1 - max(f, T)) x B                      (a better hand continues: the bet is lost)
 *                          - max(0, raise - (1 - T)) x (B + P x (1 - rake) / 2)   (a tying hand raises and the chop is given up)
 *
 *   The bet stands only when gain > 0; otherwise it is a check.
 *
 * Public actions, shown cards and the Horse's own cards only; nothing is keyed on an account or a name; pure; no clock;
 * draws nothing from any random stream.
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
import tables from './HorseHoldemRiverRaisePeopleTables.json' with { type: 'json' };

const R = HOLDEM_FACING_BET_REGION_FROM.length;
const TOP = HOLDEM_FACING_BET_TOP_REGIONS;
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const zeros = (): number[] => new Array<number>(R).fill(0);

export interface HoldemRiverRaisePeopleCell {
  /** people who made a shown river raise in the cell */
  players: number;
  /** their shown river raises */
  raises: number;
  /** the largest share of those raises one player made */
  maxShare: number;
  /** shares by region with each player counted once (they sum to 1); null when the cell is refused */
  share: readonly number[] | null;
}
const T = tables as unknown as {
  version: string;
  minPlayers: number;
  maxPlayerShare: number;
  cells: Record<string, HoldemRiverRaisePeopleCell>;
};
export const HOLDEM_RIVER_RAISE_PEOPLE_VERSION: string = T.version;
/** A cell is read only when at least this many players made its raises. */
export const HOLDEM_RIVER_RAISE_MIN_PLAYERS: number = T.minPlayers;
/** A cell is refused when one player made more than this share of its raises. */
export const HOLDEM_RIVER_RAISE_MAX_PLAYER_SHARE: number = T.maxPlayerShare;
/** His own shown river raises are read from this many on. */
export const HOLDEM_RIVER_RAISE_OWN_MIN_RAISES = 3;
/** ... and only when his not-top share stands this many standard errors from people's (one-sided 95%). */
export const HOLDEM_RIVER_RAISE_OWN_Z = 1.645;
/** Pseudo-raises people's shares keep against his own shown raises (the facing-raise prior strength of the bet read). */
export const HOLDEM_RIVER_RAISE_OWN_PRIOR = 4.8;
/** Pseudo-raises behind the equilibrium anchor's error. */
export const HOLDEM_RIVER_RAISE_ANCHOR_BETS = 20;
/** Raises at or above this many pots (the raise's increment over the pot after a call) are the big cell. */
export const HOLDEM_RIVER_RAISE_BIG_FROM = 0.7;

export type HoldemRiverRaiseLine = 'xr' | 'r';
export type HoldemRiverRaiseSource = 'own' | 'people' | 'equilibrium';

/** The Horse's exact showdown against every holding he can have, by region. */
export interface HoldemRiverShowdown {
  /** holdings the board and the Horse's cards leave him */
  holdings: number;
  /** holdings by region (strongest first) */
  count: readonly number[];
  /** per region, the Horse's share of wins, ties and losses against its holdings (0 where the region is empty) */
  win: readonly number[];
  tie: readonly number[];
  loss: readonly number[];
  /** holdings the Horse beats / ties / loses to, of all */
  wins: number;
  ties: number;
  losses: number;
  /** the Horse's best five cards are the board */
  playsBoard: boolean;
}

/** Null when the cards do not make a river. */
export function holdemRiverShowdown(
  hero: readonly Card[],
  board: readonly Card[]
): HoldemRiverShowdown | null {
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
  const boardScore = scoreHoldemFromBoardBits(bits, false);
  dead[h0] = 1;
  dead[h1] = 1;
  const scores: number[] = [];
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      scores.push(scoreHoldemPlus2Ids(bits, a, b, false));
    }
  }
  const n = scores.length;
  if (n < 2) return null;
  scores.sort((x, y) => x - y);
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
    const v = scores[i] as number;
    while (j + 1 < n && scores[j + 1] === v) j++;
    const p = (i + j) / 2 / (n - 1);
    let region = R - 1;
    for (let r = 0; r < R; r++)
      if (p >= (from[r] as number)) {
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
    playsBoard: mine === boardScore,
  };
}

/**
 * His shares moved off the regions no holding stands in on this board: to the nearest populated region of the same
 * group (top fifth / the rest), else the nearest populated region of the other group. Sums are kept.
 */
export function holdemRiverRaiseSharesOnBoard(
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

export interface HoldemRiverRaisePrice {
  /** the Horse's shares of wins, ties and losses against the priced raise */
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
 * against raises of `share` by region standing on `n` raises; `rake` the marginal share of the final pot the house
 * takes. A tie returns half the final pot.
 */
export function holdemRiverRaiseCallPrice(
  sd: HoldemRiverShowdown,
  share: readonly number[],
  n: number,
  winnable: number,
  toCall: number,
  rake: number
): HoldemRiverRaisePrice | null {
  if (!(winnable > 0) || !(toCall > 0) || !fin(rake) || rake < 0 || rake >= 1) return null;
  const s = holdemRiverRaiseSharesOnBoard(share, sd.count);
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
export function holdemRiverRaiseSizeCell(toCall: number, winnable: number): 'sm' | 'bg' {
  const d = winnable - toCall;
  const ratio = toCall > 0 && d > 0 ? toCall / d : Infinity;
  return ratio >= HOLDEM_RIVER_RAISE_BIG_FROM ? 'bg' : 'sm';
}

function usable(
  cell: HoldemRiverRaisePeopleCell | undefined
): cell is HoldemRiverRaisePeopleCell & {
  share: readonly number[];
} {
  return (
    !!cell &&
    Array.isArray(cell.share) &&
    cell.share.length === R &&
    cell.players >= HOLDEM_RIVER_RAISE_MIN_PLAYERS &&
    cell.maxShare <= HOLDEM_RIVER_RAISE_MAX_PLAYER_SHARE + 1e-12
  );
}

/**
 * People's measured shares of a river raise on this line and of this size: the finest cell that is not refused
 * (line x size -> line -> all); null when every cell is refused. `n` is the players the cell counts once each.
 */
export function holdemRiverRaisePeopleShares(
  line: HoldemRiverRaiseLine,
  size: 'sm' | 'bg',
  cells: Record<string, HoldemRiverRaisePeopleCell> = T.cells
): { share: readonly number[]; n: number; cell: string } | null {
  for (const key of [`${line}|${size}`, `${line}|all`, 'all|all']) {
    const c = cells[key];
    if (usable(c)) return { share: c.share, n: c.players, cell: key };
  }
  return null;
}

export interface HoldemRiverRaiseShares {
  share: readonly number[];
  /** the raises (or players) the shares stand on */
  n: number;
  source: HoldemRiverRaiseSource;
}

/**
 * The shares a river raise is priced on, in order: his own shown river raises (`own`, counts by region) once they
 * differ from the rest by more than noise; people's measured cell; the equilibrium anchor of the price laid.
 */
export function holdemRiverRaiseShares(
  line: HoldemRiverRaiseLine,
  toCall: number,
  winnable: number,
  own: readonly number[] | null | undefined,
  cells: Record<string, HoldemRiverRaisePeopleCell> = T.cells
): HoldemRiverRaiseShares {
  const d = winnable - toCall;
  const anchorRatio = toCall > 0 && d > 0 ? toCall / d : 0;
  const people = holdemRiverRaisePeopleShares(
    line,
    holdemRiverRaiseSizeCell(toCall, winnable),
    cells
  );
  const base: HoldemRiverRaiseShares = people
    ? { share: people.share, n: people.n, source: 'people' }
    : {
        share: holdemFacingBetAnchor(anchorRatio),
        n: HOLDEM_RIVER_RAISE_ANCHOR_BETS,
        source: 'equilibrium',
      };
  if (!own || own.length !== R) return base;
  let m = 0;
  let ownTop = 0;
  for (let r = 0; r < R; r++) {
    const v = fin(own[r]) && (own[r] as number) > 0 ? (own[r] as number) : 0;
    m += v;
    if (r < TOP) ownTop += v;
  }
  if (!(m >= HOLDEM_RIVER_RAISE_OWN_MIN_RAISES)) return base;
  let baseTop = 0;
  for (let r = 0; r < TOP; r++) baseTop += base.share[r] as number;
  const q0 = Math.min(1, Math.max(0, 1 - baseTop));
  const q = 1 - ownTop / m;
  // the spread of the difference under "he raises like the rest": q0 (1 - q0) (1 / his raises + 1 / theirs)
  const se = Math.sqrt(Math.max(1e-9, q0 * (1 - q0)) * (1 / m + 1 / Math.max(1, base.n)));
  if (!(Math.abs(q - q0) >= HOLDEM_RIVER_RAISE_OWN_Z * se)) return base;
  const k = HOLDEM_RIVER_RAISE_OWN_PRIOR;
  const share = zeros();
  for (let r = 0; r < R; r++) {
    const v = fin(own[r]) && (own[r] as number) > 0 ? (own[r] as number) : 0;
    share[r] = (v + k * (base.share[r] as number)) / (m + k);
  }
  const kEff = (k * base.n) / (k + base.n);
  return { share, n: m + kEff, source: 'own' };
}

export type HoldemRiverRaiseVerdict = 'fold' | 'call' | 'stands';

/**
 * What the price does to the decision so far. `raised`: the brain re-raised. A fold becomes a call only when the
 * value clears its error; a call a fold only when it is below zero by its error; a re-raise without the effective
 * nuts becomes the call when the call has value, else the fold; with the effective nuts it stands.
 */
export function holdemRiverRaiseVerdict(
  price: HoldemRiverRaisePrice,
  soFar: 'fold' | 'call' | 'raise',
  effectiveNuts: boolean
): HoldemRiverRaiseVerdict {
  if (soFar === 'raise') {
    if (effectiveNuts) return 'stands';
    return price.value > 0 ? 'call' : 'fold';
  }
  if (soFar === 'fold') return price.value - price.error > 0 ? 'call' : 'stands';
  return price.value + price.error < 0 ? 'fold' : 'stands';
}

/** The Horse holds the effective nuts: no holding he can have beats it, and it beats at least one. */
export function holdemRiverEffectiveNuts(sd: HoldemRiverShowdown): boolean {
  return sd.losses === 0 && sd.wins > 0;
}

/** The Horse can only chop: it beats no holding he can have and ties at least one (a hand that plays the board). */
export function holdemRiverChopOnly(sd: HoldemRiverShowdown): boolean {
  return sd.wins === 0 && sd.ties > 0;
}

/**
 * The gain of a river bet of `bet` into `pot` over the check for a hand that can only chop, his measured fold `fold`
 * and raise `raise` to a bet of that size. His tying holdings are his weakest and their fold is the equilibrium one
 * (the bet gains nothing from them): the measured fold counts only past the tying share.
 */
export function holdemRiverChopBetGain(
  sd: HoldemRiverShowdown,
  pot: number,
  bet: number,
  fold: number,
  raise: number,
  rake: number
): number {
  const tying = sd.holdings > 0 ? sd.ties / sd.holdings : 0;
  const f = Math.min(1, Math.max(0, fin(fold) ? fold : 0));
  const up = Math.min(1, Math.max(0, fin(raise) ? raise : 0));
  const rk = fin(rake) && rake >= 0 && rake < 1 ? rake : 0;
  const prize = pot * (1 - rk);
  return (
    Math.max(0, f - tying) * prize -
    (1 - Math.max(f, tying)) * bet -
    Math.max(0, up - (1 - tying)) * (bet + prize / 2)
  );
}

/** People's raise of a heads-up river bet: the prior the engine's river reads already carry (9 in 100). */
export const HOLDEM_RIVER_CHOP_BET_RAISE_PRIOR = 0.09;
