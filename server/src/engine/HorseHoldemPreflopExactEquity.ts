/**
 * EXACT HEADS-UP PREFLOP EQUITY OF TWO HOLE CARDS AGAINST A CLASS RANGE (satelliteSeatEquityDecidesExactly, PLO
 * lead-17 worker nlh-sat3, 2026-12-10; read only by that default-OFF option).
 *
 * The table (HorseHoldemPreflopExactEquity.data.ts) holds, for every pair of the 169 classes (hero row H, villain
 * column V), the integer S(H, V): over every villain combo of V that shares no card with one combo of H, and every
 * one of the C(48, 5) = 1,712,304 boards, the sum of 2 for a win and 1 for a tie. It is computed by full enumeration
 * (server/scripts/holdem-preflop-exact-equity-gen.ts), no sampling. Every combo of a class is a suit permutation of
 * every other and a class is closed under suit permutations, so S(H, V) and the number n(H, V) of compatible villain
 * combos are the same for each combo of H: the table is the exact value for the Horse's own two cards, card removal
 * included.
 *
 * Against a range that weights each combo by its class weight w(V) (as holdemRangeEquity's draws do, after removing
 * the combos the Horse's cards block), the exact showdown share is
 *     sum_V w(V) S(H, V) / (2 x 1,712,304)  /  sum_V w(V) n(H, V),
 * which is the number holdemRangeEquity's seeded Monte Carlo estimates (its expected value) for one range and no
 * board. Null where the range holds no compatible combo (holdemRangeEquity then answers null too).
 */
import type { Card } from '../types.js';
import { NASH_PUSH_FOLD_V2 } from './HorseNashPushFoldV2.data.js';
import {
  HOLDEM_PREFLOP_EXACT_EQUITY_BOARDS,
  HOLDEM_PREFLOP_EXACT_EQUITY_U32_BASE64,
} from './HorseHoldemPreflopExactEquity.data.js';

const CLASSES: readonly string[] = NASH_PUSH_FOLD_V2.classes;
const RANKS = 'AKQJT98765432';
const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'] as const;

/** The combos of a class as deck ids (rank index x 4 + suit index). */
function classCombos(cls: string): Array<[number, number]> {
  const r1 = RANKS.indexOf(cls[0]);
  const r2 = RANKS.indexOf(cls[1]);
  const out: Array<[number, number]> = [];
  if (cls.length === 2) {
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) out.push([r1 * 4 + i, r2 * 4 + j]);
  } else if (cls.endsWith('s')) {
    for (let s = 0; s < 4; s++) out.push([r1 * 4 + s, r2 * 4 + s]);
  } else {
    for (let a = 0; a < 4; a++)
      for (let b = 0; b < 4; b++) if (a !== b) out.push([r1 * 4 + a, r2 * 4 + b]);
  }
  return out;
}

let S: Uint32Array | null = null;
let N: Uint8Array | null = null;
const CLASS_INDEX = new Map<string, number>(CLASSES.map((c, i) => [c, i]));

function load(): void {
  if (S !== null) return;
  const buf = Buffer.from(HOLDEM_PREFLOP_EXACT_EQUITY_U32_BASE64, 'base64');
  const s = new Uint32Array(169 * 169);
  for (let k = 0; k < s.length; k++) s[k] = buf.readUInt32LE(k * 4);
  const combos = CLASSES.map(classCombos);
  const n = new Uint8Array(169 * 169);
  for (let h = 0; h < 169; h++) {
    const [a, b] = combos[h][0];
    for (let v = 0; v < 169; v++) {
      let c = 0;
      for (const [x, y] of combos[v]) if (x !== a && x !== b && y !== a && y !== b) c++;
      n[h * 169 + v] = c;
    }
  }
  N = n;
  S = s;
}

/**
 * The class index (NASH_PUSH_FOLD_V2.classes order) of two distinct hole cards, or -1. A card is read exactly as
 * holdemRangeEquity reads it (rank one of 'AKQJT98765432', suit one of the four names): a card it cannot place (for
 * example a rank written '10') has no exact equity either, so the two answer for the same cards.
 */
export function holdemExactClassIndex(hero: readonly Card[]): number {
  if (hero.length !== 2) return -1;
  const ia = RANKS.indexOf(String(hero[0].rank));
  const ib = RANKS.indexOf(String(hero[1].rank));
  const sa = SUITS.indexOf(hero[0].suit as (typeof SUITS)[number]);
  const sb = SUITS.indexOf(hero[1].suit as (typeof SUITS)[number]);
  if (ia < 0 || ib < 0 || sa < 0 || sb < 0 || (ia === ib && sa === sb)) return -1;
  const hi = RANKS[Math.min(ia, ib)];
  const lo = RANKS[Math.max(ia, ib)];
  const cls = ia === ib ? `${hi}${lo}` : `${hi}${lo}${sa === sb ? 's' : 'o'}`;
  return CLASS_INDEX.get(cls) ?? -1;
}

/** S(H, V) and n(H, V) of the table (exported for the law test). */
export function holdemExactClassPair(h: number, v: number): { sum: number; combos: number } {
  load();
  return { sum: (S as Uint32Array)[h * 169 + v], combos: (N as Uint8Array)[h * 169 + v] };
}

/**
 * The exact heads-up preflop showdown share (ties half) of the hero's two cards against a class-weighted range, card
 * removal included. Null where the cards are not two distinct cards or the range holds no compatible combo.
 */
export function holdemExactHeadsUpEquity(
  hero: readonly Card[],
  range: ArrayLike<number>
): number | null {
  const h = holdemExactClassIndex(hero);
  if (h < 0 || range.length !== 169) return null;
  load();
  const s = S as Uint32Array;
  const n = N as Uint8Array;
  let num = 0;
  let den = 0;
  const row = h * 169;
  for (let v = 0; v < 169; v++) {
    const w = range[v];
    if (!(w > 0)) continue;
    const c = n[row + v];
    if (c === 0) continue;
    num += w * s[row + v];
    den += w * c;
  }
  if (!(den > 0)) return null;
  return num / (2 * HOLDEM_PREFLOP_EXACT_EQUITY_BOARDS * den);
}

/**
 * The band an estimate of `draws` draws lands in around its expected value `e`, `sigmas` standard errors wide. A draw
 * scores 0, 1/2 (a two-way tie) or 1, so its variance is at most e(1 - e); the estimate's standard error is at most
 * sqrt(e(1 - e) / draws).
 */
export function holdemEstimateBand(e: number, draws: number, sigmas: number): number {
  return sigmas * Math.sqrt(Math.max(0, e * (1 - e)) / Math.max(1, draws));
}
