/**
 * Shared-memory aggressor width expansion and non-nut raise call floor for PLO4/PLO5.
 *
 * Reads the bettor's lifetime/recent/session profile through `decisionOpponentKnowledge`
 * (the shared opponent read, never `HorseMind.*` directly and never a hand-count floor).
 * When no HUD packet is installed or the opponent is at or below baseline (`tier === 'prior'`
 * or `n === 0`), the expansion factor is identically `1.0` (`wide === false`).
 */
import type { SeatPlayer } from '../types.js';
import { omahaNutStatus } from './HorseEval.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { v81StreetWager } from './HorseOmahaBigBetCalls.js';
import type { OmahaRaiseNeedsNutsScope } from './HorseOmahaTurnRiverRaiseNeedsNuts.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import { isW4cLifetimeHudActive } from './HorseSmallProbeValueRaise.js';

export interface OmahaSharedAggressorWidth {
  /** Smooth bidirectional multiplier in [0.62, 2.2] applied to arriving value width (1.0 at population baseline). */
  readonly expansion: number;
  /** True when shared-memory evidence establishes a clearly wider-than-baseline aggressor (`expansion >= 1.25`). */
  readonly wide: boolean;
}

const NO_EXPANSION: OmahaSharedAggressorWidth = Object.freeze({
  expansion: 1,
  wide: false,
});

/** Maximum arriving value-width expansion for an observed wide aggressor. */
export const OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION = 2.2;
/** Minimum arriving value-width contraction for an observed selective / passive-until-strong bettor. */
export const OMAHA_SHARED_AGGRESSOR_MIN_EXPANSION = 0.62;
/** Maximum bluff-share expansion multiplier for an observed wide aggressor. */
export const OMAHA_SHARED_AGGRESSOR_MAX_BLUFF_MULT = 1.8;
/** Minimum bluff-share contraction multiplier for an observed selective / low-aggression bettor. */
export const OMAHA_SHARED_AGGRESSOR_MIN_BLUFF_MULT = 0.5;
/** Minimum expansion considered a verified wide aggressor for non-nut raise-to-call protection. */
export const OMAHA_SHARED_AGGRESSOR_WIDE_THRESHOLD = 1.25;
/** Maximum expansion considered a verified selective / value-heavy bettor. */
export const OMAHA_SHARED_AGGRESSOR_SELECTIVE_THRESHOLD = 0.86;
/** Full house or better (`category >= 7`) call-floor price ceiling (~2x pot bet = 0.40). */
export const OMAHA_FULL_HOUSE_RAISE_DOWNGRADE_MAX_PRICE = 0.4;
/** Minimum VPIP - PFR spread (`>= 0.35`) classifying a high-VPIP caller as preflop-passive. */
export const OMAHA_PASSIVE_CALLER_MIN_VPIP_PFR_GAP = 0.35;
/** Maximum `betWhenCheckedTo` rate (`<= 0.38`) confirming a loose-passive caller rarely stabs air. */
export const OMAHA_PASSIVE_CALLER_MAX_BET_CHECKED_TO = 0.38;
/** Minimum bet-to-pot fraction (`>= 0.60`) where a loose-passive caller's sudden big bet contracts bluff width. */
export const OMAHA_PASSIVE_CALLER_BIG_BET_FRAC = 0.6;
/** Floor (`0.68`) on loose-passive caller big-bet/raise width contraction. */
export const OMAHA_PASSIVE_CALLER_MIN_CONTRACTION = 0.68;
/** Ceiling (`0.90`) on loose-passive caller big-bet/raise width contraction. */
export const OMAHA_PASSIVE_CALLER_MAX_CONTRACTION = 0.9;
/** Baseline PFR shrinkage prior (`0.18`) for PLO4/PLO5 cash shared-memory opener profiling. */
export const OMAHA_SHARED_PF_PFR_PRIOR_CASH = 0.18;
/** Baseline PFR shrinkage prior (`0.19`) for PLO4/PLO5 tournament shared-memory opener profiling. */
export const OMAHA_SHARED_PF_PFR_PRIOR_TOURNEY = 0.19;
/** Baseline PFR shrinkage prior (`0.22`) for PLO6 cash shared-memory opener profiling. */
export const OMAHA_SHARED_PF_PFR_PRIOR_PLO6_CASH = 0.22;
/** Baseline PFR shrinkage prior (`0.20`) for PLO6 tournament shared-memory opener profiling. */
export const OMAHA_SHARED_PF_PFR_PRIOR_PLO6_TOURNEY = 0.2;
/** Baseline VPIP shrinkage prior (`0.38`) for PLO4/PLO5 shared-memory limper/opener profiling. */
export const OMAHA_SHARED_PF_VPIP_PRIOR_PLO45 = 0.38;
/** Baseline VPIP shrinkage prior (`0.56`) for PLO6 cash shared-memory limper/opener profiling. */
export const OMAHA_SHARED_PF_VPIP_PRIOR_PLO6_CASH = 0.56;
/** Baseline VPIP shrinkage prior (`0.52`) for PLO6 tournament shared-memory limper/opener profiling. */
export const OMAHA_SHARED_PF_VPIP_PRIOR_PLO6_TOURNEY = 0.52;
/** Maximum PFR ratio (`0.62` of prior) classifying an opener's raising range as selective/passive-until-strong. */
export const OMAHA_SHARED_PF_TIGHT_PFR_SHARE = 0.62;
/** Minimum PFR multiplier (`1.90` of prior) classifying an opener's raising range as credibly wide/maniac. */
export const OMAHA_SHARED_PF_WIDE_PFR_MULT = 1.9;
/** Minimum credible z-score (`1.75`) required before shared-memory tight opener or limper iso engages. */
export const OMAHA_SHARED_PF_MIN_Z = 1.75;
/** Minimum credible z-score (`1.90`) required before shared-memory wide opener defense engages. */
export const OMAHA_SHARED_PF_WIDE_MIN_Z = 1.9;
/** Minimum effective stack (`12` bb) above push/fold where tight opener call tightening applies. */
export const OMAHA_SHARED_PF_MIN_EFF_BB = 12;
/** Minimum preflop call-bar bump (`0.03`) against a selective low-PFR Omaha opener. */
export const OMAHA_SHARED_PF_TIGHT_MIN_CALL_BUMP = 0.03;
/** Maximum preflop call-bar bump (`0.09`) against an extreme low-PFR Omaha opener. */
export const OMAHA_SHARED_PF_TIGHT_MAX_CALL_BUMP = 0.09;
/** Minimum `VPIP - PFR` passive gap (`0.30`) classifying a high-VPIP Omaha limper for wider IP isolation. */
export const OMAHA_SHARED_PF_LIMP_MIN_GAP = 0.3;
/** Maximum isolation bar reduction (`0.07`) against a verified loose-passive Omaha limper. */
export const OMAHA_SHARED_PF_LIMP_MAX_ISO_WIDEN = 0.07;

