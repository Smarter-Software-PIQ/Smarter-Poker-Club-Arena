/**
 * A player invited to a club who has not joined it yet is taken to that club's
 * join page when they land on the arena home (Dan 2026-10-15: "AFTER THE
 * PERSON HAS CREATED THE ACCOUNT, VERIFIED THEIR NUMBER, IT SHOULD OPEN
 * DIRECTLY UP TO THAT CLUB TO JOIN").
 *
 * The signup flow already routes there on its own. This catches everyone the
 * flow could not carry: the player who skipped the phone step and came back
 * later, who confirmed their email on another device, or who closed the tab.
 * fn_club_invite_pending answers from the database, so it works on any device.
 *
 * Once per browser session: a player who backs out of the join page to look
 * around is not pushed into it again.
 */
import { useEffect, useState } from 'react';
import PokerTutorial from '../navigation/PokerTutorial';
import { useLocation, useNavigate } from 'react-router-dom';
import { getPendingClubInvite } from '../../services/ClubInviteService';
import { reportError } from '../../utils/errorReporter';

export const PENDING_INVITE_SHOWN_KEY = 'sp-pending-invite-forwarded';

const EXPLICIT_ARRIVAL_INTENT_KEYS = [
  'join',
  'c',
  'club',
  'clubId',
  'rescue',
  'create',
  'invite',
] as const;

function hasExplicitArrivalIntent(rawSearch: string): boolean {
  if (!rawSearch || rawSearch.length <= 1) return false;
  const params = new URLSearchParams(rawSearch);
  return EXPLICIT_ARRIVAL_INTENT_KEYS.some((key) => {
    const value = params.get(key);
    return value !== null && value.trim() !== '';
  });
}

export default function PendingInviteForward() {
  const navigate = useNavigate();
  const { search, hash } = useLocation();
  // A join/create link consumes its query before the invitation read finishes.
  // Remember that intent so neither an older pending invite nor the tutorial
  // can displace the requested deep-link action.
  // `?welcome=chips` is the post-verify-phone welcome landing, so it still
  // opens the Geeves tutorial once any pending invite check clears.
  const [explicitArrivalIntent] = useState(() => hasExplicitArrivalIntent(search));
  const [plainArrival] = useState(!hash && (!search || search === '?welcome=chips'));
  const [inviteCleared, setInviteCleared] = useState(false);

  useEffect(() => {
    if (explicitArrivalIntent || hasExplicitArrivalIntent(search)) {
      return;
    }
    // Once per browser session, and only spent on a real answer: the database
    // is asked once a session even when nothing is pending, while a failed
    // read tries again on the next visit. The key is shared with the World
    // Hub's forwarder on the same origin, so neither bounces a player back.
    try {
      if (window.sessionStorage.getItem(PENDING_INVITE_SHOWN_KEY)) {
        setInviteCleared(true);
        return;
      }
    } catch {
      /* storage unavailable: still forward once for this mount */
    }
    let alive = true;
    getPendingClubInvite()
      .then((pending) => {
        try {
          window.sessionStorage.setItem(
            PENDING_INVITE_SHOWN_KEY,
            pending ? pending.clubId : 'checked'
          );
        } catch {
          /* ignore */
        }
        if (!alive) return;
        if (!pending) {
          setInviteCleared(true);
          return;
        }
        navigate(pending.inAppPath);
      })
      .catch((err) => reportError(err, 'PendingInviteForward.read'));
    return () => {
      alive = false;
    };
  }, [explicitArrivalIntent, navigate, search]);

  return plainArrival && inviteCleared ? <PokerTutorial club={false} /> : null;
}
