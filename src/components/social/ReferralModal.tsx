/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  REFERRAL MODAL — 20% Club Referral Rake, Monday Auto-Payout,
 *  4-Verified-Referral Agent Goal (40%), Downline Rakeback Split (0%–50%),
 *  Default Preset, Anti-Bait-and-Switch, Downline View, Owner Approval & CSV
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { KINGS_CLUB_UUID } from '../../lib/constants';
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { promoBannerUrl, showFallbackArt } from '../../lib/promoArt';
import { shareLink, writeClipboard } from '../../lib/share';
import { csvEscape, downloadCsv } from '../../utils/downloadCsv';
import { masterBus } from '../../core/MasterBus';
import { SpadeConsole } from '../console/SpadeConsole';
import { compactChips } from '../../utils/format';
import './ReferralModal.css';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { reportError } from '../../utils/errorReporter';
import { ReferralOwnerPanel } from './ReferralOwnerPanel';
import {
  CLUB_REFERRAL_AGENT_GOAL_RATE_PCT,
  CLUB_REFERRAL_AGENT_GOAL_TARGET,
  CLUB_REFERRAL_RAKE_RATE_PCT,
  attachMissedClubReferralCode,
  checkClubReferralUnverified,
  claimClubReferralRake,
  getClubReferralRakeSummary,
  getMyDownlineRakeback,
  nudgeClubReferralVerification,
  requestClubAgentFromReferrals,
  setClubReferralDefaultDownlineRakeback,
  setClubReferralDownlineRakeback,
  type ClubReferralRakeSummary,
  type MyDownlineRakebackInfo,
} from '../../services/ClubReferralRakeService';

// A promo grant can replace the standalone bonus notice. Its payload carries
// the club and milestone but no campaign id, so re-read that club on receipt.
function referralNoticeClub(row: Record<string, unknown> | null): string | undefined {
  const data = row?.data as Record<string, unknown> | undefined;
  if (typeof data?.club_id !== 'string') return;
  if (
    (row?.type === 'promo_play_through' && data.milestone === 'received') ||
    data.source === 'midway_referral' ||
    row?.type === 'referral_verified_unlocked' ||
    row?.type === 'referral_phone_unverified' ||
    row?.type === 'referral_email_unverified'
  )
    return data.club_id;
}

const DOWNLINE_RB_OPTIONS = [0, 10, 20, 25, 30, 40, 50] as const;

const PAYOUT_MODE_LABELS: Record<string, string> = {
  monday_auto: 'Monday Auto',
  manual_claim: 'Manual Claim',
  pre_promotion: 'Pre-Agent Promotion',
  split_reduction: 'Prior Split Settlement',
};

export interface ReferralModalProps {
  isOpen: boolean;
  onClose: () => void;
  referralCode: string;
  referralLink: string;
  totalReferrals: number | null;
  referralAmount?: number;
  staffInvite?: boolean;
  /** Resolved club UUID for live 20% referral rake tracking, splits, goal & claiming. */
  clubId?: string | null;
}

