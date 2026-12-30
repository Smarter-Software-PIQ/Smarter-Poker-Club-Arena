/**
 * Validated NLH-specific bidirectional shared-memory style adaptation (cash and tournament).
 *
 * Reads opponent lifetime/recent/live-session statistics strictly through `decisionOpponentKnowledge`
 * (the shared opponent read, never `opponentHud/*` or thin `HorseMind` accessors directly) anchored
 * to people-measured Hold'em priors (`HorseOpponentPeopleAverages`).
 *
 * Calibrated specifically for 2-card No-Limit Hold'em:
 *  - `holdemSharedAggressorExpansionOf`: returns `1.0` at baseline or `'prior'` tier, contracts
 *    into `[0.68, 1.0)` against verified tight/selective NLH bettors, and expands into `(1.0, 1.85]`
 *    (bounded below 5-card PLO's 2.20 cap because 2-card NLH preflop ranges are structurally wider)
 *    against verified wide NLH aggressors.
 *  - `holdemSharedDefenderFoldMultiplier`: returns `1.0` at baseline or `'prior'` tier, scales
 *    turn/river bluff fold expectation down into `[0.55, 1.0)` against verified sticky NLH calling
 *    stations, scales modestly up into `(1.0, 1.32]` against verified NLH over-folders, and caps
 *    the effective fold multiplier at `<= 1.12` when the defender has already called two streets
 *    (`priorStreetsCalledCount >= 2`, condensed showdown-bound NLH range).
 *
 * Pure, deterministic, identity-blind, zero `fastRandom()`, zero wall-clock `Date.now()`.
 */
import { peopleAverageOf } from './HorseOpponentPeopleAverages.js';
import type { KnowledgeTier } from './opponentKnowledge/OpponentKnowledge.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';

/** Minimum arriving value-width contraction for a verified tight/selective NLH player. */
export const HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION = 0.68;
/** Maximum arriving value-width expansion for a verified wide NLH aggressor (2-card NLH cap). */
export const HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION = 1.85;

/** Minimum bluff fold multiplier against a verified sticky NLH calling station. */
export const HOLDEM_SHARED_DEFENDER_MIN_FOLD_MULT = 0.55;
/** Maximum bluff fold multiplier against a verified NLH over-folder. */
export const HOLDEM_SHARED_DEFENDER_MAX_FOLD_MULT = 1.32;
/** Maximum effective bluff fold multiplier once the NLH defender has called two streets. */
export const HOLDEM_SHARED_DEFENDER_TWO_STREET_CAP = 1.12;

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

export interface HoldemSharedOpponentKnowledge {
  /** Dominant non-prior tier across the read statistics, or `'prior'` when no evidence is held. */
  readonly tier: KnowledgeTier;
  readonly isTournament: boolean;
  readonly vpip: HoldemSharedStatRead;
  readonly preflopRaise: HoldemSharedStatRead;
  readonly threeBet: HoldemSharedStatRead;
  readonly foldToBet: HoldemSharedStatRead;
  readonly betWhenCheckedTo: HoldemSharedStatRead;
}

export type HoldemTableSizeBucket = 'hu' | 'short' | 'full';

const TIER_RANK: Readonly<Record<KnowledgeTier, number>> = Object.freeze({
  prior: 0,
  own: 1,
  lifetime: 2,
  recent: 3,
  now: 4,
});

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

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
 * Counts how many completed prior streets (`preflop`, `flop`, `turn` strictly before `currentStreet`)
 * the opponent called a wager without making the last raise on that street, prioritizing postflop
 * call-downs (`flop` + `turn` = 2 condensed streets on the river; `preflop` + `flop` call-down = 2
 * when `includePreflopCall` is enabled, default postflop + preflop cold/defend call when facing
 * multi-street barrels).
 *
 * Specifically counts distinct prior postflop streets where the opponent called a bet/raise, plus
 * preflop when the opponent merely called a preflop raise and then called at least one postflop
 * barrel (so calling preflop + flop -> turn barrel = 1 postflop street; calling flop + turn -> river
 * barrel = 2 postflop streets).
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
 * `decisionOpponentKnowledge`, using people-measured Hold'em priors from `HorseOpponentPeopleAverages`.
 */
