/**
 * THE OPPONENT READ STARTS FROM HIS SHARED RECORD (shared memory swarm, worker shm-read, 2026-12-27).
 *
 * OWNER, Dec 27 2026: the shared memory must work "from hand #1"; Nov 20: full reads of a player from hand one; Dec 22:
 * Horses must self-adjust to all real-time and previous data.
 *
 * WHY. A frequency a decision prices with (how often he raises first in, re-raises, folds to a re-raise, moves all in,
 * bets when checked to, folds to a bet) was read from the deciding Horse's own short memory of him: nothing at its
 * first decision of a match (0 or 1 hands in 102 of 107 heads-up matches of one player with 1,428 hands on record),
 * and behind hand floors a short match never reaches. The platform's record of him (every Horse, every session) was
 * in the engine and was not asked.
 *
 * THE READ, one for every game. Three levels, each weighted by its own count, no hand floor anywhere:
 *   people     the measured rate of the spot for this game, format and table size (`pop`), worth K0 chances
 *              (`popStrength`: the measured between-player spread);
 *   shared     his record across every Horse and session, as a SharedLevel made from the one opponent record's read
 *              or from lifetime counts (never typed by hand); null when no record of him is in memory;
 *   session    the deciding Horse's own count of what he does in THIS session.
 * The shared level is a PRIOR for the session, never a swap: it is capped at K1 chances (`drift`: how far a player's
 * session moves from his own record), so a long record cannot drown what he is doing now. With no record and a cap
 * of K0 or more the answer is exactly (hits + K0 x pop) / (chances + K0), the formula every reader used before; with
 * nothing at all it is `pop`. K0 and K1 are measured per frequency on people (shm28/shm-read/proof-K.tsv).
 *
 * Pure arithmetic: no card, no identity, no clock, no draw, no store. The caller passes public counts only.
 */

import {
  recordPopulationRate,
  type RecordReadConstants,
  type RecordReadContext,
  type RecordStat,
  type RecordStatRead,
} from './opponentRecord/OpponentRecordRead.js';
import { recordCtxKey } from './opponentRecord/OpponentRecordSections.js';

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const nonNeg = (x: unknown): number => (fin(x) && x > 0 ? x : 0);

/**
 * K1 (drift cap, in chances): the most chances the shared record may count for against this session.
 * Measured on people only (lane record plo-lead16-01BNteGa/shm28/shm-read/proof-K.tsv).
 */
export const SHARED_RECORD_DRIFT = Object.freeze({
  pfr: 32,
  threeBet: 32,
  foldTo3Bet: 32,
} as const);

const LEVEL = Symbol('sharedLevel');
/**
 * The shared level of one frequency: a posterior mean, his evidence in chances, and the people's pseudo-chances that
 * are inside that mean. Made ONLY by sharedLevelFromRecord (the one opponent record's read) or sharedLevelFromCounts
 * (raw public counts, shrunk here): an object typed by hand is not a level and reads as "no record", so a raw rate
 * can never stand in for a posterior (a 1-of-1 record would otherwise be a prior of 100%).
 */
export interface SharedLevel {
  readonly mean: number;
  readonly chances: number;
  readonly strength: number;
  /** people's rate inside the mean */
  readonly pop: number;
  readonly [LEVEL]: true;
}
const isLevel = (x: unknown): x is SharedLevel =>
  !!x && typeof x === 'object' && (x as { [LEVEL]?: unknown })[LEVEL] === true;

/** The shared level from raw lifetime counts: shrunk to people's rate at K0 here. Null on unusable inputs. */
export function sharedLevelFromCounts(
  hits: number,
  chances: number,
  pop: number,
  popStrength: number
): SharedLevel | null {
  if (!fin(pop) || !fin(popStrength) || !(popStrength > 0)) return null;
  const n = nonNeg(chances);
  const h = Math.min(n, nonNeg(hits));
  const p0 = clamp01(pop);
  return Object.freeze({
    mean: (h + popStrength * p0) / (n + popStrength),
    chances: n,
    strength: popStrength,
    pop: p0,
    [LEVEL]: true as const,
  });
}

/**
 * The shared level from THE ONE OPPONENT RECORD's read of this statistic (OpponentRecordRead.opponentRecordRead: his
 * own cell on a prior made of his other games and table sizes and people). People's rate and strength are taken from
 * the SAME constants the read was built with, never passed by hand, so the counts rebuilt from the mean are the
 * read's own. Null when the read or the constants are unusable.
 */
export function sharedLevelFromRecord(
  read: Pick<RecordStatRead, 'mean' | 'post'> | null | undefined,
  stat: RecordStat,
  ctx: RecordReadContext,
  constants: RecordReadConstants
): SharedLevel | null {
  const k = constants?.K?.[stat];
  if (!read || !fin(read.mean) || !Array.isArray(read.post) || !fin(k) || !(k > 0)) return null;
  return Object.freeze({
    mean: clamp01(read.mean),
    chances: nonNeg(read.post[1]),
    strength: k,
    pop: recordPopulationRate(constants, stat, ctx.family, recordCtxKey(ctx)),
    [LEVEL]: true as const,
  });
}

