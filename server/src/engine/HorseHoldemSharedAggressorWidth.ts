/**
 * Validated NLH-specific bidirectional shared-memory style adaptation (cash and tournament).
 *
 * Reads opponent lifetime/recent/live-session statistics strictly through `decisionOpponentKnowledge`
 * (the shared opponent read, never `opponentHud/*` or thin `HorseMind` accessors directly) anchored
 * to people-measured Hold'em priors (`HorseOpponentPeopleAverages`).
 *
 * Calibrated specifically for 2-card No-Limit Hold'em:
 *  - `holdemSharedAggressorExpansionOf`: returns `1.0` at baseline or `'prior'` tier, contracts
 *    into `[0.68, 1.0)` against verified tight/selective NLH bettors (and `[0.68, 0.85]` when a
 *    low-`bigBetShare` / low-PFR nut-peddler fires a `>= 65%` pot turn/river bet), and expands
 *    into `(1.0, 1.85]` against verified wide NLH aggressors while requiring corroborating postflop
 *    aggression (`betWhenCheckedTo` or `bigBetShare`) on the river and capping medium `33%–62%` pot
 *    (when not a checked-through delayed river probe), multi-barrel, and completed 3-flush /
 *    4-straight river bets at `<= 1.0` unless facing an extreme postflop barrel maniac.
 *  - `holdemSharedDefenderFoldMultiplier`: returns `1.0` at baseline or `'prior'` tier, incorporates
 *    `foldToBigBet` on large (`>= 0.70` pot) bluff sizes, scales turn/river bluff fold expectation
 *    down into `[0.55, 1.0)` against verified sticky NLH calling stations, scales modestly up into
 *    `(1.0, 1.32]` against verified NLH over-folders, and caps the effective fold multiplier at
 *    `<= 1.12` when the defender has already called two streets (`priorStreetsCalledCount >= 2`).
 *
 * Pure, deterministic, identity-blind, zero `fastRandom()`, zero wall-clock `Date.now()`.
 */
import type { Card } from '../types.js';
import { peopleAverageOf } from './HorseOpponentPeopleAverages.js';
import {
  opponentKnowledgePeoplePrior,
  type KnowledgeTier,
} from './opponentKnowledge/OpponentKnowledge.js';
import {
  decisionOpponentDominantTableSize,
  decisionOpponentKnowledge,
} from './opponentKnowledge/decisionOpponentKnowledge.js';

/** Minimum arriving value-width contraction for a verified tight/selective NLH player. */
export const HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION = 0.68;
/** Maximum arriving value-width expansion for a verified wide NLH aggressor (2-card NLH cap). */
export const HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION = 1.85;
/** Maximum river arriving value-width expansion when postflop aggression is not corroborated (`bluffMult <= 1.05`). */
export const HOLDEM_SHARED_AGGRESSOR_UNCORROBORATED_RIVER_CAP = 1.065;
/** Upper bound on arriving value-width contraction when a low-big-bet nut-peddler fires a >= 65% pot turn/river bet. */
export const HOLDEM_SHARED_AGGRESSOR_NUT_PEDDLER_LARGE_BET_MAX = 0.85;
/** Active 6-max NLH cash preflop-raise reference floor so standard 22-26% 6-max TAGs are not treated as 2x maniacs. */
export const HOLDEM_SHORT_CASH_TAG_PFR_FLOOR = 0.22;
/** Active 6-max NLH cash 3-bet reference floor paired with `HOLDEM_SHORT_CASH_TAG_PFR_FLOOR`. */
export const HOLDEM_SHORT_CASH_TAG_3BET_FLOOR = 0.09;

/** Minimum bluff fold multiplier against a verified sticky NLH calling station. */
export const HOLDEM_SHARED_DEFENDER_MIN_FOLD_MULT = 0.55;
/** Maximum bluff fold multiplier against a verified NLH over-folder. */
export const HOLDEM_SHARED_DEFENDER_MAX_FOLD_MULT = 1.32;
/** Maximum effective bluff fold multiplier once the NLH defender has called two streets. */
export const HOLDEM_SHARED_DEFENDER_TWO_STREET_CAP = 1.12;
/** Pot-fraction threshold at or above which bluff evaluation weights `foldToBigBet`. */
export const HOLDEM_SHARED_DEFENDER_BIG_BLUFF_MIN_RATIO = 0.7;

