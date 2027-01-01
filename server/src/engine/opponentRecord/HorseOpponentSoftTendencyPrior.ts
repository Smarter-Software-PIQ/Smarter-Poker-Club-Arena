/**
 * CROSS-STAT EMPIRICAL BAYES SOFT TENDENCY-CLUSTER PRIOR -> 100% INDIVIDUALIZED TAKEOVER
 * (option opponentRecordSoftTendencyPriorShiftsRareSpots, default OFF; lane tendency29, 2027-01-01).
 *
 * Synthesizes population tendency structure with 100% individualized per-player memory:
 *   1. Never hard-buckets or stereotypes a player: zero discrete VPIP/PFR cliffs, zero blanket rules.
 *   2. Computes a continuous softmax / diagonal-Gaussian responsibility mixture w_c in (0, 1), sum_c w_c = 1, across
 *      five human-only tendency archetypes (tight_passive, tag, loose_passive_station, hyper_lag_maniac, aggro_jammer)
 *      from fast high-opportunity public stats (vpip, pfr, rfi, betCheckedTo) centered in logit space against the
 *      current game family and context baseline (NLH, PLO4, PLO5, PLO6; cash and tournament).
 *   3. Shifts ONLY the starting prior on thin / rare deep-tree spots (threeBet, foldTo3Bet, foldToBet, riverCall),
 *      anchored at 0 shift for an unread stranger, bounded in population weight (<= 0.42 <= 0.45), asymmetrically
 *      damped 0.5x whenever shifting toward the exploitable over-folding / passive side of baseline, and smoothly
 *      washing out to 0% cluster weight / 100% individualized record as n_ind / (n_ind + K_stat) -> 1.
 *
 * Pure arithmetic on public action counts only: zero IO, zero RNG, zero clock, zero player identity flags,
 * zero unshown hole cards.
 */
import type { ExploitCounters } from '../HorseOpponentExploit.js';
import { OPPONENT_RECORD_CONSTANTS } from './OpponentRecordConstants.js';
import {
  recordPopulationRate,
  type OpponentRecordRead,
  type RecordReadConstants,
  type RecordReadContext,
} from './OpponentRecordRead.js';
import { recordCtxKey, type RecordPfRead } from './OpponentRecordSections.js';

export type SoftTendencyFamily = 'nlh' | 'plo4' | 'plo5' | 'plo6';

export const SOFT_TENDENCY_FIT_VERSION =
  'human-soft-tendency-eb-v1:wm_lt_1798783200000:profiles=950:eligible=667:hands=155253' as const;

export const SOFT_TENDENCY_FAST_STATS = ['vpip', 'pfr', 'rfi', 'betCheckedTo'] as const;
export type SoftTendencyFastStat = (typeof SOFT_TENDENCY_FAST_STATS)[number];

export const SOFT_TENDENCY_RARE_STATS = [
  'threeBet',
  'foldTo3Bet',
  'foldToBet',
  'riverCall',
] as const;
export type SoftTendencyRareStat = (typeof SOFT_TENDENCY_RARE_STATS)[number];

export const SOFT_TENDENCY_ARCHETYPE_NAMES = [
  'tight_passive',
  'tag',
  'loose_passive_station',
  'hyper_lag_maniac',
  'aggro_jammer',
] as const;
export type SoftTendencyArchetypeName = (typeof SOFT_TENDENCY_ARCHETYPE_NAMES)[number];

