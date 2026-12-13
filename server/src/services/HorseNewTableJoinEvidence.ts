/**
 * Aggregate, zero-PII diagnostic telemetry for new-table Horse join pacing
 * (Dan 2026-12-13).
 *
 * Tracks first-horse minimum-40s floor enforcement and subsequent-horse ramp
 * staggering in bounded O(1) memory. Never stores player IDs, table IDs, or
 * financial amounts, and never alters routing readiness or seating decisions.
 * Redacted from unauthenticated public `/health` via `SEAT_MIX_HEALTH_KEYS`.
 */
import {
  NEW_TABLE_HUMAN_JOIN_JITTER_MS,
  NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS,
  NEW_TABLE_RAMP_WINDOW_MS,
  NEW_TABLE_SUBSEQUENT_HORSE_JITTER_MS,
  NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS,
} from './HorseLoneTable.js';

export type HorseNewTableJoinEvent =
  | 'withheld_first_horse'
  | 'withheld_stagger'
  | 'seated_first_horse'
  | 'seated_staggered';

const counts: Record<HorseNewTableJoinEvent, number> = {
  withheld_first_horse: 0,
  withheld_stagger: 0,
  seated_first_horse: 0,
  seated_staggered: 0,
};

let earlyViolations = 0;
let clockSkewSamples = 0;
let minObservedFirstHorseDelayMs: number | null = null;
let maxObservedFirstHorseDelayMs: number | null = null;

function bump(key: HorseNewTableJoinEvent): void {
  counts[key] = Math.min(Number.MAX_SAFE_INTEGER, counts[key] + 1);
}

export function recordNewTableJoinWithheld(stage: 'first_horse' | 'stagger'): void {
  bump(stage === 'first_horse' ? 'withheld_first_horse' : 'withheld_stagger');
}

export function recordNewTableHorseSeated(
  stage: 'first_horse' | 'staggered',
  observedElapsedMs?: number | null
): void {
  bump(stage === 'first_horse' ? 'seated_first_horse' : 'seated_staggered');
  if (
    stage === 'first_horse' &&
    typeof observedElapsedMs === 'number' &&
    Number.isFinite(observedElapsedMs)
  ) {
    const rounded = Math.round(observedElapsedMs);
    if (rounded < 0) {
      clockSkewSamples = Math.min(Number.MAX_SAFE_INTEGER, clockSkewSamples + 1);
      return;
    }
    if (minObservedFirstHorseDelayMs === null || rounded < minObservedFirstHorseDelayMs) {
      minObservedFirstHorseDelayMs = rounded;
    }
    if (maxObservedFirstHorseDelayMs === null || rounded > maxObservedFirstHorseDelayMs) {
      maxObservedFirstHorseDelayMs = rounded;
    }
    if (rounded < NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS) {
      earlyViolations = Math.min(Number.MAX_SAFE_INTEGER, earlyViolations + 1);
    }
  }
}

export function resetHorseNewTableJoinEvidenceForTest(): void {
  counts.withheld_first_horse = 0;
  counts.withheld_stagger = 0;
  counts.seated_first_horse = 0;
  counts.seated_staggered = 0;
  earlyViolations = 0;
  clockSkewSamples = 0;
  minObservedFirstHorseDelayMs = null;
  maxObservedFirstHorseDelayMs = null;
}

export function horseNewTableJoinEvidence() {
  return Object.freeze({
    minFloorMs: NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS,
    maxFirstHorseTargetMs: NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS + NEW_TABLE_HUMAN_JOIN_JITTER_MS,
    staggerMinGapMs: NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS,
    staggerMaxGapMs: NEW_TABLE_SUBSEQUENT_HORSE_MIN_GAP_MS + NEW_TABLE_SUBSEQUENT_HORSE_JITTER_MS,
    rampWindowMs: NEW_TABLE_RAMP_WINDOW_MS,
    counts: Object.freeze({ ...counts }),
    earlyViolations,
    clockSkewSamples,
    minObservedFirstHorseDelayMs,
    maxObservedFirstHorseDelayMs,
  });
}
