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

export interface OmahaSharedAggressorWidth {
  /** Smooth multiplier in [1.0, 2.2] applied to arriving value width when facing an observed wide aggressor. */
  readonly expansion: number;
  /** True when shared-memory evidence establishes a clearly wider-than-baseline aggressor (`expansion >= 1.25`). */
  readonly wide: boolean;
}

const NO_EXPANSION: OmahaSharedAggressorWidth = Object.freeze({ expansion: 1, wide: false });

/** Maximum arriving value-width expansion for an observed wide aggressor. */
export const OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION = 2.2;
/** Maximum bluff-share expansion multiplier for an observed wide aggressor. */
export const OMAHA_SHARED_AGGRESSOR_MAX_BLUFF_MULT = 1.8;
/** Minimum expansion considered a verified wide aggressor for non-nut raise-to-call protection. */
export const OMAHA_SHARED_AGGRESSOR_WIDE_THRESHOLD = 1.25;
/** Full house or better (`category >= 7`) call-floor price ceiling (~2x pot bet = 0.40). */
export const OMAHA_FULL_HOUSE_RAISE_DOWNGRADE_MAX_PRICE = 0.4;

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

/**
 * Computes the continuous shared-memory aggressor width expansion for `bettorUserId` at `atMs`.
 * Always returns `{ expansion: 1, wide: false }` when no HUD packet is present (`tier === 'prior'`
 * or `n === 0`) so unmeasured / synthetic states remain byte-identical.
 */
export function omahaSharedAggressorExpansionOf(
  bettorUserId: string | null | undefined,
  atMs: number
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
    // Moderate betWhenCheckedTo (e.g. 0.25-0.31) must not cancel wide preflop/3-bet aggression;
    // elevated postflop stab/lead frequency only boosts expansion.
    const betCkBoost = hasBetCk ? Math.max(1, betCk.p / 0.3) : 1;

    const rawWidth = hasThreeBet
      ? 0.42 * vpipRatio + 0.43 * pfrRatio + 0.15 * threeBetRatio
      : 0.5 * vpipRatio + 0.5 * pfrRatio;
    const combinedRatio = Math.max(1, rawWidth * (0.9 + 0.1 * betCkBoost));
    const sampleN = Math.min(vpip.n, pfr.n);
    const weight = sampleN / (sampleN + 16);
    const expansion = Math.min(
      OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION,
      1 + (combinedRatio - 1) * weight
    );
    if (!(expansion > 1)) return NO_EXPANSION;
    return {
      expansion,
      wide: expansion >= OMAHA_SHARED_AGGRESSOR_WIDE_THRESHOLD,
    };
  } catch {
    return NO_EXPANSION;
  }
}

/** Smooth bluff-share multiplier in [1.0, 1.8] derived from `aggressorExpansion`. */
export function omahaSharedAggressorBluffMultiplier(
  aggressorExpansion: number | null | undefined
): number {
  if (
    typeof aggressorExpansion !== 'number' ||
    !Number.isFinite(aggressorExpansion) ||
    !(aggressorExpansion > 1)
  ) {
    return 1;
  }
  const exp = Math.min(OMAHA_SHARED_AGGRESSOR_MAX_EXPANSION, aggressorExpansion);
  return Math.min(OMAHA_SHARED_AGGRESSOR_MAX_BLUFF_MULT, 1 + 0.65 * (exp - 1));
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
