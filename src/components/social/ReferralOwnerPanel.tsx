/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  REFERRAL OWNER PANEL — Pending 4-Referral 40% Agent Requests &
 *  Monday Auto-Payout Dry-Run / Treasury Shortfall Monitor
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import React, { useState, useEffect, useCallback } from 'react';
import { compactChips } from '../../utils/format';
import './ReferralModal.css';
import {
  getClubReferralOwnerOverview,
  promoteReferrerToAgent,
  reviewClubReferralAgentRequest,
  type ClubReferralOwnerOverview,
  type OwnerFourPlusPlayer,
} from '../../services/ClubReferralRakeService';

export interface ReferralOwnerPanelProps {
  clubId: string;
  onApproved?: () => void;
}

/** World Hub's messenger opens a conversation from recipientId, and only that. */
const messageHref = (userId: string) => `/hub/messenger?recipientId=${encodeURIComponent(userId)}`;

/** Red is a reason to look before promoting, never a verdict. */
function QualityBadges({ player }: { player: OwnerFourPlusPlayer }) {
  const badge = (fine: boolean) => `rfc__badge ${fine ? 'rfc__badge--ok' : 'rfc__badge--warn'}`;
  return (
    <div className="rfc__owner-quality">
      <span className={badge(player.played * 2 >= player.total)}>
        {player.played} Of {player.total} Played
      </span>
      <span className={badge(player.sharedDevice === 0)}>{player.sharedDevice} Share A Device</span>
      <span className={badge(player.sharedIp === 0)}>{player.sharedIp} Share An IP</span>
    </div>
  );
}

