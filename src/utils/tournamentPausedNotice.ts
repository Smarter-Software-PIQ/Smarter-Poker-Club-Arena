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
 * It is never shown over a scheduled stop, and a seat move is never announced
 * as a wait (owner ruling 2026-12-22): any named hold selects nothing. Pinned
 * by tests/a-recovering-tournament-table-says-paused.law.test.ts.
 */

/** Between hands this long, with nothing scheduled, is not an ordinary gap. */
export const TOURNAMENT_IDLE_NOTICE_MS = 25_000;

export const TOURNAMENT_PAUSED_SEATED_COPY =
  'Tournament Paused. Your Chips Are Safe. Play Will Resume Shortly.';
export const TOURNAMENT_PAUSED_WATCHING_COPY = 'Tournament Paused. Play Will Resume Shortly.';

export type TournamentPausedCause = 'table_has_no_dealer' | 'hand_not_recorded' | 'no_hand_dealt';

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
  if (input.tournamentRunning !== true || input.isHandInProgress) return null;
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
