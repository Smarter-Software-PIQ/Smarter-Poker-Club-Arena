/**
 * WHAT THE RESULT CARD SAYS ABOUT A REMATCH.
 *
 * The rules are the server's (headsUpRematch.ts); these are only its words. The
 * card reads them, and the card loads when a game ends, so they are not in the
 * download every player waits for (2026-12-30).
 */
import { rematchNeedsChips, type RematchCardStatus } from './headsUpRematch';

/** What the card shows for the rematch, if anything. */
export interface RematchView {
  /** The line printed above the plates; null when there is nothing to say. */
  line: string | null;
  /** The primary plate's label. */
  primaryLabel: string;
  /** The secondary plate's label, when the rematch replaces Share. */
  secondaryLabel: string | null;
  /** True while the primary plate would only repeat an answer already given. */
  primaryBusy: boolean;
  /** Where the primary plate leads when it is not an answer or another game. */
  exit?: 'cashier' | 'lobby';
}

export function rematchView(
  status: RematchCardStatus | null,
  secondsLeft: number | null,
  joining: boolean,
  reason: string | null = null
): RematchView {
  const countdown = secondsLeft != null && secondsLeft > 0 ? ` ${secondsLeft}s` : '';
  if (joining) {
    return {
      line: 'Starting Your Rematch',
      primaryLabel: 'Joining',
      secondaryLabel: null,
      primaryBusy: true,
    };
  }
  switch (status) {
    case 'waiting_for_you':
      return {
        line: `Your Opponent Wants To Play Again${countdown}`,
        primaryLabel: 'Play Again',
        secondaryLabel: 'No Thanks',
        primaryBusy: false,
      };
    case 'waiting_for_opponent':
      return {
        line: `Waiting For Your Opponent${countdown}`,
        primaryLabel: 'Waiting',
        // Only a Yes that has not been answered can still be taken back.
        secondaryLabel: 'Cancel',
        primaryBusy: true,
      };
    case 'finding_table':
      return {
        line: 'Finding Your Rematch Table',
        primaryLabel: 'Waiting',
        secondaryLabel: null,
        primaryBusy: true,
      };
    case 'matched':
      return {
        line: 'Starting Your Rematch',
        primaryLabel: 'Joining',
        secondaryLabel: null,
        primaryBusy: true,
      };
    case 'opponent_declined':
      return {
        line: 'Your Opponent Left',
        primaryLabel: 'Find A New Game',
        secondaryLabel: null,
        primaryBusy: false,
      };
    case 'entries_closed':
      // Every Spin and Sit & Go is closed with it, so there is no game to find.
      return {
        line: /frozen/.test(reason ?? '')
          ? 'Games Are Paused, Please Try Again Soon'
          : 'Sit & Gos Open Again At 6:00 AM Chicago Time',
        primaryLabel: 'Game Lobby',
        secondaryLabel: null,
        primaryBusy: false,
        exit: 'lobby',
      };
    case 'expired':
      return {
        line: 'The Rematch Offer Has Ended',
        primaryLabel: 'Find A New Game',
        secondaryLabel: null,
        primaryBusy: false,
      };
    case 'you_declined':
      return {
        line: 'You Passed On The Rematch',
        primaryLabel: 'Find A New Game',
        secondaryLabel: null,
        primaryBusy: false,
      };
    case 'buy_in_refused':
      if (rematchNeedsChips(reason)) {
        return {
          line: 'Not Enough Chips For This Buy In',
          primaryLabel: 'Cashier',
          secondaryLabel: null,
          primaryBusy: false,
          exit: 'cashier',
        };
      }
      return {
        line: 'Your Rematch Could Not Start',
        primaryLabel: 'Find A New Game',
        secondaryLabel: null,
        primaryBusy: false,
      };
    default:
      return { line: null, primaryLabel: 'Play Again', secondaryLabel: null, primaryBusy: false };
  }
}