export interface OmahaSharedAggressorSpotOpts {
  readonly potFrac?: number;
  readonly isRaise?: boolean;
}

/** Deterministic decision timestamp extracted from actionHistory or fallbackMs (never Date.now()). */
export function omahaDecisionTimestampOf(
  gs: Pick<HorseGameStateV2, 'actionHistory'>,
  fallbackMs?: number
): number {
  const hist = gs.actionHistory;
  let latest = 0;
  if (Array.isArray(hist)) {
    for (let i = hist.length - 1; i >= 0; i--) {
      const ts = hist[i]?.timestamp;
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > latest) latest = ts;
    }
  }
  if (latest > 0) return latest;
  return typeof fallbackMs === 'number' && Number.isFinite(fallbackMs) && fallbackMs > 0
    ? fallbackMs
    : 0;
}

/**
 * Returns the bettor's `user_id` on `street` using public action history (`v81StreetWager`),
 * or null if unavailable.
 */
export function omahaBettorUserIdOf(
  gs: Pick<HorseGameStateV2, 'players' | 'actionHistory' | 'pot'>,
  street: unknown
): string | null {
  try {
    const st = String(street ?? '');
    if (st !== 'turn' && st !== 'river') return null;
    const bets = new Map((gs.players ?? []).map((p) => [p.seat, p.bet]));
    const faced = v81StreetWager(gs.actionHistory, st, bets, gs.pot);
    if (!faced) return null;
    const bettor = (gs.players ?? []).find((p) => p.seat === faced.bettorSeat);
    return typeof bettor?.user_id === 'string' && bettor.user_id.length > 0 ? bettor.user_id : null;
  } catch {
    return null;
  }
}

