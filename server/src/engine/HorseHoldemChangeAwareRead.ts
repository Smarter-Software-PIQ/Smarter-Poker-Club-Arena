/**
 * A HEADS-UP NO-LIMIT HOLD'EM CASH FLOP OR TURN FACING THE STREET'S FIRST BET, PRICED ON A READ OF THE BETTOR THAT KEEPS
 * HIS LONG-RUN RECORD AND CATCHES A STYLE CHANGE AS FAST AS THE EVIDENCE ALLOWS (holdemFlopTurnCallReadsTheBettorChangeAware,
 * default OFF; PLO / Horse strategy lane lead-20 worker holdemreads20, 2026-12-13; owner order: the Horses read each
 * player in real time from his own data, not blanket rules or defaults).
 *
 * WHY (lane audit nlh7-cash, Dec 6-13 2026). (a) Every frequency counter a Horse reads decays with a 30-hand half-life, so
 * a 1,782-hand player is read on his last ~44 hands; (b) the counters are split by table size (heads-up / 3-5 / 6+), and
 * 9% of the decisions against people used the prior although the person's own record existed at another table size;
 * (c) facing pot-size flop and turn bets the Horses fold 67-72% where a call breaks even at 47%.
 *
 * THE READ (one function for every opponent; nothing keyed on an account, a name or a person/Horse flag):
 *  1. Two layers of the same public evidence: the RECENT layer and the OLDER layer. For his wager frequency the recent
 *     layer is the Horse's decayed counter at the hand's table size (HorseMind.getExploitCounters: bets when checked to,
 *     30-hand half-life); the older layer is his lifetime record in the opponent HUD (the decision packet's raw lifetime
 *     count `lc` minus its 7-day recency layer, backed out of `eff` = 0.25 lifetime + 0.75 recency). For his shown
 *     strength (vs.<street>.<line>.<size>: the share of his wagers shown at a showdown with a straight or better) the
 *     recent layer is the HUD's recency layer and the older one the rest of his lifetime.
 *  2. Each layer is read as his rate relative to people's rate (log-odds), with its sampling variance.
 *  3. THE CHANGE DETECTOR (measured, not a fixed half-life): the probability that the two layers describe the same
 *     player, P = pi0 N(d; 0, V) / (pi0 N(d; 0, V) + (1 - pi0) N(d; 0, V + tau2)), d = recent - older, V their summed
 *     variances, pi0 and tau2 fitted on development hands (HorseHoldemChangeAwareReadTables.json). The read is
 *     P x (the two layers pooled by precision) + (1 - P) x (the recent layer alone): the long record's weight grows with
 *     its evidence and shrinks the moment his recent play differs from it by more than noise.
 *  4. A THIN TABLE SIZE BORROWS: when the window at the hand's table size holds under 15 decayed opportunities, his
 *     windows at the other table sizes are added, each moved by the measured shift between the two sizes (people, each
 *     counted once) and weighted down by that shift's own spread; only then does the population answer.
 *  5. The population is the average PERSON, each counted once; a cell one person holds over 30% of is refused.
 *
 * THE PRICE. His bet range: people's measured cell for this street, size, line (who made the previous street's last
 * wager) and pot type (flop: this module's table; turn: HorseHoldemFacingBetPeoplePriorTables.json), its value share
 * moved by his change-aware shown-strength read with the measured slope. The Horse's equity against each region of
 * that range (flop: 36 deterministic turn-and-river runouts; turn: every river card), minus the measured cost of the
 * later streets (the share of pot + call a one-street price over-values a call by, from real Horse calls), scaled by
 * his change-aware frequency of wagering the next street relative to people's (a passive bettor costs less later).
 * TWO-WAY, ONLY WHERE HIS READ SUPPORTS IT: a fold becomes a call only when the call is worth more against him than
 * against the average player AND still positive with his value share moved 0.6745 standard errors toward value; a
 * call becomes a fold only in the mirror case. An unread bettor reads exactly as the average player and nothing
 * changes. Never raises. Pure; draws nothing from fastRandom.
 */
import type { Card } from '../types.js';
import { holdemCardId, packHoldemBoardBits, scoreHoldemPlus2Ids } from './HorseEval.js';
import tables from './HorseHoldemChangeAwareReadTables.json' with { type: 'json' };
import priorTables from './HorseHoldemFacingBetPeoplePriorTables.json' with { type: 'json' };