export interface HoldemSharedStatRead {
  /** Posterior rate in [0, 1] from `decisionOpponentKnowledge` (equals `prior` at `'prior'` tier). */
  readonly rate: number;
  /** Alias matching `OpponentKnowledgeRead.p`. */
  readonly p: number;
  /** People-measured Hold'em population prior for this format and table size. */
  readonly prior: number;
  /** Effective sample size beyond the prior (`0` at `'prior'` tier). */
  readonly n: number;
  /** Posterior standard error. */
  readonly se: number;
  /** Dominant knowledge tier for this statistic. */
  readonly tier: KnowledgeTier;
}

export type HoldemTableSizeBucket = 'hu' | 'short' | 'full';

export interface HoldemSharedOpponentKnowledge {
  /** Dominant non-prior tier across the read statistics, or `'prior'` when no evidence is held. */
  readonly tier: KnowledgeTier;
  readonly isTournament: boolean;
  readonly tableSize: HoldemTableSizeBucket;
  readonly vpip: HoldemSharedStatRead;
  readonly preflopRaise: HoldemSharedStatRead;
  readonly threeBet: HoldemSharedStatRead;
  readonly foldToBet: HoldemSharedStatRead;
  readonly betWhenCheckedTo: HoldemSharedStatRead;
  readonly bigBetShare: HoldemSharedStatRead;
  readonly foldToBigBet: HoldemSharedStatRead;
}

export interface HoldemAggressorSpotContext {
  readonly street?: 'preflop' | 'flop' | 'turn' | 'river';
  readonly betToPot?: number | null;
  readonly isMultiBarrel?: boolean;
  readonly priorStreetCheckedThrough?: boolean;
  readonly isCompletedDrawBoard?: boolean;
  readonly board?: readonly Card[] | null;
  readonly tableSize?: HoldemTableSizeBucket;
  readonly dealtSeats?: number | null;
}

const TIER_RANK: Readonly<Record<KnowledgeTier, number>> = Object.freeze({
  prior: 0,
  own: 1,
  lifetime: 2,
  recent: 3,
  now: 4,
});

const RANK_NUM: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Maps dealt seat count (`2..9`) to `'hu' | 'short' | 'full'`.
 */
export function holdemTableSizeBucketOf(
  dealtSeats?: number | null,
  fallback: HoldemTableSizeBucket = 'full'
): HoldemTableSizeBucket {
  if (!fin(dealtSeats) || dealtSeats <= 0) return fallback;
  return dealtSeats <= 2 ? 'hu' : dealtSeats <= 6 ? 'short' : 'full';
}

/**
 * Detects whether a postflop board carries a completed 3-flush (`>= 3` cards of one suit) or a
 * 4-straight (`>= 4` distinct board ranks within any 5-rank consecutive window, including wheel).
 */
export function isCompletedFlushOrFourStraightBoard(board?: readonly Card[] | null): boolean {
  if (!Array.isArray(board) || board.length < 3) return false;
  const suitCounts: Record<string, number> = { c: 0, d: 0, h: 0, s: 0 };
  let rankMask = 0;
  for (const c of board) {
    if (!c) continue;
    const suitKey = String(c.suit ?? '')[0]?.toLowerCase();
    if (suitKey && suitKey in suitCounts) {
      suitCounts[suitKey] = (suitCounts[suitKey] ?? 0) + 1;
      if (suitCounts[suitKey]! >= 3) return true;
    }
    const r = RANK_NUM[String(c.rank ?? '').toUpperCase()];
    if (r !== undefined) {
      rankMask |= 1 << r;
      if (r === 14) rankMask |= 1 << 1;
    }
  }
  for (let low = 1; low <= 10; low++) {
    let distinctInWindow = 0;
    for (let r = low; r <= low + 4; r++) {
      if ((rankMask & (1 << r)) !== 0) distinctInWindow++;
    }
    if (distinctInWindow >= 4) return true;
  }
  return false;
}