/** True when shared-memory evidence establishes a selective / value-dense bettor (`expansion <= 0.86`). */
export function omahaSharedAggressorIsSelective(
  widthOrExpansion: OmahaSharedAggressorWidth | number | null | undefined
): boolean {
  const exp =
    typeof widthOrExpansion === 'number'
      ? widthOrExpansion
      : typeof widthOrExpansion?.expansion === 'number'
        ? widthOrExpansion.expansion
        : 1;
  return Number.isFinite(exp) && exp > 0 && exp <= OMAHA_SHARED_AGGRESSOR_SELECTIVE_THRESHOLD;
}

/**
 * Computes the continuous bidirectional shared-memory + live-session aggressor width factor
 * for `bettorUserId` at `atMs`.
 * Always returns `{ expansion: 1, wide: false }` when no evidence is present
 * (`tier === 'prior'` or `n === 0`) so unmeasured / synthetic states remain byte-identical.
 */
export function omahaSharedAggressorExpansionOf(
  bettorUserId: string | null | undefined,
  atMs: number,
  spotOpts?: OmahaSharedAggressorSpotOpts
): OmahaSharedAggressorWidth {
  if (typeof bettorUserId !== 'string' || bettorUserId.length === 0) return NO_EXPANSION;
  try {
    const vpip = decisionOpponentKnowledge(bettorUserId, 'omaha.cash.vpip', {
      prior: 0.38,
      atMs,
    });
    const pfr = decisionOpponentKnowledge(bettorUserId, 'omaha.cash.preflopRaise', {
      prior: 0.18,
      atMs,
    });
    const threeBet = decisionOpponentKnowledge(bettorUserId, 'omaha.cash.threeBet', {
      prior: 0.07,
      atMs,
    });
    const betCk = decisionOpponentKnowledge(bettorUserId, 'omaha.cash.betWhenCheckedTo', {
      prior: 0.3,
      atMs,
    });

    if (
      !vpip ||
      !pfr ||
      vpip.tier === 'prior' ||
      pfr.tier === 'prior' ||
      !(vpip.n > 0) ||
      !(pfr.n > 0)
    ) {
      return NO_EXPANSION;
    }

    const vpipRatio = vpip.p / 0.38;
    const pfrRatio = pfr.p / 0.18;
    const hasThreeBet = threeBet !== null && threeBet.tier !== 'prior' && threeBet.n > 0;
    const threeBetRatio = hasThreeBet ? Math.min(3.5, threeBet.p / 0.07) : 1;
    const hasBetCk = betCk !== null && betCk.tier !== 'prior' && betCk.n > 0;
    const betCkRatio = hasBetCk ? betCk.p / 0.3 : 1;
    const betCkRate = hasBetCk ? betCk!.p : 0.3;

    const sampleN = Math.min(vpip.n, pfr.n);
    const weight = sampleN / (sampleN + 16);

    // High-VPIP loose-passive calling station (e.g. 85%/22%, 78%/6%, 67%/0% with betWhenCheckedTo <= 0.38):
    // wide VPIP limp/call frequency must NEVER inflate rawWide > 1 into a maniac bluff read, and on
    // large bets (potFrac >= 0.60) or raises his sudden aggression contracts bluff width into [0.68, 0.90].
    const w8eActive = isW4cLifetimeHudActive() || spotOpts !== undefined;
    const isLoosePassiveStation =
      w8eActive &&
      vpip.p - pfr.p >= OMAHA_PASSIVE_CALLER_MIN_VPIP_PFR_GAP &&
      betCkRate <= OMAHA_PASSIVE_CALLER_MAX_BET_CHECKED_TO &&
      (!hasThreeBet || threeBet!.p <= 0.1);
    if (isLoosePassiveStation) {
      const qualifiesBigWager =
        spotOpts === undefined ||
        spotOpts.isRaise === true ||
        (typeof spotOpts.potFrac === 'number' &&
          spotOpts.potFrac >= OMAHA_PASSIVE_CALLER_BIG_BET_FRAC);
      if (!qualifiesBigWager) return NO_EXPANSION;
      const gapExcess = Math.min(
        0.45,
        Math.max(0, vpip.p - pfr.p - OMAHA_PASSIVE_CALLER_MIN_VPIP_PFR_GAP)
      );
      const betCkTightness = Math.max(
        0,
        (OMAHA_PASSIVE_CALLER_MAX_BET_CHECKED_TO - betCkRate) /
          OMAHA_PASSIVE_CALLER_MAX_BET_CHECKED_TO
      );
      const targetContraction =
        OMAHA_PASSIVE_CALLER_MAX_CONTRACTION -
        Math.min(0.22, 0.35 * gapExcess + 0.1 * betCkTightness);
      const rawExpansion = 1 - (1 - targetContraction) * weight;
      const expansion = Math.max(
        OMAHA_PASSIVE_CALLER_MIN_CONTRACTION,
        Math.min(OMAHA_PASSIVE_CALLER_MAX_CONTRACTION, rawExpansion)
      );
      return {
        expansion,
        wide: false,
      };
    }

    const rawWide = hasThreeBet
      ? 0.42 * vpipRatio + 0.43 * pfrRatio + 0.15 * threeBetRatio
      : 0.5 * vpipRatio + 0.5 * pfrRatio;

    if (rawWide > 1) {
      // Moderate betWhenCheckedTo (e.g. 0.25-0.31) must not cancel wide preflop/3-bet aggression;
      // elevated postflop stab/lead frequency only boosts expansion.
      const betCkBoost = Math.max(1, betCkRatio);
      const combinedWide = Math.max(1, rawWide * (0.9 + 0.1 * betCkBoost));
      const expansion = Math.min(
        OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION,
        1 + (combinedWide - 1) * weight
      );
      if (!(expansion > 1 + 1e-9)) return NO_EXPANSION;
      return {
        expansion,
        wide: expansion >= OMAHA_SHARED_AGGRESSOR_WIDE_THRESHOLD,
      };
    }

    // Selective / passive-until-strong profile (e.g. moderate VPIP caller who rarely raises or
    // 3-bets and rarely stabs when checked to): his postflop bets and raises represent a tighter,
    // more value-dense range than the pooled population prior, never a maniac bluff frequency.
    const aggrIndex = hasThreeBet
      ? 0.55 * pfrRatio + 0.25 * threeBetRatio + 0.2 * Math.min(1, betCkRatio)
      : 0.72 * pfrRatio + 0.28 * Math.min(1, betCkRatio);
    // High-VPIP loose players (>= 55% VPIP) are not contracted below 1.0 even if preflop-passive.
    if (aggrIndex >= 1 - 1e-9 || vpip.p >= 0.55) return NO_EXPANSION;
    const vpipTaper = vpip.p <= 0.45 ? 1 : (0.55 - vpip.p) / 0.1;
    const contraction = 1 - (1 - aggrIndex) * weight * vpipTaper;
    const expansion = Math.max(OMAHA_SHARED_AGGRESSOR_MIN_EXPANSION, contraction);
    if (!(expansion < 1 - 1e-9)) return NO_EXPANSION;
    return {
      expansion,
      wide: false,
    };
  } catch {
    return NO_EXPANSION;
  }
}

