/**
 * TRIVIA LIVE & COUNTDOWN BANNER IN CLUB ARENA LOBBY
 *
 * - Surfaces "Trivia Round X Is Open Now - Tap To Play" for signed-in entrants
 *   registered in an active tournament with an open unplayed round (1..8).
 * - Surfaces the next confirmed start (and 2-minute late-open window) for
 *   the 1:00 PM CT and 8:00 PM CT Trivia tournaments with a live countdown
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
  restoreTriviaBanner,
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
  const [visibility, setVisibility] = useState<{ key: string; hidden: boolean } | null>(null);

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
    includeDismissed: true,
  });

  const key = model?.kind === 'round_open' ? model.dedupeKey : model?.dismissKey;
  const hidden = visibility && visibility.key === key ? visibility.hidden : model?.dismissed;
  const shouldTickClock = Boolean(model) && !hidden;
  useEffect(() => {
    if (!shouldTickClock) return undefined;
    const interval = setInterval(() => {
      setNowMs(Date.now() + snapshot.serverOffsetMs);
    }, 1000);
    return () => clearInterval(interval);
  }, [shouldTickClock, snapshot.serverOffsetMs]);

  useEffect(() => {
    if (hidden || !model || model.kind !== 'round_open' || !model.shouldFireTransition) return;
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
  }, [model, hidden]);

  if (!model || !key) return null;

  if (hidden) {
    return (
      <button
        type="button"
        className="trivia-live-banner__restore"
        data-testid="trivia-live-banner-restore"
        onClick={() => {
          restoreTriviaBanner(model);
          setNowMs(Date.now() + snapshot.serverOffsetMs);
          setVisibility({ key, hidden: false });
        }}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="19"
          height="19"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M2 12Q12 -2 22 12Q12 26 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
        Show Trivia Live
      </button>
    );
  }

  const handleDismiss = () => {
    if (model.kind === 'round_open') {
      dismissTriviaRoundBanner(model.dedupeKey);
    } else {
      dismissTriviaUpcoming(model.dismissKey);
    }
    setVisibility({ key, hidden: true });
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