/**
 * Deterministic decision timestamp extracted from `actionHistory` timestamps or `fallbackMs`
 * (never `Date.now()`).
 */
export function holdemDecisionTimestampOf(
  history: ReadonlyArray<{ timestamp?: unknown }> | null | undefined,
  fallbackMs?: number
): number {
  let latest = 0;
  if (Array.isArray(history)) {
    for (let i = history.length - 1; i >= 0; i--) {
      const ts = history[i]?.timestamp;
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > latest) latest = ts;
    }
  }
  if (latest > 0) return latest;
  return typeof fallbackMs === 'number' && Number.isFinite(fallbackMs) && fallbackMs > 0
    ? fallbackMs
    : 0;
}

/**
 * Counts how many completed prior postflop streets (`flop`, `turn` strictly before `currentStreet`)
 * the opponent called a wager.
 */
export function holdemPriorStreetsCalledBy(
  history: ReadonlyArray<{ seat?: unknown; stage?: unknown; action?: unknown }> | null | undefined,
  opponentSeat: number | null | undefined,
  currentStreet: 'flop' | 'turn' | 'river',
  heroSeat?: number
): number {
  if (!Array.isArray(history) || history.length === 0) return 0;
  const priorPostflopStages: ReadonlyArray<string> =
    currentStreet === 'river' ? ['flop', 'turn'] : currentStreet === 'turn' ? ['flop'] : [];
  if (priorPostflopStages.length === 0) return 0;

  let count = 0;
  for (const st of priorPostflopStages) {
    let calledOnStreet = false;
    for (const a of history) {
      if (String(a.stage) !== st) continue;
      const seat = typeof a.seat === 'number' ? a.seat : Number.NaN;
      const matchesOpp =
        typeof opponentSeat === 'number' && Number.isFinite(opponentSeat)
          ? seat === opponentSeat
          : typeof heroSeat === 'number' && Number.isFinite(heroSeat)
            ? Number.isFinite(seat) && seat !== heroSeat
            : false;
      if (!matchesOpp) continue;
      const act = String(a.action);
      if (act === 'call') calledOnStreet = true;
    }
    if (calledOnStreet) count++;
  }
  return count;
}

function readOneHoldemStat(
  opponentUserId: string,
  statId: string,
  prior: number,
  atMs: number
): HoldemSharedStatRead {
  const res = decisionOpponentKnowledge(opponentUserId, statId, { prior, atMs });
  if (!res) {
    return Object.freeze({
      rate: prior,
      p: prior,
      prior,
      n: 0,
      se: Math.sqrt((prior * (1 - prior)) / 17),
      tier: 'prior' as const,
    });
  }
  return Object.freeze({
    rate: res.p,
    p: res.p,
    prior,
    n: res.n,
    se: res.se,
    tier: res.tier,
  });
}

/**
 * Reads the opponent's Hold'em shared-memory profile (cash or tournament) strictly through
 * `decisionOpponentKnowledge`, using people-measured Hold'em priors from `HorseOpponentPeopleAverages`
 * and postflop polarity priors from `OpponentKnowledge`.
 */