/** Smooth bidirectional bluff-share multiplier in [0.50, 1.80] derived from `aggressorExpansion`. */
export function omahaSharedAggressorBluffMultiplier(
  aggressorExpansion: number | null | undefined
): number {
  if (
    typeof aggressorExpansion !== 'number' ||
    !Number.isFinite(aggressorExpansion) ||
    Math.abs(aggressorExpansion - 1) <= 1e-9 ||
    aggressorExpansion <= 0
  ) {
    return 1;
  }
  if (aggressorExpansion > 1) {
    const exp = Math.min(OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION, aggressorExpansion);
    return Math.min(OMAHA_SHARED_AGGRESSOR_MAX_BLUFF_MULT, 1 + 0.65 * (exp - 1));
  }
  const exp = Math.max(OMAHA_SHARED_AGGRESSOR_MIN_EXPANSION, aggressorExpansion);
  return Math.max(OMAHA_SHARED_AGGRESSOR_MIN_BLUFF_MULT, 1 - 1.15 * (1 - exp));
}

/**
 * Fix A call floor when `omahaTurnRiverRaiseNeedsNutsRule` strips a non-nut turn/river raise:
 * returns true (downgrade to `call` rather than `fold`) when either:
 *   (i) Horse holds a full house or better (`category >= 7`) facing at most ~2x pot (`price <= 0.40`), OR
 *  (ii) the bettor has a verified wide shared-memory profile (`wide === true`) and the stripped
 *       raise/all-in was a committed value hand (`category >= 6`, flush or full house+).
 */
