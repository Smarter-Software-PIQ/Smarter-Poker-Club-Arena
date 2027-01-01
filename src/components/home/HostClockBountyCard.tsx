import { useCallback, useEffect, useRef, useState } from 'react';
import { copyText, hasShareSheet, shareLink } from '../../lib/share';
import { useUserStore } from '../../stores/useUserStore';
import {
  buildPlayerToHostBountyUrl,
  buildPlayerToHostClockShareMessage,
  sanitizePlayerBountyRef,
} from '../../utils/waitlistWarmupBounty';
import styles from './HostClockBountyCard.module.css';

export interface HostClockBountyCardProps {
  /** Optional explicit canonical player UUID / user ID override; defaults to signed-in `user.id`. */
  userId?: string | number | null;
  /** Optional explicit human poker handle / alias override; defaults to signed-in poker alias or username. */
  playerHandle?: string | null;
  /** Optional single player handle or user ID override for standalone handle/ID callers. */
  userIdOrHandle?: string | number | null;
  /** Compact layout for embedding inside Club Share & Invite sheets. */
  variant?: 'card' | 'compact';
}

type ActionFeedback = 'idle' | 'shared' | 'copied' | 'failed';

/**
 * Phase 19: Player-To-Host "Bring Free 4K Smart TV Clocks To Your Weekly Live Game"
 * Bounty & 1-Tap Invite Helper.
 *
 * Uses Club Arena's unified share door (`src/lib/share.ts`) so tapping Share opens
 * `navigator.share` where supported and falls back cleanly to clipboard copy.
 */
export default function HostClockBountyCard({
  userId,
  playerHandle,
  userIdOrHandle,
  variant = 'card',
}: HostClockBountyCardProps) {
  const storeUserId = useUserStore((state) => state.user?.id ?? null);
  const storeAlias = useUserStore((state) => state.user?.alias ?? null);
  const storeUsername = useUserStore((state) => state.user?.username ?? null);
  const storeHandle = sanitizePlayerBountyRef(storeAlias) ?? sanitizePlayerBountyRef(storeUsername);

  const hasSingleLegacyOverride =
    userId === undefined && playerHandle === undefined && userIdOrHandle !== undefined;
  const primaryRef = hasSingleLegacyOverride
    ? userIdOrHandle
    : userId !== undefined
      ? userId
      : storeUserId;
  const secondaryHandle = hasSingleLegacyOverride
    ? null
    : playerHandle !== undefined
      ? playerHandle
      : userIdOrHandle !== undefined
        ? userIdOrHandle
        : storeHandle;

  const inviteUrl = buildPlayerToHostBountyUrl(primaryRef, secondaryHandle);
  const shareMessage = buildPlayerToHostClockShareMessage(primaryRef, secondaryHandle);

  const [shareFeedback, setShareFeedback] = useState<ActionFeedback>('idle');
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    },
    []
  );

  const scheduleFeedbackReset = useCallback(() => {
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      setShareFeedback('idle');
      setCopyFeedback('idle');
    }, 2400);
  }, []);

  const handleShareWithHost = useCallback(async () => {
    const outcome = await shareLink({
      source: 'HostClockBountyCard.share',
      title: shareMessage.title,
      text: shareMessage.text,
      url: inviteUrl,
      clipboardText: `${shareMessage.text} ${inviteUrl}`,
    });
    if (outcome === 'shared') {
      setShareFeedback('shared');
      scheduleFeedbackReset();
    } else if (outcome === 'copied') {
      setShareFeedback('copied');
      scheduleFeedbackReset();
    } else if (outcome === 'failed') {
      setShareFeedback('failed');
    }
  }, [inviteUrl, scheduleFeedbackReset, shareMessage.text, shareMessage.title]);

  const handleCopyHostLink = useCallback(async () => {
    const ok = await copyText(inviteUrl, 'HostClockBountyCard.copy');
    if (ok) {
      setCopyFeedback('copied');
      setShareFeedback('idle');
      scheduleFeedbackReset();
    } else {
      setCopyFeedback('failed');
    }
  }, [inviteUrl, scheduleFeedbackReset]);

  const shareBtnLabel =
    shareFeedback === 'shared'
      ? 'Host Invite Shared'
      : shareFeedback === 'copied'
        ? 'Host Invite Link Copied'
        : hasShareSheet()
          ? 'Share Free 4K Clock With Host'
          : 'Send Free 4K Clock To Host';

  const copyBtnLabel = copyFeedback === 'copied' ? '4K Clock Link Copied' : 'Copy 4K Clock Link';
  const showManualFallback = shareFeedback === 'failed' || copyFeedback === 'failed';

  return (
    <section
      className={`${styles.card} ${variant === 'compact' ? styles.cardCompact : ''}`}
      data-testid="host-clock-bounty-card"
      data-invite-url={inviteUrl}
      aria-label="Bring Free 4K Smart TV Clocks To Your Weekly Live Game"
    >
      <div className={styles.headerRow}>
        <div className={styles.badgeGroup}>
          <span className={styles.tvIconWrap} aria-hidden="true">
            <svg
              className={styles.icon}
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="2.5" y="3.5" width="15" height="10.5" rx="2" />
              <path d="M7 17H13M10 14V17" />
            </svg>
          </span>
          <span className={styles.badge}>Free 4K Live Clock Bounty</span>
        </div>
      </div>

      <h3 className={styles.heading}>Bring Free 4K Smart TV Clocks To Your Weekly Live Game</h3>

      <p className={styles.copy}>
        Play In A Weekly Home Game, Charity Night, Or Bar League? Invite Your Live Host To Run Free
        4K Smart TV Blind Clocks, Live QR Waitlists, And Instant Payout Calculators On
        Smarter.Poker.
      </p>

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primaryBtn}
          data-testid="host-clock-bounty-share-btn"
          onClick={handleShareWithHost}
        >
          <span>{shareBtnLabel}</span>
        </button>
        <button
          type="button"
          className={styles.secondaryBtn}
          data-testid="host-clock-bounty-copy-btn"
          onClick={handleCopyHostLink}
        >
          <span>{copyBtnLabel}</span>
        </button>
      </div>

      {showManualFallback && (
        <div className={styles.fallbackWrap} role="status">
          <p className={styles.fallbackNote}>Select And Copy Your Host 4K Clock Link Manually:</p>
          <input
            readOnly
            value={inviteUrl}
            aria-label="Host 4K Clock Invite Link"
            className={styles.fallbackInput}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
    </section>
  );
}
