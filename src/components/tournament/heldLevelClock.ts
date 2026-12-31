/**
 * A LEVEL THAT IS DUE BUT HELD READS "PAUSED", NOT 0:00 (owner order, 2026-12-30).
 *
 * The engine does not spend a blind level on a field that cannot play it: a
 * level that comes due while a table has no dealer is owed until every table
 * deals again (A_LEVEL_IS_NOT_SPENT_WHILE_PART_OF_THE_FIELD_HAS_NO_DEALER).
 * The dock kept counting to zero and then sat on 0:00, which on December 30
 * read as a broken clock for 17 minutes. An ordinary level change lands within
 * a few seconds of zero, so the word waits LEVEL_HELD_AFTER_MS before it
 * replaces the digits.
 */

/** How long a level may sit at zero before the dock calls it held. */
export const LEVEL_HELD_AFTER_MS = 10_000;
export const LEVEL_HELD_CLOCK_TEXT = 'Paused';

export function levelIsHeld(input: {
  /** The engine's own end of the level, when it reports one. */
  levelEndsAtMs?: number | null;
  /** When this dock first read zero for the level; null while it counts. */
  zeroSinceMs: number | null;
  nowMs: number;
}): boolean {
  if (input.zeroSinceMs === null) return false;
  const dueAt =
    typeof input.levelEndsAtMs === 'number' && input.levelEndsAtMs > 0
      ? Math.min(input.levelEndsAtMs, input.zeroSinceMs)
      : input.zeroSinceMs;
  return input.nowMs - dueAt >= LEVEL_HELD_AFTER_MS;
}