type Cells = Record<string, readonly number[]>;
const T = tables as unknown as {
  version: string;
  flopCells: Cells;
  ownShown: { flop: { priorStrength: number } | null; turn: { priorStrength: number } | null };
  freqPop: Record<string, number | null>;
  vsPop: Record<string, number | null>;
  scopePop: Record<string, number | null>;
  scopeShift: Record<string, { mean: number; var: number; players: number }>;
  popFreq: number;
  popShown: number;
  detector: { pi0: number; tau2: number };
  map: { shown: number; freq: number };
  laterStreetCost: { flop: number; turn: number };
  window: { thinOpps: number; recentHalfLifeDays: number; hudLifetimeFloor: number };
};
const PT = priorTables as unknown as {
  regions: { from: readonly number[]; top: number };
  cells: Cells;
};

export const HOLDEM_CHANGE_AWARE_READ_VERSION: string = T.version;
export const HOLDEM_CHANGE_AWARE_REGION_FROM: readonly number[] = PT.regions.from;
export const HOLDEM_CHANGE_AWARE_TOP: number = PT.regions.top;
const R = PT.regions.from.length;
/** Pseudo-bets of every shrink step of a population cell (the people prior's own). */
export const HOLDEM_CHANGE_AWARE_CELL_K = 20;
/** The normal quantile of 0.75: a change is made only when P(the alternative is better) >= 0.75. */
export const HOLDEM_CHANGE_AWARE_Z = 0.6744897501960817;
/** Flop equities: this many turn-and-river runouts, taken at a fixed stride over the ordered runouts. */
export const HOLDEM_CHANGE_AWARE_FLOP_RUNOUTS = 36;
/** Holdings priced per region: at most this many, taken at a fixed stride over the region's holdings (cost law). */
export const HOLDEM_CHANGE_AWARE_REGION_SAMPLE = 32;
export const HOLDEM_CHANGE_AWARE_THIN_OPPS: number = T.window.thinOpps;
export const HOLDEM_CHANGE_AWARE_HUD_FLOOR: number = T.window.hudLifetimeFloor;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clip = (p: number): number => Math.min(1 - 1e-4, Math.max(1e-4, p));
const logit = (p: number): number => Math.log(clip(p) / (1 - clip(p)));
const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));
const zeros = (): number[] => new Array<number>(R).fill(0);

/** A layer of his evidence: hits s of n opportunities (decayed or weighted counts allowed). */
export interface ReadLayer {
  s: number;
  n: number;
}
/** His rate relative to people's, in log-odds, and its variance (null: no evidence). */
export interface RelativeRead {
  r: number;
  v: number;
}

/** A layer read relative to people's rate `p` (two pseudo-observations at `p` keep a rate of 0 or 1 finite). */
export function relativeOf(layer: ReadLayer | null | undefined, p: number): RelativeRead | null {
  if (!layer || !fin(layer.s) || !fin(layer.n) || !(layer.n > 0) || !fin(p)) return null;
  const n = layer.n;
  const s = Math.min(n, Math.max(0, layer.s));
  const q = clip((s + 2 * p) / (n + 2));
  return { r: logit(q) - logit(p), v: 1 / ((n + 2) * q * (1 - q)) };
}

/** THE CHANGE DETECTOR: P(same player) and the read it gives (see the header). */
export function holdemChangeAwareRead(
  recent: RelativeRead | null,
  older: RelativeRead | null,
  pi0: number = T.detector.pi0,
  tau2: number = T.detector.tau2
): { r: number; v: number; pSame: number | null; evidence: boolean } {
  if (!recent && !older) return { r: 0, v: Infinity, pSame: null, evidence: false };
  if (!older) return { r: recent!.r, v: recent!.v, pSame: null, evidence: true };
  if (!recent) return { r: older.r, v: older.v, pSame: 1, evidence: true };
  const d = recent.r - older.r;
  const V = recent.v + older.v;
  const l0 = Math.exp((-d * d) / (2 * V)) / Math.sqrt(V);
  const l1 = Math.exp((-d * d) / (2 * (V + tau2))) / Math.sqrt(V + tau2);
  const den = pi0 * l0 + (1 - pi0) * l1;
  const P = den > 0 ? (pi0 * l0) / den : 0;
  const wp = 1 / recent.v + 1 / older.v;
  const pool = (recent.r / recent.v + older.r / older.v) / wp;
  const r = P * pool + (1 - P) * recent.r;
  const v = P * (1 / wp) + (1 - P) * recent.v + P * (1 - P) * (pool - recent.r) ** 2;
  return { r, v, pSame: P, evidence: true };
}

