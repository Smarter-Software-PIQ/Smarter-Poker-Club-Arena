/**
 * Felt status banner for tournament boundary holds (2026-11-21, hardened 2026-12-15).
 *
 * When a tournament table is parked between hands waiting on hand-for-hand
 * synchronization, the Mystery Bounty chests-opening hold, table balancing (tournament_move), final-table deal
 * discussion, solo waiting-for-balance, or terminal closeout, players otherwise
 * stare at a silent idle felt and assume the table froze. This pure selector
 * maps the engine's pause_owners + handForHand + break state into a concise,
 * non-blocking felt banner while no hand is in progress.
 *
 * Break/maintenance guard (2026-12-15): the engine's `pauseAfterHand()` shares
 * the `hand_for_hand` pause owner for :55 and add-on break drains. When a real
 * break overlay (`breakActive`) or a `maintenance` hold is active, suppress the
 * boundary pill so players never see a false "Hand-For-Hand Play" banner over
 * an active break or maintenance freeze.
 */

export interface BoundaryHoldBanner {
  kind:
    | 'chests_opening'
    | 'hand_for_hand'
    | 'tournament_move'
    | 'terminal_closeout'
    | 'final_table_deal'
    | 'awaiting_balance';
  title: string;
  detail: string;
}

/**
 * Give authoritative `/ws/channel` tri-state handForHand precedence when known
 * (`true` or `false`) so a missed `bubble_burst` broadcast never leaves a stale
 * "Hand-For-Hand Play" banner stuck on screen. Fall back to the legacy table
 * broadcast flag only while `/ws/channel` has not yet reported (`null`/`undefined`).
 */
export function resolveHandForHandState(
  authoritativeHandForHand: boolean | null | undefined,
  fallbackHandForHand: boolean | undefined
): boolean {
  if (typeof authoritativeHandForHand === 'boolean') return authoritativeHandForHand;
  return fallbackHandForHand === true;
}

/**
 * True only when hero is genuinely alone at a running non-final-table MTT table
 * waiting to be balanced to another active table — never on REGISTERING/BAGGED/
 * COMPLETED events, Spin/SNGs, Final Tables, maintenance/break/add-on holds, or
 * when a 0-chip opponent is still seated in a rebuy prompt.
 */
export function isAwaitingTournamentBalance(input: {
  isTournament: boolean;
  isHandInProgress: boolean;
  breakActive: boolean;
  maintenanceActive?: boolean;
  tournamentWinner?: boolean;
  heroSeat: number;
  tournamentFormat?: 'spin' | 'sng' | 'mtt' | null;
  isFinalTable?: boolean;
  isRunning?: boolean;
  nonEliminatedSeatedCount: number;
  playersRemaining: number | null | undefined;
}): boolean {
  return Boolean(
    input.isTournament &&
    !input.isHandInProgress &&
    !input.breakActive &&
    !input.maintenanceActive &&
    !input.tournamentWinner &&
    input.heroSeat > 0 &&
    input.tournamentFormat === 'mtt' &&
    !input.isFinalTable &&
    input.isRunning === true &&
    input.nonEliminatedSeatedCount === 1 &&
    (input.playersRemaining ?? 0) > 1
  );
}

export function selectBoundaryHoldBanner(input: {
  isTournament: boolean;
  isHandInProgress: boolean;
  handForHand?: boolean;
  pauseOwners?: readonly string[];
  /** Suppress boundary pills while an explicit tournament break overlay is active. */
  breakActive?: boolean;
  /** True when hero is the only funded player left at a table in a live multi-player MTT. */
  awaitingBalance?: boolean;
}): BoundaryHoldBanner | null {
  if (!input.isTournament || input.isHandInProgress) return null;
  const owners = input.pauseOwners ?? [];
  if (input.breakActive === true || owners.includes('maintenance')) return null;
  if (owners.includes('terminal_closeout')) {
    return {
      kind: 'terminal_closeout',
      title: 'Finalizing Tournament',
      detail: 'Settling Final Results',
    };
  }
  if (owners.includes('final_table_deal')) {
    return {
      kind: 'final_table_deal',
      title: 'Final Table Deal',
      detail: 'Paused While Players Discuss A Deal',
    };
  }
  /*
   * CHESTS OPENING (2026-12-17). When a Mystery Bounty reaches the money every
   * table waits, before its next deal, for the last hand still in the air so
   * the chests open between hands everywhere (that wait protects the chest
   * payouts). Players sat 11 to 45 s on a "Hand-For-Hand Play" pill, or on a
   * silent felt after the bubble burst, and read it as a freeze. The engine
   * names the hold `mystery_bounty_hold` in pause_owners while it owns the
   * table; it outranks hand-for-hand because it can outlive the bubble.
   */
  if (owners.includes('mystery_bounty_hold')) {
    return {
      kind: 'chests_opening',
      title: 'Chests Opening',
      detail: 'Mystery Bounty Chests Open When Every Table Finishes Its Hand',
    };
  }
  if (owners.includes('hand_for_hand') || input.handForHand === true) {
    return {
      kind: 'hand_for_hand',
      title: 'Hand-For-Hand Play',
      detail: 'Waiting For Other Tables To Finish The Current Hand',
    };
  }
  if (owners.includes('tournament_move')) {
    return {
      kind: 'tournament_move',
      title: 'Balancing Tables',
      detail: 'Next Hand Starts Momentarily',
    };
  }
  if (input.awaitingBalance === true) {
    return {
      kind: 'awaiting_balance',
      title: 'Balancing Tables',
      detail: 'Waiting To Move You To An Active Table',
    };
  }
  return null;
}