/** Maximum weight a soft tendency-cluster deviation can carry before asymmetric damping (<= 0.45 law bound). */
export const SOFT_TENDENCY_ALPHA_MAX = 0.42;
/** Asymmetric damping factor applied when a shift moves toward the exploitable over-folding / passive side. */
export const SOFT_TENDENCY_EXPLOITABLE_DAMPING = 0.5;
/** Hard logit shift cap (in natural log-odds units) preventing extreme extrapolation on extreme fast stats. */
export const SOFT_TENDENCY_MAX_SHIFT_LOGIT = 0.85;
/** Prior pseudo-opportunities used to shrink noisy fast-stat counts when computing logit deviations. */
export const SOFT_TENDENCY_FAST_SHRINK_K = 6;
/** Effective fast-opportunity half-saturation constant for g_fast = n_fast / (n_fast + K_gate). */
export const SOFT_TENDENCY_FAST_GATE_K = 12;
/** Individualized takeover half-saturation constant for cluster washout tau_ind = K_takeover / (n_ind + K_takeover). */
export const SOFT_TENDENCY_TAKEOVER_K = 8;
/** Conjugate Beta prior strength (pseudo-opportunities) on rare target spots before individualized takeover. */
export const SOFT_TENDENCY_RARE_PRIOR_STRENGTH = 8;
/** Shared-record drift cap (chances) so deep lifetime history stays responsive to current-session counts. */
export const SOFT_TENDENCY_SHARED_CAP = 32;

export interface SoftTendencyArchetype {
  readonly name: SoftTendencyArchetypeName;
  readonly pi: number;
  /** Centroid in baseline-centered fast-stat logit space: [vpip, pfr, rfi, betCheckedTo]. */
  readonly mu: readonly [number, number, number, number];
  /** Scale in baseline-centered fast-stat logit space: [vpip, pfr, rfi, betCheckedTo]. */
  readonly sigma: readonly [number, number, number, number];
  /** Neutral-centered rare-spot empirical logit offsets from real human profiles. */
  readonly rareShift: Readonly<Record<SoftTendencyRareStat, number>>;
}

/**
 * Five soft human tendency archetypes fitted strictly on real human players (is_horse IS NOT TRUE,
 * wm_ms < 1798783200000, 950 human profiles, 667 with >= 8 hands, 155,253 hands across Hold'em and four-, five-,
 * and six-card Omaha, each centered against its own family baseline via scripts/ops/opponent-soft-tendency-prior-fit.mjs).
 */
export const SOFT_TENDENCY_ARCHETYPES: readonly SoftTendencyArchetype[] = Object.freeze([
  Object.freeze({
    name: 'tight_passive',
    pi: 0.2453,
    mu: Object.freeze([-1.1623, -1.7389, -1.67, -0.4542] as const),
    sigma: Object.freeze([0.95, 0.8677, 0.8441, 0.633] as const),
    rareShift: Object.freeze({
      threeBet: -1.4927,
      foldTo3Bet: 0.1777,
      foldToBet: -0.1334,
      riverCall: 0.1283,
    }),
  }),
  Object.freeze({
    name: 'tag',
    pi: 0.2176,
    mu: Object.freeze([-0.01, 0.1972, 0.2183, 0.2033] as const),
    sigma: Object.freeze([0.6774, 0.55, 0.55, 0.55] as const),
    rareShift: Object.freeze({
      threeBet: 0.025954,
      foldTo3Bet: 0.015604,
      foldToBet: 0.021685,
      riverCall: -0.008784,
    }),
  }),
  Object.freeze({
    name: 'loose_passive_station',
    pi: 0.2822,
    mu: Object.freeze([0.5302, -0.8186, -0.8337, -0.3034] as const),
    sigma: Object.freeze([0.95, 0.566, 0.5585, 0.5916] as const),
    rareShift: Object.freeze({
      threeBet: -0.6773,
      foldTo3Bet: -0.0743,
      foldToBet: -0.1966,
      riverCall: 0.0847,
    }),
  }),
  Object.freeze({
    name: 'hyper_lag_maniac',
    pi: 0.1249,
    mu: Object.freeze([1.2027, 1.1547, 1.0779, 0.6092] as const),
    sigma: Object.freeze([0.664, 0.6259, 0.6542, 0.6785] as const),
    rareShift: Object.freeze({
      threeBet: 0.8764,
      foldTo3Bet: -0.1581,
      foldToBet: -0.1683,
      riverCall: 0.063,
    }),
  }),
  Object.freeze({
    name: 'aggro_jammer',
    pi: 0.13,
    mu: Object.freeze([0.4189, 0.8052, 0.7624, 0.348] as const),
    sigma: Object.freeze([0.6484, 0.5579, 0.5702, 0.5868] as const),
    rareShift: Object.freeze({
      threeBet: 0.5181,
      foldTo3Bet: -0.1346,
      foldToBet: -0.0536,
      riverCall: 0.0126,
    }),
  }),
]);