export function ReferralOwnerPanel({ clubId, onApproved }: ReferralOwnerPanelProps) {
  const [overview, setOverview] = useState<ClubReferralOwnerOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const data = await getClubReferralOwnerOverview(clubId);
    setOverview(data);
    setLoading(false);
  }, [clubId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleReview = async (requestId: string, decision: 'approved' | 'declined') => {
    if (busyId) return;
    setBusyId(requestId);
    setFeedback(null);
    setErrorMsg(null);
    const res = await reviewClubReferralAgentRequest(requestId, decision);
    setBusyId(null);
    if (!res.success) {
      setErrorMsg(res.error || 'Could Not Process Agent Request.');
      return;
    }
    if (decision === 'approved') {
      setFeedback(`Approved 40% Agent! ${res.attachedPlayers ?? 0} Referred Players Attached.`);
      onApproved?.();
    } else {
      setFeedback('Agent Request Declined.');
    }
    await load();
  };

  const handlePromote = async (userId: string) => {
    if (busyId) return;
    if (confirmId !== userId) {
      setConfirmId(userId);
      return;
    }
    setConfirmId(null);
    setBusyId(userId);
    setFeedback(null);
    setErrorMsg(null);
    const res = await promoteReferrerToAgent(clubId, userId);
    setBusyId(null);
    if (!res.success) {
      setErrorMsg(res.error || 'Could Not Promote That Player.');
      return;
    }
    setFeedback(`Promoted To 40% Agent! ${res.attachedPlayers} Referred Players Attached.`);
    onApproved?.();
    await load();
  };

  if (loading && !overview) {
    return (
      <div className="rfc__owner-panel" aria-label="Club Owner Referral Controls">
        <p className="sc-copy rfc__status">Loading Club Referral Overview...</p>
      </div>
    );
  }

  if (!overview) return null;
  const players = overview.fourPlusPlayers ?? [];
  const fourPlus = players.filter((p) => !p.hasPendingRequest);

  return (
    <div className="rfc__owner-panel" aria-label="Club Owner Referral Controls">
      <div className="rfc__goal-head">
        <span className="sc-label sc-ink--gold">Club Owner: Monday Dry-Run &amp; Agent Queue</span>
        <span className="rfc__sub-note">
          Paid To Date: {compactChips(overview.totalPaidToDate)}
        </span>
      </div>

      <div className="rfc__metrics">
        <div className="rfc__metric">
          <span className="sc-label sc-ink--blue">Treasury</span>
          <span className="rfc__metric-val sc-ink--silver">
            {compactChips(overview.clubTreasury)}
          </span>
        </div>
        <div className="rfc__metric">
          <span className="sc-label sc-ink--blue">Monday Due</span>
          <span className="rfc__metric-val sc-ink--gold">
            {compactChips(overview.upcomingMondayLiability)}
          </span>
        </div>
        <div className="rfc__metric">
          <span className="sc-label sc-ink--blue">Held Unverified</span>
          <span className="rfc__metric-val sc-ink--silver">
            {compactChips(overview.unverifiedHeldTotal)}
          </span>
        </div>
      </div>

      {overview.treasuryShortfall > 0 && (
        <p className="sc-copy sc-ink--red rfc__feedback" role="alert">
          Treasury Shortfall: Add {compactChips(overview.treasuryShortfall)} Chips Before Monday
          Morning Auto-Payout.
        </p>
      )}

      {feedback && (
        <p className="sc-copy sc-ink--green rfc__feedback" role="status">
          {feedback}
        </p>
      )}
      {errorMsg && (
        <p className="sc-copy sc-ink--red rfc__feedback" role="alert">
          {errorMsg}
        </p>
      )}

      {overview.pendingRequests.length > 0 && (
        <div className="rfc__owner-requests">
          <span className="sc-label sc-ink--blue">
            Pending 40% Agent Requests ({overview.pendingRequests.length})
          </span>
          <ul className="rfc__ref-list" aria-label="Pending 40% Agent Requests">
            {overview.pendingRequests.map((req) => {
              const quality = players.find((p) => p.userId === req.userId);
              return (
                <li key={req.id} className="rfc__ref-item">
                  <div className="rfc__ref-top">
                    <span className="rfc__ref-name">
                      {req.playerName}
                      <span className="rfc__badge rfc__badge--ok">
                        {quality?.verified ?? req.referralCountAtRequest} Verified Refs
                      </span>
                    </span>
                    <span className="rfc__ref-earned sc-ink--gold">
                      {Math.round(req.requestedCommissionRate * 100)}% Agent
                    </span>
                  </div>
                  {quality && <QualityBadges player={quality} />}
                  <div className="rfc__owner-actions">
                    <a className="rfc-word sc-ink--blue" href={messageHref(req.userId)}>
                      Message
                    </a>
                    <button
                      type="button"
                      className="rfc-word sc-ink--green"
                      disabled={busyId === req.id}
                      onClick={() => void handleReview(req.id, 'approved')}
                    >
                      {busyId === req.id ? 'Working...' : 'Approve 40%'}
                    </button>
                    <button
                      type="button"
                      className="rfc-word sc-ink--red"
                      disabled={busyId === req.id}
                      onClick={() => void handleReview(req.id, 'declined')}
                    >
                      Decline
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {fourPlus.length > 0 && (
        <div className="rfc__owner-requests">
          <span className="sc-label sc-ink--blue">
            4+ Verified Referrals, Not Agents Yet ({fourPlus.length})
          </span>
          <ul className="rfc__ref-list" aria-label="Players With 4 Or More Verified Referrals">
            {fourPlus.map((player) => (
              <li key={player.userId} className="rfc__ref-item">
                <div className="rfc__ref-top">
                  <span className="rfc__ref-name">{player.playerName}</span>
                  <span className="rfc__ref-earned sc-ink--silver">
                    {player.verified} Of {player.total} Verified
                  </span>
                </div>
                <QualityBadges player={player} />
                <div className="rfc__owner-actions">
                  <a className="rfc-word sc-ink--blue" href={messageHref(player.userId)}>
                    Message
                  </a>
                  <button
                    type="button"
                    className="rfc-word sc-ink--green"
                    disabled={busyId !== null}
                    onClick={() => void handlePromote(player.userId)}
                  >
                    {busyId === player.userId
                      ? 'Working...'
                      : confirmId === player.userId
                        ? 'Tap Again To Confirm'
                        : 'Promote To 40% Agent'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {overview.promoSummary && overview.promoSummary.decemberSignups > 0 && (
        <div className="rfc__owner-requests">
          <span className="sc-label sc-ink--blue">December Signups In This Club</span>
          <div className="rfc__metrics">
            <div className="rfc__metric">
              <span className="sc-label sc-ink--blue">Signed Up</span>
              <span className="rfc__metric-val sc-ink--silver">
                {overview.promoSummary.decemberSignups}
              </span>
            </div>
            <div className="rfc__metric">
              <span className="sc-label sc-ink--blue">Free 25 Paid</span>
              <span className="rfc__metric-val sc-ink--silver">
                {overview.promoSummary.freeChipsPaid} Of {overview.promoSummary.phoneVerified}
              </span>
            </div>
            <div className="rfc__metric">
              <span className="sc-label sc-ink--blue">1 USD VIP</span>
              <span className="rfc__metric-val sc-ink--silver">
                {overview.promoSummary.vipDollarSignups}
              </span>
            </div>
          </div>
          {overview.promoSummary.freeChipsOwed > 0 && (
            <p className="sc-copy sc-ink--red rfc__feedback" role="status">
              {overview.promoSummary.freeChipsOwed} Verified Players Are Still Owed Their Free 25.
              Paid When They Next Open The App.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default ReferralOwnerPanel;
