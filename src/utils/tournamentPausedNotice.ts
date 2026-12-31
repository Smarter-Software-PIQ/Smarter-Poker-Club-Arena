/**
 * A TOURNAMENT TABLE THAT IS NOT DEALING SAYS SO, CALMLY (owner order, 2026-12-30).
 *
 * On December 30 the Nightly 35K was handed from one tournament manager to the
 * next about nine times in 40 minutes. Tables sat for up to ten minutes with
 * nothing on the felt to explain it, a "Hand Settlement Is Being Verified"
 * popup came up after hands, and the level clock read 0:00. The owner heard
 * about it from a player (docs/changelog/2026-12-30-nightly-35k-restart-loop.md).
 *
 * Every scheduled stop already has its own card: the break, the add-on break,
 * hand-for-hand, the chests opening, a final-table deal, the maintenance
 * break. What had no words was the stop nobody scheduled: the event is being
 * recovered and this table has no dealer for the moment. This selector names
 * that one case from three signals the table already receives, so it needs no
 * engine release:
 *
 *   1. the engine's own answer for a tournament table it cannot admit
 *      (`tournament_table_paused`, A PAUSED TABLE SAYS SO, 2026-10-15);
 *   2. the engine's `settlement_status` event for a hand it has not been able
 *      to record for 30 seconds (the popup the owner saw);
 *   3. a running event's table that has been between hands for
 *      TOURNAMENT_IDLE_NOTICE_MS with no scheduled hold naming a reason.
 *
 * A TABLE FROZEN IN THE MIDDLE OF A HAND SAYS SO TOO (2026-12-31). The three
 * signals above are all between hands. Mid-hand the client could not tell a
 * table whose engine is not advancing from a player using a time bank, so it
 * said nothing. The engine now publishes its own verdict on every snapshot,
 * `engine_no_progress_since_ms` (the table watchdog's: a live hand, nothing
 * moved for 45 seconds, no decision clock running), and that is the fourth
 * signal:
 *
 *   4. the engine says this hand has not advanced since a moment at least
 *      MID_HAND_FROZEN_NOTICE_MS ago, AND this client has seen nothing change
 *      on the felt for MID_HAND_QUIET_MS, AND no decision clock, time bank,
 *      discard clock, Run It Twice or insurance offer is open here.
 *
 * So it is never shown during a legitimate decision clock or time bank (the
 * engine never raises it then, and the client checks its own clock again), a
 * run-out animation (cards landing are a change on the felt), a break,
 * hand-for-hand or a table move (named holds select nothing, as before). An
 * engine older than the field sends nothing, and nothing is shown. Pinned by
 * tests/a-table-frozen-mid-hand-says-paused.law.test.ts.
 *
 * It is never shown over a scheduled stop, and a seat move is never announced
 * as a wait (owner ruling 2026-12-22): any named hold selects nothing. Pinned
 * by tests/a-recovering-tournament-table-says-paused.law.test.ts.
 */

/** Between hands this long, with nothing scheduled, is not an ordinary gap. */
export const TOURNAMENT_IDLE_NOTICE_MS = 25_000;
/** The engine's own stall window: it never reports a hand as not advancing sooner. */
export const MID_HAND_FROZEN_NOTICE_MS = 45_000;
/** Nothing has changed on this felt for this long: no card is landing, no chip is moving. */
export const MID_HAND_QUIET_MS = 20_000;

export const TOURNAMENT_PAUSED_SEATED_COPY =
  'Tournament Paused. Your Chips Are Safe. Play Will Resume Shortly.';
export const TOURNAMENT_PAUSED_WATCHING_COPY = 'Tournament Paused. Play Will Resume Shortly.';

export type TournamentPausedCause =
  | 'table_has_no_dealer'
  | 'hand_not_recorded'
  | 'no_hand_dealt'
  | 'hand_not_advancing';

export interface TournamentPausedNotice {
  cause: TournamentPausedCause;
  message: string;
}

/**
 * The engine's `hand_for_hand` owner is also what an unscheduled drain parks a
 * table with, so on its own it is not a reason. Every other owner is a stop
 * with its own words, or one the player is never told to wait for.
 */
