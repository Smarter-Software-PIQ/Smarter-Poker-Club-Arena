/**
 * horsePostflopIsPricedNeverRolled (PLO / Horse strategy lane lead-19, worker nocoin19b, 2026-12-11; default OFF, read
 * `=== true`). Stage 2 of the owner's no-coin-flips ruling (no Horse decision is decided by a coin flip).
 *
 * WHY. Stage 1 (horseBluffIsPricedNeverRolled, #13224) priced the rolled bluff tables but switched on the three
 * determinism options with them; the audited replay showed those three make audited decisions newly wrong (one frozen
 * unconverged equity sample, one fixed side of a close V38 mix, an unpriced PLO preflop replacement). This option takes
 * the other road: it turns NONE of the three on. Postflop only; preflop determinism is stage 3 (still owed).
 *
 * WHAT (each part only with the option on; off, nothing here is evaluated):
 *  1. Bluff sites: priced exactly as horseBluffIsPricedNeverRolled prices them (HorseBluffIsPricedNeverRolled.ts).
 *  2. The main single-board postflop equity estimate is CONVERGED: 3x its sample budget, no early exit, drawn from a
 *     stream keyed by the node (saved and put back around it). Its standard error is sqrt(eq (1 - eq) / samples).
 *  3. V38 indifference (HorseEvEngine.evaluateSpot, riverCallVerdict): the higher-EV action when its EV gap exceeds
 *     2 SE of the gap (the converged equity's SE times the gap's slope in equity); otherwise the LOWER-VARIANCE action
 *     (the fewest chips put at risk: fold / check, then call, then the smaller wager). Never a draw, never a fixed side.
 *  4. Value sites V1 (lead), V2 (slowplay), V4 (dangered check), V7 (thin value), V8 (value raise facing a bet): the bet
 *     (raise) is made exactly when it is worth more than the check (call):
 *         EV(bet)   = F P + (1 - F) [ eqCalled (P + 2 A - C) - A ]      (A: chips added, C: to call, P: pot before)
 *         EV(check) = eq P            EV(call) = eqBet (P + C) - C
 *     F = the product of each live opponent's fold share (pricedBluffFoldShare, the bluff sites' fold model).
 *     eqCalled, in order of preference (the receipt names the source):
 *       a. PLO4/PLO5 cash heads-up in the priced scope: the engine's existing PLO value prices
 *          (HorseOmahaThinValueContinuingRange on the flop and turn, omahaRiverOpeningPeopleVerdict on the river, the
 *          priced raise rules for V8) through HorseLogic.valueRollPriced: source omaha_value_priced;
 *       b. NLH heads-up where the MEASURED people cell qualifies (HorsePostflopValueContinuingRanges.data.ts: the
 *          board-relative strength of the hands people continued with against a bet of that street and size, each
 *          person counted once, a cell one person holds over 30% of refused, at least 4 people; the rule of the option
 *          guard's cellFor / lineValue): the Horse's equity against holdings of those strengths on THIS board, counted
 *          over a node-seeded sample of holdings (river: one comparison; turn: every river; flop: 40 run-outs):
 *          source measured_continuing_range;
 *       c. otherwise the recorded fallback: the folded part (the weakest F of his range) is beaten with probability
 *          c = (1 + eq) / 2 and eqCalled = (eq - c F) / (1 - F): source fallback_half_equity.
 *     Sizes at these sites are the size band's midpoint, never a draw.
 * No identity input, no unshown card, no clock, no fastRandom draw in this file.
 *
 * Record: docs/horse-option-authority.d/horsePostflopIsPricedNeverRolled.md.
 */
import type { Card } from '../types.js';
import { scoreHoldem } from './HorseEval.js';
import { pricedBluffFoldShare, type PricedBluffStreet } from './HorseBluffIsPricedNeverRolled.js';
import type { OmahaPeopleFoldLine } from './HorseOmahaPeopleFold.js';
import { POSTFLOP_VALUE_CONTINUING_RANGES } from './HorsePostflopValueContinuingRanges.data.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