export function readHoldemSharedOpponentKnowledge(
  opponentUserId: string | null | undefined,
  atMs = 0,
  isTournament = false,
  tableSize?: HoldemTableSizeBucket
): HoldemSharedOpponentKnowledge | null {
  if (typeof opponentUserId !== 'string' || opponentUserId.length === 0) return null;
  try {
    const format = isTournament ? 'tournament' : 'cash';
    const resolvedTableSize: HoldemTableSizeBucket =
      tableSize ?? decisionOpponentDominantTableSize(opponentUserId) ?? 'full';
    const safeAtMs = fin(atMs) && atMs >= 0 ? atMs : 0;

    const vpipPrior = peopleAverageOf('nlh', format, resolvedTableSize, 'vpip') ?? 0.35;
    const rawPfrPrior = peopleAverageOf('nlh', format, resolvedTableSize, 'pfr') ?? 0.13;
    const pfrPrior =
      !isTournament && resolvedTableSize === 'short'
        ? Math.max(rawPfrPrior, HOLDEM_SHORT_CASH_TAG_PFR_FLOOR)
        : rawPfrPrior;
    const rawThreeBetPrior = peopleAverageOf('nlh', format, resolvedTableSize, 'threeBet') ?? 0.07;
    const threeBetPrior =
      !isTournament && resolvedTableSize === 'short'
        ? Math.max(rawThreeBetPrior, HOLDEM_SHORT_CASH_TAG_3BET_FLOOR)
        : rawThreeBetPrior;
    const foldPrior = peopleAverageOf('nlh', format, resolvedTableSize, 'foldToBet') ?? 0.44;
    const betCkPrior = peopleAverageOf('nlh', format, resolvedTableSize, 'betCheckedTo') ?? 0.3;
    const bigBetPrior =
      peopleAverageOf('nlh', format, resolvedTableSize, 'bigBetShare') ??
      opponentKnowledgePeoplePrior(`holdem.${format}.bigBetShare`) ??
      (isTournament ? 0.36 : 0.42);
    const foldBigPrior =
      peopleAverageOf('nlh', format, resolvedTableSize, 'foldToBigBet') ??
      opponentKnowledgePeoplePrior(`holdem.${format}.foldToBigBet`) ??
      (isTournament ? 0.52 : 0.49);

    const vpip = readOneHoldemStat(opponentUserId, `holdem.${format}.vpip`, vpipPrior, safeAtMs);
    const preflopRaise = readOneHoldemStat(
      opponentUserId,
      `holdem.${format}.preflopRaise`,
      pfrPrior,
      safeAtMs
    );
    const threeBet = readOneHoldemStat(
      opponentUserId,
      `holdem.${format}.threeBet`,
      threeBetPrior,
      safeAtMs
    );
    const foldToBet = readOneHoldemStat(
      opponentUserId,
      `holdem.${format}.foldToBet`,
      foldPrior,
      safeAtMs
    );
    const betWhenCheckedTo = readOneHoldemStat(
      opponentUserId,
      `holdem.${format}.betWhenCheckedTo`,
      betCkPrior,
      safeAtMs
    );
    const bigBetShare = readOneHoldemStat(
      opponentUserId,
      `holdem.${format}.bigBetShare`,
      bigBetPrior,
      safeAtMs
    );
    const foldToBigBet = readOneHoldemStat(
      opponentUserId,
      `holdem.${format}.foldToBigBet`,
      foldBigPrior,
      safeAtMs
    );

    let dominant: KnowledgeTier = 'prior';
    for (const s of [
      vpip,
      preflopRaise,
      threeBet,
      foldToBet,
      betWhenCheckedTo,
      bigBetShare,
      foldToBigBet,
    ]) {
      if (s.n > 0 && TIER_RANK[s.tier] > TIER_RANK[dominant]) {
        dominant = s.tier;
      }
    }

    return Object.freeze({
      tier: dominant,
      isTournament,
      tableSize: resolvedTableSize,
      vpip,
      preflopRaise,
      threeBet,
      foldToBet,
      betWhenCheckedTo,
      bigBetShare,
      foldToBigBet,
    });
  } catch {
    return null;
  }
}

function statRate(s: HoldemSharedStatRead | null | undefined, fallback: number): number {
  if (!s) return fallback;
  if (fin(s.rate)) return s.rate;
  if (fin(s.p)) return s.p;
  return fallback;
}

function hasStatEvidence(s: HoldemSharedStatRead | null | undefined): boolean {
  return Boolean(s && s.tier !== 'prior' && fin(s.n) && s.n > 0 && fin(s.prior) && s.prior > 0);
}

