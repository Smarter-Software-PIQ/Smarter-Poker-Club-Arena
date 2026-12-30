/**
 * PLO4 / PLO5 deep-stack (`200-800 bb`) OOP 3-bet defense measured-maniac relief.
 *
 * At deep stacks (`200-800 bb`) out of position facing a 3-bet, `HorseOmahaOopReraisedPot.ts`
 * charges the full nit OOP depth-cost surcharge (`RERAISE_CALL_DEPTH_COST.oop = 0.70`), which at
 * `sprAfter = 8..30` drops equity realization to `0.40..0.53` and demands near-AA equity (`>75%`),
 * folding premium double-suited `KKds` (`~55%` equity vs `33.3%` pot odds, Hand #63740547) and
 * top double-suited rundowns against wide 3-bettors. Previously only PLO6 had a wide-3-bettor cap
 * inside `omahaReraisedCallPriced`.
 *
 * Using `decisionOpponentKnowledge` (`omaha.cash.threeBet`, `tier !== 'prior'`) anchored to the
 * equilibrium-calibrated PLO4 (`0.06`) and PLO5 (`0.07`) 3-bet priors (matching
 * `HorseOmahaSharedAggressorWidth.ts` rather than fitting to an exploitable loose field), whenever
 * the 3-bettor's shared posterior 3-bet rate is `>= 1.6x` prior, this module proportionally
 * discounts the OOP depth-cost surcharge down to `45%` of the full nit surcharge
 * (`0.45 * 0.70 = 0.315`), while preserving `100%` (`scale = 1.0`) of deep-stack protection
 * against nits, regulars (`< 1.6x` prior), and unknown `'prior'` opponents.
 *
 * Strictly scoped to PLO4 and PLO5 cash high-only (`0` effect on PLO6, NLH, Hi-Lo, or tournaments).
 * Pure, deterministic, identity-blind, zero `fastRandom()`, zero `Math.random()`, zero `Date.now()`.
 */
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';

/** Equilibrium-anchored PLO4 cash 3-bet baseline prior (`6.0%`). */
export const OMAHA_OOP_THREE_BET_PLO4_PRIOR = 0.06;
/** Equilibrium-anchored PLO5 cash 3-bet baseline prior (`7.0%`, matching `HorseOmahaSharedAggressorWidth`). */
export const OMAHA_OOP_THREE_BET_PLO5_PRIOR = 0.07;
/** Minimum multiple (`1.6x` baseline prior) of shared `threeBet` rate before OOP depth relief engages. */
export const OMAHA_OOP_THREE_BET_RELIEF_RATIO_MIN = 1.6;
/** Multiple (`2.4x` baseline prior) at which OOP depth-cost relief reaches its `45%` floor. */
export const OMAHA_OOP_THREE_BET_RELIEF_RATIO_FULL = 2.4;
/** Floor multiplier (`45%` of full nit OOP depth-cost surcharge `0.70` -> `0.315`) against maniac 3-bettors. */
export const OMAHA_OOP_THREE_BET_MIN_DEPTH_COST_SCALE = 0.45;

export interface OmahaOopThreeBetDepthRelief {
  /** Multiplier in `[0.45, 1.0]` applied to `RERAISE_CALL_DEPTH_COST.oop` and `OOP_REALIZATION_MARGIN`. */
  readonly oopDepthCostScale: number;
  /** Shared posterior `threeBet` rate when relief is active, else `null`. */
  readonly sharedThreeBetRate: number | null;
  /** Effective shared opportunity sample when relief is active, else `0`. */
  readonly sharedOpportunities: number;
  /** True iff `tier !== 'prior'` and `p >= 1.6 * prior` in PLO4/PLO5 cash. */
  readonly active: boolean;
}

const INACTIVE_RELIEF: OmahaOopThreeBetDepthRelief = Object.freeze({
  oopDepthCostScale: 1,
  sharedThreeBetRate: null,
  sharedOpportunities: 0,
  active: false,
});

/**
 * Computes proportional OOP depth-cost surcharge relief for PLO4/PLO5 cash preflop 3-bet defense
 * strictly through `decisionOpponentKnowledge` (`omaha.cash.threeBet`).
 * Returns `oopDepthCostScale === 1` (`0` bytes of behavior change) at `'prior'` tier, against
 * nits/regulars (`< 1.6x` prior), or outside PLO4/PLO5.
 */
export function computeOmahaOopThreeBetDepthRelief(
  raiserUserId: string | null | undefined,
  variant: string,
  atMs: number
): OmahaOopThreeBetDepthRelief {
  if (typeof raiserUserId !== 'string' || raiserUserId.length === 0) return INACTIVE_RELIEF;
  const v = variant.toLowerCase();
  if (v !== 'plo4' && v !== 'plo5') return INACTIVE_RELIEF;
  try {
    const prior = v === 'plo4' ? OMAHA_OOP_THREE_BET_PLO4_PRIOR : OMAHA_OOP_THREE_BET_PLO5_PRIOR;
    const kn = decisionOpponentKnowledge(raiserUserId, 'omaha.cash.threeBet', {
      prior,
      atMs,
    });
    if (!kn || kn.tier === 'prior' || !(kn.n > 0)) return INACTIVE_RELIEF;

    const ratio = kn.p / prior;
    if (ratio < OMAHA_OOP_THREE_BET_RELIEF_RATIO_MIN) return INACTIVE_RELIEF;

    const span = OMAHA_OOP_THREE_BET_RELIEF_RATIO_FULL - OMAHA_OOP_THREE_BET_RELIEF_RATIO_MIN;
    const progress = Math.min(
      1,
      Math.max(0, (ratio - OMAHA_OOP_THREE_BET_RELIEF_RATIO_MIN) / span)
    );
    const scale = 1 - Math.sqrt(progress) * (1 - OMAHA_OOP_THREE_BET_MIN_DEPTH_COST_SCALE);

    return {
      oopDepthCostScale: Math.max(OMAHA_OOP_THREE_BET_MIN_DEPTH_COST_SCALE, Math.min(1, scale)),
      sharedThreeBetRate: kn.p,
      sharedOpportunities: kn.n,
      active: true,
    };
  } catch {
    return INACTIVE_RELIEF;
  }
}