/** The converged estimate's sample budget, as a multiple of the variant's own. */
export const POSTFLOP_PRICED_EQUITY_MULTIPLE = 3;
/** The gap a V38 pick needs over another action, in standard errors of that gap. */
export const POSTFLOP_PRICED_TIE_SE = 2;
/** Holdings sampled for the measured price (the option guard's equityTable m). */
export const POSTFLOP_VALUE_TABLE_HOLDINGS = 120;
/** Flop run-outs per holding (the option guard's RUNOUTS). */
export const POSTFLOP_VALUE_FLOP_RUNOUTS = 40;
/** Nearest holdings averaged per strength (the option guard's equityAt k). */
export const POSTFLOP_VALUE_NEAREST = 8;

export type PostflopValueSource =
  | 'omaha_value_priced'
  | 'measured_continuing_range'
  | 'fallback_half_equity';

/** The standard error of an equity estimate of `samples` draws. */
export function postflopEquitySe(equity: number, samples: number): number {
  const e = clamp(fin(equity) ? equity : 0.5, 0, 1);
  return fin(samples) && samples > 0 ? Math.sqrt((e * (1 - e)) / samples) : 0;
}

/** The size cell of a wager adding `add` beyond the call `toCall` into `pot` (the option guard's sizeBucket). */
export function postflopSizeBucket(pot: number, toCall: number, add: number): string {
  const f = (add - toCall) / Math.max(pot + toCall, 1e-9);
  return f <= 0.36
    ? '<=33'
    : f <= 0.58
      ? '34-55'
      : f <= 0.83
        ? '56-80'
        : f <= 1.05
          ? '81-100'
          : '>pot';
}

// ── the measured price ───────────────────────────────────────────────────────────────────────────────────────────
const RANK_CH = '23456789TJQKA';
const SUIT_CH = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
const DECK: Card[] = [];
for (const r of RANK_CH) for (const s of SUIT_CH) DECK.push({ rank: r as Card['rank'], suit: s });
const cardKey = (c: Card): string => `${c.rank}${c.suit[0]}`;

/** mulberry32 from a string (FNV-1a), the option guard's rng: a deterministic stream of its own, never fastRandom. */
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
function sampleK(rnd: () => number, pool: Card[], k: number): Card[] {
  const a = pool.slice();
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rnd() * (a.length - i));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a.slice(0, k);
}
const scoreOn = (hole: Card[], board: Card[]): number => {
  const cards = hole.concat(board);
  return scoreHoldem(cards, cards.length, false);
};
function equityVs(hc: Card[], opp: Card[], board: Card[], rest: Card[], seed: string): number {
  if (board.length === 5) {
    const a = scoreOn(hc, board);
    const b = scoreOn(opp, board);
    return a > b ? 1 : a === b ? 0.5 : 0;
  }
  const used = new Set(opp.map(cardKey));
  const live = rest.filter((c) => !used.has(cardKey(c)));
  if (board.length === 4) {
    let s = 0;
    for (const c of live) {
      const bd = board.concat([c]);
      const a = scoreOn(hc, bd);
      const b = scoreOn(opp, bd);
      s += a > b ? 1 : a === b ? 0.5 : 0;
    }
    return live.length ? s / live.length : 0.5;
  }
  const rnd = rngOf(`eq|${seed}|${opp.map(cardKey).join(',')}`);
  let s = 0;
  for (let i = 0; i < POSTFLOP_VALUE_FLOP_RUNOUTS; i++) {
    const bd = board.concat(sampleK(rnd, live, 5 - board.length));
    const a = scoreOn(hc, bd);
    const b = scoreOn(opp, bd);
    s += a > b ? 1 : a === b ? 0.5 : 0;
  }
  return s / POSTFLOP_VALUE_FLOP_RUNOUTS;
}

