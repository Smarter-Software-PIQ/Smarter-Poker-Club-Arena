import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import { useInTabLobby } from '../../context/InTabLobbyContext';
import { reportError } from '../../utils/errorReporter';
import { QRCodeSVG } from 'qrcode.react';
import {
  MICRO_TASK_KEY_LABELS,
  MICRO_TASK_PAGE_SIZE,
  TASK_ENDED,
  becausePicks,
  buildFrameBlockedFallbackPath,
  completedWasPaid,
  parseEligibilityChecklist,
  dedupeAdjacentOfferArt,
  detectNewlyCompletedOffer,
  isFastCreditOffer,
  isMilestonePaid,
  keepPlaces,
  launchPartnerMicroTask,
  mergeSavedMicroTasks,
  microTaskStartPath,
  microTaskTimeLine,
  needsPhone,
  phoneLine,
  partnerLabel,
  queueSavedMicroTask,
  readSavedMicroTaskIds,
  recordMicroTaskStart,
  sendPendingSaves,
  sendTaskToPhone,
  submitMicroTaskRating,
  submitMissingDiamondsClaim,
  toggleSavedMicroTaskId,
  type EarnCompletedOffer,
  type EarnFeedState,
  type EarnInProgressOffer,
  type EarnOffer,
  type MicroTaskStatusTab,
  type PartnerLaunchOutcome,
  type SendToPhoneAnswer,
  effortIsKnown,
  listMicroTasks,
  type MicroTaskKey,
} from '../../lib/earnDiamondsFeed';
import MicroTaskCard, {
  BuysLine,
  EffortLabel,
  OfferFacts,
  OfferFlagBadges,
  TaskPicture,
  TaskSteps,
} from './MicroTaskCard';
import { CompletedRow, InProgressRow } from './MicroTaskProgressRow';
import { SlimLines } from './MicroTasksGuide';
import RewardsOverlayPortal from '../rewards/RewardsOverlayPortal';
import './ClubPromotions.css';
import './MicroTasksGuide.css';

export interface MicroTasksMenuProps {
  userId: string;
  feed: EarnFeedState;
  onOfferTap?: () => void;
  onRefresh: () => void | Promise<void>;
  /** Optional navigation override for unit tests. */
  onAssignOut?: (href: string) => void;
  /** The page's one search box. Without it the menu shows its own. */
  search?: { query: string; onQuery: (query: string) => void };
  /** Opens this task as the menu appears: the page's first task, or the one an address named. */
  openOfferId?: string | null;
  onOpenedOffer?: () => void;
  /** The player's own surveys are still on their way, and the task may be one of them. */
  surveysComing?: boolean;
}

type ModalState = {
  offer: EarnOffer;
  launching: boolean;
  outcome: PartnerLaunchOutcome | null;
  inProgressItem: EarnInProgressOffer | null;
  /** What happened when a phone's task was sent to the player's phone. */
  phone?: SendToPhoneAnswer | null;
  showCode?: boolean;
};

/** How often the player's own payments are read while a task is open. */
const CREDIT_READ_MS = 60_000;

const KEY_WORDS: Record<MicroTaskKey, string> = {
  easy: 'Easy Tasks',
  top: 'Tasks',
  games: 'Games',
  surveys: 'Surveys',
  saved: 'Saved Tasks',
};

function StarSvg({ filled = true, size = 14 }: { filled?: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

function CheckSvg() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function StreakFlameSvg() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2c.7 3.2-1.8 5.4-3.2 7.3C7.5 11.1 7 12.7 7 14.5A5 5 0 0 0 12 19.5a5 5 0 0 0 5-5c0-3.3-2.1-6.1-3.3-8.1-.3 1.4-1.1 2.2-1.9 2.6.8-2.2.9-4.7.2-7z" />
    </svg>
  );
}

