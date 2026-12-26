import { useFitText } from '../lobby/game-cards/useFitText';
import './WatchAtTableButton.css';

/**
 * WATCH AT TABLE, IN THE ARENA (Dan 2026-10-16)
 *
 * Dan: "THERE SHOULD BE AN 'WATCH AT TABLE' BUTTON WHEN THEY ARE PLAYING TO
 * EASILY WATCH THEM" - on Find A Player, and on the Player Record when the
 * player is At A Table.
 *
 * Keep the three live labels separate for fitting and accessibility.
 *   socket  the kind of game: Cash or MTT
 *   eyebrow lit blue caps: which table
 *   title   engraved silver: the action (Watch At Table, or the one thing a
 *           non-member has to do first)
 *
 * Every string is fitted to its face, so a long table name shrinks before it
 * can touch the chrome.
 */
export interface WatchAtTableButtonProps {
  onClick: () => void;
  /** Cash or MTT, printed in the socket. */
  socket: string;
  /** Which table, in lit caps above the action. */
  eyebrow: string;
  /** The action itself. */
  title: string;
  /** 'watch' lights the action; 'gated' shows the prerequisite (join first). */
  tone?: 'watch' | 'gated';
  disabled?: boolean;
  /** Spoken name. Defaults to "<title>, <eyebrow>". */
  ariaLabel?: string;
}

export function WatchAtTableButton({
  onClick,
  socket,
  eyebrow,
  title,
  tone = 'watch',
  disabled = false,
  ariaLabel,
}: WatchAtTableButtonProps) {
  const socketRef = useFitText<HTMLSpanElement>(socket, 1, 0.5);
  const eyebrowRef = useFitText<HTMLSpanElement>(eyebrow, 1, 0.5, { wrapBelow: 0.92 });
  const titleRef = useFitText<HTMLSpanElement>(title, 1, 0.5);

  return (
    <button
      type="button"
      className="watch-cta"
      data-tone={tone}
      data-game={socket === 'MTT' ? 'tournament' : 'cash'}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel ?? `${title}, ${eyebrow}`}
    >
      <span className="watch-cta__scene" aria-hidden="true">
        <span ref={socketRef} className="watch-cta__game">
          {socket}
        </span>
        <span className="watch-cta__line">
          <span ref={titleRef} className="watch-cta__title">
            {title}
          </span>
        </span>
      </span>
      <span className="watch-cta__details" aria-hidden="true">
        <span className="watch-cta__line">
          <span ref={eyebrowRef} className="watch-cta__eyebrow">
            {eyebrow}
          </span>
        </span>
        <span className="watch-cta__arrow">
          {tone === 'watch' && /^watch at table$/i.test(title) && <span>Watch</span>}›
        </span>
      </span>
    </button>
  );
}

export default WatchAtTableButton;
