/**
 * horsePostflopValueIsPricedPerCaller (PLO / Horse strategy lane lead-20, worker nocoin2c, 2026-12-13; default OFF,
 * read `=== true`). Stage 2c of the owner's no-coin-flips ruling (no Horse decision is decided by a random draw).
 *
 * WHY. Stage 2b (horsePostflopFlipsAreDecidedByConvergedEv, #13369) removed the bluff and V38 draws; of the postflop
 * flips with a person in the hand it left, 89.6% were value sites (lead, slowplay, the third-barrel and dangered
 * checks, the dominated-flush check, the river block bet, thin value, the value raise), still decided by fastRandom.
 * Stage 2 (#13360) priced them and failed; its diagnosis (lane record nocoin20d) named three faults this file
 * rebuilds: (1) the equity against ALL opponents was put into a ONE-caller payoff (multiway it checked 40 of 63 hands
 * at a mean equity of 0.422 against a fair share of 0.325); (2) the fold share and the equity when called came from
 * two different models, so 27 of 130 verdicts implied more than 100% equity against the folding part; (3) the PLO
 * source re-used omahaValueRollIsPriced, itself Evidence NOT MET. This file reads none of those.
 *
 * WHAT (pure; HorseLogic calls it only with the option on):
 *  ONE MODEL OF EACH OPPONENT'S RANGE. Holdings are sampled on THIS board from the unseen cards (node-keyed stream of
 *  its own, never fastRandom), and run-outs likewise; each holding gets the Horse's equity against it (E) and a
 *  strength (its mean share against the other sampled holdings over the run-outs: made hand and draws alike). An
 *  opponent's range is the sample weighted exp(theta * strength percentile), theta set so the Horse's equity against
 *  the weighted range equals the engine's converged equity (heads-up), or its n-th root (n live opponents: the
 *  equity against each one alike). His fold share f to the wager (pricedBluffFoldShare: the bluff price's fold model,
 *  calibrated 0.52 predicted vs 0.53 actual, lane record evoverride20) folds the WEAKEST f of that same weighted range;
 *  the equity when he calls is the Horse's equity against the rest. Both numbers are averages of E over parts of one
 *  range, so the equity against the folding part is always inside 0..1 and f x eqFold + (1 - f) x eqCalled equals his
 *  whole-range equity.
 *  N-CALLER PAYOFF. Opponents fold or call independently: a set S of callers comes with probability
 *  prod_{i in S}(1 - f_i) prod_{i not in S} f_i; the Horse's equity against S is the product of his equities against
 *  each continuing range; each caller puts in the wager (capped at his stack), the Horse the largest of those.
 *      EV(bet)   = sum_S P(S) [ S empty: P ; else eq_S x (P + C + k_S + sum_{i in S} k_i) - (C + k_S) ]
 *      EV(check) = eq P            EV(call) = eq (P + C) - C
 *  (P the pot before the Horse acts, his opponent's wager in it; C to call; k_i = min(add - C, stack_i); k_S the
 *  largest k_i in S.) Every candidate size of the engine's own band (low end, midpoint, high end) is priced; the
 *  bet is made at the best of them exactly when that EV is above the check's (call's). There is no tie band and no
 *  passive default: the highest EV decides (an exact floating-point equality keeps the bet, the value site's own
 *  action). The predicted equity when called (the P(S)-weighted equity against S over every S with a caller) is
 *  returned for every verdict, with its source: 'measured_fold' when every live opponent has a measured fold record,
 *  else 'anchor_fold' (the fold model's prior anchor).
 * No identity input, no person-vs-Horse label, no unshown card, no clock, no fastRandom draw in this file.
 *
 * Record: docs/horse-option-authority.d/horsePostflopValueIsPricedPerCaller.md.
 */
