import { TaskFrame } from '../table/HubFrame';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { masterBus } from '../../core/MasterBus';
import {
  MICRO_TASK_KEY_LABELS,
  MICRO_TASK_PAGE_SIZE,
  HOLD_EMPTY_WORDS,
  MISSING_CREDIT_BUTTON,
  TASK_ENDED,
  becausePicks,
  completedWasPaid,
  parseEligibilityChecklist,
  dedupeAdjacentOfferArt,
  detectNewlyCompletedOffer,
  isFastCreditOffer,
  isMilestonePaid,
  keepPlaces,
  launchPartnerMicroTask,
  offerListedOnFeed,
  taskWords,
  needsPhone,
  phoneLine,
  mergeSavedMicroTasks,
  microTaskSuccessLine,
  microTaskTimeLine,
  missingClaimFeedback,
  partnerLabel,
  queueSavedMicroTask,
  readSavedMicroTaskIds,
  sendPendingSaves,
  playerMayRateMicroTask,
  submitMicroTaskRating,
  submitMicroTaskThumb,
  submitMissingDiamondsClaim,
  toggleSavedMicroTaskId,
  type EarnCompletedOffer,
  type EarnFeedState,
  type EarnInProgressOffer,
  type EarnOffer,
  type MicroTaskStatusTab,
  type MicroTaskThumb,
  type PartnerLaunchOutcome,
  easyHasTasks,
  effortIsKnown,
  listMicroTasks,
  pinFeaturedSurvey,
  type MicroTaskKey,
} from '../../lib/earnDiamondsFeed';
import MicroTaskCard, {
  EffortLabel,
  OfferFacts,
  OfferFlagBadges,
  TaskPicture,
  TaskSteps,
} from './MicroTaskCard';
import MicroTaskProblem from './MicroTaskProblem';
import { CompletedRow, HoldRow, InProgressRow } from './MicroTaskProgressRow';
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

