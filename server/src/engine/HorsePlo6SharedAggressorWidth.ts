/**
 * Six-card-calibrated PLO6 shared-memory style adaptation and V58/V59 river
 * full-house and nut-blocker call pricing (`holeCardCount === 6` ONLY).
 *
 * In six-card Omaha (`C(6,2) = 15` two-card combinations per hand), nut
 * saturation is substantially higher than in two-card Hold'em or four- and
 * five-card games. Wide six-card barrels still connect with nutted combinations
 * more frequently, so aggressor width expansion is bounded more tightly to
 * `[0.74, 1.65]` and defender fold adjustment is bounded to `[0.58, 1.25]`
 * (capped at `<= 1.10` once the defender has called two postflop streets).
 *
 * Reads opponent evidence exclusively through `decisionOpponentKnowledge` with
 * six-card people-measured priors (`PLO6_SHARED_PEOPLE_PRIORS`). When no shared
 * evidence is held (`hasAnySharedRead === false` / `tier === 'prior'`) or
 * `holeCardCount !== 6`, every multiplier returns identically `1.0` so unrecorded
 * and non-six-card fixtures remain byte-identical.
 *
 * Pure, deterministic, identity-blind, zero `fastRandom()`, zero `Date.now()`.
 */
import type { ActionRecord, Card, SeatPlayer } from '../types.js';
import { omahaNutStatus } from './HorseEval.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  pairedBoardCallablePrice,
  plo6SharedLifetimeHudFrameModeNow,
  plo6SharedLifetimeHudFrameNow,
  withPlo6SharedLifetimeHudFrame,
} from './HorsePloPairedBoardFold.js';
import type { KnowledgeCount, KnowledgeTier } from './opponentKnowledge/OpponentKnowledge.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import { decisionRecordContext } from './opponentRecord/OpponentRecordDecision.js';

export {
  plo6SharedLifetimeHudFrameModeNow,
  plo6SharedLifetimeHudFrameNow,
  withPlo6SharedLifetimeHudFrame,
};

/** True iff `opts.omahaOpponentLifetimeHud === true` on the decision options object. */
export function plo6SharedHudActiveOf(
  opts: { readonly omahaOpponentLifetimeHud?: unknown } | null | undefined
): boolean {
  return opts?.omahaOpponentLifetimeHud === true;
}

/**
 * Six-card Omaha cash people-measured baseline rates (4,020 hands across 21
 * people, 2026-11-14 to 2026-12-14).
 */
export const PLO6_SHARED_PEOPLE_PRIORS = Object.freeze({
  vpip: 0.85,
  preflopRaise: 0.17,
  threeBet: 0.06,
  betWhenCheckedTo: 0.23,
  foldToBet: 0.36,
});

/**
 * Six-card Omaha tournament people-anchored baseline rates (split from 85%-VPIP
 * deep-cash baseline so normal 42%-52% VPIP tournament players are never
 * misclassified as ultra-tight nits).
 */
export const PLO6_SHARED_TOURNAMENT_PRIORS = Object.freeze({
  vpip: 0.52,
  preflopRaise: 0.2,
  threeBet: 0.07,
  betWhenCheckedTo: 0.28,
  foldToBet: 0.42,
});

/** Lower bound on six-card aggressor continuation width against a verified tight bettor. */
export const PLO6_SHARED_AGGRESSOR_MIN_WIDTH = 0.74;
/** Upper bound on six-card aggressor continuation width against a verified wide aggressor (15-combo nut-density cap). */
export const PLO6_SHARED_AGGRESSOR_MAX_WIDTH = 1.65;

/** Lower bound on six-card defender fold multiplier against a verified sticky calling station. */
export const PLO6_SHARED_DEFENDER_MIN_FOLD_MULT = 0.58;
/** Upper bound on six-card defender fold multiplier against a verified over-folder. */
export const PLO6_SHARED_DEFENDER_MAX_FOLD_MULT = 1.25;
/** Maximum effective defender fold multiplier once a six-card caller has called two postflop streets. */
export const PLO6_SHARED_DEFENDER_TWO_STREET_CAP = 1.1;

/** Verified wide-aggressor width threshold for paired-river made full-house defense (V58). */
export const PLO6_SHARED_PAIRED_WIDE_THRESHOLD = 1.18;
/** Verified wide-aggressor width threshold for unpaired-river nut-blocker defense (V59). */
export const PLO6_SHARED_UNPAIRED_WIDE_THRESHOLD = 1.2;
/** Maximum bet-to-pot ratio (`<= 40%` of pot before wager) classified as an affordable river bet. */
export const PLO6_SHARED_AFFORDABLE_BET_TO_POT = 0.4;
/** Bet-to-pot ratio (`> 65%` of pot before wager) above which a river wager is treated as polar. */
export const PLO6_SHARED_POLAR_BET_TO_POT = 0.65;
/** Tiny-price callable pot-odds ceiling (`<= 15%` of final pot after call). */
export const PLO6_SHARED_TINY_POT_ODDS = 0.15;