const OWNER_THAT_NAMES_NO_REASON = 'hand_for_hand';

export interface TournamentPausedInput {
  isTournament: boolean;
  /** The event row says RUNNING; null while the dock has not reported. */
  tournamentRunning: boolean | null;
  heroSeated: boolean;
  isHandInProgress: boolean;
  /** A scheduled break, an add-on break or the maintenance break is on screen. */
  breakActive: boolean;
  /** The bubble: tables wait for each other on purpose. */
  handForHand: boolean;
  pauseOwners?: readonly string[];
  /**
   * This table has dealt a hand. Pre-seating marks an event RUNNING before its
   * advertised first deal, and that wait has its own countdown.
   */
  tableHasDealt: boolean;
  /** Seats holding chips at this table. One seat cannot be dealt a hand. */
  seatsWithChips: number;
  /** True only while the table socket is connected. */
  connected: boolean;
  /** The engine answered that this tournament table is paused. */
  enginePausedTable: boolean;
  /** The engine said the last hand is not recorded yet, and no hand has started since. */
  handNotRecorded: boolean;
  /** How long the table has shown no new hand and no hand in progress. */
  msSinceProgress: number;
  /**
   * The engine's `engine_no_progress_since_ms` for the snapshot on the felt:
   * when the table last advanced, while its live hand is not advancing. Null
   * when it is advancing, undefined from an engine older than the field.
   */
  engineNoProgressSinceMs?: number | null;
  /** How long ago that moment was, by the server's clock. */
  msEngineNoProgress?: number;
  /** How long this client has seen nothing change in the hand on the felt. */
  msSinceTableChange?: number;
  /**
   * A decision clock, time bank, discard clock, Run It Twice or insurance
   * offer is open on this client. Somebody is being waited for on purpose.
   */
  decisionClockLive?: boolean;
}

export function selectTournamentPausedNotice(
  input: TournamentPausedInput
): TournamentPausedNotice | null {
  if (!input.isTournament) return null;
  if (input.breakActive || input.handForHand) return null;
  const owners = input.pauseOwners ?? [];
  if (owners.some((owner) => owner !== OWNER_THAT_NAMES_NO_REASON)) return null;
  const notice = (cause: TournamentPausedCause): TournamentPausedNotice => ({
    cause,
    message: input.heroSeated ? TOURNAMENT_PAUSED_SEATED_COPY : TOURNAMENT_PAUSED_WATCHING_COPY,
  });
  // The engine only gives this answer for a seated table of a running event.
  if (input.enginePausedTable) return notice('table_has_no_dealer');
  if (input.tournamentRunning === false) return null;
  // Any other broken link is the connection line's to explain.
  if (!input.connected) return null;
  if (input.handNotRecorded) return notice('hand_not_recorded');
  if (input.isHandInProgress) {
    // Mid-hand only the engine can say the table is not advancing.
    const since = input.engineNoProgressSinceMs;
    if (typeof since !== 'number' || !(since > 0)) return null;
    if (input.decisionClockLive !== false) return null;
    if (!((input.msEngineNoProgress ?? 0) >= MID_HAND_FROZEN_NOTICE_MS)) return null;
    if (!((input.msSinceTableChange ?? 0) >= MID_HAND_QUIET_MS)) return null;
    return notice('hand_not_advancing');
  }
  if (input.tournamentRunning !== true) return null;
  if (!input.tableHasDealt || input.seatsWithChips < 2) return null;
  if (input.msSinceProgress < TOURNAMENT_IDLE_NOTICE_MS) return null;
  return notice('no_hand_dealt');
}

/**
 * Whether the engine's settlement event is replaced by the calm notice.
 *
 * On a tournament table a slow settlement is the event being recovered, and
 * the popup said so once per hand, on every hand. A voided hand is different:
 * stacks went back, and the player is owed the reason.
 */
export function tournamentHoldsSettlementPopup(
  isTournament: boolean,
  data: { reason?: string; voided?: boolean } | null | undefined
): boolean {
  if (!isTournament || data?.voided === true) return false;
  return data?.reason === 'settlement_delayed' || data?.reason === 'settlement_refused';
}
