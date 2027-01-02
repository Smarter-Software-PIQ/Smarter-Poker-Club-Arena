import '../lobby/ArenaWorkspace.css';
import './ClubOwnerStart.css';
import haptic from '../../services/HapticService';
import type { ClubFirstStepsState } from '../../hooks/useClubFirstSteps';
import type { ClubFirstPlayers } from '../../hooks/useClubFirstPlayers';

interface Props {
  /** Null while unread, unreadable, or when the server has nothing to show this viewer. */
  steps: ClubFirstStepsState | null;
  /** How the invites are going, or null while there is nothing true to say. */
  players?: ClubFirstPlayers | null;
  onInvite: () => void;
  onSendChips: () => void;
  onStartGame: () => void;
}

/** Opens are opens, not people, and nobody can say how many invites were sent. */
function invitesLine({ opened, joined, played }: ClubFirstPlayers): string | null {
  if (opened === 0 && joined === 0) return null;
  const links = `Invite Links Opened ${opened.toLocaleString()} ${opened === 1 ? 'Time' : 'Times'}.`;
  return `${links} ${joined.toLocaleString()} Joined. ${played.toLocaleString()} ${played === 1 ? 'Has' : 'Have'} Played.`;
}

/** The first steps of a new club. Every tick is the server's answer, never a tap. */
export default function ClubFirstSteps({
  steps,
  players = null,
  onInvite,
  onSendChips,
  onStartGame,
}: Props) {
  if (!steps) return null;
  const rows = [
    { label: 'Invite Players', done: steps.invited, go: onInvite },
    { label: 'Send Chips', done: steps.chipsSent, go: onSendChips },
    { label: 'Start The First Game', done: steps.gamePlayed, go: onStartGame },
  ];
  const left = rows.filter((row) => !row.done).length;
  if (left === 0) return null;
  const next = rows.findIndex((row) => !row.done);
  const going = players && invitesLine(players);

  return (
    <section className="arena-workspace club-owner-start" aria-labelledby="club-first-steps-title">
      <div className="arena-case">
        <h2 className="arena-section-title" id="club-first-steps-title">
          Get Your Club Playing
          <small>{`${rows.length - left} Of ${rows.length} Done`}</small>
        </h2>
        <ol className="club-owner-start__steps">
          {rows.map((row, index) => (
            <li key={row.label}>
              {row.done ? (
                <span className="club-owner-start__key club-owner-start__key--done">
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3 8.5l3.2 3.2L13 4.8" />
                  </svg>
                  {row.label}
                  <span className="club-owner-start__sr">, Done</span>
                </span>
              ) : (
                <button
                  type="button"
                  className={`club-owner-start__key${index === next ? ' club-owner-start__key--lit' : ''}`}
                  onClick={() => {
                    haptic.selection();
                    row.go();
                  }}
                >
                  {row.label}
                </button>
              )}
            </li>
          ))}
        </ol>
        {going && <p className="club-owner-start__note">{going}</p>}
      </div>
    </section>
  );
}
