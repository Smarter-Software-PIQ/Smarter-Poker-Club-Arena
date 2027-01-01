/**
 * INVITE BACK (2027-01-01). A Spin or a Sit N Go is over and the players who
 * were just in it are still here. One tap invites them all to the open game
 * Play Again leads to. A heads-up result has its own two-sided rematch instead.
 *
 * It sends invites and nothing else: nobody is moved, seated or charged.
 */
import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { describeGameInvites, sendGameInvites } from '../../services/TableInviteService';
import { reportError } from '../../utils/errorReporter';
import './UpNextEvents.css';

/** The largest game that starts when it fills. */
const MAX_TABLEMATES = 9;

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
    void supabase
      .from('tournament_players')
      .select('user_id')
      .eq('tournament_id', tournamentId)
      .neq('user_id', userId)
      .limit(MAX_TABLEMATES)
      .then(({ data, error }) => {
        if (!current) return;
        if (error) reportError(error, 'InviteBack.players_read_failed', { tournamentId });
        else setOthers([...new Set((data ?? []).map((row) => String(row.user_id)))]);
      });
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
