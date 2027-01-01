/**
 * Felt status banner for tournament boundary holds (2026-11-21, hardened 2026-12-15).
 *
 * When a tournament table is parked between hands waiting on hand-for-hand
 * synchronization, the Mystery Bounty chests-opening hold, final-table deal
 * discussion, or terminal closeout, players otherwise stare at a silent idle
 * felt and assume the table froze. This pure selector maps the engine's
 * pause_owners + handForHand + break state into a concise, non-blocking felt
 * banner while no hand is in progress.
 *
 * Break/maintenance guard (2026-12-15): the engine's `pauseAfterHand()` shares
 * the `hand_for_hand` pause owner for :55 and add-on break drains. When a real
 * break overlay (`breakActive`) or a `maintenance` hold is active, suppress the
 * boundary pill so players never see a false "Hand-For-Hand Play" banner over
 * an active break or maintenance freeze.
 *
 * A SEAT MOVE IS NEVER ANNOUNCED AS A WAIT (owner ruling 2026-12-22). Dan:
 * "Users should never get a 'Balancing Tables' 'Next Hand Starts Momentarily'
 * notification, tables should auto break in real time and directly move the
 * players when they are needed / ready... players should never be 'waiting'
 * in an online MTT." The engine names `tournament_move` in pause_owners from
 * the moment a table is chosen to give up a player or to break, so the pill
 * (added 2026-11-21) showed through the ordinary showdown hold of every
 * balance move and table break, about 1,800 times a day, including the moves
 * that landed before the table's normal next deal. Its second form, shown to
 * the last player left on a breaking table, flashed the same title. Both are
 * gone: `tournament_move` selects no banner and there is no lone-player
 * banner. Moving the players is the engine's work and its delay is measured
 * there (hand_history.cadence, fn_ca_hand_gap_watch), not narrated here.
 * Pinned by tests/a-seat-move-is-never-announced-as-a-wait.law.test.ts.
 */

export interface BoundaryHoldBanner {
  kind: 'chests_opening' | 'hand_for_hand' | 'terminal_closeout' | 'final_table_deal';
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

export function selectBoundaryHoldBanner(input: {
  isTournament: boolean;
  isHandInProgress: boolean;
  handForHand?: boolean;
  isFinalTable?: boolean;
  pauseOwners?: readonly string[];
  /** Suppress boundary pills while an explicit tournament break overlay is active. */
  breakActive?: boolean;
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
  // pauseAfterHand also parks tables outside the bubble. Neither that pause
  // nor the tournament flag alone proves this table is waiting for another.
  if (!input.isFinalTable && input.handForHand === true && owners.includes('hand_for_hand')) {
    return {
      kind: 'hand_for_hand',
      title: 'Hand-For-Hand Play',
      detail: 'Waiting For Other Tables To Finish The Current Hand',
    };
  }
  // `tournament_move` selects nothing, on purpose: see the header.
  return null;
}