/**
 * Bidirectional 2-card NLH aggressor width multiplier in `[0.68, 1.85]`:
 *  - Returns `1.0` when `!kn || kn.tier === 'prior'` (empty shared memory: 100% byte-identical).
 *  - Contracts into `[0.68, 0.85]` when a low-`bigBetShare` (`<= 0.72x` prior) and low-PFR/VPIP
 *    nut-peddler suddenly fires a large `>= 65%` pot turn/river bet.
 *  - Contracts `< 1.0` (floor `0.68`) against verified tight/selective NLH players.
 *  - Expands `> 1.0` (cap `1.85`) against verified wide NLH aggressors, while on river facing-bet
 *    spots requiring corroborating postflop aggression (`betWhenCheckedTo` or `bigBetShare`) for
 *    `expansion > 1.065` (`bluffMult <= 1.05`) and capping medium `33%–62%` pot river bets,
 *    multi-barrel river lines, and completed 3-flush / 4-straight river boards at `<= 1.0` unless
 *    the opponent is an extreme postflop barrel maniac (`betCheckedTo >= 1.55x` and `bigBetShare >= 1.25x`).
 */
export function holdemSharedAggressorExpansionOf(
  knOrUserId: HoldemSharedOpponentKnowledge | string | null | undefined,
  atMs = 0,
  isTournament = false,
  spot?: HoldemAggressorSpotContext | null
): number {
  const requestedTableSize =
    spot?.tableSize ??
    (fin(spot?.dealtSeats) ? holdemTableSizeBucketOf(spot.dealtSeats) : undefined);
  const kn =
    typeof knOrUserId === 'string'
      ? readHoldemSharedOpponentKnowledge(knOrUserId, atMs, isTournament, requestedTableSize)
      : knOrUserId;
  if (!kn || kn.tier === 'prior') return 1.0;

  const hasPfr = hasStatEvidence(kn.preflopRaise);
  const has3b = hasStatEvidence(kn.threeBet);
  const hasBetCk = hasStatEvidence(kn.betWhenCheckedTo);
  const hasVpip = hasStatEvidence(kn.vpip);
  const hasBigBet = hasStatEvidence(kn.bigBetShare);

  if (!hasPfr && !has3b && !hasBetCk && !hasBigBet) return 1.0;

  const pfrRate = hasPfr
    ? statRate(kn.preflopRaise, kn.preflopRaise.prior)
    : (kn.preflopRaise?.prior ?? 0.13);
  const pfrRatio = hasPfr ? pfrRate / kn.preflopRaise.prior : 1.0;
  const threeBetRatio = has3b
    ? Math.min(3.2, statRate(kn.threeBet, kn.threeBet.prior) / kn.threeBet.prior)
    : 1.0;
  const betCkRatio = hasBetCk
    ? Math.min(
        2.8,
        statRate(kn.betWhenCheckedTo, kn.betWhenCheckedTo.prior) / kn.betWhenCheckedTo.prior
      )
    : 1.0;
  const vpipRate = hasVpip ? statRate(kn.vpip, kn.vpip.prior) : (kn.vpip?.prior ?? 0.35);
  const vpipRatio = hasVpip && kn.vpip.prior > 0 ? vpipRate / kn.vpip.prior : 1.0;
  const bigBetRatio = hasBigBet
    ? Math.min(2.6, statRate(kn.bigBetShare, kn.bigBetShare.prior) / kn.bigBetShare.prior)
    : 1.0;

  const activeSamples: number[] = [];
  if (hasPfr) activeSamples.push(kn.preflopRaise.n);
  if (has3b) activeSamples.push(kn.threeBet.n);
  if (hasBetCk) activeSamples.push(kn.betWhenCheckedTo.n);
  if (hasBigBet) activeSamples.push(kn.bigBetShare.n);
  const effN = activeSamples.length > 0 ? Math.max(...activeSamples) : 0;
  if (!(effN > 0)) return 1.0;
  const sampleWeight = effN / (effN + 12);

  // 1. Nut-peddler polarity anomaly contraction on large (>= 65% pot) turn/river bets:
  //    low bigBetShare (<= 0.72x prior) paired with low PFR/VPIP firing a big bet -> [0.68, 0.85].
  const isLowBigBet = hasBigBet && bigBetRatio <= 0.72;
  const isNutPeddlerPreflop =
    hasPfr &&
    (pfrRatio <= 0.82 || pfrRate <= 0.12) &&
    (!hasVpip || vpipRatio <= 1.05 || vpipRate <= 0.36) &&
    threeBetRatio <= 1.05;
  const isLargeTurnRiverBet =
    (spot?.street === 'turn' || spot?.street === 'river' || spot?.street === undefined) &&
    fin(spot?.betToPot) &&
    spot.betToPot >= 0.65;

  if (isLowBigBet && isNutPeddlerPreflop && isLargeTurnRiverBet) {
    const polarityDeficit = Math.max(0, 1.0 - 0.55 * bigBetRatio - 0.45 * Math.min(1.0, pfrRatio));
    const bigBetWeight = Math.max(sampleWeight, kn.bigBetShare.n / (kn.bigBetShare.n + 10));
    const rawPolarContraction =
      HOLDEM_SHARED_AGGRESSOR_NUT_PEDDLER_LARGE_BET_MAX - 0.34 * polarityDeficit * bigBetWeight;
    return Math.max(
      HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION,
      Math.min(HOLDEM_SHARED_AGGRESSOR_NUT_PEDDLER_LARGE_BET_MAX, rawPolarContraction)
    );
  }

  // 2. Wide NLH aggressor check: elevated PFR (> 1.45x prior), elevated 3-bet (> 1.65x prior),
  //    or elevated postflop aggression without nit PFR.
  const widePfrSignal = hasPfr && pfrRatio > 1.15 ? pfrRatio : 1.0;
  const wide3bSignal = has3b && threeBetRatio > 1.2 ? threeBetRatio : 1.0;
  const wideBetCkSignal = hasBetCk && betCkRatio > 1.25 ? betCkRatio : 1.0;
  const wideBigBetSignal = hasBigBet && bigBetRatio > 1.2 ? bigBetRatio : 1.0;
  const postflopWideSignal = Math.max(wideBetCkSignal, 0.85 * wideBigBetSignal + 0.15);

  const peakWide = Math.max(
    widePfrSignal,
    0.85 * wide3bSignal + 0.15,
    0.82 * postflopWideSignal + 0.18
  );
  const compositeWide =
    0.45 * widePfrSignal +
    0.3 * wide3bSignal +
    0.15 * postflopWideSignal +
    0.1 * Math.max(1.0, Math.min(1.8, vpipRatio));

  const qualifiesWide =
    (hasPfr && pfrRatio > 1.45) ||
    (has3b && threeBetRatio > 1.65) ||
    (hasBetCk && betCkRatio > 1.45 && (!hasPfr || pfrRatio >= 0.9)) ||
    compositeWide > 1.18;

  if (qualifiesWide && Math.max(peakWide, compositeWide) > 1.0) {
    const driver = 0.55 * compositeWide + 0.45 * peakWide;
    const rawExpansion = 1.0 + 0.72 * (driver - 1.0) * sampleWeight;
    let clamped = Math.min(HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION, Math.max(1.0, rawExpansion));

    if (spot?.street === 'river' && clamped > 1.0) {
      const isMediumValueSizing =
        fin(spot.betToPot) &&
        spot.betToPot >= 0.33 &&
        spot.betToPot <= 0.62 &&
        spot.priorStreetCheckedThrough !== true;
      const isMultiBarrel = spot.isMultiBarrel === true;
      const isCompletedDraw =
        spot.isCompletedDrawBoard === true || isCompletedFlushOrFourStraightBoard(spot.board);
      const isExtremeBarrelManiac =
        hasBetCk &&
        betCkRatio >= 1.55 &&
        (hasBigBet ? bigBetRatio >= 1.25 : !isMediumValueSizing && !isCompletedDraw);

      if ((isMediumValueSizing || isMultiBarrel || isCompletedDraw) && !isExtremeBarrelManiac) {
        return 1.0;
      }

      const hasCorroboratingPostflop =
        (hasBetCk && betCkRatio >= 1.22) || (hasBigBet && bigBetRatio >= 1.18);
      if (!hasCorroboratingPostflop) {
        clamped = Math.min(HOLDEM_SHARED_AGGRESSOR_UNCORROBORATED_RIVER_CAP, clamped);
      }
    }

    return clamped > 1.0 + 1e-9 ? clamped : 1.0;
  }

  // 3. Tight / selective NLH player contraction: low PFR / 3-bet / postflop aggression / bigBetShare
  //    without high-VPIP loose-maniac profile.
  const postflopSelectiveOk = betCkRatio <= 1.05 || (isLowBigBet && betCkRatio <= 1.2);
  if (
    hasPfr &&
    pfrRatio < 0.88 &&
    threeBetRatio <= 1.05 &&
    postflopSelectiveOk &&
    (!hasBigBet || bigBetRatio <= 1.05) &&
    vpipRate < 0.52
  ) {
    const postflopRatio =
      hasBigBet && hasBetCk
        ? Math.min(betCkRatio, 0.5 * betCkRatio + 0.5 * bigBetRatio)
        : hasBigBet
          ? bigBetRatio
          : betCkRatio;
    const hasPostflop = hasBetCk || hasBigBet;
    const aggrIndex =
      has3b && hasPostflop
        ? 0.52 * pfrRatio +
          0.24 * Math.min(1.0, threeBetRatio) +
          0.24 * Math.min(1.0, postflopRatio)
        : has3b
          ? 0.68 * pfrRatio + 0.32 * Math.min(1.0, threeBetRatio)
          : hasPostflop
            ? 0.68 * pfrRatio + 0.32 * Math.min(1.0, postflopRatio)
            : pfrRatio;
    if (aggrIndex < 1.0 - 1e-9) {
      const vpipTaper = vpipRate <= 0.42 ? 1.0 : Math.max(0, (0.52 - vpipRate) / 0.1);
      const rawContraction = 1.0 - 0.82 * (1.0 - aggrIndex) * sampleWeight * vpipTaper;
      const clamped = Math.max(
        HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION,
        Math.min(1.0, rawContraction)
      );
      return clamped < 1.0 - 1e-9 ? clamped : 1.0;
    }
  }

  return 1.0;
}