type EqTable = Array<[number, number]>;
const tableCache = new Map<string, EqTable>();
/** Sampled holdings on THIS board: [strength percentile within the sample, the Horse's equity against it]. */
export function postflopValueEquityTable(
  hc: Card[],
  board: Card[],
  dead: readonly Card[] = []
): EqTable {
  const key = `${hc.map(cardKey).join(',')}|${board.map(cardKey).join(',')}|${dead.map(cardKey).join(',')}`;
  const hit = tableCache.get(key);
  if (hit) return hit;
  const used = new Set(hc.concat(board, dead as Card[]).map(cardKey));
  const rest = DECK.filter((c) => !used.has(cardKey(c)));
  const rnd = rngOf(`tab|${key}`);
  const m = POSTFLOP_VALUE_TABLE_HOLDINGS;
  const hs: Card[][] = [];
  for (let i = 0; i < m; i++) hs.push(sampleK(rnd, rest, 2));
  const st = hs.map((h) => scoreOn(h, board));
  const order = [...hs.keys()].sort((x, y) => st[x] - st[y] || x - y);
  const rank = new Array<number>(m).fill(0);
  for (let i = 0; i < m; ) {
    let j = i;
    while (j + 1 < m && st[order[j + 1]] === st[order[i]]) j++;
    for (let q = i; q <= j; q++) rank[order[q]] = (i + j) / 2 / Math.max(m - 1, 1);
    i = j + 1;
  }
  const out: EqTable = hs.map((h, i) => [rank[i], equityVs(hc, h, board, rest, key)]);
  if (tableCache.size >= 64) tableCache.clear();
  tableCache.set(key, out);
  return out;
}
/** The Horse's equity against holdings of strength percentile p: the mean of the nearest k (ties in table order). */
export function postflopEquityAt(table: EqTable, p: number): number {
  const k = Math.min(POSTFLOP_VALUE_NEAREST, table.length);
  if (k === 0) return 0.5;
  const near = table
    .map(([r, e], i) => [Math.abs(r - p), e, i] as const)
    .sort((a, b) => a[0] - b[0] || a[2] - b[2])
    .slice(0, k);
  return near.reduce((s, x) => s + x[1], 0) / k;
}

export interface PostflopValueCell {
  /** share of the cell's strength in each tenth (0-0.1 .. 0.9-1), each person counted once */
  w: readonly number[];
  people: number;
  n: number;
}
/** The measured cell of a game | street | line | size cell, or null when it does not qualify. */
export function postflopValueCellOf(
  game: string,
  street: PricedBluffStreet,
  line: string,
  bucket: string
): PostflopValueCell | null {
  const c = (
    POSTFLOP_VALUE_CONTINUING_RANGES.cells as Record<string, PostflopValueCell | undefined>
  )[`${game}:${street}|${line}|${bucket}`];
  return c && c.people >= POSTFLOP_VALUE_CONTINUING_RANGES.minPeople ? c : null;
}
/** The Horse's equity against a measured cell on this board. */
export function postflopEquityVsCell(table: EqTable, cell: PostflopValueCell): number {
  let s = 0;
  let w = 0;
  for (let b = 0; b < cell.w.length; b++) {
    if (!(cell.w[b] > 0)) continue;
    s += cell.w[b] * postflopEquityAt(table, (b + 0.5) / cell.w.length);
    w += cell.w[b];
  }
  return w > 0 ? s / w : 0.5;
}

export interface PostflopValueSpot {
  variant: string;
  street: PricedBluffStreet;
  line: OmahaPeopleFoldLine;
  /** the pot before the Horse's action (his wager already in it when facing one) */
  pot: number;
  /** to call (0: a bet against the check) */
  toCall: number;
  /** the chips the Horse adds with the bet or raise (the call included) */
  add: number;
  equity: number;
  hole: Card[];
  board: Card[];
  dead?: readonly Card[];
  opponents: ReadonlyArray<{ counters: { hit: number; opp: number } | null }>;
}
export interface PostflopValueVerdict {
  bet: boolean;
  evBet: number;
  evAlt: number;
  fold: number;
  eqCalled: number;
  source: Exclude<PostflopValueSource, 'omaha_value_priced'>;
  cell: string | null;
}