export type HoldemReadSize = 'hu' | 'short' | 'full';
export const HOLDEM_READ_SIZES: readonly HoldemReadSize[] = ['hu', 'short', 'full'];

/**
 * His wager-frequency window at the hand's table size, read relative to people's rate there; when it holds under
 * HOLDEM_CHANGE_AWARE_THIN_OPPS decayed opportunities his other sizes' windows are added, each moved by the measured
 * shift between the sizes and counted at no more than the evidence that shift's spread leaves.
 */
export function holdemWindowWithBorrow(
  windows: Partial<Record<HoldemReadSize, ReadLayer | null | undefined>>,
  size: HoldemReadSize
): { read: RelativeRead | null; borrowed: boolean; opps: number } {
  const pHere = T.scopePop[size];
  if (!fin(pHere)) return { read: null, borrowed: false, opps: 0 };
  const own = windows[size];
  let s = own && fin(own.s) && fin(own.n) && own.n > 0 ? Math.min(own.n, Math.max(0, own.s)) : 0;
  let n = own && fin(own.n) && own.n > 0 ? own.n : 0;
  let borrowed = false;
  if (n < HOLDEM_CHANGE_AWARE_THIN_OPPS)
    for (const other of HOLDEM_READ_SIZES) {
      if (other === size) continue;
      const w = windows[other];
      const shift = T.scopeShift[`${other}>${size}`];
      const pOther = T.scopePop[other];
      if (!w || !shift || !fin(pOther)) continue;
      const rel = relativeOf(w, pOther);
      if (!rel) continue;
      const rAdj = rel.r + shift.mean;
      const vAdj = rel.v + shift.var;
      const q = clip(sigmoid(logit(pHere) + rAdj));
      const nEq = Math.min(w.n, 1 / (vAdj * q * (1 - q)));
      if (!(nEq > 0)) continue;
      s += q * nEq;
      n += nEq;
      borrowed = true;
    }
  return { read: relativeOf(n > 0 ? { s, n } : null, pHere), borrowed, opps: n };
}

/**
 * The two HUD layers of one statistic from the decision packet: lifetime `lc` = [n, hits] and `eff` = 0.25 lifetime +
 * 0.75 x recency (OpponentHud.blendedCount). recent = the recency layer; older = lifetime minus it.
 */
export function holdemHudLayers(
  lc: readonly number[] | null | undefined,
  eff: readonly number[] | null | undefined
): { recent: ReadLayer | null; older: ReadLayer | null } {
  if (!lc || !fin(lc[0]) || !fin(lc[1]) || !((lc[0] as number) > 0))
    return { recent: null, older: null };
  const ln = lc[0] as number;
  const ls = Math.min(ln, Math.max(0, lc[1] as number));
  const f = HOLDEM_CHANGE_AWARE_HUD_FLOOR;
  let rn = 0;
  let rs = 0;
  if (eff && fin(eff[0]) && fin(eff[1])) {
    rn = Math.min(ln, Math.max(0, ((eff[0] as number) - f * ln) / (1 - f)));
    rs = Math.min(rn, ls, Math.max(0, ((eff[1] as number) - f * ls) / (1 - f)));
  }
  const on = ln - rn;
  const os = Math.max(0, Math.min(on, ls - rs));
  return {
    recent: rn > 0.05 ? { s: rs, n: rn } : null,
    older: on > 0.5 ? { s: os, n: on } : null,
  };
}

function shrink(cell: readonly number[] | undefined, parent: readonly number[]): number[] {
  const k = HOLDEM_CHANGE_AWARE_CELL_K;
  let n = 0;
  if (cell) for (let i = 0; i < R; i++) n += fin(cell[i]) ? (cell[i] as number) : 0;
  const p = zeros();
  for (let i = 0; i < R; i++)
    p[i] = ((cell && fin(cell[i]) ? (cell[i] as number) : 0) + k * (parent[i] as number)) / (n + k);
  return p;
}
/** The equilibrium anchor of a bet of `ratio` pots (the indifference bluff share at the bottom, the rest over the top
 *  fifth by width): HorseHoldemFacingBetPeoplePrior.holdemFacingBetAnchor's rule. */
