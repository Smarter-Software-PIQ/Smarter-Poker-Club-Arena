/**
 * THE OPPONENT READ STARTS FROM HIS SHARED RECORD (shared memory swarm, worker shm-read, 2026-12-27;
 * extended 2026-12-29 with opt-in Bayesian regime-shift drift-cap adaptation and public postflop spot conditioning).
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
 * session moves from his own record), so a long record cannot drown what he is doing now. With `regimeShift` enabled
 * (default OFF / omitted: static `drift` cap bit-for-bit), K1 smoothly interpolates down toward `minCap` (default 8)
 * via `HorseOpponentRegimeShift.regimeShiftDriftCap` only when recent public play (`session` and/or the cross-table
 * 8-hand decayed `fast` ring from `{opponentRecord}`) genuinely diverges from his lifetime shared record. With no
 * record and a cap of K0 or more the answer is exactly (hits + K0 x pop) / (chances + K0), the formula every reader
 * used before; with nothing at all it is `pop`. K0 and K1 are measured per frequency on people
 * (shm28/shm-read/proof-K.tsv).
 *
 * Pure arithmetic: no card, no identity, no clock, no draw, no store. The caller passes public counts only.
 */

import {
  REGIME_SHIFT_DEFAULT_MIN_CAP,
  boardTextureBucketOf,
  regimeShiftDivergenceZ,
  regimeShiftDriftCap,
  stackDepthBucketOf,
  type BoardTextureBucket,
  type PublicBoardCard,
  type StackDepthBucket,
} from './opponentRecord/HorseOpponentRegimeShift.js';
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
 * Measured on people only (lane record plo-lead16-01BNteGa/shm28/shm-read/proof-K.tsv), covering every
 * preflop and postflop `RecordStat` frequency.
 */
export const SHARED_RECORD_DRIFT = Object.freeze({
  vpip: 32,
  pfr: 32,
  rfi: 32,
  threeBet: 32,
  foldTo3Bet: 32,
  betCheckedTo: 32,
  foldToBet: 32,
  riverCall: 32,
} as const satisfies Record<RecordStat, number>);

const LEVEL = Symbol('sharedLevel');
const LEVEL_FAST = Symbol('sharedLevelFast');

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
  /** optional cross-table 8-hand decayed fast window [hits, chances] carried from RecordStatRead.fast */
  readonly [LEVEL_FAST]?: readonly [number, number];
}
const isLevel = (x: unknown): x is SharedLevel =>
  !!x && typeof x === 'object' && (x as { [LEVEL]?: unknown })[LEVEL] === true;

/** Extract the cross-table fast window `[hits, chances]` embedded in a `SharedLevel`, or null if absent/empty. */
export function sharedLevelFastWindow(
  level: SharedLevel | null | undefined
): { readonly hits: number; readonly chances: number } | null {
  if (!isLevel(level)) return null;
  const f = level[LEVEL_FAST];
  if (!f || !(f[1] > 0)) return null;
  return { hits: Math.min(f[1], f[0]), chances: f[1] };
}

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
 * read's own. Also preserves `read.fast` under an internal symbol for opt-in cross-table regime-shift checks.
 * Null when the read or the constants are unusable.
 */
