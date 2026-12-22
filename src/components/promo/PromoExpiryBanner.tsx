import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthUser } from '../../hooks/useAuthUser';
import {
  refreshMyPromoPlayThrough,
  type PromoPlayThroughSummary,
} from '../../services/PromoPlayThroughService';
import { formatWalletChips } from '../../utils/format';
import { PromoRulesInlineLink } from '../legal/PromoRulesInlineLink';
import './PromoExpiryBanner.css';

function dismissKey(clubId: string, earliestExpiresAt: string | null): string {
  return `ca:promo-expiry-dismissed:${clubId}:${earliestExpiresAt ?? '48h'}`;
}

function readDismissed(key: string): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeDismissed(key: string): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(key, '1');
    }
  } catch {
    // Ignore storage quota or privacy-mode restrictions.
  }
}

function formatHoursRemaining(
  hoursRemaining: number | null,
  earliestExpiresAt: string | null
): string {
  let hours = hoursRemaining;
  if (hours === null && earliestExpiresAt) {
    const ms = Date.parse(earliestExpiresAt) - Date.now();
    if (Number.isFinite(ms)) {
      hours = Math.max(0, ms / 3_600_000);
    }
  }
  if (hours === null || !Number.isFinite(hours)) return 'Within 48h';
  if (hours < 1) return 'Under 1h';
  const rounded = Math.ceil(hours);
  return `${rounded}h`;
}

export interface PromoExpiryBannerProps {
  clubId: string | null | undefined;
  /** Optional override when already on the club lobby (e.g. scroll to tables). */
  onPlayNow?: () => void;
}

/**
 * Compact, high-contrast dismissible banner shown only when the signed-in
 * player has open promo chips expiring within 48 hours in this club.
 */
export function PromoExpiryBanner({ clubId, onPlayNow }: PromoExpiryBannerProps) {
  const { user } = useAuthUser();
  const navigate = useNavigate();
  const [summary, setSummary] = useState<PromoPlayThroughSummary | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    setSummary(null);
    setDismissedKey(null);
    if (!clubId || !user?.id) return;
    const controller = new AbortController();
    let active = true;
    void refreshMyPromoPlayThrough(clubId, controller.signal)
      .then((next) => {
        if (!active || controller.signal.aborted) return;
        setSummary(next);
      })
      .catch(() => {
        // Non-blocking reminder banner: silently stay hidden if unavailable.
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [clubId, user?.id]);

  if (!clubId || !user?.id || !summary?.expiring_soon_48h) return null;
  const expiring = summary.expiring_soon_48h;
  if (!expiring.hasExpiring || !(expiring.amount > 0)) return null;

  const key = dismissKey(clubId, expiring.earliestExpiresAt);
  if (dismissedKey === key || readDismissed(key)) return null;

  const countdown = formatHoursRemaining(expiring.hoursRemaining, expiring.earliestExpiresAt);
  const handlePlayNow = () => {
    if (onPlayNow) {
      onPlayNow();
      return;
    }
    navigate(`/clubs/${clubId}`);
  };
  const handleDismiss = () => {
    writeDismissed(key);
    setDismissedKey(key);
  };

  return (
    <aside
      className="promo-expiry-banner"
      role="region"
      aria-label="Promo Chips Expiring Soon"
      data-testid="promo-expiry-banner"
    >
      <div className="promo-expiry-banner__body">
        <span className="promo-expiry-banner__eyebrow">Promo Expiring In {countdown}</span>
        <p className="promo-expiry-banner__copy">
          <strong>{formatWalletChips(expiring.amount)} Promo Chips</strong> Expire Soon.{' '}
          {summary.fee_remaining > 0
            ? `Pay ${formatWalletChips(summary.fee_remaining)} More In Fees To Cash Them Out.`
            : 'Play Now To Keep Your Progress Active.'}{' '}
          <PromoRulesInlineLink label="Promo Rules" className="promo-expiry-banner__link" />
        </p>
      </div>
      <div className="promo-expiry-banner__actions">
        <button
          type="button"
          className="promo-expiry-banner__cta"
          data-testid="promo-expiry-play-now"
          onClick={handlePlayNow}
        >
          Play Now
        </button>
        <button
          type="button"
          className="promo-expiry-banner__dismiss"
          aria-label="Dismiss Promo Expiry Reminder"
          data-testid="promo-expiry-dismiss"
          onClick={handleDismiss}
        >
          Dismiss
        </button>
      </div>
    </aside>
  );
}

export default PromoExpiryBanner;
