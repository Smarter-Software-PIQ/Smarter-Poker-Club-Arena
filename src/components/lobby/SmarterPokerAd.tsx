import { useEffect, useRef, useState } from 'react';
import { useInTabLobby } from '../../context/InTabLobbyContext';
import { publicOrigin } from '../../lib/appBase';
import haptic from '../../services/HapticService';
import { nextSmarterPokerAd, readLaterIssue, type LaterIssue } from '../../lib/smarterPokerAds';
import { evaluateTriviaLiveBanner } from '../../trivia/triviaLiveBannerModel';
import { useTriviaSnapshot } from '../../trivia/useTriviaSnapshot';
import './SmarterPokerAd.css';

/**
 * The lobby's own ad, right under the Bad Beat Jackpot (Dan, 2027-01-01): one
 * picture of something else on Smarter.Poker, the next one on every reload and
 * every return to the lobby, and a tap goes straight to that page.
 */
export default function SmarterPokerAd({ userId }: { userId: string | null }) {
  const besideTables = useInTabLobby() !== null;
  const [ad, setAd] = useState(nextSmarterPokerAd);
  const [later, setLater] = useState<LaterIssue | null>(null);
  const opened = useRef(false);
  const issue = ad.id === 'magazine' ? later : null;

  useEffect(() => {
    if (ad.id !== 'magazine') return;
    let active = true;
    readLaterIssue()
      .then((read) => active && setLater(read))
      .catch(() => undefined); // The painted issue stays.
    return () => {
      active = false;
    };
  }, [ad.id]);

  useEffect(() => {
    // Back from a hub page can restore this page whole, without mounting it again.
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) setAd(nextSmarterPokerAd());
    };
    // Beside live tables the ad opened its own browser tab, and this is the return.
    const returned = () => {
      if (document.hidden || !opened.current) return;
      opened.current = false;
      setAd(nextSmarterPokerAd());
    };
    window.addEventListener('pageshow', restored);
    document.addEventListener('visibilitychange', returned);
    return () => {
      window.removeEventListener('pageshow', restored);
      document.removeEventListener('visibilitychange', returned);
    };
  }, []);

  return (
    <a
      key={ad.id}
      className="smarter-poker-ad"
      data-testid="smarter-poker-ad"
      data-ad={ad.id}
      href={publicOrigin() + (issue ?? ad).path}
      // A page change here would close the tables running beside this lobby.
      target={besideTables ? '_blank' : undefined}
      rel={besideTables ? 'noopener noreferrer' : undefined}
      aria-label={`${ad.title}: ${(issue ?? ad).line}`}
      onClick={() => {
        haptic.light();
        opened.current = besideTables;
      }}
    >
      <img
        src={(issue ?? ad).image}
        alt=""
        width={1080}
        height={135}
        decoding="async"
        draggable={false}
      />
      {issue && (
        <>
          <span className="smarter-poker-ad__line">{issue.line}</span>
          {issue.cover && (
            <img
              className="smarter-poker-ad__cover"
              src={issue.cover}
              alt=""
              decoding="async"
              draggable={false}
              onError={() => setLater({ ...issue, cover: null })}
            />
          )}
        </>
      )}
      {ad.id === 'daily-trivia' && <NextTriviaGame userId={userId} />}
    </a>
  );
}

/** The next live trivia game, counted down on the trivia ad. */
function NextTriviaGame({ userId }: { userId: string | null }) {
  const signedIn = Boolean(userId);
  const snapshot = useTriviaSnapshot(signedIn, userId);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const model =
    snapshot &&
    evaluateTriviaLiveBanner({
      nowMs: Date.now() + snapshot.serverOffsetMs,
      signedIn,
      event: snapshot.event,
      myRun: snapshot.myRun,
    });
  if (!model) return null;
  return (
    <span className="smarter-poker-ad__live">
      {model.kind === 'upcoming' && !model.isLateOpen ? (
        <>
          Live In <b>{model.clockText}</b>
        </>
      ) : (
        'Live Now'
      )}
    </span>
  );
}
