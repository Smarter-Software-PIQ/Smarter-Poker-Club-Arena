/**
 * Per-opponent shared-memory multiway field conditioning for cash turn/river facing-bet EV.
 *
 * Reads active overcallers (`callerUserIds`) and players still to act (`behindUserIds`) through
 * `decisionOpponentKnowledge` alone, with zero sample-count steps and zero identity branches.
 * When no HUD packet is installed or every field player sits at the population prior
 * (`tier === 'prior'`), returns `null` so all baseline spots remain byte-identical.
 */
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';

export interface OmahaMultiwayFieldScale {
  /** Multiplier in [0.72, 1.45] on `callerShare` for active overcallers (> 1 wider, < 1 tighter). */
  readonly callerScale: number;
  /** Multiplier in [0.70, 1.40] on `behindContinue` for players still to act (> 1 looser, < 1 tighter). */
  readonly behindScale: number;
}

/** Upper bound on multiway overcaller range-width scale for a loose/sticky overcaller. */
export const OMAHA_MW_SHARED_CALLER_MAX_SCALE = 1.45;
/** Lower bound on multiway overcaller range-width scale for a tight/selective overcaller. */
export const OMAHA_MW_SHARED_CALLER_MIN_SCALE = 0.72;
/** Upper bound on multiway behind-continuation scale for a loose/sticky player behind. */
export const OMAHA_MW_SHARED_BEHIND_MAX_SCALE = 1.4;
/** Lower bound on multiway behind-continuation scale for a tight/folding player behind. */
export const OMAHA_MW_SHARED_BEHIND_MIN_SCALE = 0.7;

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** Deterministic decision timestamp extracted from public action history or fallbackMs. */
export function omahaMultiwayDecisionAtMs(
  actionHistory: ReadonlyArray<{ readonly timestamp?: number }> | null | undefined,
  fallbackMs?: number
): number {
  let latest = 0;
  if (Array.isArray(actionHistory)) {
    for (let i = actionHistory.length - 1; i >= 0; i--) {
      const ts = actionHistory[i]?.timestamp;
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > latest) latest = ts;
    }
  }
  if (latest > 0) return latest;
  return typeof fallbackMs === 'number' && Number.isFinite(fallbackMs) && fallbackMs > 0
    ? fallbackMs
    : 0;
}

/**
 * Continuous looseness/stickiness signal for one field opponent (`0` when unmeasured or at baseline;
 * positive for high-VPIP / low-foldToBet sticky callers; negative for low-VPIP / high-foldToBet nits).
 */
function opponentFieldLoosenessSignal(userId: string, atMs: number): number | null {
  if (typeof userId !== 'string' || userId.length === 0) return null;
  const vpip = decisionOpponentKnowledge(userId, 'omaha.cash.vpip', {
    prior: 0.38,
    atMs,
  });
  const foldToBet = decisionOpponentKnowledge(userId, 'omaha.cash.foldToBet', {
    prior: 0.45,
    atMs,
  });
  const hasVpip = vpip !== null && vpip.tier !== 'prior' && vpip.n > 0;
  const hasFold = foldToBet !== null && foldToBet.tier !== 'prior' && foldToBet.n > 0;
  if (!hasVpip && !hasFold) return null;

  const wVpip = hasVpip ? vpip.n / (vpip.n + 16) : 0;
  const wFold = hasFold ? foldToBet.n / (foldToBet.n + 16) : 0;
  const vpipSignal = hasVpip ? ((vpip.p - 0.38) / 0.38) * wVpip : 0;
  const foldSignal = hasFold ? ((0.45 - foldToBet.p) / 0.45) * wFold : 0;

  if (hasVpip && hasFold) return 0.55 * vpipSignal + 0.45 * foldSignal;
  return hasVpip ? 0.75 * vpipSignal : 0.75 * foldSignal;
}

/**
 * Computes per-opponent multiway field conditioning scales across `callerSeats` and `behindSeats`.
 * Unmeasured seats contribute neutral `1.0` inside the per-group geometric mean so partial table
 * evidence scales smoothly in proportion to the seats actually observed. Returns `null` when both
 * scales equal `1.0`.
 */
export function omahaMultiwayFieldScaleOf(input: {
  readonly callerUserIds: readonly (string | null | undefined)[];
  readonly totalCallers: number;
  readonly behindUserIds: readonly (string | null | undefined)[];
  readonly totalBehind: number;
  readonly atMs: number;
}): OmahaMultiwayFieldScale | null {
  try {
    const atMs = Number.isFinite(input.atMs) ? input.atMs : 0;
    let callerScale = 1;
    if (input.totalCallers > 0 && input.callerUserIds.length > 0) {
      let logSum = 0;
      let anyEvidence = false;
      for (const uid of input.callerUserIds) {
        if (typeof uid !== 'string' || uid.length === 0) continue;
        const sig = opponentFieldLoosenessSignal(uid, atMs);
        if (sig === null) continue;
        const seatScale = clamp(
          1 + 0.65 * sig,
          OMAHA_MW_SHARED_CALLER_MIN_SCALE,
          OMAHA_MW_SHARED_CALLER_MAX_SCALE
        );
        if (Math.abs(seatScale - 1) > 1e-6) {
          logSum += Math.log(seatScale);
          anyEvidence = true;
        }
      }
      if (anyEvidence) {
        callerScale = clamp(
          Math.exp(logSum / Math.max(1, input.totalCallers)),
          OMAHA_MW_SHARED_CALLER_MIN_SCALE,
          OMAHA_MW_SHARED_CALLER_MAX_SCALE
        );
      }
    }

    let behindScale = 1;
    if (input.totalBehind > 0 && input.behindUserIds.length > 0) {
      let logSum = 0;
      let anyEvidence = false;
      for (const uid of input.behindUserIds) {
        if (typeof uid !== 'string' || uid.length === 0) continue;
        const sig = opponentFieldLoosenessSignal(uid, atMs);
        if (sig === null) continue;
        const seatScale = clamp(
          1 + 0.6 * sig,
          OMAHA_MW_SHARED_BEHIND_MIN_SCALE,
          OMAHA_MW_SHARED_BEHIND_MAX_SCALE
        );
        if (Math.abs(seatScale - 1) > 1e-6) {
          logSum += Math.log(seatScale);
          anyEvidence = true;
        }
      }
      if (anyEvidence) {
        behindScale = clamp(
          Math.exp(logSum / Math.max(1, input.totalBehind)),
          OMAHA_MW_SHARED_BEHIND_MIN_SCALE,
          OMAHA_MW_SHARED_BEHIND_MAX_SCALE
        );
      }
    }

    if (Math.abs(callerScale - 1) <= 1e-6 && Math.abs(behindScale - 1) <= 1e-6) {
      return null;
    }
    return Object.freeze({ callerScale, behindScale });
  } catch {
    return null;
  }
}