function anchor(ratio: number): number[] {
  const s = fin(ratio) && ratio > 0 ? ratio : 0;
  const bluff = s / (1 + 2 * s);
  const f = HOLDEM_CHANGE_AWARE_REGION_FROM;
  const w = [
    1 - (f[0] as number),
    (f[0] as number) - (f[1] as number),
    (f[1] as number) - (f[2] as number),
  ];
  const top = w[0]! + w[1]! + w[2]!;
  const out = zeros();
  for (let i = 0; i < 3; i++) out[i] = ((1 - bluff) * w[i]!) / top;
  out[R - 1] = bluff;
  return out;
}
export function holdemChangeAwareSizeCell(ratio: number): string {
  return ratio < 0.4 ? 'a<40' : ratio < 0.7 ? 'b40-70' : ratio <= 1.1 ? 'c70-110' : 'd>110';
}
export type HoldemChangeAwareLine = 'b' | 'c' | 'x';
export type HoldemChangeAwarePot = 'limped' | 'single' | 'reraised';
/** People's shares (each person once) of a heads-up first bet of `ratio` pots on this street, line and pot type. */
export function holdemChangeAwarePeopleShares(
  street: 'flop' | 'turn',
  ratio: number,
  line: HoldemChangeAwareLine,
  pot: HoldemChangeAwarePot
): number[] {
  const size = holdemChangeAwareSizeCell(ratio);
  if (street === 'flop') {
    const c = T.flopCells;
    const all = shrink(c['flop|cash|all|all|all'], anchor(ratio));
    const s = shrink(c[`flop|cash|${size}|all|all`], all);
    const sl = shrink(c[`flop|cash|${size}|${line}|all`], s);
    return shrink(c[`flop|cash|${size}|${line}|${pot}`], sl);
  }
  const c = PT.cells;
  const any = shrink(c[`turn|any|${size}|all|all`], anchor(ratio));
  const cash = shrink(c[`turn|cash|${size}|all|all`], any);
  const cl = shrink(c[`turn|cash|${size}|${line}|all`], cash);
  return shrink(c[`turn|cash|${size}|${line}|${pot}`], cl);
}

/** The suit a flush can still come from on this board and how many of it a holding needs (3: no holding can). A score
 *  reads the suits only when five of one are there (HorseEval.scoreHoldemBitmasks), so every holding with fewer than
 *  `need` of that suit scores as any other holding of its two ranks. */
function flushDraw(ids: ArrayLike<number>, count: number): { suit: number; need: number } {
  const of = [0, 0, 0, 0];
  for (let i = 0; i < count; i++) of[ids[i]! & 3]!++;
  const suit = of.findIndex((c) => c >= 3);
  return suit < 0 ? { suit: -1, need: 3 } : { suit, need: Math.max(1, 5 - of[suit]!) };
}

// scratch of the synchronous pricing below, refilled by every call
const holdA = new Uint8Array(1326);
const holdB = new Uint8Array(1326);
const holdClass = new Uint16Array(1326);
const pairClass = new Int16Array(169);
const pairHalf = new Int8Array(169);
const pickA = new Uint8Array(1326);
const pickB = new Uint8Array(1326);
const pickRegion = new Uint8Array(1326);
let classScore: number[] = [];
let classCount: number[] = [];
/** Lists every live holding (first card, then second, both ascending) with the class of its score; returns how many. */
function scoreClasses(ids: ArrayLike<number>, nb: number, dead: ArrayLike<number>): number {
  const bits = packHoldemBoardBits(ids, nb);
  const { suit, need } = flushDraw(ids, nb);
  classScore = [];
  classCount = [];
  pairClass.fill(-1);
  let n = 0;
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      const suited = ((a & 3) === suit ? 1 : 0) + ((b & 3) === suit ? 1 : 0) >= need;
      const key = (a >> 2) * 13 + (b >> 2);
      let c = suited ? -1 : pairClass[key]!;
      if (c < 0) {
        c = classScore.push(scoreHoldemPlus2Ids(bits, a, b, false)) - 1;
        classCount.push(0);
        if (!suited) pairClass[key] = c;
      }
      holdA[n] = a;
      holdB[n] = b;
      holdClass[n++] = c;
      classCount[c]!++;
    }
  }
  return n;
}

/** The Horse's equity against his holdings of each region, the regions cut by each holding's standing on the CURRENT
 *  board (flop: 36 fixed-stride runouts; turn: every river card; at most 32 holdings of a region, at a fixed stride).
 *  Null when the cards are not a flop or a turn. */
