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
import type { PendingSeatMove } from './seatMoves.js';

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

/**
 * A STAY WHOSE LAST REQUEST HAS NO ANSWER OUTLIVES THE ENGINE THAT SENT IT
 * (2026-12-25).
 *
 * A cash-out or a seat move whose reply was lost may still commit, so its
 * player stays out of the deal until the answer lands or the time runs out.
 * That note used to live on the table's engine and was wiped when the engine
 * stopped. The database does not stop with it: a replacement engine in this
 * process could read a roster that still held the stay and deal it while the
 * first engine's request committed. The note belongs to the process, like the
 * finished stays above, and carries its own end time.
 */
const occupanciesInDoubt = new Map<string, { tableId: string; expiresAt: number }>();

/** How long an unanswered request keeps its stay out of the deal: longer than any database limit. */
export const OCCUPANCY_IN_DOUBT_MS = 35_000;

/**
 * Cash-outs this process has sent and not yet heard back from, by stay (2026-12-31).
 * Counted where the request is made, so a sender that is not the table's engine
 * (the lifecycle sweeps cash out seats at tables that have none) cannot forget to
 * say so, and an engine that starts meanwhile does not deal the stay.
 */
const occupanciesAsked = new Map<string, number>();

export function occupancyAsked(occupancyId: string): () => void {
  occupanciesAsked.set(occupancyId, (occupanciesAsked.get(occupancyId) ?? 0) + 1);
  return () => {
    const left = (occupanciesAsked.get(occupancyId) ?? 1) - 1;
    if (left > 0) occupanciesAsked.set(occupancyId, left);
    else occupanciesAsked.delete(occupancyId);
  };
}

export function holdOccupancyInDoubt(
  tableId: string,
  occupancyId: string,
  expiresAt: number,
  nowMs = Date.now()
): void {
  for (const [id, held] of occupanciesInDoubt) {
    if (nowMs >= held.expiresAt) occupanciesInDoubt.delete(id);
  }
  occupanciesInDoubt.set(occupancyId, { tableId, expiresAt });
}

export function releaseOccupancyInDoubt(occupancyId: string): void {
  occupanciesInDoubt.delete(occupancyId);
}

export function isOccupancyInDoubt(occupancyId: string, nowMs = Date.now()): boolean {
  if (occupanciesAsked.has(occupancyId)) return true;
  const held = occupanciesInDoubt.get(occupancyId);
  if (!held) return false;
  if (nowMs < held.expiresAt) return true;
  occupanciesInDoubt.delete(occupancyId);
  return false;
}

/** This table's roster was just read: a stay that is not on it has left. */
export function reconcileOccupanciesInDoubt(
  tableId: string,
  seated: ReadonlySet<string>,
  nowMs = Date.now()
): void {
  for (const [id, held] of occupanciesInDoubt) {
    if (nowMs >= held.expiresAt || (held.tableId === tableId && !seated.has(id))) {
      occupanciesInDoubt.delete(id);
    }
  }
}

/**
 * SEAT MOVES SENT WITHOUT A CONCLUSIVE ANSWER (2026-12-25).
 *
 * A move that landed is no longer pending, so the pending list never offers it
 * again: when both replies were lost, nobody told the player where their chair
 * went. The exact move is kept so the table can ask for its stored receipt.
 * Two minutes is longer than a request can run and short enough that a late
 * receipt is still about the seat the player has now.
 */
const SEAT_MOVE_IN_DOUBT_MS = 2 * 60_000;
const seatMovesInDoubt = new Map<
  string,
  { tableId: string; move: PendingSeatMove; expiresAt: number }
>();

export function holdSeatMoveInDoubt(
  tableId: string,
  move: PendingSeatMove,
  nowMs = Date.now()
): void {
  const first = seatMovesInDoubt.get(move.move_id);
  seatMovesInDoubt.set(move.move_id, {
    tableId,
    move,
    expiresAt: first?.expiresAt ?? nowMs + SEAT_MOVE_IN_DOUBT_MS,
  });
}

/** True when this move was in doubt; it no longer is. */
export function settleSeatMoveInDoubt(moveId: string): boolean {
  return seatMovesInDoubt.delete(moveId);
}

/** The moves this table sent and still has no conclusive answer for. */
export function seatMovesInDoubtAt(tableId: string, nowMs = Date.now()): PendingSeatMove[] {
  const out: PendingSeatMove[] = [];
  for (const [id, held] of seatMovesInDoubt) {
    if (nowMs >= held.expiresAt) seatMovesInDoubt.delete(id);
    else if (held.tableId === tableId) out.push(held.move);
  }
  return out;
}

/** Test seam. */
export function __resetOccupanciesInDoubt(): void {
  occupanciesInDoubt.clear();
  occupanciesAsked.clear();
  seatMovesInDoubt.clear();
}
