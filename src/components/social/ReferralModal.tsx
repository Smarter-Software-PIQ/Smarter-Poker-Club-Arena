/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  REFERRAL MODAL — 20% Club Referral Rake, Monday Auto-Payout,
 *  4-Referral Agent Goal (40%), Downline Rakeback Split (0%–50%), & Verification
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { writeClipboard } from '../../lib/share';
import { SpadeConsole } from '../console/SpadeConsole';
import { compactChips } from '../../utils/format';
import './ReferralModal.css';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { reportError } from '../../utils/errorReporter';
import {
  CLUB_REFERRAL_AGENT_GOAL_RATE_PCT,
  CLUB_REFERRAL_AGENT_GOAL_TARGET,
  CLUB_REFERRAL_RAKE_RATE_PCT,
  checkClubReferralUnverified,
  claimClubReferralRake,
  getClubReferralRakeSummary,
  requestClubAgentFromReferrals,
  setClubReferralDownlineRakeback,
  type ClubReferralRakeSummary,
} from '../../services/ClubReferralRakeService';

const DOWNLINE_RB_OPTIONS = [0, 10, 20, 25, 30, 40, 50] as const;

export interface ReferralModalProps {
  isOpen: boolean;
  onClose: () => void;
  referralCode: string;
  referralLink: string;
  totalReferrals: number | null;
  /** Resolved club UUID for live 20% referral rake tracking, splits, goal & claiming. */
  clubId?: string | null;
}

