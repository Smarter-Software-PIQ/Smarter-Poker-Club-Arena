/**
 * A CASH CHAIR WAS TAKEN AND ITS TABLE IS FULL (2026-11-22). In-process,
 * synchronous, never awaited, like seatBoundarySignals.
 *
 * Raised by a cash table engine at the two moments it already learns a chair
 * was taken: the player's client reporting its committed buy-in
 * (ServerTableEngine.noteSeatArrival, state `seated`) and the hand boundary
 * adopting a roster that gained a player (ServerTableEngineBase.adoptSeatRoster).
 * The fleet listens and asks for the game's line at once when the game is full
 * with nobody waiting (HorseLineOnArrival). One listener: the fleet of this
 * process. A listener that throws never reaches the table engine.
 */
import { reportError } from '../services/errorReporter.js';

type CashSeatCommittedListener = (tableId: string) => void;
type WakeCashTableListener = (tableId: string, clusterId?: string | null) => void;

let listener: CashSeatCommittedListener | null = null;
let loneHumanListener: CashSeatCommittedListener | null = null;
let wakeCashTableListener: WakeCashTableListener | null = null;

/** The fleet registers itself on start and clears itself on stop. */
export function onCashSeatCommitted(fn: CashSeatCommittedListener | null): void {
  listener = fn;
}

/** A cash table this engine deals just filled a chair. */
export function noteCashSeatCommitted(tableId: string | null | undefined): void {
  if (!tableId || !listener) return;
  try {
    listener(tableId);
  } catch (error) {
    // The table engine never pays for the fleet's answer, and the log says it was lost.
    reportError(error, 'CashSeatSignal.committed');
  }
}

/** The fleet registers a lone-human rescue listener on start and clears it on stop. */
export function onLoneHumanSeated(fn: CashSeatCommittedListener | null): void {
  loneHumanListener = fn;
}

/**
 * A human just took a seat at a cash table that is still below its deal
 * threshold (`committed.length < minPlayersToDeal()`). Notifies the fleet so it
 * schedules a targeted single-table rescue after the mandatory >= 40-second
 * new-table join delay (`NEW_TABLE_HUMAN_MIN_JOIN_DELAY_MS`).
 */
export function noteLoneHumanSeated(tableId: string | null | undefined): void {
  if (!tableId || !loneHumanListener) return;
  try {
    loneHumanListener(tableId);
  } catch (error) {
    reportError(error, 'CashSeatSignal.lone_human');
  }
}

/** GameServer registers a wake listener on start and clears it on stop. */
export function onWakeCashTable(fn: WakeCashTableListener | null): void {
  wakeCashTableListener = fn;
}

/** Wake a dormant cash table engine's waiting loop (and Lightning cluster admission) immediately after seating a player. */
export function wakeCashTable(tableId: string | null | undefined, clusterId?: string | null): void {
  if (!tableId || !wakeCashTableListener) return;
  try {
    if (clusterId !== undefined) {
      wakeCashTableListener(tableId, clusterId);
    } else {
      wakeCashTableListener(tableId);
    }
  } catch (error) {
    // The table engine's own poll still finds the player, later.
    reportError(error, 'CashSeatSignal.wake');
  }
}

/**
 * A CASH CHAIR WAS GIVEN UP (2026-12-18, Lightning prime time hand-off). Raised
 * by atomicCashout once the database confirms the seat was vacated - every
 * door, a person's or a Horse's, the VPIP floor's included. The fleet listens
 * and, when the table belongs to a Lightning game in its prime-time window,
 * runs its seeding pass at once instead of waiting for the thirty-second
 * cycle (HorseFleetManager.seatVacated). One listener; a throw never reaches
 * the cash-out.
 */
let vacatedListener: CashSeatCommittedListener | null = null;

/** The fleet registers itself on start and clears itself on stop. */
export function onCashSeatVacated(fn: CashSeatCommittedListener | null): void {
  vacatedListener = fn;
}

/** A cash table's chair was just vacated (the cash-out is committed). */
export function noteCashSeatVacated(tableId: string | null | undefined): void {
  if (!tableId || !vacatedListener) return;
  try {
    vacatedListener(tableId);
  } catch (error) {
    reportError(error, 'CashSeatSignal.vacated');
  }
}