export default function MicroTasksMenu({
  userId,
  feed: read,
  onOfferTap,
  onRefresh,
  onAssignOut,
  search,
  openOfferId = null,
  onOpenedOffer,
  surveysComing = false,
}: MicroTasksMenuProps) {
  const navigate = useNavigate();
  const inTabLobby = useInTabLobby();

  /* A task its partner has ended leaves the list at once, before the next read. */
  const [endedIds, setEndedIds] = useState<readonly string[]>([]);
  const feed = useMemo(
    () =>
      endedIds.length === 0
        ? read
        : { ...read, offers: read.offers.filter((offer) => !endedIds.includes(offer.id)) },
    [read, endedIds]
  );
  const drop = useCallback((id: string) => setEndedIds((ids) => [...ids, id]), []);
  const [gone, setGone] = useState(false);

  const [statusTab, setStatusTab] = useState<MicroTaskStatusTab>('available');
  // Until the player presses one, Easy is lit, or Highest Pay where no effort is known.
  const [pressed, setPressed] = useState<MicroTaskKey | null>(null);
  const [allDevices, setAllDevices] = useState(false);
  const [savedIds, setSavedIds] = useState<string[]>(() =>
    feed.saved ? mergeSavedMicroTasks(userId, feed.saved) : readSavedMicroTaskIds(userId)
  );
  const [ownQuery, setOwnQuery] = useState<string>('');
  const query = search ? search.query : ownQuery;
  const setQuery = search ? search.onQuery : setOwnQuery;
  const [visibleCount, setVisibleCount] = useState<number>(MICRO_TASK_PAGE_SIZE);

  const [modal, setModal] = useState<ModalState | null>(null);
  const [claimedIds, setClaimedIds] = useState<Record<string, boolean>>({});
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [claimFeedback, setClaimFeedback] = useState<string>('');
  const [ratingBusy, setRatingBusy] = useState<boolean>(false);
  const [ratingFeedback, setRatingFeedback] = useState<string>('');
  const [ratingOverrides, setRatingOverrides] = useState<
    Record<string, { rating: number | null; ratingCount: number; userRating: number }>
  >({});
  const [postCreditToast, setPostCreditToast] = useState<{
    offer: EarnCompletedOffer;
    ratedStars: number;
    ratingFeedback: string;
  } | null>(null);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const modalTriggerRef = useRef<HTMLElement | null>(null);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const assignOut = useCallback(
    (href: string) => {
      if (onAssignOut) {
        onAssignOut(href);
        return;
      }
      window.location.assign(href);
    },
    [onAssignOut]
  );

  // Sanctioned Club Arena -> World Hub navigation seam (HubFrame is the single app iframe).
  const openHubDestination = useCallback(
    (targetPath: string) => {
      if (inTabLobby?.openHub(targetPath)) return;
      const liveTables = Number(document.body?.getAttribute('data-ca-live-tables') ?? '0');
      if (liveTables > 0) {
        masterBus.emit?.('OPEN_HUB_TAB', { path: targetPath, requestedBy: userId });
        return;
      }
      assignOut(targetPath);
    },
    [assignOut, inTabLobby, userId]
  );

  /* SAVED ON EVERY DEVICE. The account's list wins, with this device's unsent
     presses on top. What could not be sent goes with the next read. */
  const accountSaves = feed.saved;
  const sending = useRef(false);
  const [saveRefused, setSaveRefused] = useState('');
  const sendSaves = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      const refused = await sendPendingSaves(userId);
      if (!refused) return;
      setSaveRefused(refused);
      setSavedIds(readSavedMicroTaskIds(userId));
    } finally {
      sending.current = false;
    }
  }, [userId]);
  useEffect(() => {
    if (!accountSaves) {
      setSavedIds(readSavedMicroTaskIds(userId));
      return;
    }
    setSavedIds(mergeSavedMicroTasks(userId, accountSaves));
    void sendSaves();
  }, [userId, accountSaves, sendSaves]);

  // Detect newly completed/credited offers against the player's previous localStorage snapshot.
  useEffect(() => {
    if (!userId || feed.status !== 'ready' || feed.historyUnread) return;
    const newlyCompleted = detectNewlyCompletedOffer(
      userId,
      feed.completedOffers.filter(completedWasPaid)
    );
    if (newlyCompleted) {
      masterBus.emit?.('BALANCE_UPDATED', { source: 'offerwall', userId });
      setPostCreditToast({
        offer: newlyCompleted,
        ratedStars: 0,
        ratingFeedback: '',
      });
    }
  }, [feed.completedOffers, feed.status, feed.historyUnread, userId]);

  // Reset windowed pagination whenever the list changes.
  useEffect(() => {
    setVisibleCount(MICRO_TASK_PAGE_SIZE);
  }, [statusTab, pressed, allDevices, query]);

  /* A CREDIT IS READ, NOT HEARD. The two tables a payment lands in are not
     published to Realtime, so the page that listened to them never once said a
     task had paid. While a task is in progress the feed is read again every
     minute, and coming back to the page reads it at once (ClubPromotions). */
  const waitingForCredit = feed.inProgressOffers.length > 0;
  useEffect(() => {
    if (!userId || !waitingForCredit) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void onRefreshRef.current();
    }, CREDIT_READ_MS);
    return () => clearInterval(timer);
  }, [userId, waitingForCredit]);

  // Offer detail modal: remember the trigger, trap Tab, close on Escape, restore focus on close.
  const modalOpen = modal !== null;
  useEffect(() => {
    if (!modalOpen) return;
    modalTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const trigger = modalTriggerRef.current;
    const focusableSelector =
      'button:not([disabled]):not([tabindex="-1"]), [href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';
    const root = modalRef.current;
    const first = root?.querySelector<HTMLElement>(focusableSelector);
    first?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setModal(null);
        return;
      }
      if (event.key !== 'Tab' || !modalRef.current) return;
      const nodes = Array.from(modalRef.current.querySelectorAll<HTMLElement>(focusableSelector));
      if (nodes.length === 0) {
        event.preventDefault();
        return;
      }
      const head = nodes[0];
      const tail = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === head || !modalRef.current.contains(active))) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && (active === tail || !modalRef.current.contains(active))) {
        event.preventDefault();
        head.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (trigger && typeof trigger.focus === 'function' && document.contains(trigger)) {
        trigger.focus();
      }
    };
  }, [modalOpen]);

  const started = feed.inProgressOffers.length + feed.completedOffers.length > 0;
  const tab: MicroTaskStatusTab = started ? statusTab : 'available';

  const savedIdSet = useMemo(() => new Set(savedIds), [savedIds]);

  const handleToggleSave = useCallback(
    (offerId: string) => {
      const next = toggleSavedMicroTaskId(userId, offerId);
      setSavedIds(next);
      setSaveRefused('');
      queueSavedMicroTask(userId, offerId, next.includes(offerId));
      if (accountSaves) void sendSaves();
    },
    [userId, accountSaves, sendSaves]
  );

  const easyKnown = effortIsKnown(feed.offers);
  const keys = (['easy', 'top', 'games', 'surveys', 'saved'] as const).filter(
    (key) =>
      (key !== 'easy' || easyKnown) &&
      (key !== 'saved' || feed.offers.some((offer) => savedIdSet.has(offer.id)))
  );
  const firstKey = keys[0];
  // Taking the last save away takes its key away too.
  const lit = pressed && keys.includes(pressed) ? pressed : firstKey;
  const searching = query.trim().length > 0;
  const {
    tasks: listed,
    elsewhere,
    onPhone,
  } = useMemo(
    () => listMicroTasks(feed.offers, { key: lit, query, saved: savedIdSet, allDevices }),
    [feed.offers, lit, query, savedIdSet, allDevices]
  );
  /* A CARD BEING READ NEVER MOVES. A newer answer puts what is new after the cards the
     player has reached, and the picks on top change only when a key is pressed. */
  const [because, setBecause] = useState(feed.because);
  const cards = useRef<HTMLDivElement | null>(null);
  // Every press asks again, the lit key's too.
  const [turn, setTurn] = useState(0);
  const asked = `${turn}|${lit}|${query}|${allDevices}`;
  const held = useRef<{ asked: string; ids: string[] }>({ asked, ids: [] });
  // Over the easy tasks only, and never twice on one page.
  const picks = useMemo(
    () => (lit === 'easy' && !searching ? becausePicks({ ...feed, because }) : []),
    [feed, because, lit, searching]
  );
  const shownOffers = useMemo(() => {
    const next = listed.filter((offer) => !picks.includes(offer));
    // ref-read-in-memo: what was on screen when this newer list arrived
    if (held.current.asked !== asked) return dedupeAdjacentOfferArt(next);
    // ref-read-in-memo: what was on screen when this newer list arrived
    const reached = Array.from(cards.current?.children ?? []).filter(
      (card) => card.getBoundingClientRect().top < window.innerHeight
    ).length;
    // ref-read-in-memo: what was on screen when this newer list arrived
    return dedupeAdjacentOfferArt(keepPlaces(next, held.current.ids, reached));
  }, [listed, picks, asked]);
  useEffect(() => {
    held.current = { asked, ids: shownOffers.map((offer) => offer.id) };
  }, [asked, shownOffers]);
  const pressKey = (key: MicroTaskKey) => {
    setTurn((n) => n + 1);
    setBecause(feed.because);
    setGone(false);
    setPressed(key);
    setQuery('');
  };

  const nextBestAvailableOffer = useMemo(() => {
    const completedSet = new Set(feed.completedOffers.map((item) => item.id));
    const open = (key: MicroTaskKey) =>
      listMicroTasks(feed.offers, { key }).tasks.find((offer) => !completedSet.has(offer.id));
    return (easyKnown ? open('easy') : undefined) ?? open('top') ?? null;
  }, [feed.completedOffers, feed.offers, easyKnown]);

  const pagedOffers = useMemo(
    () => shownOffers.slice(0, visibleCount),
    [shownOffers, visibleCount]
  );

  const hasMore = tab === 'available' && visibleCount < shownOffers.length;

  // IntersectionObserver auto-extends 48 cards at a time for smooth 60fps scrolling on 1,000+ tasks.
  useEffect(() => {
    if (!hasMore || typeof IntersectionObserver === 'undefined') return;
    const node = sentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(shownOffers.length, prev + MICRO_TASK_PAGE_SIZE));
        }
      },
      { rootMargin: '320px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, shownOffers.length]);

  const handleSelectOffer = useCallback(
    async (offer: EarnOffer) => {
      onOfferTap?.();

      // Internal first-party Smarter.Poker Player Survey opens directly via Club Arena's Hub tab seam.
      const directPath = microTaskStartPath(offer);
      if (directPath && !directPath.startsWith('/api/offerwall/out')) {
        const {
          data: { session },
          error: sessionError,
        } = await supabase.auth.getSession();
        if (sessionError) {
          reportError(sessionError, 'MicroTasksMenu.startInternal_session');
        }
        const token = sessionError ? undefined : session?.access_token;
        if (token) void recordMicroTaskStart(offer, token);
        if (directPath.startsWith('/hub/')) {
          openHubDestination(directPath);
        } else {
          navigate(directPath);
        }
        return;
      }

      const matchingInProgress =
        feed.inProgressOffers.find((row) => row.id === offer.id || row.offerId === offer.id) ??
        null;

      setClaimFeedback('');
      setGone(false);
      setModal({
        offer,
        launching: false,
        outcome: null,
        inProgressItem: matchingInProgress,
      });
    },
    [feed.inProgressOffers, navigate, onOfferTap, openHubDestination]
  );

  const handleSendToPhone = useCallback(
    async (offer: EarnOffer) => {
      const here = (next: Partial<ModalState>) =>
        setModal((current) =>
          current && current.offer.id === offer.id ? { ...current, ...next } : current
        );
      here({ launching: true, phone: null, showCode: false });
      const phone = await sendTaskToPhone(offer);
      if (!phone.ended) return here({ launching: false, phone });
      here({ launching: false, outcome: { mode: 'refused', error: phone.words, ended: true } });
      drop(offer.id);
    },
    [drop]
  );

  const handleLaunchFromModal = useCallback(
    async (offer: EarnOffer) => {
      setModal((current) =>
        current && current.offer.id === offer.id
          ? { ...current, launching: true, outcome: null }
          : current
      );

      const outcome = await launchPartnerMicroTask(offer, { userId });
      setModal((current) => {
        if (!current || current.offer.id !== offer.id) return current;
        return {
          ...current,
          launching: false,
          outcome,
        };
      });

      if (outcome.mode === 'refused' && outcome.ended) drop(offer.id);
      if (outcome.mode === 'store') {
        assignOut(outcome.storeOutPath);
      } else if (outcome.mode === 'internal') {
        if (outcome.path.startsWith('/hub/')) {
          openHubDestination(outcome.path);
        } else {
          navigate(outcome.path);
        }
      } else if (outcome.mode === 'frame' || outcome.mode === 'blocked') {
        openHubDestination(buildFrameBlockedFallbackPath(offer));
      }
      void onRefreshRef.current();
    },
    [assignOut, drop, navigate, openHubDestination, userId]
  );

  const handleRateOffer = useCallback(async (offer: EarnOffer, stars: number) => {
    setRatingBusy(true);
    setRatingFeedback('');
    const result = await submitMicroTaskRating(offer, stars);
    setRatingBusy(false);
    if (result.ok) {
      const nextRating = result.rating ?? offer.rating;
      const nextCount = result.ratingCount ?? offer.ratingCount;
      setRatingOverrides((prev) => ({
        ...prev,
        [offer.id]: { rating: nextRating, ratingCount: nextCount, userRating: stars },
      }));
      setModal((current) =>
        current && current.offer.id === offer.id
          ? {
              ...current,
              offer: {
                ...current.offer,
                rating: nextRating,
                ratingCount: nextCount,
                userRating: stars,
              },
            }
          : current
      );
      setRatingFeedback(`Saved Your ${stars}-Star Rating!`);
    } else {
      setRatingFeedback(result.error);
    }
  }, []);

  const handleOpenInProgressItem = useCallback(
    (item: EarnInProgressOffer) => {
      const matchedOffer = feed.offers.find((o) => o.id === item.id || o.id === item.offerId) ?? {
        id: item.id,
        provider: item.provider,
        title: item.title,
        description: '',
        image: item.image,
        category: item.category,
        categoryLabel: item.categoryLabel,
        payoutDiamonds: item.payoutDiamonds,
        estimatedMinutes: item.estimatedMinutes,
        devices: [],
        rating: null,
        ratingCount: 0,
        conversion: null,
        recommended: false,
        milestones: item.milestones,
        clickUrl: item.clickUrl,
        startUrl: item.startUrl,
        kind: 'offer' as const,
        featured: false,
        repeatable: false,
        completed: false,
        blocked: false,
      };
      setClaimFeedback('');
      setRatingFeedback('');
      setModal({
        offer: matchedOffer,
        launching: false,
        outcome: null,
        inProgressItem: item,
      });
    },
    [feed.offers]
  );

  const handleMissingClaim = useCallback(async (item: EarnInProgressOffer) => {
    setClaimingId(item.id);
    setClaimFeedback('');
    const result = await submitMissingDiamondsClaim(item);
    setClaimingId(null);
    if (result.ok) {
      setClaimedIds((prev) => ({ ...prev, [item.id]: true }));
      setClaimFeedback('Missing Diamonds Claim Submitted');
      void onRefreshRef.current();
    } else {
      setClaimFeedback(result.error);
    }
  }, []);

  const handleRatePostCreditOffer = useCallback(
    async (completed: EarnCompletedOffer, stars: number) => {
      setRatingBusy(true);
      const result = await submitMicroTaskRating(
        { id: completed.id, provider: completed.provider },
        stars
      );
      setRatingBusy(false);
      setPostCreditToast((current) => {
        if (!current || current.offer.id !== completed.id) return current;
        return {
          ...current,
          ratedStars: result.ok ? stars : current.ratedStars,
          ratingFeedback: result.ok ? `Thanks! Saved Your ${stars}-Star Rating.` : result.error,
        };
      });
    },
    []
  );

  // A card outside the menu, or the address, asked for one task: open it as if it had been
  // pressed here. One that is no longer listed says so rather than nothing.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!openOfferId) opened.current = null;
    if (!openOfferId || opened.current === openOfferId) return;
    const wanted = feed.offers.find((offer) => offer.id === openOfferId);
    const going = feed.inProgressOffers.find(
      (item) => item.id === openOfferId || item.offerId === openOfferId
    );
    if (!wanted && !going && surveysComing) return;
    opened.current = openOfferId;
    // One that came late never replaces a task the player has opened since.
    if (modal) setGone(false);
    else if (wanted) void handleSelectOffer(wanted);
    else if (going?.clickUrl) handleOpenInProgressItem(going);
    else setGone(true);
    onOpenedOffer?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openOfferId, feed.offers, surveysComing]);

  // A caution is shown as a caution, never as a tick.
  const toPhone = modal !== null && needsPhone(modal.offer);
  const eligibilityChecklist = modal
    ? parseEligibilityChecklist(modal.offer).filter((pill) => !modal.offer.warnings?.includes(pill))
    : [];
  const card = (offer: EarnOffer) => (
    <MicroTaskCard
      key={offer.id}
      offer={{ ...offer, ...ratingOverrides[offer.id] }}
      saved={savedIdSet.has(offer.id)}
      onToggleSave={handleToggleSave}
      onStart={(item) => {
        setRatingFeedback('');
        // Its key says Send To My Phone, so one press sends it.
        void handleSelectOffer(item).then(() => {
          if (needsPhone(item)) void handleSendToPhone(item);
        });
      }}
    />
  );
  return (
    <div className="micro-tasks-menu">
      {postCreditToast && (
        <div
          className="micro-task-post-credit-toast"
          role="status"
          aria-live="polite"
          aria-label="Rate And Next Best Task"
        >
          <div className="micro-task-post-credit-toast__head">
            <div>
              <strong>
                Credited: {postCreditToast.offer.title} (+
                {postCreditToast.offer.payoutDiamonds.toLocaleString('en-US')} Diamonds)
              </strong>
              <span>Rate Your Experience &amp; Jump Into Your Next Task</span>
            </div>
            <button
              type="button"
              className="micro-task-post-credit-toast__dismiss"
              aria-label="Dismiss Post-Credit Toast"
              onClick={() => setPostCreditToast(null)}
            >
              Dismiss
            </button>
          </div>
          <div className="micro-task-post-credit-toast__actions">
            <div
              className="micro-task-modal__rating-stars"
              role="group"
              aria-label={`Rate ${postCreditToast.offer.title}`}
            >
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  disabled={ratingBusy}
                  aria-label={`Rate Completed Task ${star} Stars`}
                  className={
                    postCreditToast.ratedStars >= star
                      ? 'micro-task-modal__star micro-task-modal__star--on'
                      : 'micro-task-modal__star'
                  }
                  onClick={() => void handleRatePostCreditOffer(postCreditToast.offer, star)}
                >
                  <StarSvg filled={postCreditToast.ratedStars >= star} size={14} />
                </button>
              ))}
            </div>
            {nextBestAvailableOffer && (
              <button
                type="button"
                className="micro-task-post-credit-toast__next"
                onClick={() => {
                  setPostCreditToast(null);
                  void handleSelectOffer(nextBestAvailableOffer);
                }}
              >
                Next Best Task ({nextBestAvailableOffer.payoutDiamonds.toLocaleString('en-US')}{' '}
                Diamonds)
              </button>
            )}
          </div>
          {postCreditToast.ratingFeedback && <small>{postCreditToast.ratingFeedback}</small>}
        </div>
      )}

      <div className="micro-tasks-menu__header">
        {feed.streak && feed.streak.currentDays > 0 && (
          <span
            className="micro-tasks-streak-pill"
            aria-label={`Daily Streak ${feed.streak.currentDays} Days`}
          >
            <StreakFlameSvg />
            <b>
              Daily Streak: {feed.streak.currentDays}{' '}
              {feed.streak.currentDays === 1 ? 'Day' : 'Days'}
            </b>
            {feed.streak.bestDays > 0 && (
              <small>
                Best {feed.streak.bestDays} {feed.streak.bestDays === 1 ? 'Day' : 'Days'}
              </small>
            )}
            {feed.streak.activeToday && (
              <span className="micro-tasks-streak-pill__today">Active</span>
            )}
          </span>
        )}
        <SlimLines goal={feed.goal} payouts={feed.recentPayouts} />
        {/* Nothing started means nothing to look for: a new player sees tasks, not tabs. */}
        {started && (
          <div className="arena-switch" role="tablist" aria-label="Where Are My Diamonds?">
            {(
              [
                ['available', 'Available', feed.offers.length],
                ['in_progress', 'In Progress', feed.inProgressOffers.length],
                ['completed', 'Completed', feed.completedOffers.length],
              ] as const
            ).map(([id, label, total]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setStatusTab(id)}
              >
                {label} ({total.toLocaleString('en-US')})
              </button>
            ))}
          </div>
        )}
      </div>

      {tab === 'available' && (
        <>
          {!search && (
            <input
              type="search"
              className="arena-ops-well micro-tasks-search"
              aria-label="Search Micro Tasks"
              placeholder="Search Micro Tasks"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          {/* THE WHOLE FILTER BAR (Dan, 2026-12-25: "AS EASY AND SIMPLE TO USE AS POSSIBLE"). */}
          <div className="arena-switch micro-tasks-keys" role="group" aria-label="Choose Tasks">
            {keys.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={!searching && lit === key}
                onClick={() => pressKey(key)}
              >
                {MICRO_TASK_KEY_LABELS[key]}
              </button>
            ))}
          </div>

          {gone && (
            <p className="micro-line micro-line--goal" role="status">
              {TASK_ENDED}
            </p>
          )}
          {saveRefused && (
            <p className="micro-line micro-line--goal" role="status">
              {saveRefused}
            </p>
          )}

          {picks.length > 0 && because && (
            <section className="micro-because" aria-label={because.title}>
              <h3 className="micro-subhead">{because.title}</h3>
              <div className="micro-tasks-list--cards">{picks.map(card)}</div>
              {shownOffers.length > 0 && <h3 className="micro-subhead">More Easy Tasks</h3>}
            </section>
          )}

          {shownOffers.length === 0 && picks.length === 0 && !feed.tasksUnread && (
            <div className="micro-tasks-empty" role="status">
              <span>
                {searching
                  ? 'No Task Matches That Search'
                  : `No ${KEY_WORDS[lit]} ${elsewhere > 0 ? 'For This Device' : 'Right Now'}`}
              </span>
              {(searching || lit !== 'top') && feed.offers.length > 0 && (
                <button type="button" onClick={() => pressKey('top')}>
                  See Highest Pay
                </button>
              )}
            </div>
          )}

          <div className="micro-tasks-list--cards" ref={cards}>
            {pagedOffers.map(card)}
          </div>

          {hasMore && (
            <div ref={sentinelRef} className="micro-tasks-more">
              <button
                type="button"
                onClick={() =>
                  setVisibleCount((prev) =>
                    Math.min(shownOffers.length, prev + MICRO_TASK_PAGE_SIZE)
                  )
                }
              >
                Show More ({pagedOffers.length.toLocaleString('en-US')} Of{' '}
                {shownOffers.length.toLocaleString('en-US')})
              </button>
            </div>
          )}
          {elsewhere > 0 && !hasMore && (
            <div className="arena-switch">
              <button type="button" onClick={() => setAllDevices(true)}>
                Show {elsewhere.toLocaleString('en-US')} {elsewhere === 1 ? 'Task' : 'Tasks'} For{' '}
                {onPhone ? 'Your Phone' : 'Other Devices'}
              </button>
            </div>
          )}
        </>
      )}

      {tab === 'in_progress' && (
        <div className="micro-tasks-history" role="tabpanel" aria-label="In Progress Micro Tasks">
          {claimFeedback && (
            <div className="micro-tasks-feedback" role="status">
              {claimFeedback}
            </div>
          )}
          {feed.inProgressOffers.length === 0 ? (
            <div className="micro-tasks-empty" role="status">
              No Micro Tasks In Progress Yet. Tap Any Task To Start Earning Diamonds.
            </div>
          ) : (
            feed.inProgressOffers.map((item) => (
              <InProgressRow
                key={item.id}
                item={item}
                claimed={item.claimSubmitted || Boolean(claimedIds[item.id])}
                claiming={claimingId === item.id}
                onContinue={handleOpenInProgressItem}
                onClaim={(row) => void handleMissingClaim(row)}
              />
            ))
          )}
        </div>
      )}

      {tab === 'completed' && (
        <div className="micro-tasks-history" role="tabpanel" aria-label="Completed Micro Tasks">
          {feed.referralProgress && (
            <section className="micro-tasks-referral-card" aria-label="Referral Progress">
              <div className="micro-tasks-referral-card__head">
                <h3>Referral Progress</h3>
                <span>
                  {feed.referralProgress.totalReferrals.toLocaleString('en-US')} Total Referrals
                </span>
              </div>
              <dl className="micro-tasks-referral-card__stats">
                <div>
                  <dt>Verified Friends</dt>
                  <dd>{feed.referralProgress.completedCount.toLocaleString('en-US')}</dd>
                </div>
                <div>
                  <dt>Pending Friends</dt>
                  <dd>{feed.referralProgress.pendingCount.toLocaleString('en-US')}</dd>
                </div>
                <div>
                  <dt>Kings Club Chips Earned</dt>
                  <dd>{feed.referralProgress.chipsEarned.toLocaleString('en-US')}</dd>
                </div>
              </dl>
            </section>
          )}
          {feed.completedOffers.length === 0 ? (
            <div className="micro-tasks-empty" role="status">
              No Completed Micro Tasks Yet. Finished Tasks And Credited Diamonds Appear Here.
            </div>
          ) : (
            feed.completedOffers.map((item) => <CompletedRow key={item.id} item={item} />)
          )}
        </div>
      )}

      {/* On the page itself, or the header and the footer lie over its Close and Start. */}
      {modal && (
        <RewardsOverlayPortal>
          <div
            className="micro-task-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={modal.offer.title}
          >
            <div className="micro-task-modal" ref={modalRef}>
              <div className="micro-task-modal__hero">
                <TaskPicture offer={modal.offer} className="micro-task-modal__banner" />
                <button
                  type="button"
                  className="micro-task-modal__close"
                  aria-label="Close Task Drawer"
                  onClick={() => setModal(null)}
                >
                  Close
                </button>
              </div>

              <div className="micro-task-modal__scroll">
                <div className="micro-task-modal__header">
                  <div className="micro-task-modal__titles">
                    <h2>{modal.offer.title}</h2>
                    <p>
                      {modal.offer.payoutDiamonds.toLocaleString('en-US')} Diamonds ·{' '}
                      {microTaskTimeLine(modal.offer)} · {partnerLabel(modal.offer.provider)}
                    </p>
                    <BuysLine offer={modal.offer} />
                    {isFastCreditOffer(modal.offer) && (
                      <span className="micro-task-card__badge micro-task-card__badge--fast-credit">
                        Fast Credit
                      </span>
                    )}
                    <span className="micro-task-card__badges">
                      <EffortLabel offer={modal.offer} />
                      <OfferFlagBadges offer={modal.offer} />
                    </span>
                    {modal.offer.toDo && <TaskSteps offer={modal.offer} />}
                    <OfferFacts offer={modal.offer} />
                  </div>
                </div>

                {eligibilityChecklist.length > 0 && (
                  <ul className="micro-task-modal__eligibility" aria-label="Eligibility Checklist">
                    {eligibilityChecklist.map((pill) => (
                      <li key={pill}>
                        <CheckSvg />
                        <span>{pill}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {modal.offer.category === 'surveys' && (
                  <div className="micro-task-modal__guarantee">
                    Screened Out? When The Partner Reports It, You Get Half The Listed Diamonds, Up
                    To 500 A Day.
                  </div>
                )}

                <div className="micro-task-modal__tracking-tip">
                  Tracking Heads-Up: Disable VPNs And Ad-Blockers Before Launching So Partner
                  Credits Track Properly.
                </div>

                <div className="micro-task-modal__rating">
                  {modal.offer.rating === null ? (
                    <span className="micro-task-modal__rating-badge">No Player Ratings Yet</span>
                  ) : (
                    <span
                      className="micro-task-modal__rating-badge"
                      role="img"
                      aria-label={`Rated ${modal.offer.rating.toFixed(1)} Out Of 5 From ${modal.offer.ratingCount} Player ${modal.offer.ratingCount === 1 ? 'Rating' : 'Ratings'}`}
                    >
                      <StarSvg filled size={13} />
                      <span>
                        {modal.offer.rating.toFixed(1)} ({modal.offer.ratingCount} Player{' '}
                        {modal.offer.ratingCount === 1 ? 'Rating' : 'Ratings'})
                      </span>
                    </span>
                  )}
                  <div
                    className="micro-task-modal__rating-stars"
                    role="group"
                    aria-label="Rate This Micro Task"
                  >
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        disabled={ratingBusy}
                        aria-label={`Rate ${star} Stars`}
                        className={
                          (modal.offer.userRating ?? 0) >= star
                            ? 'micro-task-modal__star micro-task-modal__star--on'
                            : 'micro-task-modal__star'
                        }
                        onClick={() => void handleRateOffer(modal.offer, star)}
                      >
                        <StarSvg filled={(modal.offer.userRating ?? 0) >= star} size={15} />
                      </button>
                    ))}
                  </div>
                  {ratingFeedback && <small role="status">{ratingFeedback}</small>}
                </div>

                {modal.offer.milestones.length > 0 && (
                  <div className="micro-task-modal__milestones">
                    <h3>Milestone Checklist ({modal.offer.milestones.length})</h3>
                    <ol>
                      {modal.offer.milestones.map((step, index) => {
                        const paid = isMilestonePaid(step, [
                          ...(modal.offer.paidMilestones ?? []),
                          ...(modal.inProgressItem?.paidMilestones ?? []),
                        ]);
                        return (
                          <li
                            key={step.id ?? `${step.title}-${index}`}
                            className={paid ? 'micro-task-milestone--paid' : undefined}
                          >
                            <span className="micro-task-milestone__label">
                              {paid && (
                                <span className="micro-task-milestone__paid" aria-label="Paid">
                                  <CheckSvg />
                                  <span>Paid</span>
                                </span>
                              )}
                              <span>{step.title}</span>
                            </span>
                            <b>+{step.payoutDiamonds.toLocaleString('en-US')} Diamonds</b>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                )}

                <div className="micro-task-modal__body">
                  {(modal.offer.details || modal.offer.description) && (
                    <div className="micro-task-modal__notice">
                      <p>{modal.offer.details || modal.offer.description}</p>
                    </div>
                  )}
                </div>
              </div>

              {/* The next press stays on screen however long the partner's text is. */}
              <div className="micro-task-modal__act">
                {modal.launching && (
                  <div className="micro-task-modal__notice" role="status">
                    {toPhone ? 'Sending To Your Phone...' : 'Preparing Task Launch...'}
                  </div>
                )}

                {!modal.launching && !modal.outcome && toPhone && !modal.phone && (
                  <div className="micro-task-modal__notice">
                    <p>{phoneLine(modal.offer)}</p>
                    <button
                      type="button"
                      className="micro-task-modal__cta"
                      onClick={() => void handleSendToPhone(modal.offer)}
                    >
                      Send To My Phone
                    </button>
                  </div>
                )}

                {!modal.launching && modal.phone && (
                  <div className="micro-task-modal__notice micro-to-phone" role="status">
                    <p>{modal.phone.words}</p>
                    {modal.phone.sent && !modal.showCode ? (
                      <button
                        type="button"
                        className="micro-task-modal__cta"
                        onClick={() =>
                          setModal((current) => current && { ...current, showCode: true })
                        }
                      >
                        No Notification? Show A Code To Scan
                      </button>
                    ) : (
                      <QRCodeSVG
                        value={modal.phone.link}
                        size={176}
                        level="M"
                        marginSize={3}
                        title="Code That Opens This Task On Your Phone"
                      />
                    )}
                  </div>
                )}

                {!modal.launching && !modal.outcome && !toPhone && (
                  <div className="micro-task-modal__notice">
                    <button
                      type="button"
                      className="micro-task-modal__cta"
                      onClick={() => void handleLaunchFromModal(modal.offer)}
                    >
                      Launch Task
                    </button>
                  </div>
                )}

                {!modal.launching && modal.outcome?.mode === 'store' && (
                  <div className="micro-task-modal__notice" role="status">
                    <p>
                      Task In Progress: Complete The App Install And Objectives Above To Receive
                      Your {modal.offer.payoutDiamonds.toLocaleString('en-US')} Diamonds
                      Automatically.
                    </p>
                    <button
                      type="button"
                      className="micro-task-modal__cta"
                      onClick={() =>
                        modal.outcome?.mode === 'store' && assignOut(modal.outcome.storeOutPath)
                      }
                    >
                      Open App Store Install
                    </button>
                  </div>
                )}

                {!modal.launching &&
                  (modal.outcome?.mode === 'frame' || modal.outcome?.mode === 'blocked') && (
                    <div className="micro-task-modal__notice" role="status">
                      <p>
                        Task In Progress: Complete The Task To Receive Your{' '}
                        {modal.offer.payoutDiamonds.toLocaleString('en-US')} Diamonds Automatically.
                      </p>
                      <button
                        type="button"
                        className="micro-task-modal__cta"
                        onClick={() =>
                          openHubDestination(buildFrameBlockedFallbackPath(modal.offer))
                        }
                      >
                        Open Task Tab Again
                      </button>
                    </div>
                  )}

                {/* A link the player taps: a phone blocks a tab opened after a wait. */}
                {!modal.launching && modal.outcome?.mode === 'tab' && (
                  <div className="micro-task-modal__notice" role="status">
                    <p>This Task Opens In Its Own Tab. Your Diamonds Come Back Here.</p>
                    <a
                      className="micro-task-modal__cta"
                      href={modal.outcome.tabUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open Task
                    </a>
                  </div>
                )}

                {!modal.launching && modal.outcome?.mode === 'refused' && (
                  <div className="micro-task-modal__notice" role="alert">
                    <p>{modal.outcome.error}</p>
                    {modal.outcome.ended && (
                      <button
                        type="button"
                        className="micro-task-modal__cta"
                        onClick={() => setModal(null)}
                      >
                        See Other Tasks
                      </button>
                    )}
                    {modal.outcome.retry && (
                      <button
                        type="button"
                        className="micro-task-modal__cta"
                        onClick={() => void handleLaunchFromModal(modal.offer)}
                      >
                        Try Again
                      </button>
                    )}
                  </div>
                )}
              </div>

              {modal.inProgressItem?.canClaimMissing && (
                <div className="micro-task-modal__footer">
                  {claimFeedback && <span role="status">{claimFeedback}</span>}
                  {!modal.inProgressItem.claimSubmitted && !claimedIds[modal.inProgressItem.id] && (
                    <button
                      type="button"
                      className="micro-task-history-btn micro-task-history-btn--claim"
                      disabled={claimingId === modal.inProgressItem.id}
                      onClick={() =>
                        modal.inProgressItem && void handleMissingClaim(modal.inProgressItem)
                      }
                    >
                      {claimingId === modal.inProgressItem.id
                        ? 'Sending...'
                        : 'Report Missing Diamonds'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </RewardsOverlayPortal>
      )}
    </div>
  );
}
