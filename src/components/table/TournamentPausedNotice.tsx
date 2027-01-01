/**
 * The calm line a tournament table prints while its event is being recovered
 * (owner order, 2026-12-30). When it shows is decided by
 * utils/tournamentPausedNotice; this only prints it.
 *
 * It takes the connection line's place on the felt, just above the wordmark,
 * so it covers no card, stack, seat or action button, and it never takes a
 * tap. The ink is the felt's quiet silver (owner rule: text printed on the
 * felt is never bright white and bold).
 */
import React from 'react';
import { formatPopupText } from '../../utils/popupStyle';
import './TournamentPausedNotice.css';

export function TournamentPausedNotice({ message }: { message: string }): React.ReactElement {
  return (
    <div
      className="tournament-paused-notice"
      role="status"
      aria-live="polite"
      data-testid="tournament-paused-notice"
    >
      {formatPopupText(message)}
    </div>
  );
}

export default TournamentPausedNotice;