/** People's rate and strength of a record statistic in a context: what stands when no record of him is in memory. */
export function recordPeoplePrior(
  stat: RecordStat,
  ctx: RecordReadContext,
  constants: RecordReadConstants
): { pop: number; popStrength: number } | null {
  const k = constants?.K?.[stat];
  if (!fin(k) || !(k > 0)) return null;
  return {
    pop: recordPopulationRate(constants, stat, ctx.family, recordCtxKey(ctx)),
    popStrength: k,
  };
}

export interface SharedRateInput {
  /** people's measured rate of this spot (0..1): what stands when `shared` is null */
  pop: number;
  /** K0: how many chances of his own outweigh people's rate */
  popStrength: number;
  /** his shared record (sharedLevelFromRecord / sharedLevelFromCounts), or null when none is in memory */
  shared: SharedLevel | null;
  /** the deciding Horse's own count of this session */
  session: { hits: number; chances: number } | null;
  /** true when this session's events are already inside `shared` (the record is applied on every accepted hand) */
  sessionInShared: boolean;
  /** K1: the most chances the shared level may count for against this session; Infinity = simply added */
  drift: number;
}
export interface SharedRateRead {
  /** the estimate */
  rate: number;
  /** its standard deviation (Beta posterior) */
  sd: number;
  /** what stands before this session is counted, and the chances it is worth */
  prior: number;
  priorChances: number;
  /** evidence used: chances of the shared record (after the session is taken out) and of the session */
  sharedChances: number;
  sessionChances: number;
}

/**
 * The level that stands before this session: { prior, priorChances, sharedChances }. This pair is what a session
 * reader of the form (counted + K x prior) / (chances + K) takes as its `prior` and `K` (HorseOpponentJamRate's reads
 * do), so there is one opponent read and not two. Null when `pop` or `popStrength` is unusable.
 */
export function sharedPriorOf(
  input: Omit<SharedRateInput, 'session'> & { session?: SharedRateInput['session'] }
): { prior: number; priorChances: number; sharedChances: number } | null {
  if (!fin(input.pop) || !fin(input.popStrength) || !(input.popStrength > 0)) return null;
  const sh = isLevel(input.shared) && input.shared.chances > 0 ? input.shared : null;
  const p0 = sh ? sh.pop : clamp01(input.pop);
  const k0 = sh ? sh.strength : input.popStrength;
  let chances = sh ? sh.chances : 0;
  // as counts, the level is mean x (chances + its own people's strength)
  let total = chances + k0;
  let hits = sh ? sh.mean * total : p0 * k0;
  let removed = false;
  if (sh && input.sessionInShared === true && input.session && nonNeg(input.session.chances) > 0) {
    removed = true;
    // take this session out of the record, so it is counted once (at the session level)
    const sc = nonNeg(input.session.chances);
    const sn = Math.min(chances, sc);
    const shit = sc > 0 ? (Math.min(nonNeg(input.session.hits), sc) / sc) * sn : 0;
    chances -= sn;
    total -= sn;
    hits = Math.max(0, Math.min(total, hits - shit));
  }
  // nothing taken out: the level's own mean (or people's rate), bit for bit
  const prior = removed ? (total > 0 ? clamp01(hits / total) : p0) : sh ? sh.mean : p0;
  // the cap may be under K0: a frequency whose sessions swing more than players differ (measured: the first-in
  // all-in, the bet when checked to) lets even people's rate count for no more than K1 against this session
  const cap = fin(input.drift) && input.drift > 0 ? input.drift : Infinity;
  return { prior, priorChances: Math.min(total, cap), sharedChances: chances };
}

/** The estimate of his rate from people's rate, his shared record and this session. Null as sharedPriorOf. */
export function sharedRateRead(input: SharedRateInput): SharedRateRead | null {
  const pr = sharedPriorOf(input);
  if (!pr) return null;
  const n = input.session ? nonNeg(input.session.chances) : 0;
  const h = input.session ? Math.min(n, nonNeg(input.session.hits)) : 0;
  const a = h + pr.priorChances * pr.prior;
  const tot = n + pr.priorChances;
  const rate = n > 0 ? clamp01(a / tot) : pr.prior;
  return {
    rate,
    sd: Math.sqrt((rate * (1 - rate)) / (tot + 1)),
    prior: pr.prior,
    priorChances: pr.priorChances,
    sharedChances: pr.sharedChances,
    sessionChances: n,
  };
}

/** P(his rate is above `line`) on the estimate's Beta posterior: the credibility a floor used to stand in for. */
export function sharedRateBeyond(
  read: SharedRateRead,
  line: number,
  betaCdf: (x: number, a: number, b: number) => number
): number {
  const tot = read.sessionChances + read.priorChances;
  const a = Math.max(1e-9, read.rate * tot);
  const b = Math.max(1e-9, (1 - read.rate) * tot);
  return 1 - betaCdf(clamp01(line), a, b);
}