export function ReferralModal({
  isOpen,
  onClose,
  referralCode,
  referralLink,
  totalReferrals,
  clubId = null,
}: ReferralModalProps) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [summary, setSummary] = useState<ClubReferralRakeSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimMessage, setClaimMessage] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [savingSplitFor, setSavingSplitFor] = useState<string | null>(null);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [requestingAgent, setRequestingAgent] = useState(false);
  const [agentMessage, setAgentMessage] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const copyRequest = useRef(0);
  const summaryRequest = useRef(0);

  useEffect(() => {
    copyRequest.current += 1;
    setCopied(false);
    setCopyError(false);
    return () => {
      copyRequest.current += 1;
    };
  }, [isOpen, referralLink]);

  const loadSummary = useCallback(async (targetClubId: string) => {
    const req = ++summaryRequest.current;
    setSummaryLoading(true);
    const result = await getClubReferralRakeSummary(targetClubId);
    if (req !== summaryRequest.current) return;
    setSummary(result);
    setSummaryLoading(false);
  }, []);

  useEffect(() => {
    summaryRequest.current += 1;
    setSummary(null);
    setShowBreakdown(false);
    setClaiming(false);
    setClaimMessage(null);
    setClaimError(null);
    setSavingSplitFor(null);
    setSplitError(null);
    setRequestingAgent(false);
    setAgentMessage(null);
    setAgentError(null);
    if (!isOpen || !clubId) {
      setSummaryLoading(false);
      return;
    }
    void loadSummary(clubId);
    void checkClubReferralUnverified(clubId);
    return () => {
      summaryRequest.current += 1;
    };
  }, [isOpen, clubId, loadSummary]);

  const dialogRef = useFocusTrap(isOpen);
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose]);

  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  if (!isOpen) return null;

  const handleCopy = async () => {
    if (!referralLink) return;
    const request = ++copyRequest.current;
    setCopyError(false);
    try {
      await writeClipboard(referralLink);
    } catch (error) {
      reportError(error, 'ReferralModal.copy');
      if (request === copyRequest.current) setCopyError(true);
      return;
    }
    if (request !== copyRequest.current) return;
    setCopied(true);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopied(false);
    }, 2000);
  };

  const handleClaim = async () => {
    if (!clubId || claiming || !summary || !summary.eligible || summary.claimableAmount <= 0) {
      return;
    }
    setClaiming(true);
    setClaimError(null);
    setClaimMessage(null);
    const res = await claimClubReferralRake(clubId);
    setClaiming(false);
    if (!res.success) {
      setClaimError(res.error || 'Could Not Add Referral Rake To Balance.');
      return;
    }
    const added = res.amount ?? 0;
    const dlPaid = res.downlinePaid ?? 0;
    setClaimMessage(
      dlPaid > 0
        ? `Added ${compactChips(added)} Chips To Your Balance (${compactChips(dlPaid)} Sent As Downline Rakeback)!`
        : `Added ${compactChips(added)} Chips To Your Balance!`
    );
    await loadSummary(clubId);
  };

  const handleSplitChange = async (refereeId: string, sharePct: number) => {
    if (!clubId || savingSplitFor) return;
    setSavingSplitFor(refereeId);
    setSplitError(null);
    const res = await setClubReferralDownlineRakeback(clubId, refereeId, sharePct);
    setSavingSplitFor(null);
    if (!res.success) {
      setSplitError(res.error || 'Could Not Update Downline Rakeback.');
      return;
    }
    await loadSummary(clubId);
  };

  const handleRequestAgent = async () => {
    if (!clubId || requestingAgent || !summary || !summary.agentGoalReached) return;
    setRequestingAgent(true);
    setAgentError(null);
    setAgentMessage(null);
    const res = await requestClubAgentFromReferrals(clubId);
    setRequestingAgent(false);
    if (!res.success) {
      setAgentError(res.error || 'Could Not Submit Agent Request.');
      return;
    }
    setAgentMessage(
      res.alreadyPending
        ? 'Your 40% Agent Request Is Already Pending Club Owner Review.'
        : '40% Agent Request Sent To The Club Owner!'
    );
    await loadSummary(clubId);
  };

  const displayedTotalReferrals = summary !== null ? summary.totalReferrals : totalReferrals;
  const ratePct = summary?.ratePct ?? CLUB_REFERRAL_RAKE_RATE_PCT;
  const goalTarget = summary?.agentGoalTarget ?? CLUB_REFERRAL_AGENT_GOAL_TARGET;
  const goalRatePct = summary?.agentGoalRatePct ?? CLUB_REFERRAL_AGENT_GOAL_RATE_PCT;
  const goalProgress =
    summary !== null
      ? summary.agentGoalProgress
      : Math.min(Math.max(0, totalReferrals ?? 0), goalTarget);
  const goalRemaining = Math.max(0, goalTarget - goalProgress);
  const goalPct = Math.min(100, Math.round((goalProgress / Math.max(1, goalTarget)) * 100));

  return (
    <div className="referral-overlay" onClick={onClose} role="presentation">
      <div
        ref={dialogRef}
        className="rfc"
        role="dialog"
        aria-modal="true"
        aria-labelledby="referral-title"
        onClick={(e) => e.stopPropagation()}
      >
        <SpadeConsole
          onClose={onClose}
          eyebrow="Club Referrals"
          title="Invite & Earn"
          titleId="referral-title"
          pill={`${ratePct}% Rake`}
          pillInk="gold"
          foot="foot"
          className="rfc__console"
        >
          <p className="sc-copy sc-copy--center">
            Invite Your Friends To The Club And Earn{' '}
            <strong className="sc-ink--gold">{ratePct}% Of Their Rake Forever!</strong>
          </p>

          <p className="sc-copy sc-copy--center rfc__schedule">
            Paid Automatically Every Monday Morning (Email &amp; Phone Verification Required).
          </p>

          <div className="rfc__row">
            <span className="sc-label sc-ink--blue">Your Total Referrals</span>
            <span className="rfc__figure sc-ink--silver">
              {displayedTotalReferrals === null
                ? 'Unavailable'
                : compactChips(displayedTotalReferrals)}
            </span>
          </div>

          {(!summary || !summary.isAgent) && (
            <div className="rfc__goal" aria-label="Agent Upgrade Goal">
              <div className="rfc__goal-head">
                <span className="sc-label sc-ink--blue">
                  Agent Goal ({goalRatePct}% Rake Share)
                </span>
                <span className="rfc__goal-count sc-ink--gold">
                  {goalProgress} / {goalTarget} Referrals
                </span>
              </div>
              <div
                className="rfc__goal-bar"
                role="progressbar"
                aria-valuenow={goalProgress}
                aria-valuemin={0}
                aria-valuemax={goalTarget}
                aria-label="Referrals Toward 40% Agent Status"
              >
                <div className="rfc__goal-fill" style={{ width: `${goalPct}%` }} />
              </div>
              {summary?.agentRequest?.status === 'pending' ? (
                <p className="sc-copy sc-ink--gold rfc__goal-status" role="status">
                  40% Agent Request Pending Club Owner Review
                </p>
              ) : summary?.agentGoalReached ? (
                <div className="rfc__goal-action">
                  <span className="rfc__note">
                    Goal Reached! Request Agent Status To Upgrade To {goalRatePct}%.
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRequestAgent()}
                    disabled={requestingAgent || !clubId}
                    className="rfc-word sc-ink--green"
                  >
                    {requestingAgent ? 'Sending...' : `Request Agent (${goalRatePct}%)`}
                  </button>
                </div>
              ) : (
                <p className="sc-copy rfc__note">
                  Refer {goalRemaining} More {goalRemaining === 1 ? 'Player' : 'Players'} To Unlock
                  Agent Status At {goalRatePct}%.
                </p>
              )}
              {agentMessage && (
                <p className="sc-copy sc-ink--green rfc__feedback" role="status">
                  {agentMessage}
                </p>
              )}
              {agentError && (
                <p className="sc-copy sc-ink--red rfc__feedback" role="alert">
                  {agentError}
                </p>
              )}
            </div>
          )}

          {clubId && (summaryLoading || summary) && (
            <div className="rfc__tracking" aria-label="Referral Rake Tracking">
              {summaryLoading && !summary ? (
                <p className="sc-copy sc-copy--center rfc__status">
                  Loading Referral Rake Tracking...
                </p>
              ) : summary ? (
                <>
                  {!summary.referrerFullyVerified && (
                    <p className="sc-copy sc-ink--red rfc__feedback" role="alert">
                      Verify Both Your Email And Phone Number To Receive Referral Rakeback.
                    </p>
                  )}

                  <div className="rfc__metrics">
                    <div className="rfc__metric">
                      <span className="sc-label sc-ink--blue">Referred Rake</span>
                      <span className="rfc__metric-val sc-ink--silver">
                        {compactChips(summary.totalRake)}
                      </span>
                    </div>
                    <div className="rfc__metric">
                      <span className="sc-label sc-ink--blue">Earned ({ratePct}%)</span>
                      <span className="rfc__metric-val sc-ink--gold">
                        {compactChips(summary.totalEarned)}
                      </span>
                    </div>
                    <div className="rfc__metric">
                      <span className="sc-label sc-ink--blue">Paid / Added</span>
                      <span className="rfc__metric-val sc-ink--silver">
                        {compactChips(summary.totalClaimed)}
                      </span>
                    </div>
                  </div>

                  {summary.pendingUnverifiedAmount > 0 && (
                    <p className="sc-copy sc-ink--gold rfc__note">
                      {compactChips(summary.pendingUnverifiedAmount)} Chips Waiting On Referred
                      Players To Verify Email &amp; Phone.
                    </p>
                  )}

                  <div className="rfc__claim-row">
                    <div className="rfc__claim-meta">
                      <span className="sc-label sc-ink--blue">Ready Now / Monday Auto</span>
                      <span
                        className={`rfc__figure ${
                          summary.eligible && summary.claimableAmount > 0
                            ? 'sc-ink--gold'
                            : 'sc-ink--silver'
                        }`}
                      >
                        {compactChips(summary.referrerClaimableAmount)}
                      </span>
                      {summary.downlineClaimableAmount > 0 && (
                        <span className="rfc__sub-note">
                          +{compactChips(summary.downlineClaimableAmount)} Downline Rakeback
                        </span>
                      )}
                    </div>
                    {summary.eligible && (
                      <button
                        type="button"
                        onClick={() => void handleClaim()}
                        disabled={claiming || summary.claimableAmount <= 0}
                        className={`rfc-word ${
                          summary.claimableAmount > 0 ? 'sc-ink--green' : 'sc-ink--white'
                        }`}
                      >
                        {claiming ? 'Adding...' : 'Add To Balance'}
                      </button>
                    )}
                  </div>

                  {summary.isAgent && (
                    <p className="sc-copy rfc__note">
                      Active Club Agents Earn Their Agent Commission Rate Instead Of The {ratePct}%
                      Player Referral Share.
                    </p>
                  )}

                  {!summary.isAgent && summary.isDiamondClub && (
                    <p className="sc-copy rfc__note">
                      Chip Balance Claims Are Available In Chip Clubs.
                    </p>
                  )}

                  {claimMessage && (
                    <p className="sc-copy sc-ink--green rfc__feedback" role="status">
                      {claimMessage}
                    </p>
                  )}

                  {claimError && (
                    <p className="sc-copy sc-ink--red rfc__feedback" role="alert">
                      {claimError}
                    </p>
                  )}

                  {splitError && (
                    <p className="sc-copy sc-ink--red rfc__feedback" role="alert">
                      {splitError}
                    </p>
                  )}

                  {summary.referrals.length > 0 && (
                    <div className="rfc__breakdown">
                      <button
                        type="button"
                        className="rfc-word rfc__toggle sc-ink--blue"
                        aria-expanded={showBreakdown}
                        onClick={() => setShowBreakdown((prev) => !prev)}
                      >
                        {showBreakdown
                          ? 'Hide Referral Breakdown'
                          : `Track Referrals & Rakeback (${summary.referrals.length})`}
                      </button>
                      {showBreakdown && (
                        <ul className="rfc__ref-list" aria-label="Referred Players">
                          {summary.referrals.map((ref) => (
                            <li key={ref.userId} className="rfc__ref-item">
                              <div className="rfc__ref-top">
                                <span className="rfc__ref-name">
                                  {ref.username}
                                  {!ref.phoneVerified ? (
                                    <span className="rfc__badge rfc__badge--warn">
                                      Phone Unverified
                                    </span>
                                  ) : !ref.emailVerified ? (
                                    <span className="rfc__badge rfc__badge--warn">
                                      Email Unverified
                                    </span>
                                  ) : (
                                    <span className="rfc__badge rfc__badge--ok">Verified</span>
                                  )}
                                </span>
                                <span className="rfc__ref-stats">
                                  <span className="rfc__ref-rake">
                                    Rake {compactChips(ref.totalRake)}
                                  </span>
                                  <span className="rfc__ref-earned sc-ink--gold">
                                    +{compactChips(ref.earned20Pct)}
                                  </span>
                                </span>
                              </div>
                              {!summary.isAgent && (
                                <div className="rfc__ref-split">
                                  <label
                                    htmlFor={`rb-split-${ref.userId}`}
                                    className="rfc__split-label"
                                  >
                                    Give Rakeback (Up To 50% Of Your 20%):
                                  </label>
                                  <select
                                    id={`rb-split-${ref.userId}`}
                                    aria-label={`Downline Rakeback For ${ref.username}`}
                                    className="rfc__split-select"
                                    value={Math.round(ref.downlineSharePct)}
                                    disabled={savingSplitFor === ref.userId}
                                    onChange={(e) =>
                                      void handleSplitChange(ref.userId, Number(e.target.value))
                                    }
                                  >
                                    {DOWNLINE_RB_OPTIONS.map((pct) => (
                                      <option key={pct} value={pct}>
                                        {pct}% ({((pct * ratePct) / 100).toFixed(0)}% Gross Rake)
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </>
              ) : null}
            </div>
          )}

          {copyError && (
            <p className="sc-copy sc-ink--red" role="alert">
              The Link Could Not Be Copied. Select It And Copy Manually.
            </p>
          )}

          <div className="rfc__link">
            <span className="sc-label sc-ink--blue">Your Referral Link</span>
            <div className="rfc__link-row">
              <input
                readOnly
                value={referralLink}
                placeholder="Preparing Your Link..."
                aria-label="Your Referral Link"
                className="rfc__input"
              />
              <button
                type="button"
                onClick={handleCopy}
                disabled={!referralLink}
                className={`rfc-word ${copied ? 'sc-ink--green' : 'sc-ink--white'}`}
              >
                {copied ? 'Copied!' : 'Copy'}
              </button>
            </div>
          </div>

          <div className="rfc__row">
            <span className="sc-label sc-ink--blue">Or Share Code</span>
            <strong className="rfc__code sc-ink--silver">{referralCode}</strong>
          </div>

          <div className="rfc__actions">
            <button
              type="button"
              className="rfc-word sc-ink--white"
              onClick={onClose}
              aria-label="Close"
            >
              Close
            </button>
          </div>
        </SpadeConsole>
      </div>
    </div>
  );
}

export default ReferralModal;