export interface SoftStatEvidenceCell {
  readonly hits: number;
  readonly opps: number;
  readonly baseline: number;
}

export type SoftTendencyFastInput = Readonly<Record<SoftTendencyFastStat, SoftStatEvidenceCell>>;

export interface SoftTendencyMixture {
  /** Soft responsibility weights w_c in (0, 1), sum_c w_c = 1 across SOFT_TENDENCY_ARCHETYPES. */
  readonly weights: readonly [number, number, number, number, number];
  /** Named map of soft archetype responsibilities. */
  readonly byArchetype: Readonly<Record<SoftTendencyArchetypeName, number>>;
  /** Baseline-centered shrunk fast-stat logit deviations [vpip, pfr, rfi, betCheckedTo]. */
  readonly fastZ: readonly [number, number, number, number];
  /** Fast-stat precision weights n_f / (n_f + K_fast) in [0, 1). */
  readonly fastU: readonly [number, number, number, number];
  /** Effective fast-stat opportunity count (vpipOpps + 0.5 * rfiOpps + 0.5 * betCheckedToOpps). */
  readonly effectiveFastOpps: number;
  /** Smooth fast-stat credibility gate n_fast / (n_fast + K_gate) in [0, 1). Zero when unread. */
  readonly fastGate: number;
}

export interface SoftTendencyRareSpotInput {
  readonly mixture: SoftTendencyMixture;
  readonly stat: SoftTendencyRareStat;
  readonly baselineRate: number;
  readonly ownHits: number;
  readonly ownOpps: number;
  readonly priorStrength?: number;
}

export interface SoftTendencyRareSpotRead {
  /** Neutral baseline rate p0 before any soft tendency shift. */
  readonly baselineRate: number;
  /** Shifted starting prior rate expit(logit(p0) + shiftLogit). Equals baselineRate when unread. */
  readonly shiftedPrior: number;
  /** Final conjugate posterior rate combining shiftedPrior (at priorStrength) with individualized (ownHits, ownOpps). */
  readonly posteriorRate: number;
  /** Unshifted flat-prior conjugate posterior rate (ownHits + priorStrength * p0) / (ownOpps + priorStrength). */
  readonly flatPosteriorRate: number;
  /** Applied bounded, takeover-decayed, asymmetrically damped logit shift in [-0.85, +0.85]. */
  readonly shiftLogit: number;
  /** Individualized takeover weight n_ind / (n_ind + priorStrength) in [0, 1). Approaches 1 as n_ind grows. */
  readonly individualizedWeight: number;
  /** Remaining cluster washout factor K_takeover / (n_ind + K_takeover) in (0, 1]. Approaches 0 as n_ind grows. */
  readonly clusterWashout: number;
  /** Effective bounded weight placed on the empirical human cluster shift (always <= 0.42 <= 0.45). */
  readonly effectiveClusterWeight: number;
  /** True iff asymmetric 0.5x exploitable-side damping was applied to this shift. */
  readonly exploitableSideDamped: boolean;
  /** Own individualized hits in this rare spot. */
  readonly ownHits: number;
  /** Own individualized opportunities in this rare spot. */
  readonly ownOpps: number;
}

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const nonNeg = (x: unknown): number => (fin(x) && x > 0 ? x : 0);
const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
const clampProb = (p: number): number => clamp(fin(p) ? p : 0.5, 1e-6, 1 - 1e-6);
const logit = (p: number): number => {
  const q = clampProb(p);
  return Math.log(q / (1 - q));
};
const expit = (x: number): number => 1 / (1 + Math.exp(-clamp(x, -20, 20)));