export default function MicroTasksMenu({
  userId,
  feed: read,
  onOfferTap,
  onRefresh,
  search,
  openOfferId = null,
  onOpenedOffer,
  surveysComing = false,
}: MicroTasksMenuProps) {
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
  // Until the player presses one, Easy is lit, or Highest Pay where nothing here is easy.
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
    ratedThumb: MicroTaskThumb | null;
    ratingFeedback: string;
  } | null>(null);
  const openedOfferIds = useRef<Set<string>>(new Set());

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const modalTriggerRef = useRef<HTMLElement | null>(null);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  /* SAVED ON EVERY DEVICE. The account's list wins, with this device's unsent
     presses on top. What could not be sent goes with the next read. */
  const accountSaves = feed.saved;
  const sending = useRef(false);
  const pendingDrain = useRef(false);
  const [saveRefused, setSaveRefused] = useState('');
  const sendSaves = useCallback(async () => {
    if (sending.current) {
      pendingDrain.current = true;
      return;
    }
    sending.current = true;
    try {
      do {
        pendingDrain.current = false;
        const refused = await sendPendingSaves(userId);
        if (refused) {
          setSaveRefused(refused);
          setSavedIds(readSavedMicroTaskIds(userId));
        }
      } while (pendingDrain.current);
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
        ratedThumb: null,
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

  const holds = feed.holds ?? [];
  const started = feed.inProgressOffers.length + feed.completedOffers.length + holds.length > 0;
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
  const browsingPhone = feed.offers.some((offer) => offer.phonePreview);
  const firstKey = easyHasTasks(feed.offers) ? keys[0] : 'top';
  // Taking the last save away takes its key away too.
  const lit = pressed && keys.includes(pressed) ? pressed : firstKey;
  // Opened on Highest Pay because nothing here is easy: our survey still leads, as under Easy.
  const opening = easyKnown && lit === 'top' && lit !== pressed;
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
  const [orders, setOrders] = useState<Partial<Record<MicroTaskKey, string>>>({});
  const order = orders[lit] ?? 'default';
  const asked = `${turn}|${lit}|${query}|${allDevices}|${order}`;
  const held = useRef<{ asked: string; ids: string[] }>({ asked, ids: [] });
  // Over the list the page opened on, and never twice on one page.
  const picks = useMemo(
    () =>
      (lit === 'easy' || opening) && !searching && order === 'default'
        ? becausePicks({ ...feed, because })
        : [],
    [feed, because, lit, opening, searching, order]
  );
  // The day's offer, under the Player Survey, on the page as it opens. A pressed filter,
  // a search, or a day with no such offer leaves the list exactly as it is.
  const asOpened = opening || (lit === 'easy' && lit !== pressed);
  const daily = asOpened && !searching ? (feed.featuredDaily ?? null) : null;
  const dailyStillListed =
    daily && feed.offers.some((offer) => offer.id === daily.offer.id) ? daily : null;
  const surveyOffer = dailyStillListed
    ? (feed.offers.find((offer) => offer.featured) ?? null)
    : null;
  const featuredSlotIds = useMemo(() => {
    const ids = new Set<string>();
    if (surveyOffer) ids.add(surveyOffer.id);
    if (dailyStillListed) ids.add(dailyStillListed.offer.id);
    return ids;
  }, [surveyOffer, dailyStillListed]);
  const shownOffers = useMemo(() => {
    const rest = listed.filter((offer) => !picks.includes(offer) && !featuredSlotIds.has(offer.id));
    const next = opening && !searching ? pinFeaturedSurvey(rest) : rest;
    if (order !== 'default')
      return dedupeAdjacentOfferArt(
        next.sort((a, b) => {
          if (order === 'name') return a.title.localeCompare(b.title);
          if (order === 'time')
            return (a.estimatedMinutes ?? Infinity) - (b.estimatedMinutes ?? Infinity);
          if (order === 'effort')
            return (
              ['easy', 'medium', 'long', 'unknown'].indexOf(a.effort ?? 'unknown') -
              ['easy', 'medium', 'long', 'unknown'].indexOf(b.effort ?? 'unknown')
            );
          return b.payoutDiamonds - a.payoutDiamonds;
        })
      );
    // ref-read-in-memo: what was on screen when this newer list arrived
    if (held.current.asked !== asked) return dedupeAdjacentOfferArt(next);
    // ref-read-in-memo: what was on screen when this newer list arrived
    const reached = Array.from(cards.current?.children ?? []).filter(
      (card) => card.getBoundingClientRect().top < window.innerHeight
    ).length;
    // ref-read-in-memo: what was on screen when this newer list arrived
    return dedupeAdjacentOfferArt(keepPlaces(next, held.current.ids, reached));
  }, [listed, picks, asked, order, opening, searching, featuredSlotIds]);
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
      openedOfferIds.current.add(offer.id);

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
    [feed.inProgressOffers, onOfferTap]
  );

  const finishedOfferIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of feed.completedOffers) {
      ids.add(item.id);
    }
    return ids;
  }, [feed.completedOffers]);

  const mayRateOffer = useCallback(
    (offerId: string) =>
      playerMayRateMicroTask({
        opened: openedOfferIds.current.has(offerId),
        finished: finishedOfferIds.has(offerId),
      }),
    [finishedOfferIds]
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
      void onRefreshRef.current();
    },
    [drop, userId]
  );

  const handleRateOffer = useCallback(
    async (offer: EarnOffer, stars: number) => {
      if (!mayRateOffer(offer.id)) {
        setRatingFeedback('Open Or Finish This Micro Task Before You Rate It.');
        return;
      }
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
    },
    [mayRateOffer]
  );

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
        ...(item.timeSource ? { timeSource: item.timeSource } : {}),
        ...(item.timeLabel ? { timeLabel: item.timeLabel } : {}),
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
      openedOfferIds.current.add(matchedOffer.id);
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
      setClaimFeedback(missingClaimFeedback(result));
      void onRefreshRef.current();
    } else {
      setClaimFeedback(result.error);
    }
  }, []);

  const handleRatePostCreditOffer = useCallback(
    async (completed: EarnCompletedOffer, stars: number) => {
      if (!mayRateOffer(completed.id) && !finishedOfferIds.has(completed.id)) {
        setPostCreditToast((current) =>
          current && current.offer.id === completed.id
            ? { ...current, ratingFeedback: 'Open Or Finish This Micro Task Before You Rate It.' }
            : current
        );
        return;
      }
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
    [finishedOfferIds, mayRateOffer]
  );

  const handleThumbPostCreditOffer = useCallback(
    async (completed: EarnCompletedOffer, thumb: MicroTaskThumb) => {
      setRatingBusy(true);
      const result = await submitMicroTaskThumb(
        { id: completed.id, provider: completed.provider },
        thumb
      );
      setRatingBusy(false);
      const stars = thumb === 'up' ? 5 : 1;
      setPostCreditToast((current) => {
        if (!current || current.offer.id !== completed.id) return current;
        return {
          ...current,
          ratedThumb: result.ok ? thumb : current.ratedThumb,
          ratedStars: result.ok ? stars : current.ratedStars,
          ratingFeedback: result.ok
            ? thumb === 'up'
              ? 'Thanks! Saved Your Thumbs Up.'
              : 'Thanks! Saved Your Thumbs Down.'
            : result.error,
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
    else if (going) handleOpenInProgressItem(going);
    else setGone(true);
    onOpenedOffer?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openOfferId, feed.offers, surveysComing]);

  // A card the latest screened feed no longer returns cannot stay open to start.
  useEffect(() => {
    if (!modal) return;
    if (offerListedOnFeed(feed, modal.offer.id)) return;
    if (modal.inProgressItem) return;
    setModal(null);
    setGone(true);
  }, [feed, modal]);

  // A caution is shown as a caution, never as a tick.
  const eligibilityChecklist = modal
    ? parseEligibilityChecklist(modal.offer).filter((pill) => !modal.offer.warnings?.includes(pill))
    : [];
  const card = (offer: EarnOffer) => (
    <MicroTaskCard
      key={offer.id}
      offer={{ ...offer, ...ratingOverrides[offer.id] }}
      saved={savedIdSet.has(offer.id)}
      onToggleSave={handleToggleSave}
      player={userId}
      clickTime={new Date().toISOString()}
      onStart={(item) => {
        setRatingFeedback('');
        void handleSelectOffer(item);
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
                Credited: {taskWords(postCreditToast.offer.title)} (+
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
              className="micro-task-post-credit-toast__thumbs"
              role="group"
              aria-label={`Quick Rate ${taskWords(postCreditToast.offer.title)}`}
            >
              <button
                type="button"
                disabled={ratingBusy}
                aria-label="Thumbs Up"
                aria-pressed={postCreditToast.ratedThumb === 'up'}
                className={
                  postCreditToast.ratedThumb === 'up'
                    ? 'micro-task-post-credit-toast__thumb micro-task-post-credit-toast__thumb--on'
                    : 'micro-task-post-credit-toast__thumb'
                }
                onClick={() => void handleThumbPostCreditOffer(postCreditToast.offer, 'up')}
              >
                Thumbs Up
              </button>
              <button
                type="button"
                disabled={ratingBusy}
                aria-label="Thumbs Down"
                aria-pressed={postCreditToast.ratedThumb === 'down'}
                className={
                  postCreditToast.ratedThumb === 'down'
                    ? 'micro-task-post-credit-toast__thumb micro-task-post-credit-toast__thumb--on'
                    : 'micro-task-post-credit-toast__thumb'
                }
                onClick={() => void handleThumbPostCreditOffer(postCreditToast.offer, 'down')}
              >
                Thumbs Down
              </button>
            </div>
            <div
              className="micro-task-modal__rating-stars"
              role="group"
              aria-label={`Rate ${taskWords(postCreditToast.offer.title)}`}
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
        {/* Nothing started means nothing to look for: a new player sees tasks, not tabs. */}
        {started && (
          <div className="arena-switch" role="tablist" aria-label="Where Are My Diamonds?">
            {(
              [
                ['available', browsingPhone ? 'Browse' : 'Available', feed.offers.length],
                ['in_progress', 'In Progress', feed.inProgressOffers.length],
                ['holds', 'Holds', holds.length],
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

          {browsingPhone && (
            <p className="arena-ops-well">
              Check The Phone Listed On Each Task. Open Micro Tasks On That Phone To Start.
            </p>
          )}
          <label className="micro-order">
            Sort By
            <select
              value={order}
              onChange={(e) => {
                setOrders({ ...orders, [lit]: e.target.value });
                setVisibleCount(MICRO_TASK_PAGE_SIZE);
              }}
            >
              <option value="default">Recommended</option>
              <option value="pay">Highest Pay</option>
              <option value="time">Shortest Time</option>
              <option value="effort">Easiest First</option>
              <option value="name">A To Z</option>
            </select>
          </label>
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

          {surveyOffer && (
            <section className="micro-featured-slot" aria-label="Smarter.Poker Player Survey">
              {card(surveyOffer)}
            </section>
          )}
          {dailyStillListed && (
            <section className="micro-featured-daily" aria-label="Featured Offer Of The Day">
              <h3 className="micro-subhead">Featured Offer Of The Day</h3>
              {card(dailyStillListed.offer)}
              {dailyStillListed.bonusDiamonds !== undefined && (
                <p className="micro-line">
                  Bonus {dailyStillListed.bonusDiamonds.toLocaleString('en-US')} Diamonds
                </p>
              )}
            </section>
          )}

          {picks.length > 0 && because && (
            <section className="micro-because" aria-label={because.title}>
              <h3 className="micro-subhead">{because.title}</h3>
              <div className="micro-tasks-list--cards">{picks.map(card)}</div>
              {shownOffers.length > 0 && (
                <h3 className="micro-subhead">{opening ? 'More Tasks' : 'More Easy Tasks'}</h3>
              )}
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

      {tab === 'holds' && (
        <div className="micro-tasks-history" role="tabpanel" aria-label="Holds">
          {holds.length === 0 ? (
            <div className="micro-tasks-empty" role="status">
              {HOLD_EMPTY_WORDS}
            </div>
          ) : (
            holds.map((item) => <HoldRow key={item.id} item={item} />)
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
            aria-label={taskWords(modal.offer.title)}
          >
            <div
              className="micro-task-modal"
              ref={modalRef}
              data-running={
                modal.outcome?.mode === 'frame' || modal.outcome?.mode === 'internal' || undefined
              }
            >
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
                    <h2>{taskWords(modal.offer.title)}</h2>
                    <p>
                      {modal.offer.milestones.length > 1 && 'Up To '}
                      {modal.offer.payoutDiamonds.toLocaleString('en-US')} Diamonds ·{' '}
                      {microTaskTimeLine(modal.offer)}
                      {microTaskSuccessLine(modal.offer)
                        ? ` · ${microTaskSuccessLine(modal.offer)}`
                        : ''}{' '}
                      · {partnerLabel(modal.offer.provider)}
                    </p>
                    <span className="micro-task-card__badges">
                      {isFastCreditOffer(modal.offer) && (
                        <span className="micro-task-card__badge micro-task-card__badge--fast-credit">
                          Fast Credit
                        </span>
                      )}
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
                  {mayRateOffer(modal.offer.id) && (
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
                  )}
                  {ratingFeedback && <small role="status">{ratingFeedback}</small>}
                </div>

                <MicroTaskProblem
                  offer={modal.offer}
                  player={userId}
                  clickTime={new Date().toISOString()}
                  inProgressItem={modal.inProgressItem}
                  onMissingCredit={(item) => void handleMissingClaim(item)}
                />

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
                                <span className="micro-task-milestone__paid">
                                  <CheckSvg />
                                  <span>Paid</span>
                                </span>
                              )}
                              <span>{taskWords(step.title)}</span>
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
                      <p>{taskWords(modal.offer.details || modal.offer.description)}</p>
                    </div>
                  )}
                </div>
              </div>

              {/* The next press stays on screen however long the partner's text is. */}
              <div className="micro-task-modal__act">
                {modal.launching && (
                  <div className="micro-task-modal__notice" role="status">
                    Preparing Task Launch...
                  </div>
                )}

                {needsPhone(modal.offer) && (
                  <p>{phoneLine(modal.offer)}. Open Micro Tasks On That Device.</p>
                )}
                {!needsPhone(modal.offer) && !modal.launching && !modal.outcome && (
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

                {modal.outcome?.mode === 'store' && (
                  <div className="micro-task-modal__notice">
                    <p>
                      Install Only If Free. Stop If Asked To Pay. Return Here To Check Your
                      Diamonds.
                    </p>
                    <a
                      className="micro-task-modal__cta"
                      href={modal.outcome.storeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open {modal.outcome.storeName}
                    </a>
                  </div>
                )}
                {/* A link the player taps: a phone blocks a tab opened after a wait. */}
                {modal.outcome?.mode === 'tab' && (
                  <div className="micro-task-modal__notice">
                    <p>
                      This Task Opens In Its Own Tab. Stop If Asked To Pay. Your Diamonds Come Back
                      Here.
                    </p>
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
                {(modal.outcome?.mode === 'frame' || modal.outcome?.mode === 'internal') && (
                  <TaskFrame
                    title={taskWords(modal.offer.title)}
                    src={
                      modal.outcome.mode === 'internal'
                        ? modal.outcome.path
                        : modal.outcome.frameUrl
                    }
                  />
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

              {modal.outcome?.mode !== 'frame' &&
                modal.outcome?.mode !== 'internal' &&
                modal.inProgressItem &&
                (modal.inProgressItem.canClaimMissing ||
                  modal.inProgressItem.ticket ||
                  Boolean(claimFeedback)) && (
                  <div className="micro-task-modal__footer">
                    {claimFeedback && <span role="status">{claimFeedback}</span>}
                    {!claimFeedback && modal.inProgressItem.ticket && (
                      <span role="status">
                        Your Ticket Is {modal.inProgressItem.ticket}
                        {modal.inProgressItem.ticketStatusWords
                          ? `. ${modal.inProgressItem.ticketStatusWords}`
                          : ''}
                      </span>
                    )}
                    {modal.inProgressItem.canClaimMissing &&
                      !modal.inProgressItem.claimSubmitted &&
                      !claimedIds[modal.inProgressItem.id] && (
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
                            : MISSING_CREDIT_BUTTON}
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