import type { Card } from '../types.js';
import { scoreHoldem, scoreOmahaHi } from './HorseEval.js';
import {
  PRICED_BLUFF_MAX_FOLD,
  pricedBluffFoldShare,
  type PricedBluffStreet,
} from './HorseBluffIsPricedNeverRolled.js';
import type { OmahaPeopleFoldLine } from './HorseOmahaPeopleFold.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/** Holdings sampled for one opponent's range model (hold'em / Omaha). */
export const PVC_HOLDINGS_HOLDEM = 96;
export const PVC_HOLDINGS_OMAHA = 48;
/** Run-outs sampled on the flop and turn (the river has one: the board). */
export const PVC_RUNOUTS = 24;
/** The range tilt's grid: theta from PVC_THETA_MIN to PVC_THETA_MAX in steps of PVC_THETA_STEP. */
export const PVC_THETA_MIN = -40;
export const PVC_THETA_MAX = 40;
export const PVC_THETA_STEP = 0.25;
/** At most this many live opponents are priced (2^n caller sets); more: the value site is left to the engine. */
export const PVC_MAX_OPPONENTS = 6;

export type PvcSource = 'measured_fold' | 'anchor_fold';

// ── the range model ─────────────────────────────────────────────────────────────────────────────────────────────
const RANK_CH = '23456789TJQKA';
const SUIT_CH = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
const DECK: Card[] = [];
for (const r of RANK_CH) for (const s of SUIT_CH) DECK.push({ rank: r as Card['rank'], suit: s });
const cardKey = (c: Card): string => `${c.rank}${String(c.suit)[0]}`;

/** mulberry32 seeded from a string (FNV-1a): a deterministic stream of this file's own, never fastRandom. */
function rngOf(seedText: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 16777619);
  let t = h >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
function sampleK(rnd: () => number, pool: readonly Card[], k: number): Card[] {
  const a = pool.slice();
  const n = Math.min(k, a.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(rnd() * (a.length - i));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a.slice(0, n);
}

/** The model of one opponent's holdings on this board: sorted weakest first. */
export interface PvcRangeTable {
  /** the Horse's equity against each sampled holding, weakest holding first */
  eq: number[];
  holdings: number;
  runouts: number;
}

const tableCache = new Map<string, PvcRangeTable>();

/**
 * The sampled holdings of this board, weakest first, with the Horse's equity against each. Deterministic in the
 * cards (hole, board, dead) and the hole-card count; cached (64 boards).
 */
export function pvcRangeTable(
  hole: readonly Card[],
  board: readonly Card[],
  dead: readonly Card[],
  omaha: boolean
): PvcRangeTable {
  const holeCount = hole.length;
  const key = `${omaha ? 'o' : 'h'}|${hole.map(cardKey).join(',')}|${board.map(cardKey).join(',')}|${dead
    .map(cardKey)
    .join(',')}`;
  const hit = tableCache.get(key);
  if (hit) return hit;
  const used = new Set([...hole, ...board, ...dead].map(cardKey));
  const rest = DECK.filter((c) => !used.has(cardKey(c)));
  const rnd = rngOf(`pvc|${key}`);
  const need = 5 - board.length;
  const R = need <= 0 ? 1 : PVC_RUNOUTS;
  const runs: Card[][] = [];
  for (let r = 0; r < R; r++) runs.push(need <= 0 ? [] : sampleK(rnd, rest, need));
  const m = omaha ? PVC_HOLDINGS_OMAHA : PVC_HOLDINGS_HOLDEM;
  const hs: Card[][] = [];
  for (let i = 0; i < m; i++) hs.push(sampleK(rnd, rest, holeCount));
  const score = (h: readonly Card[], bd: Card[]): number => {
    if (omaha) return scoreOmahaHi(h as Card[], bd);
    const cards = (h as Card[]).concat(bd);
    return scoreHoldem(cards, cards.length, false);
  };
  const boards = runs.map((r) => (board as Card[]).concat(r));
  const runKeys = runs.map((r) => new Set(r.map(cardKey)));
  const hero = boards.map((bd) => score(hole, bd));
  // s[i][r]: holding i on run-out r (-1 when they share a card)
  const s: number[][] = hs.map((h) => {
    const ks = h.map(cardKey);
    return boards.map((bd, r) => (ks.some((k) => runKeys[r].has(k)) ? -1 : score(h, bd)));
  });
  const eqH: number[] = s.map((row) => {
    let w = 0;
    let n = 0;
    for (let r = 0; r < row.length; r++) {
      if (row[r] < 0) continue;
      n++;
      w += hero[r] > row[r] ? 1 : hero[r] === row[r] ? 0.5 : 0;
    }
    return n > 0 ? w / n : 0.5;
  });
  const strength: number[] = s.map((row, i) => {
    let w = 0;
    let n = 0;
    for (let j = 0; j < s.length; j++) {
      if (j === i) continue;
      const other = s[j];
      for (let r = 0; r < row.length; r++) {
        if (row[r] < 0 || other[r] < 0) continue;
        n++;
        w += row[r] > other[r] ? 1 : row[r] === other[r] ? 0.5 : 0;
      }
    }
    return n > 0 ? w / n : 0.5;
  });
  const order = [...hs.keys()].sort((a, b) => strength[a] - strength[b] || a - b);
  const out: PvcRangeTable = { eq: order.map((i) => eqH[i]), holdings: m, runouts: R };
  if (tableCache.size >= 64) tableCache.clear();
  tableCache.set(key, out);
  return out;
}

/** The range weights exp(theta x percentile), normalised, weakest first. */
export function pvcWeights(n: number, theta: number): number[] {
  const w: number[] = [];
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const x = Math.exp(theta * ((k + 0.5) / Math.max(n, 1)));
    w.push(x);
    sum += x;
  }
  return w.map((x) => x / (sum > 0 ? sum : 1));
}
const meanOf = (eq: readonly number[], w: readonly number[]): number =>
  eq.reduce((s, e, k) => s + e * w[k], 0);

/** The tilt whose weighted equity is nearest `target` (the grid's first on a tie). */
export function pvcThetaFor(table: PvcRangeTable, target: number): number {
  let best = 0;
  let bestGap = Infinity;
  for (let th = PVC_THETA_MIN; th <= PVC_THETA_MAX + 1e-9; th += PVC_THETA_STEP) {
    const gap = Math.abs(meanOf(table.eq, pvcWeights(table.eq.length, th)) - target);
    if (gap < bestGap - 1e-12) {
      bestGap = gap;
      best = th;
    }
  }
  return best;
}

/**
 * One range split by a fold share: the weakest `fold` of the weighted range folds. Returns the Horse's equity
 * against the folding part and against the continuing part (both averages of E, so both inside 0..1) and against
 * the whole range.
 */
export function pvcSplit(
  table: PvcRangeTable,
  theta: number,
  fold: number
): { eqFold: number; eqCalled: number; eqAll: number } {
  const w = pvcWeights(table.eq.length, theta);
  const eqAll = meanOf(table.eq, w);
  const f = clamp(fin(fold) ? fold : 0, 0, 1);
  let left = f;
  let sf = 0;
  let sc = 0;
  for (let k = 0; k < w.length; k++) {
    const inFold = Math.min(w[k], Math.max(0, left));
    left -= inFold;
    sf += inFold * table.eq[k];
    sc += (w[k] - inFold) * table.eq[k];
  }
  const eqFold = f > 1e-12 ? clamp(sf / f, 0, 1) : eqAll;
  const eqCalled = 1 - f > 1e-12 ? clamp(sc / (1 - f), 0, 1) : eqAll;
  return { eqFold, eqCalled, eqAll };
}

// ── the value verdict ──────────────────────────────────────────────────────────────────────────────────────────
export interface PvcOpponent {
  counters: { hit: number; opp: number } | null;
  /** chips behind (his wager this street not included) */
  stack: number;
}
export interface PvcSpot {
  variant: string;
  street: PricedBluffStreet;
  line: OmahaPeopleFoldLine;
  /** the pot before the Horse's action (a wager he faces already in it) */
  pot: number;
  /** to call (0: a bet against the check) */
  toCall: number;
  /** the candidate wagers: the chips the Horse adds with the bet or raise (the call included), band low/mid/high */
  adds: readonly number[];
  /** the engine's converged equity against every live opponent */
  equity: number;
  hole: readonly Card[];
  board: readonly Card[];
  dead?: readonly Card[];
  omaha: boolean;
  opponents: readonly PvcOpponent[];
}
export interface PvcPriced {
  add: number;
  ev: number;
  /** probability every opponent folds */
  allFold: number;
  /** predicted equity when called: P(S)-weighted equity against S over the sets with a caller */
  eqCalled: number;
}
export interface PvcVerdict {
  /** null: the spot cannot be priced (the value site is left to the engine) */
  bet: boolean | null;
  /** the index in spot.adds of the best-priced wager */
  pick: number;
  evBet: number;
  evAlt: number;
  priced: PvcPriced[];
  source: PvcSource;
  theta: number;
  /** each opponent's fold share at the picked wager */
  folds: number[];
  /** the equity against the folding part of each opponent at the picked wager (inside 0..1 by construction) */
  eqFolds: number[];
  eqCalled: number;
  nOpp: number;
}

/** The value bet (raise) against the check (call), every candidate size priced. Pure. */
export function pvcValueVerdict(spot: PvcSpot): PvcVerdict {
  const P = fin(spot.pot) && spot.pot > 0 ? spot.pot : 0;
  const C = fin(spot.toCall) && spot.toCall > 0 ? spot.toCall : 0;
  const eq = clamp(fin(spot.equity) ? spot.equity : 0, 0, 1);
  const opps = spot.opponents;
  const n = opps.length;
  const evAlt = C > 0 ? eq * (P + C) - C : eq * P;
  const source: PvcSource =
    n > 0 && opps.every((o) => o.counters !== null && fin(o.counters.opp) && o.counters.opp > 0)
      ? 'measured_fold'
      : 'anchor_fold';
  const none: PvcVerdict = {
    bet: null,
    pick: 0,
    evBet: evAlt,
    evAlt,
    priced: [],
    source,
    theta: 0,
    folds: [],
    eqFolds: [],
    eqCalled: eq,
    nOpp: n,
  };
  const adds = spot.adds.filter((a) => fin(a) && a > C);
  if (!(P > 0) || n === 0 || n > PVC_MAX_OPPONENTS || adds.length === 0) return none;
  const holeOk = spot.omaha ? spot.hole.length >= 4 : spot.hole.length === 2;
  if (!holeOk || spot.board.length < 3 || spot.board.length > 5) return none;
  const table = pvcRangeTable(spot.hole, spot.board, spot.dead ?? [], spot.omaha);
  const target = n === 1 ? eq : Math.pow(eq, 1 / n);
  const theta = pvcThetaFor(table, target);
  const priceAt = (A: number): PvcPriced & { folds: number[]; eqFolds: number[] } => {
    const folds: number[] = [];
    const eqFolds: number[] = [];
    const eqC: number[] = [];
    const k: number[] = [];
    for (const o of opps) {
      const f = clamp(
        pricedBluffFoldShare(spot.variant, spot.street, spot.line, P + C, A - C, o.counters),
        0,
        PRICED_BLUFF_MAX_FOLD
      );
      const sp = pvcSplit(table, theta, f);
      folds.push(f);
      eqFolds.push(sp.eqFold);
      eqC.push(sp.eqCalled);
      k.push(Math.max(0, Math.min(A - C, fin(o.stack) && o.stack > 0 ? o.stack : A - C)));
    }
    let ev = 0;
    let allFold = 0;
    let callMass = 0;
    let eqCallSum = 0;
    for (let mask = 0; mask < 1 << n; mask++) {
      let p = 1;
      let eqS = 1;
      let kS = 0;
      let kSum = 0;
      for (let i = 0; i < n; i++) {
        if (mask & (1 << i)) {
          p *= 1 - folds[i];
          eqS *= eqC[i];
          kS = Math.max(kS, k[i]);
          kSum += k[i];
        } else p *= folds[i];
      }
      if (!(p > 0)) continue;
      if (mask === 0) {
        allFold = p;
        ev += p * P;
        continue;
      }
      callMass += p;
      eqCallSum += p * eqS;
      ev += p * (eqS * (P + C + kS + kSum) - (C + kS));
    }
    return {
      add: A,
      ev,
      allFold,
      eqCalled: callMass > 0 ? eqCallSum / callMass : eq,
      folds,
      eqFolds,
    };
  };
  const all = adds.map(priceAt);
  let pick = 0;
  for (let i = 1; i < all.length; i++) if (all[i].ev > all[pick].ev) pick = i;
  const best = all[pick];
  return {
    bet: best.ev >= evAlt,
    pick: spot.adds.indexOf(best.add),
    evBet: best.ev,
    evAlt,
    priced: all.map(({ add, ev, allFold, eqCalled }) => ({ add, ev, allFold, eqCalled })),
    source,
    theta,
    folds: best.folds,
    eqFolds: best.eqFolds,
    eqCalled: best.eqCalled,
    nOpp: n,
  };
}

/** The 0.05 bucket of a predicted equity, as three digits (000..100). */
export function pvcEquityBucket(eq: number): string {
  const b = Math.round(clamp(fin(eq) ? eq : 0, 0, 1) * 20) * 5;
  return String(b).padStart(3, '0');
}
/** The per-hand receipt of a value verdict: its source and its predicted equity when called, to 0.05. */
export const PVC_EQC_RECEIPTS: Readonly<Record<PvcSource, Readonly<Record<string, string>>>> = {
  measured_fold: {
    '000': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_000',
    '005': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_005',
    '010': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_010',
    '015': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_015',
    '020': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_020',
    '025': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_025',
    '030': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_030',
    '035': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_035',
    '040': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_040',
    '045': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_045',
    '050': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_050',
    '055': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_055',
    '060': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_060',
    '065': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_065',
    '070': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_070',
    '075': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_075',
    '080': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_080',
    '085': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_085',
    '090': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_090',
    '095': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_095',
    '100': 'horse_postflop_value_priced_per_caller_eqc_measured_fold_100',
  },
  anchor_fold: {
    '000': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_000',
    '005': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_005',
    '010': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_010',
    '015': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_015',
    '020': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_020',
    '025': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_025',
    '030': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_030',
    '035': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_035',
    '040': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_040',
    '045': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_045',
    '050': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_050',
    '055': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_055',
    '060': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_060',
    '065': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_065',
    '070': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_070',
    '075': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_075',
    '080': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_080',
    '085': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_085',
    '090': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_090',
    '095': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_095',
    '100': 'horse_postflop_value_priced_per_caller_eqc_anchor_fold_100',
  },
};
export function pvcEqcReceipt(source: PvcSource, eqCalled: number): string {
  return PVC_EQC_RECEIPTS[source][pvcEquityBucket(eqCalled)];
}

// ── the decision's trace (read by tests and the grade harness; no decision reads it) ─────────────────────────────
export interface PvcTraceEntry {
  /** 'bluff' | 'bluff_size' | 'v38' | 'v38_facing' | 'v38_river_call' | a value site (lead, v2, v3, v4, v6, v7, v8,
   * v12, v15, size_monster, size_strong) */
  site: string;
  bet: boolean;
  eq: number;
  flip: boolean;
  evBb: Record<string, number>;
  trailBb: number;
  pick: string;
  frac?: number;
  fold?: number;
  /** value sites: the predicted equity when called, its source, the caller count, the range tilt */
  eqCalled?: number;
  source?: PvcSource;
  nOpp?: number;
  theta?: number;
  eqFold?: number[];
}
const TRACE_MAX = 32;
let trace: PvcTraceEntry[] = [];
export function pvcTraceReset(): void {
  trace = [];
}
export function pvcTraceNote(e: PvcTraceEntry): void {
  if (trace.length < TRACE_MAX) trace.push(e);
}
export function pvcTrace(): readonly PvcTraceEntry[] {
  return trace.slice();
}