/**
 * Compute continuous soft responsibility weights across the 5 human tendency archetypes from fast-stat counts.
 * Zero hard cliffs: precision-weighted diagonal-Gaussian log-likelihood marginalizes unobserved dimensions (u_f = 0)
 * analytically and smoothly sharpens as fast-stat observations accumulate.
 */
export function softTendencyMixtureOf(input: SoftTendencyFastInput): SoftTendencyMixture {
  const zArr: [number, number, number, number] = [0, 0, 0, 0];
  const uArr: [number, number, number, number] = [0, 0, 0, 0];
  for (let j = 0; j < SOFT_TENDENCY_FAST_STATS.length; j++) {
    const key = SOFT_TENDENCY_FAST_STATS[j]!;
    const cell = input[key];
    const opps = nonNeg(cell?.opps);
    const hits = Math.min(opps, nonNeg(cell?.hits));
    const p0 = clampProb(cell?.baseline ?? 0.5);
    const pHat = (hits + SOFT_TENDENCY_FAST_SHRINK_K * p0) / (opps + SOFT_TENDENCY_FAST_SHRINK_K);
    zArr[j] = opps > 0 ? logit(pHat) - logit(p0) : 0;
    uArr[j] = opps > 0 ? opps / (opps + SOFT_TENDENCY_FAST_SHRINK_K) : 0;
  }

  const effectiveFastOpps =
    nonNeg(input.vpip?.opps) +
    0.5 * nonNeg(input.rfi?.opps) +
    0.5 * nonNeg(input.betCheckedTo?.opps);
  const fastGate =
    effectiveFastOpps > 0 ? effectiveFastOpps / (effectiveFastOpps + SOFT_TENDENCY_FAST_GATE_K) : 0;

  const logW = [0, 0, 0, 0, 0];
  let maxLog = -Infinity;
  for (let c = 0; c < SOFT_TENDENCY_ARCHETYPES.length; c++) {
    const arch = SOFT_TENDENCY_ARCHETYPES[c]!;
    let quad = 0;
    let logDet = 0;
    if (effectiveFastOpps > 0) {
      for (let j = 0; j < 4; j++) {
        const uj = uArr[j]!;
        if (uj <= 0) continue;
        const diff = zArr[j]! - arch.mu[j]!;
        const sig = arch.sigma[j]!;
        quad += uj * ((diff * diff) / (sig * sig));
        logDet += uj * Math.log(sig);
      }
    }
    const lw = Math.log(arch.pi) - logDet - 0.5 * quad;
    logW[c] = lw;
    if (lw > maxLog) maxLog = lw;
  }

  let sumW = 0;
  const rawW = [0, 0, 0, 0, 0];
  for (let c = 0; c < 5; c++) {
    const v = Math.exp(logW[c]! - maxLog);
    rawW[c] = v;
    sumW += v;
  }
  const weights: [number, number, number, number, number] =
    sumW > 0
      ? [rawW[0]! / sumW, rawW[1]! / sumW, rawW[2]! / sumW, rawW[3]! / sumW, rawW[4]! / sumW]
      : [0.2, 0.2, 0.2, 0.2, 0.2];

  return Object.freeze({
    weights: Object.freeze(weights),
    byArchetype: Object.freeze({
      tight_passive: weights[0],
      tag: weights[1],
      loose_passive_station: weights[2],
      hyper_lag_maniac: weights[3],
      aggro_jammer: weights[4],
    }),
    fastZ: Object.freeze(zArr),
    fastU: Object.freeze(uArr),
    effectiveFastOpps,
    fastGate,
  });
}

