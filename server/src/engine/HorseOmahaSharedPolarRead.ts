/**
 * SHARED-MEMORY POLAR AGGRESSOR READ FOR OMAHA CASH (2026-12-30, PLO-OWNER lead-29).
 *
 * Reads ONLY through the shared opponent read (`decisionOpponentKnowledge`), never through direct
 * `HorseMind` accessors and with no step-function hand-count floor. Returns inactive when the
 * installed packet carries no prior-exceeding evidence (`tier === 'prior'`), keeping synthetic
 * unit tests and unknown-opponent baselines 100% unchanged.
 */
import {
  decisionOpponentKnowledge,
  type DecisionOpponentKnowledge,
} from './opponentKnowledge/decisionOpponentKnowledge.js';

export const OMAHA_SHARED_POLAR_PRIORS = Object.freeze({
  vpip: 0.38,
  preflopRaise: 0.18,
  threeBet: 0.07,
  betWhenCheckedTo: 0.3,
});

export interface OmahaSharedPolarAggressorRead {
  readonly active: boolean;
  readonly width: number | null;
  readonly polarCredit: number;
  readonly betWhenCheckedTo: number;
  readonly zVpip: number;
  readonly zPfr: number;
  readonly zThreeBet: number;
}

export const INACTIVE_OMAHA_SHARED_POLAR_READ: OmahaSharedPolarAggressorRead = Object.freeze({
  active: false,
  width: null,
  polarCredit: 0,
  betWhenCheckedTo: OMAHA_SHARED_POLAR_PRIORS.betWhenCheckedTo,
  zVpip: 0,
  zPfr: 0,
  zThreeBet: 0,
});

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

const zScore = (read: DecisionOpponentKnowledge, prior: number): number =>
  (read.p - prior) / Math.max(0.01, read.se);

/**
 * Evaluates whether `opponentId` is a statistically verified shared-memory wide preflop aggressor
 * in Omaha cash using continuous posterior z-scores from `decisionOpponentKnowledge`.
 */
export function omahaSharedPolarAggressor(
  opponentId: string,
  atMs: number
): OmahaSharedPolarAggressorRead {
  try {
    if (typeof opponentId !== 'string' || opponentId.length === 0) {
      return INACTIVE_OMAHA_SHARED_POLAR_READ;
    }
    const safeAtMs = typeof atMs === 'number' && Number.isFinite(atMs) && atMs > 0 ? atMs : 0;
    const vpip = decisionOpponentKnowledge(opponentId, 'omaha.cash.vpip', {
      prior: OMAHA_SHARED_POLAR_PRIORS.vpip,
      atMs: safeAtMs,
    });
    const pfr = decisionOpponentKnowledge(opponentId, 'omaha.cash.preflopRaise', {
      prior: OMAHA_SHARED_POLAR_PRIORS.preflopRaise,
      atMs: safeAtMs,
    });
    const threeBet = decisionOpponentKnowledge(opponentId, 'omaha.cash.threeBet', {
      prior: OMAHA_SHARED_POLAR_PRIORS.threeBet,
      atMs: safeAtMs,
    });
    const bet = decisionOpponentKnowledge(opponentId, 'omaha.cash.betWhenCheckedTo', {
      prior: OMAHA_SHARED_POLAR_PRIORS.betWhenCheckedTo,
      atMs: safeAtMs,
    });
    if (!vpip || !pfr || !threeBet || !bet) {
      return INACTIVE_OMAHA_SHARED_POLAR_READ;
    }
    if (vpip.tier === 'prior' && pfr.tier === 'prior' && threeBet.tier === 'prior') {
      return INACTIVE_OMAHA_SHARED_POLAR_READ;
    }
    const zVpip = zScore(vpip, OMAHA_SHARED_POLAR_PRIORS.vpip);
    const zPfr = zScore(pfr, OMAHA_SHARED_POLAR_PRIORS.preflopRaise);
    const zThreeBet = zScore(threeBet, OMAHA_SHARED_POLAR_PRIORS.threeBet);
    const pfrQualifies = pfr.tier !== 'prior' && zPfr >= 2.5;
    const vpipThreeBetQualifies =
      vpip.tier !== 'prior' && threeBet.tier !== 'prior' && zVpip >= 2.5 && zThreeBet >= 2.0;
    if (!pfrQualifies && !vpipThreeBetQualifies) {
      return INACTIVE_OMAHA_SHARED_POLAR_READ;
    }
    const effectiveZ = Math.max(
      pfrQualifies ? zPfr : 0,
      vpipThreeBetQualifies ? Math.min(zVpip, zThreeBet + 0.5) : 0,
      threeBet.tier !== 'prior' ? zThreeBet : 0
    );
    const polarCredit = clamp((effectiveZ - 2.0) / 3.0, 0.05, 1);
    const width = clamp(0.5 * vpip.p + 0.5 * pfr.p, 0.45, 0.92);
    return Object.freeze({
      active: true,
      width,
      polarCredit,
      betWhenCheckedTo: bet.p,
      zVpip,
      zPfr,
      zThreeBet,
    });
  } catch {
    return INACTIVE_OMAHA_SHARED_POLAR_READ;
  }
}
