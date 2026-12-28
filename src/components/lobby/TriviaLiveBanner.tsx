/**
 * TRIVIA LIVE & COUNTDOWN BANNER IN CLUB ARENA LOBBY
 *
 * - Surfaces "Trivia Round X Is Open Now - Tap To Play" for signed-in entrants
 *   registered in an active tournament with an open unplayed round (1..8).
 * - Surfaces the 20-minute pre-start (and 2-minute late-open) countdown before
 *   the 1:00 PM CT and 8:00 PM CT Trivia tournaments with live MM:SS countdown
 *   and per-instance dismissal (`dismissed:<date>:<slot>`).
 * - Bounded, error-safe, zero pointer-hover selectors, zero dollar signs, zero em-dashes.
 */
import React, { useEffect, useState } from 'react';
import {
  TRIVIA_ACTIVE_ROUND_POLL_MS,
  TRIVIA_IDLE_POLL_MS,
  dismissTriviaRoundBanner,
  dismissTriviaUpcoming,
  evaluateTriviaLiveBanner,
  fetchTriviaLiveBannerSnapshot,
  markTriviaRoundAlerted,
  type TriviaBannerSnapshot,
} from '../../trivia/triviaLiveBannerModel';
import '../console/SpadeConsole.css';
import './TriviaLiveBanner.css';

export interface TriviaLiveBannerProps {
  signedIn?: boolean;
  userId?: string | null;
}

const EMPTY_SNAPSHOT: TriviaBannerSnapshot = {
  event: null,
  myRun: null,
  serverOffsetMs: 0,
};

export function TriviaLiveBanner({ signedIn = false, userId = null }: TriviaLiveBannerProps) {
  const [snapshot, setSnapshot] = useState<TriviaBannerSnapshot>(EMPTY_SNAPSHOT);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [, setDismissTick] = useState(0);

  useEffect(() => {
    let active = true;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;

    const load = async () => {
      const next = await fetchTriviaLiveBannerSnapshot({ signedIn });
      if (!active) return;
      setSnapshot(next);
      setNowMs(Date.now() + next.serverOffsetMs);
      const isLiveEntered =
        signedIn &&
        String(next.event?.state || '').toLowerCase() === 'live' &&
        next.event?.viewer?.entered === true;
      const delay = isLiveEntered ? TRIVIA_ACTIVE_ROUND_POLL_MS : TRIVIA_IDLE_POLL_MS;
      pollTimer = setTimeout(() => {
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
          void load();
        } else if (active) {
          pollTimer = setTimeout(() => void load(), TRIVIA_IDLE_POLL_MS);
        }
      }, delay);
    };

    void load();
    return () => {
      active = false;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [signedIn, userId]);

  const model = evaluateTriviaLiveBanner({
    nowMs,
    signedIn,
    event: snapshot.event,
    myRun: snapshot.myRun,
  });

  const shouldTickClock = Boolean(model);
  useEffect(() => {
    if (!shouldTickClock) return undefined;
    const interval = setInterval(() => {
      setNowMs(Date.now() + snapshot.serverOffsetMs);
    }, 1000);
    return () => clearInterval(interval);
  }, [shouldTickClock, snapshot.serverOffsetMs]);

  useEffect(() => {
    if (!model || model.kind !== 'round_open' || !model.shouldFireTransition) return;
    markTriviaRoundAlerted(model.dedupeKey);
    if (
      typeof window !== 'undefined' &&
      typeof window.Notification === 'function' &&
      window.Notification.permission === 'granted'
    ) {
      try {
        const note = new window.Notification(`Trivia Round ${model.roundNumber} Is Open Now`, {
          body: model.detail,
          tag: `ca-trivia-round-open-${model.dedupeKey}`,
        });
        note.onclick = () => {
          window.focus?.();
          window.location.assign(model.href);
          note.close?.();
        };
      } catch {
        // Mobile/PWA contexts without direct Notification constructor stay quiet.
      }
    }
  }, [model]);

  if (!model) return null;

  const handleDismiss = () => {
    if (model.kind === 'round_open') {
      dismissTriviaRoundBanner(model.dedupeKey);
    } else {
      dismissTriviaUpcoming(model.dismissKey);
    }
    setDismissTick((n) => n + 1);
  };

  return (
    <section
      className="trivia-live-banner"
      aria-label={
        model.kind === 'round_open' ? 'Active Trivia Round Alert' : 'Upcoming Poker Trivia'
      }
      data-testid="trivia-live-banner"
      data-banner-kind={model.kind}
    >
      <div className="trivia-live-banner__row">
        <a
          href={model.href}
          className="trivia-live-banner__link"
          data-testid="trivia-live-banner-cta"
        >
          <span className="trivia-live-banner__copy">
            <span className="trivia-live-banner__headline">
              Trivia Live{' '}
              <strong>
                {model.kind === 'round_open'
                  ? `Round ${model.roundNumber}`
                  : model.isLateOpen
                    ? 'Now'
                    : model.clockText}
              </strong>
            </span>
            <span className="trivia-live-banner__detail">
              {model.kind === 'round_open' ? 'Round Open · Tap To Play' : model.eyebrow}
            </span>
            {model.kind === 'upcoming' && model.valueBadge && (
              <span className="trivia-live-banner__benefit">{model.valueBadge}</span>
            )}
          </span>
          <span className="trivia-live-banner__cta">{model.ctaLabel}</span>
        </a>
        <button
          type="button"
          className="trivia-live-banner__dismiss"
          aria-label="Dismiss Trivia Banner"
          data-testid="trivia-live-banner-dismiss"
          onClick={handleDismiss}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M3 21 21 3M3 15l-2-3Q7 3 15 6M21 9l2 3Q17 21 9 18" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
      </div>
    </section>
  );
}

export default TriviaLiveBanner;