/**
 * Compute the soft-cluster-shifted starting prior and individualized conjugate Beta posterior for one rare spot
 * (`threeBet`, `foldTo3Bet`, `foldToBet`, `riverCall`).
 *
 * Satisfies all four anchor invariants:
 *   1. Baseline: 0 fast-stat evidence => shiftLogit === 0 and shiftedPrior === baselineRate.
 *   2. Bounded population weight + asymmetric damping: effectiveClusterWeight <= 0.42 (<= 0.45), halved (0.5x)
 *      whenever shifting toward the exploitable over-folding / passive side of baseline.
 *   3. 100% individualized takeover: both clusterWashout = K_takeover / (n_ind + K_takeover) -> 0 and
 *      individualizedWeight = n_ind / (n_ind + K_prior) -> 1 as ownOpps grows.
 *   4. Zero unshown hole cards or player identity flags.
 */
export function softTendencyRareSpotOf(input: SoftTendencyRareSpotInput): SoftTendencyRareSpotRead {
  const p0 = clampProb(input.baselineRate);
  const ownOpps = nonNeg(input.ownOpps);
  const ownHits = Math.min(ownOpps, nonNeg(input.ownHits));
  const kPrior =
    fin(input.priorStrength) && input.priorStrength > 0
      ? input.priorStrength
      : SOFT_TENDENCY_RARE_PRIOR_STRENGTH;
  const flatPosteriorRate = (ownHits + kPrior * p0) / (ownOpps + kPrior);
  const individualizedWeight = ownOpps / (ownOpps + kPrior);
  const clusterWashout = SOFT_TENDENCY_TAKEOVER_K / (ownOpps + SOFT_TENDENCY_TAKEOVER_K);

  if (!(input.mixture.fastGate > 0)) {
    return Object.freeze({
      baselineRate: p0,
      shiftedPrior: p0,
      posteriorRate: flatPosteriorRate,
      flatPosteriorRate,
      shiftLogit: 0,
      individualizedWeight,
      clusterWashout,
      effectiveClusterWeight: 0,
      exploitableSideDamped: false,
      ownHits,
      ownOpps,
    });
  }

  let rawShift = 0;
  for (let c = 0; c < SOFT_TENDENCY_ARCHETYPES.length; c++) {
    rawShift += input.mixture.weights[c]! * SOFT_TENDENCY_ARCHETYPES[c]!.rareShift[input.stat];
  }

  let effectiveClusterWeight = SOFT_TENDENCY_ALPHA_MAX * input.mixture.fastGate * clusterWashout;
  let shift = effectiveClusterWeight * rawShift;

  const exploitableSideDamped =
    ((input.stat === 'foldTo3Bet' || input.stat === 'foldToBet') && shift > 0) ||
    ((input.stat === 'riverCall' || input.stat === 'threeBet') && shift < 0);
  if (exploitableSideDamped) {
    shift *= SOFT_TENDENCY_EXPLOITABLE_DAMPING;
    effectiveClusterWeight *= SOFT_TENDENCY_EXPLOITABLE_DAMPING;
  }

  shift = clamp(shift, -SOFT_TENDENCY_MAX_SHIFT_LOGIT, SOFT_TENDENCY_MAX_SHIFT_LOGIT);
  const shiftedPrior = shift === 0 ? p0 : expit(logit(p0) + shift);
  const posteriorRate = (ownHits + kPrior * shiftedPrior) / (ownOpps + kPrior);

  return Object.freeze({
    baselineRate: p0,
    shiftedPrior,
    posteriorRate,
    flatPosteriorRate,
    shiftLogit: shift,
    individualizedWeight,
    clusterWashout,
    effectiveClusterWeight: effectiveClusterWeight * (1 - individualizedWeight),
    exploitableSideDamped,
    ownHits,
    ownOpps,
  });
}

export interface SoftTendencyBaselineEnvelope {
  readonly vpip: number;
  readonly pfr: number;
  readonly rfi: number;
  readonly betCheckedTo: number;
  readonly threeBet: number;
  readonly foldTo3Bet: number;
  readonly foldToBet: number;
  readonly riverCall: number;
}

