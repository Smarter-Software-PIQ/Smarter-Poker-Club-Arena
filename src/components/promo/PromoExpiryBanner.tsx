import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthUser } from '../../hooks/useAuthUser';
import {
  refreshMyPromoPlayThrough,
  type PromoPlayThroughSummary,
} from '../../services/PromoPlayThroughService';
import { withClubContext } from '../../utils/clubScopedPath';
import { formatWalletChips } from '../../utils/format';
import { PromoRulesInlineLink } from '../legal/PromoRulesInlineLink';
import './PromoExpiryBanner.css';

/**
 * One dismissal is for good, for the warning it was tapped on: this club and
 * this expiry day. By the day, because maintenance moves an expiry by minutes.
 */
function dismissKey(userId: string, clubId: string, expiresAt: string | null): string {
  return `ca:promo-expiry-dismissed:${userId}:${clubId}:${expiresAt?.slice(0, 10) ?? 'unknown'}`;
}

function readDismissed(key: string): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeDismissed(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, '1');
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

  const expiring = summary?.expiring_soon_48h ?? null;
  const activeDismissKey =
    clubId && user?.id && expiring?.hasExpiring && expiring.amount > 0
      ? dismissKey(user.id, clubId, expiring.earliestExpiresAt)
      : null;

  useEffect(() => {
    if (!activeDismissKey || typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === activeDismissKey && event.newValue === '1') {
        setDismissedKey(activeDismissKey);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [activeDismissKey]);

  if (!clubId || !user?.id || !summary || !expiring || !activeDismissKey) return null;
  if (dismissedKey === activeDismissKey || readDismissed(activeDismissKey)) return null;

  const key = activeDismissKey;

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
          {/* The figure covers every open promo, so it is theirs only when there is one. */}
          {summary.open_grants === 1 && summary.fee_remaining > 0 ? (
            `Pay ${formatWalletChips(summary.fee_remaining)} More In Fees To Cash Them Out.`
          ) : (
            <Link to={withClubContext('/wallet', clubId)} className="promo-expiry-banner__link">
              See What Is Left In Your Wallet
            </Link>
          )}{' '}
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
