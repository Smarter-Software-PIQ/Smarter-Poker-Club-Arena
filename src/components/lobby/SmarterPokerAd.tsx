import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useInTabLobby } from '../../context/InTabLobbyContext';
import { publicOrigin } from '../../lib/appBase';
import { openHubPage } from '../../lib/openHubPage';
import { AdService } from '../../services/AdService';
import haptic from '../../services/HapticService';
import { reportError } from '../../utils/errorReporter';
import {
  loadFollowingAd,
  nextSmarterPokerAd,
  readSmarterPokerAds,
} from '../../lib/smarterPokerAds';
import { evaluateTriviaLiveBanner } from '../../trivia/triviaLiveBannerModel';
import { useTriviaSnapshot } from '../../trivia/useTriviaSnapshot';
import './SmarterPokerAd.css';

const SLOT = 'lobby_feature';

interface Props {
  userId: string | null;
  /** The World Hub page then shows a way back to this club. */
  clubId?: string | null;
  /** The ad was opened over this page, which is still here: close what it sat in. */
  onOpen?: () => void;
}

/**
 * The lobby's own ad, right under the Bad Beat Jackpot (Dan, 2027-01-01): one
 * picture of something else on Smarter.Poker, the next one on every reload and
 * every return to the lobby, and a tap goes straight to that page.
 */
export default function SmarterPokerAd({ userId, clubId, onOpen }: Props) {
  const inTab = useInTabLobby();
  const [ad, setAd] = useState(() => nextSmarterPokerAd(userId));
  const [noCover, setNoCover] = useState<string | null>(null);
  const box = useRef<HTMLAnchorElement>(null);
  const path = clubId
    ? `${ad.path}${ad.path.includes('?') ? '&' : '?'}backToClub=${encodeURIComponent(clubId)}`
    : ad.path;

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const now = userId && (await readSmarterPokerAds(userId, ad.id));
        if (active && now) setAd(now);
      } catch (error) {
        reportError(error, 'SmarterPokerAd.read'); // The ad on screen stays.
      }
      if (active) loadFollowingAd(userId);
    })();
    return () => {
      active = false;
    };
  }, [userId, ad.id]);

  useEffect(() => {
    // Back from a hub page can restore this page whole, without mounting it again.
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) setAd(nextSmarterPokerAd(userId));
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, [userId]);

  // Seen: half of it on screen for a second, the measure every other ad uses.
  const { adId } = ad;
  useEffect(() => {
    if (!adId) return;
    AdService.logImpression({ adId }, SLOT, clubId);
    if (!box.current || typeof IntersectionObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = new IntersectionObserver(
      ([entry]) => {
        clearTimeout(timer);
        if (entry.intersectionRatio < 0.5) return;
        timer = setTimeout(() => {
          if (!document.hidden) AdService.logViewable({ adId }, SLOT, clubId);
        }, 1000);
      },
      { threshold: [0, 0.5] }
    );
    watch.observe(box.current);
    return () => {
      clearTimeout(timer);
      watch.disconnect();
    };
  }, [adId, clubId]);

  const open = (event: MouseEvent) => {
    haptic.light();
    if (adId && userId) AdService.logLeavingClick({ adId }, SLOT, userId, clubId);
    // The player asked for a browser tab of their own.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!openHubPage(path, inTab)) return;
    event.preventDefault();
    onOpen?.();
    // Where this page is still open underneath, the next ad is waiting on return.
    setTimeout(() => box.current && setAd(nextSmarterPokerAd(userId)), 800);
  };

  return (
    <a
      ref={box}
      className="smarter-poker-ad"
      data-testid="smarter-poker-ad"
      data-ad={ad.id}
      href={publicOrigin() + path}
      aria-label={`${ad.title}: ${ad.line}`}
      onClick={open}
    >
      <img src={ad.image} alt="" width={1080} height={135} decoding="async" draggable={false} />
      {!ad.whole && <span className="smarter-poker-ad__line">{ad.line}</span>}
      {ad.cover && ad.cover !== noCover && (
        <img
          className="smarter-poker-ad__cover"
          src={ad.cover}
          alt=""
          decoding="async"
          draggable={false}
          onError={() => setNoCover(ad.cover ?? null)}
        />
      )}
      {ad.id === 'daily-trivia' && !ad.whole && <NextTriviaGame userId={userId} />}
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