export function holdemChangeAwareRegionEquities(
  hero: readonly Card[],
  board: readonly Card[]
): number[] | null {
  const nb = board.length;
  if (hero.length !== 2 || (nb !== 3 && nb !== 4)) return null;
  const dead = new Uint8Array(64);
  const ids = new Uint8Array(5);
  for (let i = 0; i < nb; i++) {
    const id = holdemCardId(board[i] as Card);
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
    ids[i] = id;
  }
  const h0 = holdemCardId(hero[0] as Card);
  const h1 = holdemCardId(hero[1] as Card);
  if (h0 < 0 || h1 < 0 || h0 === h1 || dead[h0] || dead[h1]) return null;
  dead[h0] = 1;
  dead[h1] = 1;
  // every holding's class on the current board: holdings of equal score share a class (scoreClasses), so the regions are
  // cut over the classes and nothing sorts the 1,000 holdings
  const n = scoreClasses(ids, nb, dead);
  if (n < 2) return null;
  const from = HOLDEM_CHANGE_AWARE_REGION_FROM;
  const regionOf = new Uint8Array(classScore.length);
  const inRegion = zeros();
  const byScore = classScore.map((_, c) => c).sort((x, y) => classScore[x]! - classScore[y]!);
  for (let k = 0, i = 0; k < byScore.length; ) {
    let last = k;
    let j = i + classCount[byScore[k]!]! - 1;
    while (
      last + 1 < byScore.length &&
      classScore[byScore[last + 1]!] === classScore[byScore[k]!]
    ) {
      last++;
      j += classCount[byScore[last]!]!;
    }
    const p = (i + j) / 2 / (n - 1);
    let region = R - 1;
    for (let r = 0; r < R; r++)
      if (p >= (from[r] as number)) {
        region = r;
        break;
      }
    for (; k <= last; k++) regionOf[byScore[k]!] = region;
    inRegion[region] = inRegion[region]! + (j - i + 1);
    i = j + 1;
  }
  // the runouts: every river card (turn), or a fixed stride over the ordered turn-river pairs (flop)
  const live: number[] = [];
  for (let c = 0; c < 52; c++) if (!dead[c]) live.push(c);
  const runouts: Array<[number, number]> = [];
  if (nb === 4) for (const c of live) runouts.push([c, -1]);
  else {
    const m = HOLDEM_CHANGE_AWARE_FLOP_RUNOUTS;
    const pairs = (live.length * (live.length - 1)) / 2;
    const step = pairs / m;
    let row = 0;
    let rowStart = 0;
    for (let k = 0; k < m; k++) {
      const at = Math.floor(k * step + step / 2);
      while (at >= rowStart + live.length - 1 - row) rowStart += live.length - 1 - row++;
      runouts.push([live[row]!, live[row + 1 + at - rowStart]!]);
    }
  }
  // the holdings priced: every holding of a small region, a fixed stride over a large one
  const m = HOLDEM_CHANGE_AWARE_REGION_SAMPLE;
  const seen = zeros();
  const taken = zeros();
  let picks = 0;
  for (let i = 0; i < n; i++) {
    const g = regionOf[holdClass[i]!]!;
    const at = seen[g]!;
    seen[g] = at + 1;
    const size = inRegion[g]!;
    if (size > m) {
      const k = taken[g]!;
      const step = size / m;
      if (k >= m || at !== Math.floor(k * step + step / 2)) continue;
      taken[g] = k + 1;
    }
    pickA[picks] = holdA[i]!;
    pickB[picks] = holdB[i]!;
    pickRegion[picks++] = g;
  }
  // `half`: the half pots won against each region; `cnt`: the showdowns counted (both whole numbers)
  const half = new Int32Array(R);
  const cnt = new Int32Array(R);
  for (const [c1, c2] of runouts) {
    ids[nb] = c1;
    if (c2 >= 0) ids[nb + 1] = c2;
    const bits5 = packHoldemBoardBits(ids, 5);
    const mine = scoreHoldemPlus2Ids(bits5, h0, h1, false);
    const { suit, need } = flushDraw(ids, 5);
    pairHalf.fill(-1);
    for (let i = 0; i < picks; i++) {
      const a = pickA[i]!;
      const b = pickB[i]!;
      if (a === c1 || b === c1 || a === c2 || b === c2) continue;
      const suited = ((a & 3) === suit ? 1 : 0) + ((b & 3) === suit ? 1 : 0) >= need;
      const key = (a >> 2) * 13 + (b >> 2);
      let won = suited ? -1 : pairHalf[key]!;
      if (won < 0) {
        const v = scoreHoldemPlus2Ids(bits5, a, b, false);
        won = mine > v ? 2 : mine === v ? 1 : 0;
        if (!suited) pairHalf[key] = won;
      }
      const g = pickRegion[i]!;
      cnt[g]!++;
      half[g]! += won;
    }
  }
  const wins = zeros();
  for (let r = 0; r < R; r++) wins[r] = cnt[r]! > 0 ? half[r]! / 2 / cnt[r]! : 0;
  return wins;
}