export interface SoftTendencyCombinedSources {
  readonly rec?: OpponentRecordRead | null;
  readonly ctx?: RecordReadContext | null;
  readonly pfRead?: RecordPfRead | null;
  readonly sessionCounters?: Partial<ExploitCounters> | null;
  /** True when sessionCounters already came from recordExploitCounters(userId) so rec and sessionCounters share counts. */
  readonly countersFromOneRecord?: boolean;
  /** Optional per-Horse session participation fallback when ExploitCounters is empty. */
  readonly sessionParticipation?: {
    readonly opps: number;
    readonly vpipHits: number;
    readonly pfrHits: number;
    readonly f3bOpps?: number;
    readonly f3bFolds?: number;
  } | null;
  /** Fallback family/scope baseline rates when ctx is absent (e.g. session-only read without installed packet). */
  readonly envelope?: Partial<SoftTendencyBaselineEnvelope> | null;
  readonly family?: SoftTendencyFamily | null;
  readonly constants?: RecordReadConstants;
}

function resolveBaselineOf(
  stat: SoftTendencyFastStat | SoftTendencyRareStat,
  sources: SoftTendencyCombinedSources
): number {
  const constants = sources.constants ?? OPPONENT_RECORD_CONSTANTS;
  if (sources.ctx) {
    return recordPopulationRate(constants, stat, sources.ctx.family, recordCtxKey(sources.ctx));
  }
  const envVal = sources.envelope?.[stat];
  if (fin(envVal) && envVal > 0 && envVal < 1) return envVal;
  if (sources.family) {
    return recordPopulationRate(constants, stat, sources.family, 'any');
  }
  return recordPopulationRate(constants, stat, 'nlh', 'any');
}

/**
 * Build combined fast-stat counts and rare-spot counts from `{ opponentRecord }` (drift-capped at 32 chances)
 * plus current-session `ExploitCounters` / per-Horse participation tallies without double counting.
 */
