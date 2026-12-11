/**
 * ═══ HOLD'EM TOURNAMENT BLIND DEFENCE: THE JAM PRICED ON MEASURED FOLDS (2026-12-11, PLO lead-19 bd3) ════════
 *
 * The successor of holdemTournamentBlindDefenceIsRobustlyPriced (its code stays as its record) on the same node:
 * three or more dealt, the Horse a blind facing the first raise, that raise not all in, nobody else in, effective
 * <= 25 big blinds, preflop, not All-In-Or-Fold (HorseHoldemTournamentRaiseDefenceWiring decides the scope).
 *
 * WHAT IS KEPT. The robust rule, unchanged: fold, call and all in priced under the three models
 * (HorseHoldemTournamentBlindDefenceRobust), the option-off decision replaced only by the action whose least gain is
 * largest and at least ROBUST_MARGIN_BB. Wherever that rule keeps the decision, or changes it to a fold or an all in,
 * this option answers exactly as its predecessor does.
 *
 * WHAT IS ADDED. Where the robust rule turns a FOLD into a CALL, the all in is priced once more as a candidate
 * against the opponent actually faced: the v1 price (HorseHoldemTournamentRaiseDefence.priceRaiseDefence: the
 * opener's range from his position and depth and his own record, equity against the part of it that calls, the
 * squeeze / overcall / wake-up of the players behind, losses weighted by the live pay-jump bubble factor) with ONE
 * input replaced: his fold to the jam is read from HorseHoldemTournamentOpenerFoldToJam.data.ts, the measured fold of
 * an opener to a blind's all-in re-raise by HIS POSITION (players behind when he opened) and THE PRICE THE JAM LAYS
 * HIM, each player counted once, a cell one player dominates (over 30%) refused. (The predecessor's measured model
 * reads a fold share by price alone, pooled per event: measured 2026-11-20 to 12-09, at a price of 0.36-0.38 an
 * opener with four or more behind folds 18% and the button 62%.) His own record still scales it where it is credibly
 * outside the population (the caller's foldScale).
 *
 * THE RULE OF THE ADDED STEP. The call becomes the all in only when BOTH hold:
 *   (1) under the measured-fold price the all in beats the call by at least ROBUST_MARGIN_BB; and
 *   (2) the all in beats folding (the option-off decision) by at least ROBUST_MARGIN_BB under EVERY model: the
 *       three of the robust rule and the measured-fold price. The all in is then, like the call, a change the robust
 *       test admits against the decision it replaces; the choice between the two admitted changes is made on the
 *       measured opponent.
 * A cell the table refuses, a price a model cannot give, an all in that is not legal: the predecessor's call stands.
 * No random number is drawn. Pure arithmetic over the fixed tables.
 */
import {
  HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM,
  HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_PRICE_EDGES,
  HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_VERSION,
} from './HorseHoldemTournamentOpenerFoldToJam.data.js';
import {
  ROBUST_MARGIN_BB,
  type RobustModelEvs,
} from './HorseHoldemTournamentBlindDefenceRobust.js';
import type { RaiserModel } from './HorseHoldemTournamentRaiseDefence.js';

export const HOLDEM_BLIND_DEFENCE_MEASURED_JAM_VERSION =
  'holdem-tournament-blind-defence-measured-jam-v1' as const;
export const MEASURED_JAM_TABLE_VERSION = HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_VERSION;

const EDGES = HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_PRICE_EDGES;
/** Bucket centres for linear interpolation: the first and last buckets are read one half-step outside their edge. */
const CENTRES: readonly number[] = (() => {
  const step = EDGES[1] - EDGES[0];
  const out = [EDGES[0] - step / 2];
  for (let i = 1; i < EDGES.length; i++) out.push((EDGES[i - 1] + EDGES[i]) / 2);
  out.push(EDGES[EDGES.length - 1] + step / 2);
  return out;
})();

/** The table row of an opener: his players behind when he opened (blinds included): 1, 2, 3, 4+. */
export function openerFoldGroup(playersBehind: number): '1' | '2' | '3' | '4+' | null {
  if (!Number.isFinite(playersBehind)) return null;
  const b = Math.round(playersBehind);
  if (b < 1) return null;
  return b >= 4 ? '4+' : (String(b) as '1' | '2' | '3');
}

export interface MeasuredFold {
  /** The fold share at this position and price (linear between price-bucket centres), before his own record. */
  readonly p: number;
  readonly group: '1' | '2' | '3' | '4+';
  /** false when the price's own cell was refused and its parent (every position) was read. */
  readonly own: boolean;
  /** Players in the price's own cell. */
  readonly players: number;
}

/**
 * The measured fold of an opener to a blind's all-in re-raise at his position and the price it lays him; null when
 * the position is unknown, the price is not a number, or the cell is refused at every level.
 */