/** `share` with its top fifth set to `top` (each part keeps its own proportions). */
export function holdemSharesWithTop(share: readonly number[], top: number): number[] {
  let t = 0;
  for (let i = 0; i < HOLDEM_CHANGE_AWARE_TOP; i++) t += share[i] as number;
  const out = share.slice();
  const tt = Math.min(1, Math.max(0, top));
  for (let i = 0; i < R; i++)
    out[i] =
      i < HOLDEM_CHANGE_AWARE_TOP
        ? t > 0
          ? ((share[i] as number) * tt) / t
          : tt / HOLDEM_CHANGE_AWARE_TOP
        : t < 1
          ? ((share[i] as number) * (1 - tt)) / (1 - t)
          : (1 - tt) / (R - HOLDEM_CHANGE_AWARE_TOP);
  return out;
}

/** Everything the price reads about the bettor, already gathered by the caller (public evidence only). */
export interface HoldemChangeAwareInput {
  street: 'flop' | 'turn';
  /** his bet over the pot before it */
  ratio: number;
  /** who made the previous street's last wager (b: he did; c: the Horse did; x: nobody) and the pot type */
  line: HoldemChangeAwareLine;
  pot: HoldemChangeAwarePot;
  /** HUD line of this bet: stab (checked to him) or lead (he was first to act) */
  hudLine: 'stab' | 'lead';
  /** the line he will be in on the next street (stab: he acts after the Horse) */
  nextLine: 'stab' | 'lead';
  /** the hand's table size and his wager-frequency windows (decayed bets when checked to / opportunities) */
  size: HoldemReadSize;
  windows: Partial<Record<HoldemReadSize, ReadLayer | null | undefined>>;
  /** his HUD packet entry (raw lifetime `lc` and blended `eff` counts), or null */
  hud: {
    lc?: Readonly<Record<string, readonly number[]>>;
    eff?: Readonly<Record<string, readonly number[]>>;
  } | null;
}

export interface HoldemChangeAwareRead {
  /** his value (top fifth) share and people's for this bet */
  top: number;
  top0: number;
  /** standard deviation of logit(top) */
  sdLogit: number;
  /** his next-street wager frequency over people's (later-street cost multiplier) */
  costScale: number;
  /** the shown-strength and frequency reads (relative log-odds) and their detectors' P(same) */
  shown: { r: number; pSame: number | null; evidence: boolean };
  freq: { r: number; pSame: number | null; evidence: boolean; borrowed: boolean };
  /** his own evidence entered the read */
  evidence: boolean;
  /** people's shares of the cell */
  people: number[];
}