export function evaluateSoftTendencyRareSpotFromSources(
  stat: SoftTendencyRareStat,
  sources: SoftTendencyCombinedSources,
  priorStrength?: number
): { readonly mixture: SoftTendencyMixture; readonly read: SoftTendencyRareSpotRead } {
  const rec = sources.rec ?? null;
  const pf = sources.pfRead?.x ?? sources.pfRead?.m ?? sources.pfRead?.g ?? null;
  const sc =
    sources.countersFromOneRecord === true && rec ? null : (sources.sessionCounters ?? null);
  const sp = sources.sessionParticipation ?? null;

  const sharedStat = (
    s: SoftTendencyFastStat | SoftTendencyRareStat
  ): { hits: number; opps: number } => {
    const r = rec?.[s];
    if (r && fin(r.mean) && Array.isArray(r.post) && nonNeg(r.post[1]) > 0) {
      const opps = Math.min(SOFT_TENDENCY_SHARED_CAP, nonNeg(r.post[1]));
      return { hits: clamp(r.mean, 0, 1) * opps, opps };
    }
    if (pf) {
      if (s === 'vpip') {
        const opps = Math.min(SOFT_TENDENCY_SHARED_CAP, nonNeg(pf.open) + nonNeg(pf.faced));
        const rawOpps = nonNeg(pf.open) + nonNeg(pf.faced);
        const rawHits = Math.min(
          rawOpps,
          nonNeg(pf.openRaises) + nonNeg(pf.limps) + nonNeg(pf.coldCalls) + nonNeg(pf.reRaises)
        );
        if (rawOpps > 0) return { hits: (rawHits / rawOpps) * opps, opps };
      } else if (s === 'pfr' || s === 'rfi') {
        const rawOpps = nonNeg(pf.open);
        if (rawOpps > 0) {
          const opps = Math.min(SOFT_TENDENCY_SHARED_CAP, rawOpps);
          return { hits: (Math.min(rawOpps, nonNeg(pf.openRaises)) / rawOpps) * opps, opps };
        }
      } else if (s === 'threeBet') {
        const rawOpps = nonNeg(pf.faced);
        if (rawOpps > 0) {
          const opps = Math.min(SOFT_TENDENCY_SHARED_CAP, rawOpps);
          return { hits: (Math.min(rawOpps, nonNeg(pf.reRaises)) / rawOpps) * opps, opps };
        }
      }
    }
    return { hits: 0, opps: 0 };
  };

  const sessionFast = (s: SoftTendencyFastStat): { hits: number; opps: number } => {
    if (s === 'vpip') {
      const co = nonNeg(sc?.hands);
      if (co > 0) return { hits: Math.min(co, nonNeg(sc?.vpip)), opps: co };
      const po = nonNeg(sp?.opps);
      return po > 0 ? { hits: Math.min(po, nonNeg(sp?.vpipHits)), opps: po } : { hits: 0, opps: 0 };
    }
    if (s === 'pfr') {
      const co = nonNeg(sc?.hands);
      if (co > 0) return { hits: Math.min(co, nonNeg(sc?.pfr)), opps: co };
      const po = nonNeg(sp?.opps);
      return po > 0 ? { hits: Math.min(po, nonNeg(sp?.pfrHits)), opps: po } : { hits: 0, opps: 0 };
    }
    if (s === 'rfi') {
      const co = nonNeg(sc?.rfiOpp);
      return co > 0 ? { hits: Math.min(co, nonNeg(sc?.rfi)), opps: co } : { hits: 0, opps: 0 };
    }
    const co = nonNeg(sc?.betCheckedToOpp);
    return co > 0
      ? { hits: Math.min(co, nonNeg(sc?.betCheckedTo)), opps: co }
      : { hits: 0, opps: 0 };
  };

  const sessionRare = (s: SoftTendencyRareStat): { hits: number; opps: number } => {
    if (s === 'threeBet') {
      const co = nonNeg(sc?.threeBetOpp);
      return co > 0 ? { hits: Math.min(co, nonNeg(sc?.threeBet)), opps: co } : { hits: 0, opps: 0 };
    }
    if (s === 'foldTo3Bet') {
      const co = nonNeg(sc?.foldTo3BetOpp);
      const po = nonNeg(sp?.f3bOpps);
      if (co >= po && co > 0) return { hits: Math.min(co, nonNeg(sc?.foldTo3Bet)), opps: co };
      return po > 0 ? { hits: Math.min(po, nonNeg(sp?.f3bFolds)), opps: po } : { hits: 0, opps: 0 };
    }
    if (s === 'foldToBet') {
      const co = nonNeg(sc?.foldToBetOpp);
      return co > 0
        ? { hits: Math.min(co, nonNeg(sc?.foldToBet)), opps: co }
        : { hits: 0, opps: 0 };
    }
    const co = nonNeg(sc?.riverCallOpp);
    return co > 0 ? { hits: Math.min(co, nonNeg(sc?.riverCall)), opps: co } : { hits: 0, opps: 0 };
  };

  const cellOf = (s: SoftTendencyFastStat): SoftStatEvidenceCell => {
    const sh = sharedStat(s);
    const se = sessionFast(s);
    return {
      hits: sh.hits + se.hits,
      opps: sh.opps + se.opps,
      baseline: resolveBaselineOf(s, sources),
    };
  };

  const mixture = softTendencyMixtureOf({
    vpip: cellOf('vpip'),
    pfr: cellOf('pfr'),
    rfi: cellOf('rfi'),
    betCheckedTo: cellOf('betCheckedTo'),
  });

  const shRare = sharedStat(stat);
  const seRare = sessionRare(stat);
  const read = softTendencyRareSpotOf({
    mixture,
    stat,
    baselineRate: resolveBaselineOf(stat, sources),
    ownHits: shRare.hits + seRare.hits,
    ownOpps: shRare.opps + seRare.opps,
    priorStrength,
  });

  return { mixture, read };
}
