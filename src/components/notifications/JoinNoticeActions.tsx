/**
 * JOIN NOTICE ACTIONS (Dan, 2026-12-11)
 *
 * A join notice in the notifications list can be acted on where it is read:
 *
 *  - "Requested To Join", still pending, and the viewer is the club's owner,
 *    co-owner or admin: Approve (lit) and Deny. Both ask first, then call the
 *    World Hub route /api/club-arena/join-request-decision, which runs the
 *    existing fn_review_join_request UNDER THE VIEWER'S OWN SESSION. Nothing
 *    here grants a privilege; the database refuses anyone else.
 *  - Answered already (by this viewer, another admin, or the player leaving):
 *    the current state is shown instead of buttons. The feed reads that state
 *    at feed time, and the decision route answers with it, so answering twice
 *    shows "Already Approved" instead of an error.
 *  - A member who joined: View Player (the club member record) and Send
 *    Welcome Message (Messenger opened to that player with a suggested draft
 *    the viewer sends themselves; nothing is ever sent from here).
 */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useIsMounted } from '../../hooks/useIsMounted';
import { supabase } from '../../lib/supabase';
import { leaveForHub } from '../../lib/openExternal';
import { confirmDialog } from '../common/confirmDialog';
import { useToast } from '../common/Toast';
import { reportError } from '../../utils/errorReporter';
import { titleCase } from '../../utils/titleCase';
import './JoinNoticeActions.css';
import {
  JOIN_NOTICE_STATES,
  joinStatusLabel,
  type JoinNotice,
  type JoinNoticeState,
} from './joinNotice';

const OUTCOME_TOAST: Record<string, string> = {
  approved: 'Player Approved',
  declined: 'Request Declined',
  already_approved: 'Already Approved',
  already_declined: 'Already Declined',
  no_longer_pending: 'This Request Is No Longer Pending',
  still_pending: 'Still Pending. Refresh And Try Again.',
};

export default function JoinNoticeActions({
  notice,
  playerName,
  onState,
}: {
  notice: JoinNotice;
  playerName: string | null | undefined;
  onState: (state: JoinNoticeState) => void;
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const isMounted = useIsMounted();
  const busyRef = useRef(false);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const name = titleCase(playerName || 'This Player');
  const status = joinStatusLabel(notice);
  const reviewable = notice.requested && notice.state === 'pending' && notice.canReview;
  const member = notice.state === 'active';

  const decide = async (decision: 'approve' | 'deny') => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const club = titleCase(notice.clubName || 'This Club');
      const confirmed = await confirmDialog({
        title: decision === 'approve' ? 'Approve Join Request' : 'Deny Join Request',
        message:
          decision === 'approve'
            ? `Admit ${name} To ${club}?`
            : `Deny ${name}'s Request To Join ${club}?`,
        confirmText: decision === 'approve' ? 'Approve' : 'Deny',
        variant: decision === 'approve' ? 'default' : 'danger',
      });
      if (!confirmed || !isMounted.current) return;
      setBusy(decision);
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (!isMounted.current) return;
      if (sessionError) throw sessionError;
      const token = data?.session?.access_token;
      if (!token) throw new Error('Sign In To Answer This Request');
      const res = await fetch('/api/club-arena/join-request-decision', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ clubId: notice.clubId, playerId: notice.playerId, decision }),
      });
      const json = await res.json().catch(() => null);
      if (!isMounted.current) return;
      if (!res.ok || json?.success !== true) {
        throw new Error(
          typeof json?.error === 'string'
            ? json.error
            : 'The Decision Could Not Be Confirmed. Refresh Before Trying Again.'
        );
      }
      if (JOIN_NOTICE_STATES.includes(json.state)) onState(json.state);
      const message = OUTCOME_TOAST[json.outcome] || 'Request Updated';
      if (json.outcome === 'approved' || json.outcome === 'declined') toast.success(message);
      else toast.info(message);
    } catch (error) {
      reportError(error, 'JoinNoticeActions.decide');
      if (isMounted.current) {
        toast.error(
          error instanceof Error && error.message
            ? error.message
            : 'The Decision Could Not Be Confirmed. Refresh Before Trying Again.'
        );
      }
    } finally {
      busyRef.current = false;
      if (isMounted.current) setBusy(null);
    }
  };

  return (
    <div className="ca-join-notice" aria-label={`Join Request Actions For ${name}`}>
      {status && (
        <p className="ca-join-notice__status" data-tone={status.tone} role="status">
          {status.text}
        </p>
      )}
      <div
        className={`ca-join-notice__keys arena-switch arena-ops-keys${reviewable ? ' ca-join-notice__keys--three' : ''}`}
      >
        {reviewable && (
          <>
            <button
              type="button"
              className="ca-join-notice__primary"
              disabled={!!busy}
              aria-busy={busy === 'approve' || undefined}
              onClick={() => void decide('approve')}
            >
              {busy === 'approve' ? 'Approving...' : 'Approve'}
            </button>
            <button
              type="button"
              disabled={!!busy}
              aria-busy={busy === 'deny' || undefined}
              onClick={() => void decide('deny')}
            >
              {busy === 'deny' ? 'Denying...' : 'Deny'}
            </button>
          </>
        )}
        {(member || (notice.requested && notice.state === 'pending')) && (
          <button
            type="button"
            onClick={() => navigate(`/clubs/${notice.clubId}/members/${notice.playerId}`)}
          >
            View Player
          </button>
        )}
        {member && (
          <button
            type="button"
            className={reviewable ? undefined : 'ca-join-notice__primary'}
            onClick={() => leaveForHub(notice.welcomeLink)}
          >
            Send Welcome Message
          </button>
        )}
      </div>
    </div>
  );
}