export type Plo6SharedStatKey =
  | 'omaha.cash.vpip'
  | 'omaha.cash.preflopRaise'
  | 'omaha.cash.threeBet'
  | 'omaha.cash.foldToBet'
  | 'omaha.cash.betWhenCheckedTo'
  | 'omaha.tournament.vpip'
  | 'omaha.tournament.preflopRaise'
  | 'omaha.tournament.threeBet'
  | 'omaha.tournament.foldToBet'
  | 'omaha.tournament.betWhenCheckedTo';

export interface Plo6SharedStatRead {
  readonly rate: number;
  readonly p: number;
  readonly prior: number;
  readonly n: number;
  readonly se: number;
  readonly tier: KnowledgeTier;
}

export interface Plo6SharedOpponentKnowledge {
  readonly tier: KnowledgeTier;
  readonly hasAnySharedRead: boolean;
  readonly vpip: Plo6SharedStatRead;
  readonly preflopRaise: Plo6SharedStatRead;
  readonly threeBet: Plo6SharedStatRead;
  readonly foldToBet: Plo6SharedStatRead;
  readonly betWhenCheckedTo: Plo6SharedStatRead;
}

export interface Plo6SharedReadOptions {
  readonly atMs?: number;
  readonly priorStreetsCalled?: number;
  readonly mode?: 'cash' | 'tournament';
  readonly platform?: Partial<Record<Plo6SharedStatKey, KnowledgeCount>>;
}

export interface Plo6RiverPricedCallInput {
  readonly player: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly beaten: number;
  readonly paired: boolean;
  readonly price: number;
  readonly toCall: number;
  readonly pot: number;
  readonly mind?: boolean;
  readonly hudActive?: boolean;
  readonly decisionTimeMs?: number;
}

const TIER_RANK: Readonly<Record<KnowledgeTier, number>> = Object.freeze({
  prior: 0,
  own: 1,
  lifetime: 2,
  recent: 3,
  now: 4,
});

const RANK_ORDER = '23456789TJQKA';
const RANK_VALUE: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

const rankNum = (rank: string): number => RANK_VALUE[rank] ?? 0;

/**
 * Deterministic decision timestamp extracted from `actionHistory` timestamps or `fallbackMs`
 * (never `Date.now()`).
 */
export function plo6DecisionTimestampOf(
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
export function plo6PriorStreetsCalledBy(
  history: ReadonlyArray<{ seat?: unknown; stage?: unknown; action?: unknown }> | null | undefined,
  opponentSeat: number | null | undefined,
  currentStreet: 'flop' | 'turn' | 'river',
  heroSeat: number | null | undefined
): number {
  if (!Array.isArray(history) || history.length === 0) return 0;
  const priorStages: ReadonlyArray<string> =
    currentStreet === 'river' ? ['flop', 'turn'] : currentStreet === 'turn' ? ['flop'] : [];
  if (priorStages.length === 0) return 0;

  let count = 0;
  for (const st of priorStages) {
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
      if (String(a.action) === 'call') calledOnStreet = true;
    }
    if (calledOnStreet) count++;
  }
  return count;
}

/**
 * Resolves the `user_id` of the opponent who set the current wager on `currentStage` from
 * public `actionHistory` and live seat bets.
 */
export function plo6StreetBettorUserIdOf(
  players:
    | ReadonlyArray<Pick<SeatPlayer, 'seat' | 'user_id' | 'bet' | 'is_folded'>>
    | null
    | undefined,
  history: ReadonlyArray<ActionRecord> | null | undefined,
  heroSeat: number,
  heroBet: number,
  currentStage: string
): string | null {
  const safeHeroBet = fin(heroBet) ? Math.max(0, heroBet) : 0;
  if (Array.isArray(history) && history.length > 0) {
    for (let i = history.length - 1; i >= 0; i--) {
      const rec = history[i];
      if (!rec || String(rec.stage) !== currentStage) continue;
      if (rec.seat === heroSeat) continue;
      if (rec.action === 'bet' || rec.action === 'raise' || rec.action === 'all_in') {
        if (typeof rec.userId === 'string' && rec.userId.length > 0) return rec.userId;
        if (Array.isArray(players)) {
          const bySeat = players.find((p) => p.seat === rec.seat);
          if (typeof bySeat?.user_id === 'string' && bySeat.user_id.length > 0) {
            return bySeat.user_id;
          }
        }
      }
    }
  }
  if (!Array.isArray(players)) return null;
  let best: Pick<SeatPlayer, 'seat' | 'user_id' | 'bet' | 'is_folded'> | null = null;
  for (const p of players) {
    if (p.seat === heroSeat || p.is_folded) continue;
    const b = fin(p.bet) ? Math.max(0, p.bet) : 0;
    if (b <= safeHeroBet + 0.005) continue;
    if (!best || b > (fin(best.bet) ? best.bet : 0)) best = p;
  }
  return typeof best?.user_id === 'string' && best.user_id.length > 0 ? best.user_id : null;
}