export function ReferralModal({
  isOpen,
  onClose,
  referralCode,
  referralLink,
  totalReferrals,
  referralAmount,
  staffInvite,
  clubId = null,
}: ReferralModalProps) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [summary, setSummary] = useState<ClubReferralRakeSummary | null>(null);
  const [downlineInfo, setDownlineInfo] = useState<MyDownlineRakebackInfo | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryUnread, setSummaryUnread] = useState(false);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [showPayoutHistory, setShowPayoutHistory] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimMessage, setClaimMessage] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [savingSplitFor, setSavingSplitFor] = useState<string | null>(null);
  const [savingDefaultSplit, setSavingDefaultSplit] = useState(false);
  const [splitMessage, setSplitMessage] = useState<string | null>(null);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [nudgingFor, setNudgingFor] = useState<string | null>(null);
  const [nudgeMessage, setNudgeMessage] = useState<string | null>(null);
  const [requestingAgent, setRequestingAgent] = useState(false);
  const [agentMessage, setAgentMessage] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [missedCode, setMissedCode] = useState('');
  const [attachingCode, setAttachingCode] = useState(false);
  const [attachMessage, setAttachMessage] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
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
    const [result, dl] = await Promise.all([
      getClubReferralRakeSummary(targetClubId),
      getMyDownlineRakeback(targetClubId),
    ]);
    if (req !== summaryRequest.current) return;
    // A refresh that could not be read keeps the last figures it did read.
    setSummary((held) => result ?? held);
    setDownlineInfo((held) => dl ?? held);
    setSummaryUnread(result === null);
    setSummaryLoading(false);
  }, []);

  useEffect(() => {
    summaryRequest.current += 1;
    setSummary(null);
    setDownlineInfo(null);
    setSummaryUnread(false);
    setShowBreakdown(false);
    setShowPayoutHistory(false);
    setClaiming(false);
    setClaimMessage(null);
    setClaimError(null);
    setSavingSplitFor(null);
    setSavingDefaultSplit(false);
    setSplitMessage(null);
    setSplitError(null);
    setNudgingFor(null);
    setNudgeMessage(null);
    setRequestingAgent(false);
    setAgentMessage(null);
    setAgentError(null);
    setMissedCode('');
    setAttachingCode(false);
    setAttachMessage(null);
    setAttachError(null);
    if (!isOpen || !clubId) {
      setSummaryLoading(false);
      return;
    }
    void loadSummary(clubId);
    void checkClubReferralUnverified(clubId);
    const refresh = () => void loadSummary(clubId);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const offBalance = masterBus.subscribe('BALANCE_UPDATED', refresh);
    const offNotice = masterBus.subscribe('NOTIFICATION_RECEIVED', ({ payload }) => {
      if (referralNoticeClub(payload.notification) === clubId) refresh();
    });
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', refresh);
    return () => {
      summaryRequest.current += 1;
      offBalance();
      offNotice();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', refresh);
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

  const handleNativeShare = async () => {
    if (!referralLink) return;
    const outcome = await shareLink({
      source: 'ReferralModal.share',
      title: 'Join My Poker Club On Smarter.Poker',
      text: `Use My Invite Link Or Code ${referralCode} To Join The Club!`,
      url: referralLink,
    });
    if (outcome === 'copied') {
      setCopied(true);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 2000);
    } else if (outcome === 'failed') {
      setCopyError(true);
    }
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
    setSplitMessage(null);
    const res = await setClubReferralDownlineRakeback(clubId, refereeId, sharePct);
    setSavingSplitFor(null);
    if (!res.success) {
      setSplitError(res.error || 'Could Not Update Downline Rakeback.');
      return;
    }
    if (res.settledPrior) {
      setSplitMessage('Settled Accrued Rake At The Prior Split Before Applying Your New Split.');
    }
    await loadSummary(clubId);
  };

  const handleDefaultSplitChange = async (sharePct: number) => {
    if (!clubId || savingDefaultSplit) return;
    setSavingDefaultSplit(true);
    setSplitError(null);
    setSplitMessage(null);
    const res = await setClubReferralDefaultDownlineRakeback(clubId, sharePct);
    setSavingDefaultSplit(false);
    if (!res.success) {
      setSplitError(res.error || 'Could Not Save Default Rakeback Split.');
      return;
    }
    setSplitMessage(
      `Default Split Saved: ${sharePct}% Of Your 20% (${((sharePct * ratePct) / 100).toFixed(0)}% Gross Rake).`
    );
    await loadSummary(clubId);
  };

  const handleNudge = async (refereeId: string, username: string) => {
    if (!clubId || nudgingFor) return;
    setNudgingFor(refereeId);
    setNudgeMessage(null);
    setSplitError(null);
    const res = await nudgeClubReferralVerification(clubId, refereeId);
    setNudgingFor(null);
    if (!res.success) {
      setSplitError(res.error || 'Could Not Send Reminder.');
      return;
    }
    setNudgeMessage(`Sent Verification Reminder To ${username}!`);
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

  const handleAttachMissedCode = async () => {
    if (!clubId || attachingCode || !missedCode.trim()) return;
    setAttachingCode(true);
    setAttachError(null);
    setAttachMessage(null);
    const res = await attachMissedClubReferralCode(clubId, missedCode);
    setAttachingCode(false);
    if (!res.success) {
      setAttachError(res.error || 'Could Not Attach Referral Code.');
      return;
    }
    setAttachMessage(`Attached To Referrer ${res.referrerUsername || missedCode.trim()}!`);
    setMissedCode('');
    await loadSummary(clubId);
  };

  const handleExportCsv = () => {
    if (!summary || !summary.recentPayouts || summary.recentPayouts.length === 0) return;
    const headers = ['Date', 'Mode', 'Player', 'Gross20Pct', 'YouKept', 'DownlinePaid', 'SplitPct'];
    const rows = summary.recentPayouts.map((p) =>
      [
        csvEscape(p.createdAt),
        csvEscape(PAYOUT_MODE_LABELS[p.payoutMode] || p.payoutMode),
        csvEscape(p.refereeUsername),
        p.gross20PctAmount.toFixed(2),
        p.referrerAmount.toFixed(2),
        p.refereeAmount.toFixed(2),
        p.downlineSharePct.toFixed(0),
      ].join(',')
    );
    const csv = [headers.join(','), ...rows].join('\n');
    void downloadCsv(`club-referral-rakeback-${summary.clubId.slice(0, 8)}.csv`, csv);
  };

  const displayedTotalReferrals = summary !== null ? summary.totalReferrals : totalReferrals;
  const ratePct = summary?.ratePct ?? CLUB_REFERRAL_RAKE_RATE_PCT;
  const goalTarget = summary?.agentGoalTarget ?? CLUB_REFERRAL_AGENT_GOAL_TARGET;
  const goalRatePct = summary?.agentGoalRatePct ?? CLUB_REFERRAL_AGENT_GOAL_RATE_PCT;
  // Verified friends only. The total holds friends who never verified, so it is
  // never shown in this figure's place while the summary is missing.
  const goalProgress = summary?.agentGoalProgress ?? 0;
  const playerOfferOnly = staffInvite || summary?.isAgent || summary?.isClubOwner;
  const bonus = referralAmount && referralAmount > 0 ? referralAmount : 10;
  const goalRemaining = Math.max(0, goalTarget - goalProgress);
  const goalPct = Math.min(100, Math.round((goalProgress / Math.max(1, goalTarget)) * 100));
  const payouts = summary?.recentPayouts ?? [];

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
          pillInk="blue"
          foot="foot"
          className="rfc__console"
        >
          <div className="rfc__gift">
            <img src={promoBannerUrl('welcome-back')} onError={showFallbackArt} alt="" />
            <div className="rfc__benefits">
              <div>
                <small>{playerOfferOnly ? 'Eligible Players Get' : 'You Get'}</small>
                <strong>{bonus.toLocaleString('en-US')} Chips</strong>
                <span>Per Friend Who Joins And Verifies Phone &amp; Email</span>
              </div>
              <div>
                <small>New Friends Get</small>
                <strong>25 Chips</strong>
                <span>At Signup After Joining And Verifying Their Phone</span>
              </div>
            </div>
            <div className="rfc__share">
              <strong>{ratePct}%</strong>
              <small>Rakeback</small>
            </div>
          </div>
          <p className="sc-copy sc-copy--center">
            {playerOfferOnly
              ? 'Eligible Players Earn '
              : 'Invite Your Friends To The Club And Earn '}
            <strong className="sc-ink--blue">{ratePct}% Of Their Rake Forever!</strong>
          </p>

          <p className="sc-copy sc-copy--center rfc__schedule">
            Chip Bonuses Are Automatic. Rakeback Is Paid Automatically Every Monday Morning (Email
            &amp; Phone Verification Required).
          </p>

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
                className={`rfc-word sc-sd__plate ${copied ? 'sc-ink--green' : 'sc-ink--white'}`}
              >
                {copied ? 'Copied!' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={() => void handleNativeShare()}
                disabled={!referralLink}
                className="rfc-word sc-sd__plate sc-sd__plate--primary sc-ink--white"
              >
                Share
              </button>
            </div>
          </div>

          <div className="rfc__identity">
            <div className="rfc__row">
              <span className="sc-label sc-ink--blue">Or Share Code</span>
              <strong className="rfc__code sc-ink--silver">{referralCode}</strong>
            </div>

            <div className="rfc__row">
              <span className="sc-label sc-ink--blue">Your Total Referrals</span>
              <span className="rfc__figure sc-ink--silver">
                {displayedTotalReferrals === null
                  ? 'Unavailable'
                  : compactChips(displayedTotalReferrals)}
              </span>
            </div>
          </div>
          {summary && !summary.isAgent && !summary.isClubOwner && (
            <div className="rfc__goal" aria-label="Agent Upgrade Goal">
              <div className="rfc__table">
                <div className="rfc__goal-head">
                  <strong>Agent Goal</strong>
                  <span className="rfc__goal-count" aria-live="polite">
                    {goalProgress} / {goalTarget} Verified
                  </span>
                </div>
                <span className="rfc__cup-rate">{goalRatePct}%</span>
                <div
                  className="rfc__goal-bar"
                  role="progressbar"
                  aria-valuenow={goalProgress}
                  aria-valuemin={0}
                  aria-valuemax={goalTarget}
                  aria-label={`Verified Referrals Toward The ${goalRatePct}% Agent Offer`}
                >
                  <div className="rfc__goal-fill" style={{ width: `${goalPct}%` }} />
                  {Array.from({ length: goalTarget }, (_, index) => (
                    <span
                      key={index}
                      aria-hidden="true"
                      className="rfc__chip"
                      data-verified={index < goalProgress}
                    />
                  ))}
                </div>
              </div>
              {clubId === KINGS_CLUB_UUID && goalRatePct === 30 ? (
                <p className="sc-copy rfc__note">
                  Verify Your Email And Phone. At Four Verified Referrals, You Automatically Become
                  A 30% Agent. Commission Replaces Personal Rakeback And Player Referral Rewards.
                  Choose Your Chat Time In Messenger.
                </p>
              ) : (
                <>
                  {summary?.agentRequest?.status === 'pending' ? (
                    <p className="sc-copy sc-ink--blue rfc__goal-status" role="status">
                      40% Agent Request Pending Club Owner Review
                    </p>
                  ) : summary?.agentGoalReached ? (
                    <div className="rfc__goal-action">
                      <span className="rfc__note">
                        You’re Eligible To Apply For The {goalRatePct}% Agent Offer.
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
                      {goalRemaining} More Verified {goalRemaining === 1 ? 'Player' : 'Players'} To
                      Go.
                    </p>
                  )}
                  <p className="sc-copy rfc__note">
                    Once You Refer {goalTarget} Or More Verified Players, You Can Apply To Become An
                    Agent. This {goalRatePct}% Offer Requires Club Owner Approval.
                  </p>
                  <p className="sc-copy rfc__note">
                    Agents Generally Start At 30% Rakeback On Their Own Play And The Play Of
                    Everyone In Their Downline. The More Players You Add, The Higher Your Rate Can
                    Go.
                  </p>
                </>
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

          {downlineInfo?.hasReferrer && (
            <div className="rfc__downline-card" aria-label="Your Incoming Referral Rakeback">
              <div className="rfc__goal-head">
                <span className="sc-label sc-ink--blue">
                  Your Rakeback From {downlineInfo.referrerUsername || 'Referrer'}
                </span>
                <span className="rfc__goal-count sc-ink--blue">
                  {downlineInfo.downlineEffectivePct.toFixed(0)}% Gross Rake
                </span>
              </div>
              <p className="sc-copy rfc__note">
                Received To Date: {compactChips(downlineInfo.totalReceived)} Chips
                {downlineInfo.pendingAmount > 0
                  ? ` | Pending Monday: ${compactChips(downlineInfo.pendingAmount)} Chips`
                  : ''}
              </p>
              {!downlineInfo.fullyVerified && (
                <p className="sc-copy sc-ink--red rfc__feedback" role="alert">
                  {downlineInfo.pendingAmount > 0
                    ? `You Have ${compactChips(downlineInfo.pendingAmount)} Chips Waiting! `
                    : ''}
                  Verify Both Your Email And Phone Number To Unlock Monday Rakeback Payouts.
                </p>
              )}
            </div>
          )}

          {downlineInfo?.canAttachMissedCode && clubId && (
            <div className="rfc__missed-code" aria-label="Attach Missed Referral Code">
              <span className="sc-label sc-ink--blue">Forgot A Referral Code? (24h Window)</span>
              <div className="rfc__link-row">
                <input
                  type="text"
                  value={missedCode}
                  onChange={(e) => setMissedCode(e.target.value)}
                  placeholder="Enter Referrer Username"
                  aria-label="Enter Referrer Username"
                  className="rfc__input"
                />
                <button
                  type="button"
                  onClick={() => void handleAttachMissedCode()}
                  disabled={attachingCode || !missedCode.trim()}
                  className="rfc-word sc-ink--green"
                >
                  {attachingCode ? 'Saving...' : 'Attach'}
                </button>
              </div>
              {attachMessage && (
                <p className="sc-copy sc-ink--green rfc__feedback" role="status">
                  {attachMessage}
                </p>
              )}
              {attachError && (
                <p className="sc-copy sc-ink--red rfc__feedback" role="alert">
                  {attachError}
                </p>
              )}
            </div>
          )}

          {clubId && (summaryLoading || summary || summaryUnread) && (
            <div className="rfc__tracking" aria-label="Referral Rake Tracking">
              {summaryLoading && !summary ? (
                <p className="sc-copy sc-copy--center rfc__status">
                  Loading Referral Rake Tracking...
                </p>
              ) : summary ? (
                <>
                  {!summary.referrerFullyVerified && (
                    <p className="sc-copy rfc__verification" role="alert">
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
                      <span className="rfc__metric-val sc-ink--blue">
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
                    <p className="sc-copy sc-ink--blue rfc__note">
                      {compactChips(summary.pendingUnverifiedAmount)} Chips Waiting On Referred
                      Players To Verify Email &amp; Phone.
                    </p>
                  )}

                  {!summary.isAgent && !summary.isClubOwner && (
                    <div className="rfc__ref-split">
                      <label htmlFor="default-rb-split" className="rfc__split-label">
                        Default Downline Rakeback For New Referrals:
                      </label>
                      <select
                        id="default-rb-split"
                        aria-label="Default Downline Rakeback For New Referrals"
                        className="rfc__split-select"
                        value={Math.round(summary.defaultDownlineSharePct ?? 0)}
                        disabled={savingDefaultSplit}
                        onChange={(e) => void handleDefaultSplitChange(Number(e.target.value))}
                      >
                        {DOWNLINE_RB_OPTIONS.map((pct) => (
                          <option key={pct} value={pct}>
                            {pct}% ({((pct * ratePct) / 100).toFixed(0)}% Gross Rake)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="rfc__claim-row">
                    <div className="rfc__claim-meta">
                      <span className="sc-label sc-ink--blue">Ready Now / Monday Auto</span>
                      <span
                        className={`rfc__figure ${
                          summary.eligible && summary.claimableAmount > 0
                            ? 'sc-ink--blue'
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

                  {summary.isClubOwner && (
                    <p className="sc-copy rfc__note">
                      Club Owners Do Not Earn Referral Rake In Their Own Club.
                    </p>
                  )}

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

                  {splitMessage && (
                    <p className="sc-copy sc-ink--green rfc__feedback" role="status">
                      {splitMessage}
                    </p>
                  )}

                  {nudgeMessage && (
                    <p className="sc-copy sc-ink--green rfc__feedback" role="status">
                      {nudgeMessage}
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
                                  {ref.sharedPhoneBlocked ? (
                                    <span className="rfc__badge rfc__badge--warn">
                                      Shared Phone
                                    </span>
                                  ) : !ref.phoneVerified ? (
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
                                  <span className="rfc__ref-earned sc-ink--blue">
                                    +{compactChips(ref.earned20Pct)}
                                  </span>
                                </span>
                              </div>
                              {!ref.fullyVerified && !ref.sharedPhoneBlocked && ref.canNudge && (
                                <div className="rfc__nudge-row">
                                  <button
                                    type="button"
                                    className="rfc-word rfc__nudge-btn sc-ink--blue"
                                    disabled={nudgingFor === ref.userId}
                                    onClick={() => void handleNudge(ref.userId, ref.username)}
                                  >
                                    {nudgingFor === ref.userId ? 'Sending...' : 'Remind To Verify'}
                                  </button>
                                </div>
                              )}
                              {!summary.isAgent &&
                                !summary.isClubOwner &&
                                !ref.sharedPhoneBlocked && (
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

                  {payouts.length > 0 && (
                    <div className="rfc__breakdown">
                      <div className="rfc__history-head">
                        <button
                          type="button"
                          className="rfc-word rfc__toggle sc-ink--blue"
                          aria-expanded={showPayoutHistory}
                          onClick={() => setShowPayoutHistory((prev) => !prev)}
                        >
                          {showPayoutHistory
                            ? 'Hide Payout History'
                            : `Payout History (${payouts.length})`}
                        </button>
                        <button
                          type="button"
                          className="rfc-word rfc__toggle sc-ink--silver"
                          onClick={handleExportCsv}
                        >
                          Export CSV
                        </button>
                      </div>
                      {showPayoutHistory && (
                        <ul className="rfc__ref-list" aria-label="Payout History">
                          {payouts.map((p) => (
                            <li key={p.id} className="rfc__ref-item">
                              <div className="rfc__ref-top">
                                <span className="rfc__ref-name">
                                  {p.refereeUsername}
                                  <span className="rfc__badge rfc__badge--ok">
                                    {PAYOUT_MODE_LABELS[p.payoutMode] || p.payoutMode}
                                  </span>
                                </span>
                                <span className="rfc__ref-earned sc-ink--blue">
                                  You: +{compactChips(p.referrerAmount)}
                                  {p.refereeAmount > 0
                                    ? ` | Downline: +${compactChips(p.refereeAmount)}`
                                    : ''}
                                </span>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {summary.isOwnerOrAdmin && (
                    <ReferralOwnerPanel
                      clubId={clubId}
                      onApproved={() => void loadSummary(clubId)}
                    />
                  )}
                </>
              ) : (
                <>
                  <p className="sc-copy sc-copy--center rfc__status" role="alert">
                    Your Referral Rake Could Not Be Loaded.
                  </p>
                  <button
                    type="button"
                    className="rfc-word sc-ink--white"
                    onClick={() => void loadSummary(clubId)}
                  >
                    Try Again
                  </button>
                </>
              )}
            </div>
          )}

          <div className="rfc__actions">
            <button
              type="button"
              className="rfc-word sc-sd__plate sc-sd__plate--primary sc-ink--white"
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
