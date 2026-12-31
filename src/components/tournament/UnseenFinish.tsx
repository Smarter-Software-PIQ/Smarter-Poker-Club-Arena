/**
 * THE FINISH ITS PLAYER NEVER SAW (Dan 2026-12-30).
 *
 * Asks once after the app has settled, and again when a sign-in lands. It takes
 * its turn in the prompt lane like every other ask, and keeps it while the card
 * it brought back is up: never under a tutorial, never over a gate, and no
 * later ask lands on top of it (certificate 52899111466).
 *
 * Loaded by TournamentRankingHost after the first screen, so none of it is in
 * the download every player waits for.
 */
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { usePromptTurn } from '../../lib/promptLane';
import { restoreUnseenFinish } from '../../services/resultCardReceipts';

export default function UnseenFinish({ cardUp }: { cardUp: boolean }) {
  const [due, setDue] = useState(true);
  useMasterBusSubscription('AUTH_STATE_CHANGED', () => setDue(true));
  const pathnameRef = useRef('');
  pathnameRef.current = useLocation().pathname;
  const mayAsk = usePromptTurn('unseen-finish', due || cardUp).onScreen && due;
  useEffect(() => {
    if (!mayAsk) return;
    // It reports its own failures and never rejects.
    void restoreUnseenFinish(() => pathnameRef.current.startsWith('/table/')).then(() =>
      setDue(false)
    );
  }, [mayAsk]);
  return null;
}