function readOnePlo6Stat(
  opponentUserId: string,
  statId: Plo6SharedStatKey,
  prior: number,
  atMs: number,
  platform?: KnowledgeCount
): Plo6SharedStatRead {
  const res = decisionOpponentKnowledge(opponentUserId, statId, {
    prior,
    atMs,
    ...(platform ? { platform } : {}),
  });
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
 * Reads the opponent's six-card Omaha shared-memory profile exclusively through
 * `decisionOpponentKnowledge`. Returns `null` whenever `holeCardCount !== 6`.
 */
export function readPlo6SharedOpponentKnowledge(
  opponentUserId: string | null | undefined,
  holeCardCount: number,
  opts?: Plo6SharedReadOptions
): Plo6SharedOpponentKnowledge | null {
  if (holeCardCount !== 6) return null;
  if (typeof opponentUserId !== 'string' || opponentUserId.length === 0) return null;
  try {
    const safeAtMs = fin(opts?.atMs) && opts.atMs >= 0 ? opts.atMs : 0;
    const plat = opts?.platform;
    const resolvedMode: 'cash' | 'tournament' =
      opts?.mode ??
      (decisionRecordContext()?.mode === 'tournament' ||
      (plo6SharedLifetimeHudFrameNow() && plo6SharedLifetimeHudFrameModeNow() === 'tournament')
        ? 'tournament'
        : 'cash');
    const prefix = resolvedMode === 'tournament' ? 'omaha.tournament' : 'omaha.cash';
    const priors =
      resolvedMode === 'tournament' ? PLO6_SHARED_TOURNAMENT_PRIORS : PLO6_SHARED_PEOPLE_PRIORS;
    const platformOf = (
      kind: 'vpip' | 'preflopRaise' | 'threeBet' | 'foldToBet' | 'betWhenCheckedTo'
    ): KnowledgeCount | undefined => plat?.[`${prefix}.${kind}` as Plo6SharedStatKey];
    const vpip = readOnePlo6Stat(
      opponentUserId,
      `${prefix}.vpip`,
      priors.vpip,
      safeAtMs,
      platformOf('vpip')
    );
    const preflopRaise = readOnePlo6Stat(
      opponentUserId,
      `${prefix}.preflopRaise`,
      priors.preflopRaise,
      safeAtMs,
      platformOf('preflopRaise')
    );
    const threeBet = readOnePlo6Stat(
      opponentUserId,
      `${prefix}.threeBet`,
      priors.threeBet,
      safeAtMs,
      platformOf('threeBet')
    );
    const foldToBet = readOnePlo6Stat(
      opponentUserId,
      `${prefix}.foldToBet`,
      priors.foldToBet,
      safeAtMs,
      platformOf('foldToBet')
    );
    const betWhenCheckedTo = readOnePlo6Stat(
      opponentUserId,
      `${prefix}.betWhenCheckedTo`,
      priors.betWhenCheckedTo,
      safeAtMs,
      platformOf('betWhenCheckedTo')
    );

    let dominant: KnowledgeTier = 'prior';
    let hasAnySharedRead = false;
    for (const s of [vpip, preflopRaise, threeBet, foldToBet, betWhenCheckedTo]) {
      if (s.tier !== 'prior' && s.n > 0) {
        hasAnySharedRead = true;
        if (TIER_RANK[s.tier] > TIER_RANK[dominant]) dominant = s.tier;
      }
    }

    return Object.freeze({
      tier: hasAnySharedRead ? dominant : 'prior',
      hasAnySharedRead,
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

function statRate(s: Plo6SharedStatRead | null | undefined, fallback: number): number {
  if (!s) return fallback;
  if (fin(s.rate)) return s.rate;
  if (fin(s.p)) return s.p;
  return fallback;
}

function hasStatEvidence(s: Plo6SharedStatRead | null | undefined): boolean {
  return Boolean(s && s.tier !== 'prior' && fin(s.n) && s.n > 0 && fin(s.prior) && s.prior > 0);
}

/**
 * Bidirectional six-card PLO6 aggressor continuation width multiplier in `[0.74, 1.65]`:
 *  - Returns `1.0` whenever `holeCardCount !== 6` or `hasAnySharedRead === false` (`tier === 'prior'`).
 *  - Returns `1.0` when observed rates match `PLO6_SHARED_PEOPLE_PRIORS`.
 *  - Contracts into `[0.74, 1.0)` against verified tight/selective six-card bettors.
 *  - Expands into `(1.0, 1.65]` against verified wide six-card aggressors (bounded at `1.65`
 *    because 15 two-card combinations still hit nutted holdings more frequently than fewer-card games).
 */
export function plo6SharedAggressorWidthOf(
  knOrUserId: Plo6SharedOpponentKnowledge | string | null | undefined,
  holeCardCount: number,
  opts?: Plo6SharedReadOptions
): number {
  if (holeCardCount !== 6) return 1.0;
  const kn =
    typeof knOrUserId === 'string'
      ? readPlo6SharedOpponentKnowledge(knOrUserId, holeCardCount, opts)
      : knOrUserId;
  if (!kn || !kn.hasAnySharedRead || kn.tier === 'prior') return 1.0;

  const hasPfr = hasStatEvidence(kn.preflopRaise);
  const has3b = hasStatEvidence(kn.threeBet);
  const hasBetCk = hasStatEvidence(kn.betWhenCheckedTo);
  const hasVpip = hasStatEvidence(kn.vpip);

  const vpipPrior =
    fin(kn.vpip?.prior) && kn.vpip.prior > 0 ? kn.vpip.prior : PLO6_SHARED_PEOPLE_PRIORS.vpip;

  if (!hasPfr && !has3b && !hasBetCk) {
    if (hasVpip) {
      const vpipRateOnly = statRate(kn.vpip, vpipPrior);
      const tightVpipCeiling = vpipPrior * 0.65;
      const refVpip = vpipPrior * 0.765;
      if (vpipRateOnly < tightVpipCeiling && refVpip > 0) {
        const w = kn.vpip.n / (kn.vpip.n + 20);
        const contracted = 1.0 - 0.35 * ((refVpip - vpipRateOnly) / refVpip) * w;
        return Math.max(PLO6_SHARED_AGGRESSOR_MIN_WIDTH, Math.min(1.0, contracted));
      }
    }
    return 1.0;
  }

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
  const vpipRate = hasVpip ? statRate(kn.vpip, vpipPrior) : vpipPrior;
  const vpipRatio = hasVpip && vpipPrior > 0 ? vpipRate / vpipPrior : 1.0;

  const activeSamples: number[] = [];
  if (hasPfr) activeSamples.push(kn.preflopRaise.n);
  if (has3b) activeSamples.push(kn.threeBet.n);
  if (hasBetCk) activeSamples.push(kn.betWhenCheckedTo.n);
  const effN = activeSamples.length > 0 ? Math.max(...activeSamples) : 0;
  if (!(effN > 0)) return 1.0;
  const sampleWeight = effN / (effN + 14);

  const widePfrSignal = hasPfr && pfrRatio > 1.12 ? pfrRatio : 1.0;
  const wide3bSignal = has3b && threeBetRatio > 1.18 ? threeBetRatio : 1.0;
  const wideBetCkSignal = hasBetCk && betCkRatio > 1.18 ? betCkRatio : 1.0;
  const peakWide = Math.max(
    widePfrSignal,
    0.85 * wide3bSignal + 0.15,
    0.84 * wideBetCkSignal + 0.16
  );
  const compositeWide =
    0.42 * widePfrSignal +
    0.28 * wide3bSignal +
    0.2 * wideBetCkSignal +
    0.1 * Math.max(1.0, Math.min(1.35, vpipRatio));

  const qualifiesWide =
    (hasPfr && pfrRatio > 1.32) ||
    (has3b && threeBetRatio > 1.5) ||
    (hasBetCk && betCkRatio > 1.35 && (!hasPfr || pfrRatio >= 0.85)) ||
    compositeWide > 1.15;

  if (qualifiesWide && Math.max(peakWide, compositeWide) > 1.0) {
    const driver = 0.55 * compositeWide + 0.45 * peakWide;
    const rawExpansion = 1.0 + 0.55 * (driver - 1.0) * sampleWeight;
    const clamped = Math.min(PLO6_SHARED_AGGRESSOR_MAX_WIDTH, Math.max(1.0, rawExpansion));
    return clamped > 1.0 + 1e-9 ? clamped : 1.0;
  }

  // Tight / selective six-card contraction (scaled proportionally to kn.vpip.prior: 0.85 cash, 0.52 tournament).
  const vpipTaperHigh = Math.min(0.96, vpipPrior * (0.88 / 0.85));
  const vpipTaperLow = vpipPrior * (0.76 / 0.85);
  const vpipTaperSpan = Math.max(1e-6, vpipTaperHigh - vpipTaperLow);
  const lowAggression = (hasPfr && pfrRatio < 0.88) || (!hasPfr && hasBetCk && betCkRatio < 0.78);
  if (lowAggression && threeBetRatio <= 1.05 && betCkRatio <= 1.05 && vpipRate < vpipTaperHigh) {
    let numer = 0;
    let denom = 0;
    if (hasPfr) {
      numer += 0.52 * pfrRatio;
      denom += 0.52;
    }
    if (has3b) {
      numer += 0.24 * Math.min(1.0, threeBetRatio);
      denom += 0.24;
    }
    if (hasBetCk) {
      numer += 0.24 * Math.min(1.0, betCkRatio);
      denom += 0.24;
    }
    const aggrIndex = denom > 0 ? numer / denom : 1.0;
    if (aggrIndex < 1.0 - 1e-9) {
      const vpipTaper =
        vpipRate <= vpipTaperLow ? 1.0 : Math.max(0, (vpipTaperHigh - vpipRate) / vpipTaperSpan);
      const rawContraction = 1.0 - 0.56 * (1.0 - aggrIndex) * sampleWeight * vpipTaper;
      const clamped = Math.max(PLO6_SHARED_AGGRESSOR_MIN_WIDTH, Math.min(1.0, rawContraction));
      return clamped < 1.0 - 1e-9 ? clamped : 1.0;
    }
  }

  return 1.0;
}

/**
 * Bidirectional six-card PLO6 defender fold multiplier in `[0.58, 1.25]`:
 *  - Returns `1.0` whenever `holeCardCount !== 6` or `hasAnySharedRead === false` (`tier === 'prior'`).
 *  - Scales down into `[0.58, 1.0)` against verified sticky six-card calling stations.
 *  - Scales up into `(1.0, 1.25]` against verified six-card over-folders.
 *  - Caps at `<= 1.10` once the defender has already called two postflop streets.
 */
export function plo6SharedDefenderFoldMultiplier(
  knOrUserId: Plo6SharedOpponentKnowledge | string | null | undefined,
  holeCardCount: number,
  opts?: Plo6SharedReadOptions
): number {
  if (holeCardCount !== 6) return 1.0;
  const kn =
    typeof knOrUserId === 'string'
      ? readPlo6SharedOpponentKnowledge(knOrUserId, holeCardCount, opts)
      : knOrUserId;
  if (!kn || !kn.hasAnySharedRead || kn.tier === 'prior') return 1.0;

  const streetsCalled =
    fin(opts?.priorStreetsCalled) && (opts?.priorStreetsCalled ?? 0) > 0
      ? Math.floor(opts!.priorStreetsCalled!)
      : 0;
  const hasFold = hasStatEvidence(kn.foldToBet);
  const hasVpip = hasStatEvidence(kn.vpip);

  let mult = 1.0;
  if (hasFold) {
    const foldRatio = statRate(kn.foldToBet, kn.foldToBet.prior) / kn.foldToBet.prior;
    const foldWeight = kn.foldToBet.n / (kn.foldToBet.n + 14);
    const vpipRatio = hasVpip ? statRate(kn.vpip, kn.vpip.prior) / kn.vpip.prior : 1.0;
    const looseStickyPenalty =
      hasVpip && vpipRatio > 1.08 && foldRatio < 0.94
        ? Math.min(0.14, 0.45 * (vpipRatio - 1.08) * (kn.vpip.n / (kn.vpip.n + 16)))
        : 0;

    if (foldRatio < 1.0 - 1e-9 || looseStickyPenalty > 0) {
      const deficit = Math.max(0, 1.0 - foldRatio) * foldWeight + looseStickyPenalty;
      mult = Math.max(PLO6_SHARED_DEFENDER_MIN_FOLD_MULT, 1.0 - 0.88 * deficit);
    } else if (foldRatio > 1.0 + 1e-9) {
      const surplus = (foldRatio - 1.0) * foldWeight;
      mult = Math.min(PLO6_SHARED_DEFENDER_MAX_FOLD_MULT, 1.0 + 0.52 * surplus);
    }
  } else if (hasVpip) {
    const vpipPrior =
      fin(kn.vpip?.prior) && kn.vpip.prior > 0 ? kn.vpip.prior : PLO6_SHARED_PEOPLE_PRIORS.vpip;
    const vpipRate = statRate(kn.vpip, vpipPrior);
    const looseVpipFloor = Math.min(0.93, vpipPrior * (0.93 / 0.85));
    const looseVpipAnchor = Math.min(0.9, vpipPrior * (0.9 / 0.85));
    if (vpipRate > looseVpipFloor) {
      const w = kn.vpip.n / (kn.vpip.n + 24);
      mult = Math.max(0.86, 1.0 - 0.9 * (vpipRate - looseVpipAnchor) * w);
    }
  }

  if (streetsCalled >= 2) {
    if (mult > PLO6_SHARED_DEFENDER_TWO_STREET_CAP) {
      mult = PLO6_SHARED_DEFENDER_TWO_STREET_CAP;
    } else if (mult >= 0.98) {
      mult = Math.min(PLO6_SHARED_DEFENDER_TWO_STREET_CAP, Math.max(0.92, mult * 0.96));
    }
  }

  return Math.max(
    PLO6_SHARED_DEFENDER_MIN_FOLD_MULT,
    Math.min(PLO6_SHARED_DEFENDER_MAX_FOLD_MULT, mult)
  );
}

/**
 * Blocker credit in `[0, 0.06]` for a six-card full house on a paired river board:
 * rewards holding a card matching a paired/trips board rank (blocking quads or
 * higher full houses) or holding the highest unpaired board rank (blocking top boat).
 */
export function plo6PairedBoatBlockerCredit(hole: readonly Card[], board: readonly Card[]): number {
  if (hole.length !== 6 || board.length !== 5) return 0;
  const boardCounts = new Map<number, number>();
  for (const c of board) {
    const r = rankNum(c.rank);
    if (r > 0) boardCounts.set(r, (boardCounts.get(r) ?? 0) + 1);
  }
  let topUnpairedRank = 0;
  const pairedRanks = new Set<number>();
  for (const [r, n] of boardCounts) {
    if (n >= 2) pairedRanks.add(r);
    else if (r > topUnpairedRank) topUnpairedRank = r;
  }
  let credit = 0;
  let blocksPairRank = false;
  let topUnpairedHeld = 0;
  for (const c of hole) {
    const r = rankNum(c.rank);
    if (pairedRanks.has(r)) blocksPairRank = true;
    if (topUnpairedRank > 0 && r === topUnpairedRank) topUnpairedHeld++;
  }
  if (blocksPairRank) credit += 0.03;
  if (topUnpairedHeld >= 2) credit += 0.03;
  else if (topUnpairedHeld === 1) credit += 0.02;
  return Math.min(0.06, credit);
}

/**
 * Key nut-blocker score in `[0, 1]` for a six-card bluff-catcher on an unpaired river board:
 *  - On a flush-possible board (`>= 3` of one suit): `1.0` when Hero holds the highest rank
 *    of the flush suit not on the board (the bare or made nut-flush blocker), `0.75` when
 *    Hero holds a second- or third-nut flush (`higherFlushRanks <= 2`), or `0.45` when Hero
 *    holds the second-highest unseen flush-suit card.
 *  - On a rainbow / two-tone unpaired board (no flush possible): checks the highest possible
 *    5-card straight window formed with `>= 3` board ranks and scores how many cards of the
 *    missing two nut-straight ranks Hero blocks (`>= 2` cards -> `1.0`, `1` card -> `0.65`);
 *    when no straight is possible on the board, scores blockers to top/second set (`>= 2`
 *    blockers -> `0.85`, `1` top-set blocker -> `0.65`).
 */
export function plo6UnpairedNutBlockerScore(hole: readonly Card[], board: readonly Card[]): number {
  if (hole.length !== 6 || board.length !== 5) return 0;

  const suitCounts = new Map<string, number>();
  for (const c of board) suitCounts.set(c.suit, (suitCounts.get(c.suit) ?? 0) + 1);
  let flushSuit: string | null = null;
  for (const [s, n] of suitCounts) {
    if (n >= 3) {
      flushSuit = s;
      break;
    }
  }

  if (flushSuit !== null) {
    const boardSuitRanks = new Set<number>();
    for (const c of board) {
      if (c.suit === flushSuit) boardSuitRanks.add(rankNum(c.rank));
    }
    const holeSuitRanks = new Set<number>();
    for (const c of hole) {
      if (c.suit === flushSuit) holeSuitRanks.add(rankNum(c.rank));
    }
    const unseenRanksDesc: number[] = [];
    for (let i = RANK_ORDER.length - 1; i >= 0; i--) {
      const r = rankNum(RANK_ORDER[i]);
      if (!boardSuitRanks.has(r)) unseenRanksDesc.push(r);
    }
    if (unseenRanksDesc.length > 0 && holeSuitRanks.has(unseenRanksDesc[0])) {
      return 1.0;
    }
    const status = omahaNutStatus(hole as Card[], board as Card[]);
    if (status.category === 6 && status.higherFlushRanks <= 2) {
      return 0.75;
    }
    if (unseenRanksDesc.length > 1 && holeSuitRanks.has(unseenRanksDesc[1])) {
      return 0.45;
    }
    return 0;
  }

  const boardRankSet = new Set<number>();
  for (const c of board) {
    const r = rankNum(c.rank);
    if (r > 0) boardRankSet.add(r);
    if (r === 14) boardRankSet.add(1);
  }

  let highestNutStraightMissing: number[] | null = null;
  for (let high = 14; high >= 5; high--) {
    const missing: number[] = [];
    for (let r = high - 4; r <= high; r++) {
      if (!boardRankSet.has(r)) missing.push(r === 1 ? 14 : r);
    }
    if (missing.length <= 2) {
      highestNutStraightMissing = missing;
      break;
    }
  }

  if (highestNutStraightMissing !== null && highestNutStraightMissing.length > 0) {
    const targetRanks = new Set<number>(highestNutStraightMissing);
    let heldCount = 0;
    const distinctHeld = new Set<number>();
    for (const c of hole) {
      const r = rankNum(c.rank);
      if (targetRanks.has(r)) {
        heldCount++;
        distinctHeld.add(r);
      }
    }
    if (heldCount >= 2 || distinctHeld.size >= 2) return 1.0;
    if (heldCount === 1) return 0.65;
    return 0;
  }

  const sortedBoardRanks = [
    ...new Set(board.map((c) => rankNum(c.rank)).filter((r) => r > 0)),
  ].sort((a, b) => b - a);
  const topTwo = new Set<number>(sortedBoardRanks.slice(0, 2));
  let topBlockers = 0;
  let holdsHighest = false;
  for (const c of hole) {
    const r = rankNum(c.rank);
    if (topTwo.has(r)) topBlockers++;
    if (sortedBoardRanks.length > 0 && r === sortedBoardRanks[0]) holdsHighest = true;
  }
  if (topBlockers >= 2) return 0.85;
  if (holdsHighest) return 0.65;
  return 0;
}

function isRiverRaiseFaced(
  player: Pick<SeatPlayer, 'seat' | 'bet'>,
  history: ReadonlyArray<ActionRecord> | null | undefined
): boolean {
  if (fin(player.bet) && player.bet > 0.005) return true;
  if (!Array.isArray(history)) return false;
  let riverWagers = 0;
  for (const a of history) {
    if (String(a.stage) !== 'river') continue;
    if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
      riverWagers++;
      if (riverWagers >= 2) return true;
    }
  }
  return false;
}

/**
 * Priced, blocker- and aggressor-width-conditioned PLO6 river call defense for
 * `v58_plo6_river_nuts` (paired boards) and `v59_plo6_river_unpaired_nuts` (unpaired boards):
 *
 *  - Strictly gated on `gameVariant === 'plo6'`, `stage === 'river'`, `hole.length === 6`,
 *    single 5-card board, non-bomb-pot, non-hi-lo.
 *  - Paired river (`paired === true`, V58):
 *      Only made full houses or better (`category >= 7`) qualify; weak trips/flushes/straights
 *      (`category < 7`) return `false` so V58 continues to fold them. Made full houses defend
 *      against heads-up tiny-price probes (`potOdds <= 0.15` with `equity >= 2 * potOdds`,
 *      including stack-committing probes outside the token-stack fraction), against affordable
 *      river bets (`betToPot <= 0.40`, non-raise) when equity clears pot odds plus margin, and
 *      against verified wide shared-memory river bettors (`aggressorWidth > 1.18`, non-raise),
 *      while folding dominated underfulls facing polar bets (`betToPot > 0.65`) or raises from
 *      tight/prior opponents (`aggressorWidth <= 1.18`).
 *  - Unpaired river (`paired === false`, V59):
 *      Strong made bluff-catchers (`category >= 4`, `rawEquity >= 0.52`) holding key nut blockers
 *      (`blockerScore >= 0.60`) defend against affordable non-raise river bets (`betToPot <= 0.40`)
 *      or verified wide shared-memory aggressors (`aggressorWidth > 1.20`), when blocker- and
 *      width-adjusted equity clears `potOdds + margin`. Holdings lacking nut blockers or facing
 *      large polar bets from tight/prior bettors return `false`.
 */
export function plo6RiverPricedCallStands(input: Plo6RiverPricedCallInput): boolean {
  try {
    const hudActive =
      input.hudActive === true || (input.hudActive !== false && plo6SharedLifetimeHudFrameNow());
    if (!hudActive) return false;
    const { player, gs, beaten, paired, toCall, pot } = input;
    if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo6') return false;
    if (gs.stage !== 'river') return false;
    if (gs.bombPot === true || (gs.boardCount ?? 1) > 1) return false;
    if (gs.communityCards2?.length || gs.communityCards3?.length) return false;
    if (gs.variantRules?.splitLow8OrBetter === true) return false;

    const hole = player.cards ?? [];
    const board = gs.communityCards ?? [];
    if (hole.length !== 6 || board.length !== 5) return false;
    const liveOpponents = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded
    ).length;
    if (liveOpponents !== 1) return false;
    if (!fin(beaten) || beaten < 0 || beaten > 1) return false;
    if (!fin(toCall) || toCall <= 0.005 || !fin(pot) || pot <= 0) return false;

    const callable = pairedBoardCallablePrice({
      hero: player,
      players: gs.players ?? [],
      toCall,
      pot,
    });
    const potOdds = fin(callable.price) ? callable.price : input.price;
    if (!fin(potOdds) || potOdds <= 0 || potOdds >= 1) return false;

    // `gs.pot` includes the facing wager (`pot = potBefore + wager`), so `pot - toCall` is the pot before the wager.
    const potBeforeWager = Math.max(1e-9, pot - toCall);
    const betToPot = toCall / potBeforeWager;
    const isPolarRaise = isRiverRaiseFaced(player, gs.actionHistory);

    const atMs = plo6DecisionTimestampOf(gs.actionHistory, input.decisionTimeMs);
    const bettorId =
      input.mind === false
        ? null
        : plo6StreetBettorUserIdOf(
            gs.players,
            gs.actionHistory,
            player.seat,
            player.bet ?? 0,
            'river'
          );
    const fmt = String((gs as { format?: unknown }).format ?? '').toLowerCase();
    const isTourney =
      gs.gameMode === 'tournament' ||
      Boolean((gs as { tournament?: unknown }).tournament) ||
      fmt === 'mtt' ||
      fmt === 'sng' ||
      fmt === 'spin' ||
      fmt === 'hu_sng';
    const aggressorWidth =
      input.mind === false || !bettorId
        ? 1.0
        : plo6SharedAggressorWidthOf(bettorId, hole.length, {
            atMs,
            mode: isTourney ? 'tournament' : 'cash',
          });

    const status = omahaNutStatus(hole, board);
    const rawEquity = Math.max(0, Math.min(1, 1 - beaten));

    if (paired) {
      if (status.category < 7) return false;

      if (potOdds <= PLO6_SHARED_TINY_POT_ODDS + 1e-9 && rawEquity >= 2 * potOdds) {
        return true;
      }

      const blockerCredit = plo6PairedBoatBlockerCredit(hole, board);
      const wideBonus = 0.38 * Math.max(0, aggressorWidth - 1.0);
      const nitPenalty = 0.45 * Math.max(0, 1.0 - aggressorWidth);
      const adjustedBoatEquity = rawEquity + blockerCredit + wideBonus - nitPenalty;

      if (!isPolarRaise && betToPot <= PLO6_SHARED_AFFORDABLE_BET_TO_POT + 1e-9) {
        return adjustedBoatEquity > potOdds + 0.1;
      }

      if (!isPolarRaise && aggressorWidth > PLO6_SHARED_PAIRED_WIDE_THRESHOLD && betToPot <= 1.15) {
        const sizeMargin = 0.2 + 0.18 * Math.max(0, betToPot - PLO6_SHARED_AFFORDABLE_BET_TO_POT);
        return adjustedBoatEquity > potOdds + sizeMargin;
      }

      if (
        !isPolarRaise &&
        betToPot <= PLO6_SHARED_POLAR_BET_TO_POT + 1e-9 &&
        aggressorWidth >= 0.96 &&
        beaten <= 0.22 &&
        blockerCredit > 0
      ) {
        return adjustedBoatEquity > potOdds + 0.42;
      }

      return false;
    }

    // Unpaired river (V59): strong non-nut bluff-catcher holding key nut blockers.
    if (status.category < 4 || isPolarRaise) return false;
    if (rawEquity < 0.52) return false;

    const blockerScore = plo6UnpairedNutBlockerScore(hole, board);
    if (blockerScore < 0.6) return false;

    const affordable = betToPot <= PLO6_SHARED_AFFORDABLE_BET_TO_POT + 1e-9;
    const verifiedWide = aggressorWidth > PLO6_SHARED_UNPAIRED_WIDE_THRESHOLD && betToPot <= 1.15;
    if (!affordable && !verifiedWide) return false;

    const effectiveEquity =
      rawEquity -
      0.18 +
      0.06 * Math.min(1, blockerScore) +
      0.28 * Math.max(0, aggressorWidth - 1.0) -
      0.25 * Math.max(0, 1.0 - aggressorWidth);
    const margin = 0.05 + 0.1 * Math.max(0, betToPot - PLO6_SHARED_AFFORDABLE_BET_TO_POT);
    return effectiveEquity > potOdds + margin;
  } catch {
    return false;
  }
}
