import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  dismissLiveWaitlistWarmupSession,
  stripLiveWaitlistWarmupParams,
  syncLiveWaitlistWarmupSession,
  type StoredLiveWaitlistWarmupSession,
} from '../../utils/waitlistWarmupBounty';
import { TopNotice } from './TopNotice';
import styles from './LiveWaitlistWarmupStrip.module.css';

/**
 * Phase 19: Live Waitlist "Dead-Time Warmup Mode -> Return To Live Seat Card" Bridge.
 *
 * Activated when a player arrives from a live card room, bar league, or home-game
 * `/table-scan/<CODE>` waitlist page with `?warmup=1&return_clock=<CODE>`. Persists across
 * internal SPA route transitions in `sessionStorage` so players warming up at any
 * Club Arena lobby or table always keep a 1-tap return link to their live waitlist card.
 */
export default function LiveWaitlistWarmupStrip() {
  const location = useLocation();
  const navigate = useNavigate();
  const [session, setSession] = useState<StoredLiveWaitlistWarmupSession | null>(() =>
    syncLiveWaitlistWarmupSession(location.search)
  );

  useEffect(() => {
    setSession(syncLiveWaitlistWarmupSession(location.search));
  }, [location.search]);

  const handleDismiss = useCallback(() => {
    const activeCode = session?.clockCode ?? null;
    dismissLiveWaitlistWarmupSession(activeCode);
    setSession((prev) => (prev ? { ...prev, dismissed: true } : null));

    if (location.search) {
      const currentParams = new URLSearchParams(location.search);
      if (currentParams.has('return_clock')) {
        const cleaned = stripLiveWaitlistWarmupParams(currentParams);
        const nextQuery = cleaned.toString();
        navigate(
          {
            pathname: location.pathname,
            search: nextQuery ? `?${nextQuery}` : '',
          },
          { replace: true }
        );
      }
    }
  }, [location.pathname, location.search, navigate, session?.clockCode]);

  if (!session || session.dismissed) return null;

  const headingText = `Live Waitlist Warmup Mode - Table ${session.clockCode}`;

  return (
    <TopNotice>
      <section
        className={styles.strip}
        data-testid="live-waitlist-warmup-strip"
        data-clock-code={session.clockCode}
        aria-label={headingText}
      >
        <div className={styles.topRow}>
          <div className={styles.titleGroup}>
            <span className={styles.statusDot} aria-hidden="true" />
            <h2 className={styles.heading} data-testid="live-waitlist-warmup-heading">
              {headingText}
            </h2>
          </div>
          <button
            type="button"
            className={styles.dismissBtn}
            data-testid="live-waitlist-warmup-dismiss"
            aria-label={`Dismiss Live Waitlist Warmup Mode For Table ${session.clockCode}`}
            onClick={handleDismiss}
          >
            <svg
              className={styles.icon}
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M5 5L15 15M15 5L5 15" />
            </svg>
          </button>
        </div>

        <p className={styles.note} data-testid="live-waitlist-warmup-note">
          Play-Credit Warmup Hands Can Be Exited Instantly At Any Time When Your Live Seat Text
          Arrives.
        </p>

        <a
          href={session.returnUrl}
          rel="noopener noreferrer"
          className={styles.returnAnchor}
          data-testid="live-waitlist-warmup-return-link"
        >
          <svg
            className={styles.icon}
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="10" cy="10" r="7.5" />
            <path d="M10 6V10L12.8 11.8" />
          </svg>
          <span>Return To Live Waitlist Status</span>
        </a>
      </section>
    </TopNotice>
  );
}