/**
 * Smooth bluff-share multiplier in `[0.58, 1.62]` derived from 2-card NLH `aggressorExpansion`.
 */
export function holdemSharedAggressorBluffMultiplier(
  aggressorExpansion: number | null | undefined
): number {
  if (
    !fin(aggressorExpansion) ||
    aggressorExpansion <= 0 ||
    Math.abs(aggressorExpansion - 1) <= 1e-9
  ) {
    return 1.0;
  }
  if (aggressorExpansion > 1.0) {
    const exp = Math.min(HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION, aggressorExpansion);
    return Math.min(1.62, 1.0 + 0.72 * (exp - 1.0));
  }
  const exp = Math.max(HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION, aggressorExpansion);
  return Math.max(0.58, 1.0 - 1.3 * (1.0 - exp));
}

/**
 * Bidirectional 2-card NLH defender fold multiplier in `[0.55, 1.32]`:
 *  - Returns `1.0` when `!kn || kn.tier === 'prior'` (empty shared memory: 100% byte-identical).
 *  - Incorporates `foldToBigBet` when evaluating large (`betToPot >= 0.70` pot) bluff sizes so big
 *    bluffs are suppressed against sticky `low-foldToBigBet` stations and favored against
 *    `high-foldToBigBet` folders.
 *  - Scales down into `[0.55, 1.0]` against verified sticky NLH calling stations.
 *  - Scales modestly up into `[1.0, 1.32]` against verified NLH over-folders.
 *  - Caps the effective fold multiplier at `<= 1.12` whenever `priorStreetsCalledCount >= 2`.
 */