export function measuredOpenerFoldToJam(
  playersBehind: number | null,
  requiredEquity: number
): MeasuredFold | null {
  if (playersBehind === null || !Number.isFinite(requiredEquity)) return null;
  const group = openerFoldGroup(playersBehind);
  if (group === null) return null;
  const row = HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM[group];
  if (!row || row.length !== CENTRES.length) return null;
  const x = requiredEquity;
  let bucket = EDGES.length;
  for (let i = 0; i < EDGES.length; i++)
    if (x < EDGES[i]) {
      bucket = i;
      break;
    }
  const own = row[bucket];
  if (!own || own.p === null) return null;
  let p = own.p;
  // Linear toward the neighbouring bucket on the price's side of the centre; a refused neighbour leaves the cell flat.
  const j = x < CENTRES[bucket] ? bucket - 1 : bucket + 1;
  if (j >= 0 && j < row.length && row[j].p !== null) {
    const t = Math.min(1, Math.abs(x - CENTRES[bucket]) / Math.abs(CENTRES[j] - CENTRES[bucket]));
    p = own.p + t * ((row[j].p as number) - own.p);
  }
  return { p: Math.max(0, Math.min(1, p)), group, own: own.own, players: own.players };
}

/**
 * The price the jam lays the opener (the required equity of his call), exactly as priceRaiseDefence reads it:
 * Ar / (P + Ah + Ar), the matched chips going in. Null when nothing is left for him to call.
 */
export function openerPriceFacingJam(s: {
  pot: number;
  heroStack: number;
  heroBet: number;
  raiserStack: number;
  raiserBet: number;
}): number | null {
  const matched = Math.min(s.heroStack + s.heroBet, s.raiserStack + s.raiserBet);
  const ah = Math.max(0, matched - s.heroBet);
  const ar = Math.max(0, matched - s.raiserBet);
  if (!(ar > 0) || !(s.pot + ah + ar > 0)) return null;
  return ar / (s.pot + ah + ar);
}

/**
 * The raiser model of the measured-fold price: the same range and own-record scale, his fold to the shove the
 * measured share at every price (priceRaiseDefence reads it at the price the shove lays him: the share is already
 * the one of that price, so the cells are flat).
 */
export function measuredFoldRaiserModel(base: RaiserModel, fold: number): RaiserModel {
  const cell = { p: Math.max(0, Math.min(1, fold)), n: 0 };
  return { ...base, foldCells: [cell, cell, cell, cell, cell] };
}

export type MeasuredJamReason = 'jam' | 'call_is_better' | 'not_above_fold_everywhere' | 'unpriced';
export interface MeasuredJamVerdict {
  /** True: the robust rule's call becomes the all in. */
  readonly jam: boolean;
  readonly reason: MeasuredJamReason;
  /** The measured-fold price (big blinds, relative to folding); null where it could not be taken. */
  readonly evCall: number | null;
  readonly evAllIn: number | null;
  /** The all in's least value over folding across the three robust models and the measured-fold price. */
  readonly leastOverFold: number | null;
  readonly fold: MeasuredFold | null;
  readonly price: number | null;
  readonly margin: number;
  readonly version: typeof HOLDEM_BLIND_DEFENCE_MEASURED_JAM_VERSION;
}

const fin = (x: number | null | undefined): x is number =>
  typeof x === 'number' && Number.isFinite(x);

/**
 * The added step (file header): with the robust rule's answer a fold turned into a call, the all in replaces the
 * call only when the measured-fold price puts it at least `margin` above the call and every model (the robust three
 * and the measured-fold price) puts it at least `margin` above folding. Pure arithmetic.
 */
export function measuredJamStep(
  robustModels: readonly RobustModelEvs[],
  measured: { call: number | null; all_in: number | null } | null,
  fold: MeasuredFold | null,
  price: number | null,
  margin: number = ROBUST_MARGIN_BB
): MeasuredJamVerdict {
  const base = {
    evCall: measured?.call ?? null,
    evAllIn: measured?.all_in ?? null,
    fold,
    price,
    margin,
    version: HOLDEM_BLIND_DEFENCE_MEASURED_JAM_VERSION,
  } as const;
  if (
    !measured ||
    !fold ||
    !fin(measured.call) ||
    !fin(measured.all_in) ||
    robustModels.length === 0
  )
    return { ...base, jam: false, reason: 'unpriced', leastOverFold: null };
  let least = measured.all_in;
  for (const m of robustModels) {
    if (!fin(m.all_in)) return { ...base, jam: false, reason: 'unpriced', leastOverFold: null };
    least = Math.min(least, m.all_in);
  }
  if (least < margin - 1e-12)
    return { ...base, jam: false, reason: 'not_above_fold_everywhere', leastOverFold: least };
  if (measured.all_in - measured.call < margin - 1e-12)
    return { ...base, jam: false, reason: 'call_is_better', leastOverFold: least };
  return { ...base, jam: true, reason: 'jam', leastOverFold: least };
}