export function omahaRaiseNeedsNutsWideOrBoatCall(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  scope: OmahaRaiseNeedsNutsScope,
  bettorUserId: string | null | undefined,
  atMs: number
): boolean {
  try {
    const hole = player.cards ?? [];
    const board = gs.communityCards ?? [];
    if (hole.length < 2 || board.length < 4) return false;
    const madeCategory = omahaNutStatus(hole, board).category;
    if (madeCategory < 6) return false;
    const potAfterCall =
      scope.potAfterCall > 0 ? scope.potAfterCall : Math.max(0, Number(gs.pot) || 0) + scope.toCall;
    const price = potAfterCall > 0 ? scope.paid / potAfterCall : 1;
    if (madeCategory >= 7 && price <= OMAHA_FULL_HOUSE_RAISE_DOWNGRADE_MAX_PRICE + 1e-9) {
      return true;
    }
    if (omahaSharedAggressorExpansionOf(bettorUserId, atMs).wide) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export type OmahaSharedPreflopOpenerProfile =
  | {
      readonly kind: 'tight';
      readonly raiseWidth: number;
      readonly threeBetShare: number;
      readonly callBump: number;
      readonly noBluffThreeBet: true;
    }
  | {
      readonly kind: 'wide';
      readonly raiseWidth: number;
      readonly threeBetShare: number;
      readonly flatShare: number;
      readonly bbFlatShare: number;
      readonly noBluffThreeBet: boolean;
    };

export interface OmahaSharedPreflopOpenerOpts {
  readonly mode: 'cash' | 'tournament';
  readonly holeCount: number;
  readonly effectiveStackBB: number;
  readonly bountyActive: boolean;
}

/**
 * Hand-1 shared-memory preflop opener profile for PLO4, PLO5, and PLO6 across cash and tournaments.
 * Uses `decisionOpponentKnowledge` (`preflopRaise` and `vpip`) so Horses differentiate a passive
 * `6%` PFR raiser (even when his VPIP is `66%` from limping/calling!) from a `60%` PFR maniac
 * immediately on hand 1 without waiting for per-Horse `HorseMind` sample accumulation.
 * Returns `null` whenever no shared record is installed (`tier === 'prior'`).
 */
export function omahaSharedPreflopOpenerProfile(
  raiserUserId: string | null | undefined,
  atMs: number,
  opts: OmahaSharedPreflopOpenerOpts
): OmahaSharedPreflopOpenerProfile | null {
  if (typeof raiserUserId !== 'string' || raiserUserId.length === 0) return null;
  try {
    const isPlo6 = opts.holeCount >= 6;
    const isTourney = opts.mode === 'tournament';
    const pfrPrior = isPlo6
      ? isTourney
        ? OMAHA_SHARED_PF_PFR_PRIOR_PLO6_TOURNEY
        : OMAHA_SHARED_PF_PFR_PRIOR_PLO6_CASH
      : isTourney
        ? OMAHA_SHARED_PF_PFR_PRIOR_TOURNEY
        : OMAHA_SHARED_PF_PFR_PRIOR_CASH;
    const vpipPrior = isPlo6
      ? isTourney
        ? OMAHA_SHARED_PF_VPIP_PRIOR_PLO6_TOURNEY
        : OMAHA_SHARED_PF_VPIP_PRIOR_PLO6_CASH
      : OMAHA_SHARED_PF_VPIP_PRIOR_PLO45;
    const pfrStat = isTourney ? 'omaha.tournament.preflopRaise' : 'omaha.cash.preflopRaise';
    const vpipStat = isTourney ? 'omaha.tournament.vpip' : 'omaha.cash.vpip';

    const pfr = decisionOpponentKnowledge(raiserUserId, pfrStat, { prior: pfrPrior, atMs });
    if (!pfr || pfr.tier === 'prior' || !(pfr.n > 0)) return null;
    const vpip = decisionOpponentKnowledge(raiserUserId, vpipStat, { prior: vpipPrior, atMs });
    const se = Math.max(0.015, pfr.se);

    // 1. Selective / low-PFR opener (including high-VPIP loose-passive limpers who only raise premiums):
    if (
      !opts.bountyActive &&
      opts.effectiveStackBB > OMAHA_SHARED_PF_MIN_EFF_BB &&
      pfr.p <= pfrPrior * OMAHA_SHARED_PF_TIGHT_PFR_SHARE &&
      (pfrPrior - pfr.p) / se >= OMAHA_SHARED_PF_MIN_Z
    ) {
      const raiseWidth = Math.max(0.04, Math.min(0.14, pfr.p));
      const rawBump = (pfrPrior * 0.75 - raiseWidth) * 0.75;
      const callBump = Math.max(
        OMAHA_SHARED_PF_TIGHT_MIN_CALL_BUMP,
        Math.min(OMAHA_SHARED_PF_TIGHT_MAX_CALL_BUMP, rawBump)
      );
      return {
        kind: 'tight',
        raiseWidth,
        threeBetShare: 0.3 * raiseWidth,
        callBump,
        noBluffThreeBet: true,
      };
    }

    // 2. Wide / maniac opener (e.g. 59%–62% PFR):
    if (
      pfr.p >= pfrPrior * OMAHA_SHARED_PF_WIDE_PFR_MULT &&
      (pfr.p - pfrPrior) / se >= OMAHA_SHARED_PF_WIDE_MIN_Z
    ) {
      const raiseWidth = Math.max(0.34, Math.min(0.85, pfr.p));
      const vpipRate = vpip && vpip.tier !== 'prior' && vpip.n > 0 ? vpip.p : vpipPrior;
      return {
        kind: 'wide',
        raiseWidth,
        threeBetShare: 0.3 * raiseWidth,
        flatShare: 0.7 * raiseWidth,
        bbFlatShare: 0.85 * raiseWidth,
        noBluffThreeBet: vpipRate >= 0.65 || pfr.p >= 0.45,
      };
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Hand-1 shared-memory isolation bar reduction against a verified loose-passive Omaha limper
 * (`VPIP - PFR >= 0.30` and `VPIP` credibly above baseline) across PLO4, PLO5, and PLO6
 * in cash and tournaments. Returns `0` when no shared record is installed (`tier === 'prior'`).
 */
export function omahaSharedLimperIsoWidenOf(
  limperUserId: string | null | undefined,
  atMs: number,
  opts: { readonly mode: 'cash' | 'tournament'; readonly holeCount: number }
): number {
  if (typeof limperUserId !== 'string' || limperUserId.length === 0) return 0;
  try {
    const isPlo6 = opts.holeCount >= 6;
    const isTourney = opts.mode === 'tournament';
    const vpipPrior = isPlo6
      ? isTourney
        ? OMAHA_SHARED_PF_VPIP_PRIOR_PLO6_TOURNEY
        : OMAHA_SHARED_PF_VPIP_PRIOR_PLO6_CASH
      : OMAHA_SHARED_PF_VPIP_PRIOR_PLO45;
    const pfrPrior = isPlo6
      ? isTourney
        ? OMAHA_SHARED_PF_PFR_PRIOR_PLO6_TOURNEY
        : OMAHA_SHARED_PF_PFR_PRIOR_PLO6_CASH
      : isTourney
        ? OMAHA_SHARED_PF_PFR_PRIOR_TOURNEY
        : OMAHA_SHARED_PF_PFR_PRIOR_CASH;
    const vpipStat = isTourney ? 'omaha.tournament.vpip' : 'omaha.cash.vpip';
    const pfrStat = isTourney ? 'omaha.tournament.preflopRaise' : 'omaha.cash.preflopRaise';

    const vpip = decisionOpponentKnowledge(limperUserId, vpipStat, { prior: vpipPrior, atMs });
    if (!vpip || vpip.tier === 'prior' || !(vpip.n > 0)) return 0;
    const pfr = decisionOpponentKnowledge(limperUserId, pfrStat, { prior: pfrPrior, atMs });
    const pfrRate = pfr && pfr.tier !== 'prior' && pfr.n > 0 ? pfr.p : pfrPrior;
    const se = Math.max(0.02, vpip.se);
    const limpShare = Math.max(0, vpip.p - pfrRate);
    const limpPrior = Math.max(0.15, vpipPrior - pfrPrior);
    if (
      limpShare >= OMAHA_SHARED_PF_LIMP_MIN_GAP &&
      (limpShare - limpPrior) / se >= OMAHA_SHARED_PF_MIN_Z
    ) {
      const rawWiden = (limpShare - limpPrior - 0.06) * 0.25;
      return Math.max(0.02, Math.min(OMAHA_SHARED_PF_LIMP_MAX_ISO_WIDEN, rawWiden));
    }
    return 0;
  } catch {
    return 0;
  }
}
