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
  reviewClubReferralAgentRequest,
  type ClubReferralOwnerOverview,
} from '../../services/ClubReferralRakeService';

export interface ReferralOwnerPanelProps {
  clubId: string;
  onApproved?: () => void;
}

export function ReferralOwnerPanel({ clubId, onApproved }: ReferralOwnerPanelProps) {
  const [overview, setOverview] = useState<ClubReferralOwnerOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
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

  if (loading && !overview) {
    return (
      <div className="rfc__owner-panel" aria-label="Club Owner Referral Controls">
        <p className="sc-copy rfc__status">Loading Club Referral Overview...</p>
      </div>
    );
  }

  if (!overview) return null;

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
            {overview.pendingRequests.map((req) => (
              <li key={req.id} className="rfc__ref-item">
                <div className="rfc__ref-top">
                  <span className="rfc__ref-name">
                    {req.playerName}
                    <span className="rfc__badge rfc__badge--ok">
                      {req.referralCountAtRequest} Verified Refs
                    </span>
                  </span>
                  <span className="rfc__ref-earned sc-ink--gold">
                    {Math.round(req.requestedCommissionRate * 100)}% Agent
                  </span>
                </div>
                <div className="rfc__owner-actions">
                  <a
                    className="rfc-word sc-ink--blue"
                    href={`/hub/messenger?to=${encodeURIComponent(req.userId)}`}
                  >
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
            ))}
          </ul>
        </div>
      )}

      {(overview.eligibleFourPlusCandidates ?? []).length > 0 && (
        <div className="rfc__owner-requests">
          <span className="sc-label sc-ink--gold">
            Hit 4+ Verified Referrals ({(overview.eligibleFourPlusCandidates ?? []).length})
          </span>
          <ul className="rfc__ref-list" aria-label="Players With 4+ Verified Referrals">
            {(overview.eligibleFourPlusCandidates ?? []).map((cand) => (
              <li key={cand.userId} className="rfc__ref-item">
                <div className="rfc__ref-top">
                  <span className="rfc__ref-name">
                    {cand.playerName}
                    <span className="rfc__badge rfc__badge--ok">
                      {cand.verifiedReferrals}/{cand.totalReferrals} Verified
                    </span>
                    <span className="rfc__badge">{cand.activeReferralsWithTxs} Active Play</span>
                  </span>
                  <a
                    className="rfc-word sc-ink--blue"
                    href={`/hub/messenger?to=${encodeURIComponent(cand.userId)}`}
                  >
                    Message Player
                  </a>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default ReferralOwnerPanel;
