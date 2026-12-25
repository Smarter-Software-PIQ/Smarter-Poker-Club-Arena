/**
 * A STAY THAT ENDED IS NEVER DEALT AGAIN (2026-12-25).
 *
 * An occupancy id is one stay in one chair, so once it has ended it can never
 * sit down again. A stay ends in two ways while its table plays on: it is
 * cashed out (`atomicCashout`) or it is moved to another table
 * (`executePendingSeatMoves`). Each of those doors holds a committed receipt
 * naming the stay, and records it here.
 *
 * A roster read that was SENT before either one committed can still be answered
 * with that stay in it. On 2026-12-25 01:36 UTC one was: table 3517278a
 * pre-read the next roster 0.4 s before a horse's bank-the-win exit was paid,
 * adopted that older answer after it, dealt the paid seat, and the database
 * refused the whole hand. The deal asks this set, not the age of the roster.
 *
 * Only the newest stays are kept: a read answered this late has long since hit
 * its timeout.
 */
const ENDED_OCCUPANCIES_KEPT = 4_096;
const endedOccupancies = new Set<string>();

export function recordEndedOccupancy(occupancyId: string): void {
  endedOccupancies.delete(occupancyId);
  endedOccupancies.add(occupancyId);
  if (endedOccupancies.size > ENDED_OCCUPANCIES_KEPT) {
    const oldest = endedOccupancies.values().next().value;
    if (oldest !== undefined) endedOccupancies.delete(oldest);
  }
}

/** True once this process holds a committed receipt that ended this exact stay. */
export function isOccupancyEnded(occupancyId: string | null | undefined): boolean {
  return typeof occupancyId === 'string' && endedOccupancies.has(occupancyId);
}