/** The value bet (raise) against the check (call). Pure; see the header. */
export function postflopValueVerdict(spot: PostflopValueSpot): PostflopValueVerdict {
  const P = fin(spot.pot) && spot.pot > 0 ? spot.pot : 0;
  const C = fin(spot.toCall) && spot.toCall > 0 ? spot.toCall : 0;
  const A = fin(spot.add) ? spot.add : 0;
  const eq = clamp(fin(spot.equity) ? spot.equity : 0, 0, 1);
  const game = String(spot.variant ?? '').toLowerCase();
  const nlh = game === 'nlh' && spot.hole.length === 2 && spot.board.length >= 3;
  const headsUp = spot.opponents.length === 1;
  const bucket = postflopSizeBucket(P, C, A);
  let table: EqTable | null = null;
  const tableOf = () =>
    (table ??= postflopValueEquityTable(spot.hole, spot.board, spot.dead ?? []));
  // the alternative: the check (eq P) or the call against his betting range
  let evAlt = eq * P;
  if (C > 0) {
    const betCell = nlh && headsUp ? postflopValueCellOf(game, spot.street, 'bet', bucket) : null;
    const eqBet = betCell ? postflopEquityVsCell(tableOf(), betCell) : eq;
    evAlt = eqBet * (P + C) - C;
  }
  if (!(P > 0) || !(A > C) || spot.opponents.length === 0)
    return {
      bet: false,
      evBet: evAlt,
      evAlt,
      fold: 0,
      eqCalled: eq,
      source: 'fallback_half_equity',
      cell: null,
    };
  let F = 1;
  for (const o of spot.opponents)
    F *= pricedBluffFoldShare(spot.variant, spot.street, spot.line, P + C, A - C, o.counters);
  const line = C > 0 ? 'cont:aggr:raise:call' : 'cont:open:bet:call';
  const cell = nlh && headsUp ? postflopValueCellOf(game, spot.street, line, bucket) : null;
  let eqCalled: number;
  let source: PostflopValueVerdict['source'];
  if (cell) {
    eqCalled = postflopEquityVsCell(tableOf(), cell);
    source = 'measured_continuing_range';
  } else {
    const c = (1 + eq) / 2;
    eqCalled = F < 1 ? clamp((eq - c * F) / (1 - F), 0, 1) : eq;
    source = 'fallback_half_equity';
  }
  const evBet = F * P + (1 - F) * (eqCalled * (P + 2 * A - C) - A);
  return {
    bet: evBet - evAlt > 1e-9 * Math.max(P, 1),
    evBet,
    evAlt,
    fold: F,
    eqCalled,
    source,
    cell: cell ? `${game}:${spot.street}|${line}|${bucket}` : null,
  };
}

// ── the V38 tie rule ────────────────────────────────────────────────────────────────────────────────────────────
/** Chips an action puts at risk (the variance order of the tie rule): fold and check 0, a call its price, a wager its
 * chips. */
export function postflopActionRisk(a: { kind: string; amount?: number }, toCall: number): number {
  if (a.kind === 'fold' || a.kind === 'check') return 0;
  if (a.kind === 'call') return Math.max(0, toCall);
  return Math.max(0, toCall) + (fin(a.amount) ? a.amount : 0);
}

// ── the decision's trace (read by tests and the grade harness; no decision reads it) ─────────────────────────────
export interface PostflopPricedTraceEntry {
  site: string;
  source: PostflopValueSource | 'bluff' | 'v38_ev' | 'v38_lower_variance' | 'converged_equity';
  bet: boolean;
  eq: number;
  eqCalled?: number;
  fold?: number;
  frac?: number;
}
const TRACE_MAX = 24;
let trace: PostflopPricedTraceEntry[] = [];
export function postflopPricedTraceReset(): void {
  trace = [];
}
export function postflopPricedTraceNote(e: PostflopPricedTraceEntry): void {
  if (trace.length < TRACE_MAX) trace.push(e);
}
export function postflopPricedTrace(): readonly PostflopPricedTraceEntry[] {
  return trace.slice();
}