export function readHoldemSharedOpponentKnowledge(
  opponentUserId: string | null | undefined,
  atMs = 0,
  isTournament = false,
  tableSize: HoldemTableSizeBucket = 'full'
): HoldemSharedOpponentKnowledge | null {
  if (typeof opponentUserId !== 'string' || opponentUserId.length === 0) return null;
  try {
    const format = isTournament ? 'tournament' : 'cash';
    const safeAtMs = fin(atMs) && atMs >= 0 ? atMs : 0;
    const vpipPrior = peopleAverageOf('nlh', format, tableSize, 'vpip') ?? 0.35;
    const pfrPrior = peopleAverageOf('nlh', format, tableSize, 'pfr') ?? 0.13;
    const threeBetPrior = peopleAverageOf('nlh', format, tableSize, 'threeBet') ?? 0.07;
    const foldPrior = peopleAverageOf('nlh', format, tableSize, 'foldToBet') ?? 0.44;
    const betCkPrior = peopleAverageOf('nlh', format, tableSize, 'betCheckedTo') ?? 0.3;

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

    let dominant: KnowledgeTier = 'prior';
    for (const s of [vpip, preflopRaise, threeBet, foldToBet, betWhenCheckedTo]) {
      if (s.n > 0 && TIER_RANK[s.tier] > TIER_RANK[dominant]) {
        dominant = s.tier;
      }
    }

    return Object.freeze({
      tier: dominant,
      isTournament,
      vpip,
      preflopRaise,
      threeBet,
      foldToBet,
      betWhenCheckedTo,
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
 *  - Contracts `< 1.0` (floor `0.68`) against verified tight/selective NLH players
 *    (`preflopRaise.rate < preflopRaise.prior * 0.65` with low `threeBet.rate` / `betWhenCheckedTo.rate`).
 *  - Expands `> 1.0` (cap `1.85`, bounded for 2-card NLH) against verified wide NLH aggressors
 *    (`preflopRaise.rate > preflopRaise.prior * 1.45`, `threeBet.rate > threeBet.prior * 1.65`, or
 *    elevated `betWhenCheckedTo.rate`).
 */
export function holdemSharedAggressorExpansionOf(
  knOrUserId: HoldemSharedOpponentKnowledge | string | null | undefined,
  atMs = 0,
  isTournament = false
): number {
  const kn =
    typeof knOrUserId === 'string'
      ? readHoldemSharedOpponentKnowledge(knOrUserId, atMs, isTournament)
      : knOrUserId;
  if (!kn || kn.tier === 'prior') return 1.0;

  const hasPfr = hasStatEvidence(kn.preflopRaise);
  const has3b = hasStatEvidence(kn.threeBet);
  const hasBetCk = hasStatEvidence(kn.betWhenCheckedTo);
  const hasVpip = hasStatEvidence(kn.vpip);

  if (!hasPfr && !has3b && !hasBetCk) return 1.0;

  const pfrRatio = hasPfr
    ? statRate(kn.preflopRaise, kn.preflopRaise.prior) / kn.preflopRaise.prior
    : 1.0;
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

  const activeSamples: number[] = [];
  if (hasPfr) activeSamples.push(kn.preflopRaise.n);
  if (has3b) activeSamples.push(kn.threeBet.n);
  if (hasBetCk) activeSamples.push(kn.betWhenCheckedTo.n);
  const effN = activeSamples.length > 0 ? Math.max(...activeSamples) : 0;
  if (!(effN > 0)) return 1.0;
  const sampleWeight = effN / (effN + 12);

  // 1. Wide NLH aggressor check: elevated PFR (> 1.45x prior), elevated 3-bet (> 1.65x prior),
  //    or elevated postflop stab/lead aggression (> 1.35x prior without ultra-nit PFR).
  const widePfrSignal = hasPfr && pfrRatio > 1.15 ? pfrRatio : 1.0;
  const wide3bSignal = has3b && threeBetRatio > 1.2 ? threeBetRatio : 1.0;
  const wideBetCkSignal = hasBetCk && betCkRatio > 1.25 ? betCkRatio : 1.0;
  const peakWide = Math.max(
    widePfrSignal,
    0.85 * wide3bSignal + 0.15,
    0.82 * wideBetCkSignal + 0.18
  );
  const compositeWide =
    0.45 * widePfrSignal +
    0.3 * wide3bSignal +
    0.15 * wideBetCkSignal +
    0.1 * Math.max(1.0, Math.min(1.8, vpipRatio));

  const qualifiesWide =
    (hasPfr && pfrRatio > 1.45) ||
    (has3b && threeBetRatio > 1.65) ||
    (hasBetCk && betCkRatio > 1.45 && (!hasPfr || pfrRatio >= 0.9)) ||
    compositeWide > 1.18;

  if (qualifiesWide && Math.max(peakWide, compositeWide) > 1.0) {
    const driver = 0.55 * compositeWide + 0.45 * peakWide;
    const rawExpansion = 1.0 + 0.72 * (driver - 1.0) * sampleWeight;
    const clamped = Math.min(HOLDEM_SHARED_AGGRESSOR_MAX_EXPANSION, Math.max(1.0, rawExpansion));
    return clamped > 1.0 + 1e-9 ? clamped : 1.0;
  }

  // 2. Tight / selective NLH player contraction: low PFR (< 0.65x prior, or composite low
  //    aggression across PFR, 3-bet, and betWhenCheckedTo) without high-VPIP loose-maniac profile.
  if (hasPfr && pfrRatio < 0.88 && threeBetRatio <= 1.05 && betCkRatio <= 1.05 && vpipRate < 0.52) {
    const aggrIndex =
      has3b && hasBetCk
        ? 0.52 * pfrRatio + 0.24 * Math.min(1.0, threeBetRatio) + 0.24 * Math.min(1.0, betCkRatio)
        : has3b
          ? 0.68 * pfrRatio + 0.32 * Math.min(1.0, threeBetRatio)
          : hasBetCk
            ? 0.68 * pfrRatio + 0.32 * Math.min(1.0, betCkRatio)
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
 *  - Scales down into `[0.55, 1.0]` against verified sticky NLH calling stations
 *    (`foldToBet.rate < foldToBet.prior * 0.78` or high `vpip.rate` paired with low `foldToBet.rate`).
 *  - Scales modestly up into `[1.0, 1.32]` against verified NLH over-folders
 *    (`foldToBet.rate > foldToBet.prior * 1.22`).
 *  - Caps the effective fold multiplier at `<= 1.12` whenever `priorStreetsCalledCount >= 2`
 *    (opponent has already called two streets and holds a condensed showdown-bound NLH range).
 */
export function holdemSharedDefenderFoldMultiplier(
  knOrUserId: HoldemSharedOpponentKnowledge | string | null | undefined,
  priorStreetsCalledCount = 0,
  atMs = 0,
  isTournament = false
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
  const hasVpip = hasStatEvidence(kn.vpip);

  let mult = 1.0;
  if (hasFold) {
    const foldRatio = statRate(kn.foldToBet, kn.foldToBet.prior) / kn.foldToBet.prior;
    const foldWeight = kn.foldToBet.n / (kn.foldToBet.n + 14);
    const vpipRatio = hasVpip ? statRate(kn.vpip, kn.vpip.prior) / kn.vpip.prior : 1.0;
    const looseStickyPenalty =
      hasVpip && vpipRatio > 1.2 && foldRatio < 0.96
        ? Math.min(0.18, 0.22 * (vpipRatio - 1.2) * (kn.vpip.n / (kn.vpip.n + 16)))
        : 0;

    if (foldRatio < 1.0 - 1e-9 || looseStickyPenalty > 0) {
      const deficit = Math.max(0, 1.0 - foldRatio) * foldWeight + looseStickyPenalty;
      mult = Math.max(HOLDEM_SHARED_DEFENDER_MIN_FOLD_MULT, 1.0 - 0.95 * deficit);
    } else if (foldRatio > 1.0 + 1e-9) {
      const surplus = (foldRatio - 1.0) * foldWeight;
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
    // Condensed two-street caller range: even a population over-folder who called both flop and
    // turn arrives at the river with made showdown value, so fold expectation is capped <= 1.12
    // (and compressed gently toward showdown stickiness when near baseline).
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