/** His read for this bet (pure). */
export function holdemChangeAwareBettorRead(x: HoldemChangeAwareInput): HoldemChangeAwareRead {
  const people = holdemChangeAwarePeopleShares(x.street, x.ratio, x.line, x.pot);
  let top0 = 0;
  for (let i = 0; i < HOLDEM_CHANGE_AWARE_TOP; i++) top0 += people[i] as number;
  const sk = x.street === 'flop' ? 'f' : 't';
  const nk = x.street === 'flop' ? 't' : 'r';
  const z = x.ratio > 0.7 ? 'bg' : 'sm';
  // shown strength: HUD recency vs the rest of his lifetime
  const vsKey = `vs.${sk}.${x.hudLine}.${z}`;
  const pv = T.vsPop[vsKey] ?? T.popShown;
  const hv = holdemHudLayers(x.hud?.lc?.[vsKey], x.hud?.eff?.[vsKey]);
  const shown = holdemChangeAwareRead(relativeOf(hv.recent, pv), relativeOf(hv.older, pv));
  // next-street wager frequency: window at this table size (borrowing) vs his HUD lifetime (older part)
  const fKey = `${nk}.${x.nextLine}.hu`;
  const pf = T.freqPop[fKey] ?? T.popFreq;
  const win = holdemWindowWithBorrow(x.windows, x.size);
  const hf = holdemHudLayers(x.hud?.lc?.[fKey], x.hud?.eff?.[fKey]);
  const freq = holdemChangeAwareRead(win.read, relativeOf(hf.older, pf));
  const a = T.map.shown;
  const kOwn =
    (x.street === 'flop' ? T.ownShown.flop?.priorStrength : T.ownShown.turn?.priorStrength) ?? 20;
  const tShift = shown.evidence ? a * shown.r : 0;
  const top = sigmoid(logit(top0) + tShift);
  const vCell = 1 / (kOwn * clip(top0) * (1 - clip(top0)));
  const vShown = shown.evidence && Number.isFinite(shown.v) ? a * a * shown.v : 0;
  const fr = freq.evidence ? freq.r : 0;
  const costScale = Math.min(4, Math.max(0.25, sigmoid(logit(pf) + fr) / clip(pf)));
  return {
    top,
    top0,
    sdLogit: Math.sqrt(vCell + vShown),
    costScale,
    shown: { r: shown.evidence ? shown.r : 0, pSame: shown.pSame, evidence: shown.evidence },
    freq: { r: fr, pSame: freq.pSame, evidence: freq.evidence, borrowed: win.borrowed },
    evidence: shown.evidence || freq.evidence,
    people,
  };
}

/** The value of the call (chips from the decision; a fold is 0) against shares `share`, with the later-street cost. */
export function holdemChangeAwareCallValue(
  wins: readonly number[],
  share: readonly number[],
  street: 'flop' | 'turn',
  winnable: number,
  toCall: number,
  rake: number,
  costScale: number
): number {
  let eq = 0;
  for (let i = 0; i < R; i++) eq += (share[i] as number) * (wins[i] as number);
  const c = street === 'flop' ? T.laterStreetCost.flop : T.laterStreetCost.turn;
  return eq * (winnable + toCall) * (1 - rake) - toCall - c * costScale * (winnable + toCall);
}

export type HoldemChangeAwareVerdict =
  | { kind: 'unread' }
  | { kind: 'stands'; valueHis: number; valueAvg: number }
  | { kind: 'call' | 'fold'; valueHis: number; valueAvg: number; valueMargin: number };

/**
 * The verdict for the decision so far (`isCall`): a fold becomes a call only when the call is worth more against him
 * than against the average player (people's cell, people's later-street cost) and stays positive with his value share
 * moved HOLDEM_CHANGE_AWARE_Z standard errors toward value; a call becomes a fold in the mirror case.
 */
export function holdemChangeAwareVerdict(
  read: HoldemChangeAwareRead,
  wins: readonly number[],
  street: 'flop' | 'turn',
  winnable: number,
  toCall: number,
  rake: number,
  isCall: boolean
): HoldemChangeAwareVerdict {
  if (!read.evidence) return { kind: 'unread' };
  const his = holdemSharesWithTop(read.people, read.top);
  const valueHis = holdemChangeAwareCallValue(
    wins,
    his,
    street,
    winnable,
    toCall,
    rake,
    read.costScale
  );
  const valueAvg = holdemChangeAwareCallValue(wins, read.people, street, winnable, toCall, rake, 1);
  const zs = HOLDEM_CHANGE_AWARE_Z * read.sdLogit;
  if (!isCall) {
    const margin = holdemChangeAwareCallValue(
      wins,
      holdemSharesWithTop(read.people, sigmoid(logit(read.top) + zs)),
      street,
      winnable,
      toCall,
      rake,
      read.costScale
    );
    if (valueHis > valueAvg && margin > 0)
      return { kind: 'call', valueHis, valueAvg, valueMargin: margin };
  } else {
    const margin = holdemChangeAwareCallValue(
      wins,
      holdemSharesWithTop(read.people, sigmoid(logit(read.top) - zs)),
      street,
      winnable,
      toCall,
      rake,
      read.costScale
    );
    if (valueHis < valueAvg && margin < 0)
      return { kind: 'fold', valueHis, valueAvg, valueMargin: margin };
  }
  return { kind: 'stands', valueHis, valueAvg };
}
