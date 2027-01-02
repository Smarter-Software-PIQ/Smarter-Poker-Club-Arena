/**
 * INVITE BACK (2027-01-01). A Spin or a Sit N Go is over and the players who
 * were just in it are still here. One tap invites them all to the open game
 * Play Again leads to. A heads-up result has its own two-sided rematch instead.
 *
 * It sends invites and nothing else: nobody is moved, seated or charged. Its
 * reads are loaded on demand: the result card is in the first download, and a
 * failure here leaves the card exactly as it was.
 */
import { useEffect, useRef, useState } from 'react';
import { reportError } from '../../utils/errorReporter';
import './UpNextEvents.css';

const inviteService = () => import('../../services/TableInviteService');

export default function InviteBack({
  tournamentId,
  userId,
}: {
  tournamentId: string;
  userId?: string;
}) {
  const [others, setOthers] = useState<string[]>([]);
  const [line, setLine] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle');
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    setOthers([]);
    setLine('');
    setState('idle');
    if (!userId) return undefined;
    let current = true;
    inviteService()
      .then(({ readTablemates }) => readTablemates(tournamentId, userId))
      .then((ids) => {
        if (current) setOthers(ids);
      })
      .catch((error: unknown) =>
        reportError(error, 'InviteBack.players_read_failed', { tournamentId })
      );
    return () => {
      current = false;
    };
  }, [tournamentId, userId]);

  if (others.length === 0) return null;

  const inviteBack = async () => {
    if (state !== 'idle') return;
    setState('sending');
    setLine('');
    try {
      const { findPlayAgainDestination } = await import('../../services/playAgain');
      const next = await findPlayAgainDestination(tournamentId);
      if (!next.tournamentId) {
        if (!alive.current) return;
        setLine('No New Game Is Open Yet. Try Again In A Moment.');
        setState('idle');
        return;
      }
      const { describeGameInvites, sendGameInvites } = await inviteService();
      const result = await sendGameInvites(
        { kind: 'tournament', tournamentId: next.tournamentId },
        others
      );
      if (!alive.current) return;
      const said = describeGameInvites(result);
      setLine(said.tone === 'good' ? `${said.text} Tap Play Again To Take Your Seat.` : said.text);
      setState(said.tone === 'good' ? 'done' : 'idle');
    } catch (error) {
      reportError(error, 'InviteBack.send_failed', { tournamentId });
      if (!alive.current) return;
      setLine('Could Not Send Invite Right Now. Please Try Again.');
      setState('idle');
    }
  };

  return (
    <section className="up-next" role="group" aria-label="Play Them Again">
      <ul className="up-next__rows">
        <li>
          <button
            type="button"
            className="up-next__row"
            disabled={state !== 'idle'}
            onClick={() => void inviteBack()}
          >
            <span className="up-next__copy">
              <strong>{state === 'done' ? 'Invites Sent' : 'Invite Them Back'}</strong>
              <small role="status">
                {line ||
                  (state === 'sending'
                    ? 'Finding The Next Game...'
                    : `Ask ${others.length === 1 ? 'Your Opponent' : `All ${others.length} Players`} To The Next Game`)}
              </small>
            </span>
            {state === 'idle' && <span className="up-next__go" aria-hidden="true" />}
          </button>
        </li>
      </ul>
    </section>
  );
}