export function sharedLevelFromRecord(
  read:
    | (Pick<RecordStatRead, 'mean' | 'post'> & { readonly fast?: readonly [number, number] })
    | null
    | undefined,
  stat: RecordStat,
  ctx: RecordReadContext,
  constants: RecordReadConstants
): SharedLevel | null {
  const k = constants?.K?.[stat];
  if (!read || !fin(read.mean) || !Array.isArray(read.post) || !fin(k) || !(k > 0)) return null;
  const fastPair =
    Array.isArray(read.fast) && read.fast.length >= 2 && nonNeg(read.fast[1]) > 0
      ? (Object.freeze([
          Math.min(nonNeg(read.fast[1]), nonNeg(read.fast[0])),
          nonNeg(read.fast[1]),
        ]) as readonly [number, number])
      : undefined;
  return Object.freeze({
    mean: clamp01(read.mean),
    chances: nonNeg(read.post[1]),
    strength: k,
    pop: recordPopulationRate(constants, stat, ctx.family, recordCtxKey(ctx)),
    [LEVEL]: true as const,
    ...(fastPair ? { [LEVEL_FAST]: fastPair } : {}),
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

export interface SharedRegimeShiftConfig {
  /** Minimum drift cap under strong regime shift (default `REGIME_SHIFT_DEFAULT_MIN_CAP` = 8). */
  readonly minCap?: number;
  /** Optional explicit cross-table fast window override; defaults to the `SharedLevel`'s embedded `RecordStatRead.fast`. */
  readonly fast?: { readonly hits: number; readonly chances: number } | null;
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
  /**
   * Opt-in Bayesian regime-shift dynamic drift cap (default omitted / false: static `drift`, bit-for-bit unchanged).
   * When `true` or a `SharedRegimeShiftConfig`, smoothly lowers the effective cap from `drift` toward `minCap` (8)
   * when recent play (`session` and/or the cross-table `fast` window) diverges from his lifetime shared record.
   */
  regimeShift?: boolean | SharedRegimeShiftConfig;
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

export interface SharedDriftEvaluation {
  readonly effectiveDrift: number;
  readonly divergenceZ: number;
}

/**
 * Evaluates the effective shared-record drift cap and variance-stabilized divergence `z` for `(lifetimeRate, lifetimeOpps)`
 * against the active recent public windows (`session` and/or cross-table `fast`).
 * When `regimeShift` is false or omitted, returns `{ effectiveDrift: baseCap, divergenceZ: 0 }` exactly.
 */
export function effectiveSharedDriftCap(params: {
  baseCap: number;
  lifetimeRate: number;
  lifetimeOpps: number;
  session?: { readonly hits: number; readonly chances: number } | null;
  shared?: SharedLevel | null;
  regimeShift?: boolean | SharedRegimeShiftConfig;
}): SharedDriftEvaluation {
  const baseCap = fin(params.baseCap) && params.baseCap > 0 ? params.baseCap : Infinity;
  const rs = params.regimeShift;
  if (!rs || !Number.isFinite(baseCap) || !(params.lifetimeOpps > 0)) {
    return { effectiveDrift: baseCap, divergenceZ: 0 };
  }
  const cfg = typeof rs === 'object' ? rs : null;
  const minCap =
    cfg && fin(cfg.minCap) && cfg.minCap > 0
      ? Math.min(baseCap, cfg.minCap)
      : Math.min(baseCap, REGIME_SHIFT_DEFAULT_MIN_CAP);

  let effectiveDrift = baseCap;
  let divergenceZ = 0;

  const considerWindow = (
    win: { readonly hits: number; readonly chances: number } | null | undefined
  ) => {
    if (!win) return;
    const recentOpps = nonNeg(win.chances);
    if (!(recentOpps > 0)) return;
    const recentHits = Math.min(recentOpps, nonNeg(win.hits));
    const z = regimeShiftDivergenceZ({
      recentHits,
      recentOpps,
      lifetimeRate: params.lifetimeRate,
      lifetimeOpps: params.lifetimeOpps,
      baseCap,
      minCap,
    });
    const c = regimeShiftDriftCap({
      recentHits,
      recentOpps,
      lifetimeRate: params.lifetimeRate,
      lifetimeOpps: params.lifetimeOpps,
      baseCap,
      minCap,
    });
    if (z > divergenceZ) divergenceZ = z;
    if (c < effectiveDrift) effectiveDrift = c;
  };

  considerWindow(params.session);
  const fastWin = cfg && 'fast' in cfg ? cfg.fast : sharedLevelFastWindow(params.shared);
  considerWindow(fastWin);

  return { effectiveDrift, divergenceZ };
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
  const baseCap = fin(input.drift) && input.drift > 0 ? input.drift : Infinity;
  const cap =
    input.regimeShift && sh && chances > 0
      ? effectiveSharedDriftCap({
          baseCap,
          lifetimeRate: prior,
          lifetimeOpps: chances,
          session: input.session,
          shared: sh,
          regimeShift: input.regimeShift,
        }).effectiveDrift
      : baseCap;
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

export interface SharedPostflopSpotContext {
  readonly texture: BoardTextureBucket;
  readonly stackDepth: StackDepthBucket;
  readonly effectiveBb: number;
}

/**
 * Deterministic public postflop spot conditioning (board texture + stack depth in big blinds) via
 * `HorseOpponentRegimeShift`. Order-invariant on `boardCards`; defaults `effectiveBb` to 75 (`d50_100`)
 * when stack/blind inputs are absent or non-positive. Pure, public inputs only.
 */
export function sharedPostflopSpotContextOf(input: {
  readonly boardCards?: readonly PublicBoardCard[] | null;
  readonly effectiveStackChips?: number | null;
  readonly bigBlind?: number | null;
  readonly effectiveBb?: number | null;
}): SharedPostflopSpotContext {
  const explicitBb = fin(input.effectiveBb) && input.effectiveBb >= 0 ? input.effectiveBb : null;
  const computedBb =
    explicitBb !== null
      ? explicitBb
      : fin(input.effectiveStackChips) &&
          input.effectiveStackChips >= 0 &&
          fin(input.bigBlind) &&
          input.bigBlind > 0
        ? input.effectiveStackChips / input.bigBlind
        : 75;
  return Object.freeze({
    texture: boardTextureBucketOf(Array.isArray(input.boardCards) ? input.boardCards : []),
    stackDepth: stackDepthBucketOf(computedBb),
    effectiveBb: computedBb,
  });
}