export function holdemSharedDefenderFoldMultiplier(
  knOrUserId: HoldemSharedOpponentKnowledge | string | null | undefined,
  priorStreetsCalledCount = 0,
  atMs = 0,
  isTournament = false,
  betToPot?: number | null
): number {
  const kn =
    typeof knOrUserId === 'string'
      ? readHoldemSharedOpponentKnowledge(knOrUserId, atMs, isTournament)
      : knOrUserId;
  if (!kn || kn.tier === 'prior') return 1.0;

  const streetsCalled =
    fin(priorStreetsCalledCount) && priorStreetsCalledCount > 0
      ? Math.floor(priorStreetsCalledCount)
      : 0;
  const hasFold = hasStatEvidence(kn.foldToBet);
  const hasFoldBig = hasStatEvidence(kn.foldToBigBet);
  const hasVpip = hasStatEvidence(kn.vpip);
  const isBigBluffSize = fin(betToPot) && betToPot >= HOLDEM_SHARED_DEFENDER_BIG_BLUFF_MIN_RATIO;

  let effFoldRatio: number | null = null;
  let effFoldWeight = 0;

  if (isBigBluffSize && hasFoldBig) {
    const bigRatio = statRate(kn.foldToBigBet, kn.foldToBigBet.prior) / kn.foldToBigBet.prior;
    const bigWeight = kn.foldToBigBet.n / (kn.foldToBigBet.n + 12);
    if (hasFold) {
      const allRatio = statRate(kn.foldToBet, kn.foldToBet.prior) / kn.foldToBet.prior;
      const allWeight = kn.foldToBet.n / (kn.foldToBet.n + 14);
      const bigBlend = Math.min(0.9, 0.55 + 0.35 * bigWeight);
      effFoldRatio = (1 - bigBlend) * allRatio + bigBlend * bigRatio;
      effFoldWeight = Math.max(bigWeight, (1 - bigBlend) * allWeight + bigBlend * bigWeight);
    } else {
      effFoldRatio = bigRatio;
      effFoldWeight = bigWeight;
    }
  } else if (hasFold) {
    effFoldRatio = statRate(kn.foldToBet, kn.foldToBet.prior) / kn.foldToBet.prior;
    effFoldWeight = kn.foldToBet.n / (kn.foldToBet.n + 14);
  }

  let mult = 1.0;
  if (effFoldRatio !== null) {
    const vpipRatio = hasVpip ? statRate(kn.vpip, kn.vpip.prior) / kn.vpip.prior : 1.0;
    const looseStickyPenalty =
      hasVpip && vpipRatio > 1.2 && effFoldRatio < 0.96
        ? Math.min(0.18, 0.22 * (vpipRatio - 1.2) * (kn.vpip.n / (kn.vpip.n + 16)))
        : 0;

    if (effFoldRatio < 1.0 - 1e-9 || looseStickyPenalty > 0) {
      const deficit = Math.max(0, 1.0 - effFoldRatio) * effFoldWeight + looseStickyPenalty;
      mult = Math.max(HOLDEM_SHARED_DEFENDER_MIN_FOLD_MULT, 1.0 - 0.95 * deficit);
    } else if (effFoldRatio > 1.0 + 1e-9) {
      const surplus = (effFoldRatio - 1.0) * effFoldWeight;
      mult = Math.min(HOLDEM_SHARED_DEFENDER_MAX_FOLD_MULT, 1.0 + 0.72 * surplus);
    }
  } else if (hasVpip) {
    const vpipRatio = statRate(kn.vpip, kn.vpip.prior) / kn.vpip.prior;
    if (vpipRatio > 1.45 && kn.vpip.n >= 16) {
      const w = kn.vpip.n / (kn.vpip.n + 24);
      mult = Math.max(0.84, 1.0 - 0.16 * Math.min(1.0, vpipRatio - 1.25) * w);
    }
  }

  if (streetsCalled >= 2) {
    if (mult > HOLDEM_SHARED_DEFENDER_TWO_STREET_CAP) {
      mult = HOLDEM_SHARED_DEFENDER_TWO_STREET_CAP;
    } else if (mult >= 0.98) {
      mult = Math.min(HOLDEM_SHARED_DEFENDER_TWO_STREET_CAP, Math.max(0.92, mult * 0.96));
    }
  }

  return Math.max(
    HOLDEM_SHARED_DEFENDER_MIN_FOLD_MULT,
    Math.min(HOLDEM_SHARED_DEFENDER_MAX_FOLD_MULT, mult)
  );
}

/** Alias of `holdemSharedDefenderFoldMultiplier` matching `holdemSharedAggressorExpansionOf` naming. */
export const holdemSharedDefenderFoldMultiplierOf = holdemSharedDefenderFoldMultiplier;
