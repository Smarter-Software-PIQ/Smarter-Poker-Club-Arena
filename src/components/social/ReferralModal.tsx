/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  REFERRAL MODAL — Social Growth & 20% Club Referral Rake Tracking/Claiming
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Popup to invite friends, track per-referral cash + tournament rake, and add
 * earned 20% referral rake chips directly to the player's club balance.
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { writeClipboard } from '../../lib/share';
import { SpadeConsole } from '../console/SpadeConsole';
import { compactChips } from '../../utils/format';
import './ReferralModal.css';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { reportError } from '../../utils/errorReporter';
import {
  CLUB_REFERRAL_RAKE_RATE_PCT,
  claimClubReferralRake,
  getClubReferralRakeSummary,
  type ClubReferralRakeSummary,
} from '../../services/ClubReferralRakeService';

export interface ReferralModalProps {
  isOpen: boolean;
  onClose: () => void;
  referralCode: string;
  referralLink: string;
  totalReferrals: number | null;
  /** Resolved club UUID for live 20% referral rake tracking and claiming. */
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
    if (!isOpen || !clubId) {
      setSummaryLoading(false);
      return;
    }
    void loadSummary(clubId);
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

  // CA-15 BUG FIX: copiedTimerRef tracks the 2s 'Copied!' feedback timer.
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
    setClaimMessage(`Added ${compactChips(added)} Chips To Your Balance!`);
    await loadSummary(clubId);
  };

  const displayedTotalReferrals = summary !== null ? summary.totalReferrals : totalReferrals;
  const ratePct = summary?.ratePct ?? CLUB_REFERRAL_RAKE_RATE_PCT;

  /* ONE CONSOLE (#ClubArenaConsole): the spade master. The offer, the
     count, live 20% rake tracking, claim action, the link and the code are
     printed on the black glass between the rails with an engraved rule between
     rows; COPY, ADD TO BALANCE, and CLOSE are lit words. */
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

          <div className="rfc__row">
            <span className="sc-label sc-ink--blue">Your Total Referrals</span>
            <span className="rfc__figure sc-ink--silver">
              {displayedTotalReferrals === null
                ? 'Unavailable'
                : compactChips(displayedTotalReferrals)}
            </span>
          </div>

          {clubId && (summaryLoading || summary) && (
            <div className="rfc__tracking" aria-label="Referral Rake Tracking">
              {summaryLoading && !summary ? (
                <p className="sc-copy sc-copy--center rfc__status">
                  Loading Referral Rake Tracking...
                </p>
              ) : summary ? (
                <>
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
                      <span className="sc-label sc-ink--blue">Added</span>
                      <span className="rfc__metric-val sc-ink--silver">
                        {compactChips(summary.totalClaimed)}
                      </span>
                    </div>
                  </div>

                  <div className="rfc__claim-row">
                    <div className="rfc__claim-meta">
                      <span className="sc-label sc-ink--blue">Available To Add</span>
                      <span
                        className={`rfc__figure ${
                          summary.eligible && summary.claimableAmount > 0
                            ? 'sc-ink--gold'
                            : 'sc-ink--silver'
                        }`}
                      >
                        {compactChips(summary.claimableAmount)}
                      </span>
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
                          : `Track Referrals (${summary.referrals.length})`}
                      </button>
                      {showBreakdown && (
                        <ul className="rfc__ref-list" aria-label="Referred Players">
                          {summary.referrals.map((ref) => (
                            <li key={ref.userId} className="rfc__ref-item">
                              <span className="rfc__ref-name">{ref.username}</span>
                              <span className="rfc__ref-stats">
                                <span className="rfc__ref-rake">
                                  Rake {compactChips(ref.totalRake)}
                                </span>
                                <span className="rfc__ref-earned sc-ink--gold">
                                  +{compactChips(ref.earned20Pct)}
                                </span>
                              </span>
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
