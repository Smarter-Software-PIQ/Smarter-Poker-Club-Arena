/**
 * A LIVE SEAT ALWAYS COMES BACK TO THE ACTION BAR (Dan 2026-12-24)
 *
 * Closing a tab is not proof that a seat was released. The multi-table page
 * remembers the tables this device just closed, so a seat row that is still
 * on its way out does not flash its tab back up. That memory used to last
 * until the row disappeared, so a tab closed over a LIVE seat stayed hidden
 * until the app was restarted. The seat row now decides:
 *
 *   - `leave_pending`: a real leave waiting for its hand. Stay closed.
 *   - inside the settling time: the release may not be written yet.
 *   - otherwise the player is still seated, and the tab returns.
 */

/** A seat was handed back: allow the release time to reach the database. */
export const RELEASED_SEAT_SETTLE_MS = 10_000;
/** The page closed without knowing of a seat (seat 0): nothing to wait out. */
export const UNKNOWN_SEAT_SETTLE_MS = 2_000;

export interface ClosedTable {
  /** Date.now() at which the seat row is believed over the close. */
  trustSeatAt: number;
  /** A closed Lightning room: its seat row is an anchor table of this game. */
  clusterId?: string;
}

export function closedTableFor(
  seat: number | null | undefined,
  now: number,
  clusterId?: string
): ClosedTable {
  return {
    trustSeatAt: now + (seat === 0 ? UNKNOWN_SEAT_SETTLE_MS : RELEASED_SEAT_SETTLE_MS),
    ...(clusterId ? { clusterId } : {}),
  };
}

/** Should this still-present seat row keep its table closed on this device? */
export function closeStillHolds(
  closed: ClosedTable,
  row: { leave_pending?: boolean | null },
  now: number
): boolean {
  return row.leave_pending === true || now < closed.trustSeatAt;
}

/** How long to wait before asking for the player's seats again after `failures`
 *  unanswered reads in a row: 3 s, 6 s, 9 s ... never slower than 30 s, and it
 *  never gives up, because a player still seated has no other way back. */
export function seatRetryDelay(failures: number): number {
  return Math.min(3_000 * Math.max(1, failures), 30_000);
}
