/**
 * ORGANIC LATE-TAIL ADD-ON PACING (Dan, 2026-12-27).
 *
 * When every eligible Horse is drained at full database speed at the start of
 * the add-on break, a typical 200-horse field finishes in ~25 seconds and the
 * live add-on counter freezes for the entire last 30 seconds of the break.
 *
 * Pure module: no clock, no IO, no Math.random. Deterministic per
 * (tournamentId, horseId) via shHash so every tournament gets an organic-looking
 * 10-15 Horse late tail spread across the final 30 seconds of the add-on window,
 * with a couple landing in the final 2-7 seconds before time runs out, and zero
 * added delay if the main wave already ran into the final seconds.
 */

import { shHash } from '../services/StableHand.js';

/** Minimum Horses held for the last-30s organic tail on normal-sized fields. */
export const ADD_ON_LATE_TAIL_MIN_COUNT = 10;
/** Maximum Horses held for the last-30s organic tail on normal-sized fields. */
export const ADD_ON_LATE_TAIL_MAX_COUNT = 15;
/** Length of the late add-on tail window at the end of the add-on break. */
export const ADD_ON_LATE_TAIL_WINDOW_MS = 30_000;
/** Final seconds reserved for the last couple of buzzer-beater add-ons. */
export const ADD_ON_LATE_TAIL_FINAL_ZONE_MS = 7_000;
/** Safety buffer before addon_period_ends_at so late purchases land before 0:00. */
export const ADD_ON_LATE_TAIL_SAFETY_MARGIN_MS = 2_000;
/** Number of Horses explicitly placed in the final 2-7 seconds before close. */
export const ADD_ON_LATE_TAIL_FINAL_COUPLE = 2;

export interface ScheduledLateAddOn<T extends { id: string }> {
  horse: T;
  fireAtMs: number;
}

export interface AddOnTailPlan<T extends { id: string }> {
  mainWave: T[];
  lateTail: Array<ScheduledLateAddOn<T>>;
}

function slotJitter(tournamentId: string, horseId: string): number {
  // Keep each Horse inside [15%, 85%] of its stratified slot so intervals vary
  // organically without clumping two Horses on top of each other or leaving a
  // long dead zone.
  return 0.15 + 0.7 * ((shHash(tournamentId, horseId, 'addon-late-tail-slot') % 1000) / 1000);
}

/**
 * Split an add-on cohort into the immediate main wave and a 10-15 Horse late
 * tail scheduled across `[windowEndMs - 30s, windowEndMs - 2s]`.
 *
 * Preserves every Horse exactly once (`mainWave.length + lateTail.length ===
 * horses.length`). On small fields (< 20 Horses), caps the tail at half the
 * field so the opening wave still moves visibly. If the window is already
 * inside its safety margin, returns the entire cohort in `mainWave` with no
 * scheduled delay.
 */
export function planOrganicAddOnTail<T extends { id: string }>(
  horses: readonly T[],
  tournamentId: string,
  windowEndMs: number,
  nowMs: number
): AddOnTailPlan<T> {
  if (
    horses.length < 2 ||
    !Number.isFinite(windowEndMs) ||
    windowEndMs - nowMs <= ADD_ON_LATE_TAIL_SAFETY_MARGIN_MS
  ) {
    return { mainWave: horses.slice(), lateTail: [] };
  }

  const countSpan = ADD_ON_LATE_TAIL_MAX_COUNT - ADD_ON_LATE_TAIL_MIN_COUNT + 1;
  const desiredCount =
    ADD_ON_LATE_TAIL_MIN_COUNT + (shHash(tournamentId, 'addon-late-tail-count') % countSpan);
  const tailCount = Math.min(desiredCount, Math.floor(horses.length / 2));
  if (tailCount <= 0) {
    return { mainWave: horses.slice(), lateTail: [] };
  }

  const mainWave = horses.slice(0, horses.length - tailCount);
  const tailHorses = horses.slice(horses.length - tailCount);

  const tailEndMs = windowEndMs - ADD_ON_LATE_TAIL_SAFETY_MARGIN_MS;
  const tailStartMs = windowEndMs - ADD_ON_LATE_TAIL_WINDOW_MS;
  const finalZoneStartMs = windowEndMs - ADD_ON_LATE_TAIL_FINAL_ZONE_MS;

  const lateTail: Array<ScheduledLateAddOn<T>> = [];

  if (tailCount >= ADD_ON_LATE_TAIL_FINAL_COUPLE + 1) {
    const finalCount = ADD_ON_LATE_TAIL_FINAL_COUPLE;
    const earlyCount = tailCount - finalCount;
    const earlyZoneEndMs = finalZoneStartMs - 500;
    const earlySpanMs = Math.max(0, earlyZoneEndMs - tailStartMs);

    for (let i = 0; i < earlyCount; i++) {
      const horse = tailHorses[i];
      const slotStart = tailStartMs + (i / earlyCount) * earlySpanMs;
      const slotWidth = earlySpanMs / earlyCount;
      const fireAtMs = Math.min(
        tailEndMs,
        Math.round(slotStart + slotJitter(tournamentId, horse.id) * slotWidth)
      );
      lateTail.push({ horse, fireAtMs });
    }

    const finalSpanMs = Math.max(0, tailEndMs - finalZoneStartMs);
    for (let j = 0; j < finalCount; j++) {
      const horse = tailHorses[earlyCount + j];
      const slotStart = finalZoneStartMs + (j / finalCount) * finalSpanMs;
      const slotWidth = finalSpanMs / finalCount;
      const fireAtMs = Math.min(
        tailEndMs,
        Math.round(slotStart + slotJitter(tournamentId, horse.id) * slotWidth)
      );
      lateTail.push({ horse, fireAtMs });
    }
  } else {
    const finalSpanMs = Math.max(0, tailEndMs - finalZoneStartMs);
    for (let j = 0; j < tailCount; j++) {
      const horse = tailHorses[j];
      const slotStart = finalZoneStartMs + (j / tailCount) * finalSpanMs;
      const slotWidth = finalSpanMs / tailCount;
      const fireAtMs = Math.min(
        tailEndMs,
        Math.round(slotStart + slotJitter(tournamentId, horse.id) * slotWidth)
      );
      lateTail.push({ horse, fireAtMs });
    }
  }

  lateTail.sort((a, b) => a.fireAtMs - b.fireAtMs);
  return { mainWave, lateTail };
}
