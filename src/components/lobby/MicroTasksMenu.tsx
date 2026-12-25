import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import { useInTabLobby } from '../../context/InTabLobbyContext';
import { reportError } from '../../utils/errorReporter';
import { promoBannerUrl, showFallbackArt } from '../../lib/promoArt';
import {
  MICRO_TASK_CATEGORIES,
  MICRO_TASK_DEVICE_OPTIONS,
  MICRO_TASK_PAGE_SIZE,
  MICRO_TASK_QUICK_FILTER_OPTIONS,
  MICRO_TASK_SORT_OPTIONS,
  MICRO_TASK_TIME_OPTIONS,
  buildFrameBlockedFallbackPath,
  completedWasPaid,
  countPaidMilestones,
  countQuickFilterMatches,
  parseEligibilityChecklist,
  pickBestInProgressTask,
  dedupeAdjacentOfferArt,
  detectNewlyCompletedOffer,
  isFastCreditOffer,
  isMilestonePaid,
  launchPartnerMicroTask,
  mergeSavedMicroTasks,
  microTaskImageSrcSet,
  microTaskStartPath,
  microTaskTimeLine,
  partnerLabel,
  queueSavedMicroTask,
  readSavedMicroTaskIds,
  recordMicroTaskStart,
  sendPendingSaves,
  sortAndFilterMicroTasks,
  starterReason,
  submitMicroTaskRating,
  submitMissingDiamondsClaim,
  timesAreStated,
  toggleSavedMicroTaskId,
  visibleStarters,
  type EarnCompletedOffer,
  type EarnFeedState,
  type EarnInProgressOffer,
  type EarnOffer,
  type MicroTaskCategoryId,
  type MicroTaskDeviceFilterId,
  type MicroTaskQuickFilterId,
  type MicroTaskSortId,
  type MicroTaskStatusTab,
  type MicroTaskTimeFilterId,
  type MicroTaskViewMode,
  type PartnerLaunchOutcome,
} from '../../lib/earnDiamondsFeed';
import MicroTaskCard, { EffortLabel, OfferFacts, OfferFlagBadges } from './MicroTaskCard';
import { CompletedRow, InProgressRow } from './MicroTaskProgressRow';
import { GoalLine, HowItWorks, RecentPayoutLine } from './MicroTasksGuide';
import './ClubPromotions.css';
import './MicroTasksGuide.css';

export interface MicroTasksMenuProps {
  userId: string;
  feed: EarnFeedState;
  extraCount?: number;
  onOfferTap?: () => void;
  onRefresh: () => void | Promise<void>;
  /** Optional navigation override for unit tests. */
  onAssignOut?: (href: string) => void;
  /** The page's one search box. Without it the menu shows its own. */
  search?: { query: string; onQuery: (query: string) => void };
  /** Opens this task as the menu appears (the first task on the page with no club). */
  openOfferId?: string | null;
  onOpenedOffer?: () => void;
}

type ModalState = {
  offer: EarnOffer;
  launching: boolean;
  outcome: PartnerLaunchOutcome | null;
  inProgressItem: EarnInProgressOffer | null;
};

/** How often the player's own payments are read while a task is open. */
const CREDIT_READ_MS = 60_000;

const howSeenKey = (userId: string) => `sp_micro_tasks_how_seen_${userId}`;
function howItWorksSeen(userId: string): boolean {
  try {
    return localStorage.getItem(howSeenKey(userId)) === '1';
  } catch {
    // Unknown is not "new here": the key is one press away.
    return true;
  }
}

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
  feed,
  extraCount = 0,
  onOfferTap,
  onRefresh,
  onAssignOut,
  search,
  openOfferId = null,
  onOpenedOffer,
}: MicroTasksMenuProps) {
  const navigate = useNavigate();
  const inTabLobby = useInTabLobby();

  const [statusTab, setStatusTab] = useState<MicroTaskStatusTab>('available');
  const [viewMode, setViewMode] = useState<MicroTaskViewMode>('cards');
  const [category, setCategory] = useState<MicroTaskCategoryId>('all');
  const [sortBy, setSortBy] = useState<MicroTaskSortId>('easy_first');
  const [device, setDevice] = useState<MicroTaskDeviceFilterId>(() => {
    const myDeviceCount = sortAndFilterMicroTasks(feed.offers, { device: 'my_device' }).length;
    return myDeviceCount > 0 || feed.offers.length === 0 ? 'my_device' : 'all';
  });
  const [userChoseDevice, setUserChoseDevice] = useState<boolean>(false);
  const [quickFilters, setQuickFilters] = useState<MicroTaskQuickFilterId[]>([]);
  const [savedIds, setSavedIds] = useState<string[]>(() =>
    feed.saved ? mergeSavedMicroTasks(userId, feed.saved) : readSavedMicroTaskIds(userId)
  );
  const [timeBucket, setTimeBucket] = useState<MicroTaskTimeFilterId>('any');
  const [partner, setPartner] = useState<string>('all');
  const [ownQuery, setOwnQuery] = useState<string>('');
  const query = search ? search.query : ownQuery;
  const setQuery = search ? search.onQuery : setOwnQuery;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [howOpen, setHowOpen] = useState(() => !howItWorksSeen(userId));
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

  // Shown once: the next visit starts with the tasks.
  useEffect(() => {
    try {
      localStorage.setItem(howSeenKey(userId), '1');
    } catch {
      /* Without storage it stays behind its key. */
    }
  }, [userId]);

  /* SAVED ON EVERY DEVICE. The account's list wins, with this device's unsent
     presses on top. What could not be sent goes with the next read. */
  const accountSaves = feed.saved;
  const sending = useRef(false);
  const sendSaves = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      await sendPendingSaves(userId);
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

  // If My Device yields zero compatible offers once the feed loads, fall back to All Devices automatically.
  useEffect(() => {
    if (userChoseDevice || device !== 'my_device' || feed.offers.length === 0) return;
    const compatible = sortAndFilterMicroTasks(feed.offers, { device: 'my_device' });
    if (compatible.length === 0) {
      setDevice('all');
    }
  }, [device, feed.offers, userChoseDevice]);

  // Detect newly completed/credited offers against the player's previous localStorage snapshot.
  useEffect(() => {
    if (!userId || feed.status !== 'ready') return;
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
  }, [feed.completedOffers, feed.status, userId]);

  // Reset windowed pagination whenever sort/filter/tab changes.
  useEffect(() => {
    setVisibleCount(MICRO_TASK_PAGE_SIZE);
  }, [statusTab, category, sortBy, device, timeBucket, partner, query, quickFilters]);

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

  const partnerOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const offer of feed.offers) {
      const key = offer.provider.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.set(key, partnerLabel(key));
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [feed.offers]);

  // "Highest Rated" and "Top Rated" appear once players have rated something.
  const anyRated = feed.offers.some((offer) => offer.rating !== null);
  // Time choices match nothing while partners state no times.
  const timed = timesAreStated(feed.offers);
  // Easy First is the server's order, so it is offered once the server sends one.
  const ranked = feed.offers.some((offer) => offer.serverRank !== undefined);
  const shownSort = sortBy === 'easy_first' && !ranked ? 'reward_desc' : sortBy;
  const sortOptions = MICRO_TASK_SORT_OPTIONS.filter(
    (o) =>
      (ranked || o.id !== 'easy_first') &&
      (anyRated || o.id !== 'rating_desc') &&
      (timed || !['time_asc', 'time_desc', 'rate'].includes(o.id))
  );
  const quickFilterOptions = MICRO_TASK_QUICK_FILTER_OPTIONS.filter(
    (o) => (anyRated || o.id !== 'top_rated') && (timed || o.id !== 'quick_wins')
  );

  const savedIdSet = useMemo(() => new Set(savedIds), [savedIds]);

  const handleToggleSave = useCallback(
    (offerId: string) => {
      const next = toggleSavedMicroTaskId(userId, offerId);
      setSavedIds(next);
      queueSavedMicroTask(userId, offerId, next.includes(offerId));
      if (accountSaves) void sendSaves();
    },
    [userId, accountSaves, sendSaves]
  );

  const handleToggleQuickFilter = useCallback((filterId: MicroTaskQuickFilterId) => {
    setQuickFilters((prev) =>
      prev.includes(filterId) ? prev.filter((id) => id !== filterId) : [...prev, filterId]
    );
  }, []);

  const handleSelectDevice = useCallback((nextDevice: MicroTaskDeviceFilterId) => {
    setUserChoseDevice(true);
    setDevice(nextDevice);
  }, []);

  /** How many choices behind the Filters button differ from the plain list. */
  const filterCount =
    quickFilters.length +
    (userChoseDevice && device !== 'my_device' ? 1 : 0) +
    (shownSort !== (ranked ? 'easy_first' : 'reward_desc') ? 1 : 0) +
    (timeBucket !== 'any' ? 1 : 0) +
    (partner !== 'all' ? 1 : 0);

  // Live category counts respect current device/time/partner/search/quick-filter selections.
  const baseScopedOffers = useMemo(
    () =>
      sortAndFilterMicroTasks(feed.offers, {
        category: 'all',
        sortBy,
        device,
        timeBucket,
        partner,
        query,
        quickFilters,
        savedIds: savedIdSet,
      }),
    [feed.offers, sortBy, device, timeBucket, partner, query, quickFilters, savedIdSet]
  );

  const quickFilterCounts = useMemo(() => {
    const scope = { category, sortBy, device, timeBucket, partner, query, savedIds: savedIdSet };
    const counts = {} as Record<MicroTaskQuickFilterId, number>;
    for (const preset of MICRO_TASK_QUICK_FILTER_OPTIONS) {
      counts[preset.id] = countQuickFilterMatches(
        feed.offers,
        { ...scope, quickFilters },
        preset.id
      );
    }
    return counts;
  }, [feed.offers, category, sortBy, device, timeBucket, partner, query, quickFilters, savedIdSet]);

  const bestInProgress = useMemo(
    () => pickBestInProgressTask(feed.inProgressOffers),
    [feed.inProgressOffers]
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<MicroTaskCategoryId, number> = {
      all: baseScopedOffers.length,
      surveys: 0,
      games: 0,
      'app-installs': 0,
      videos: 0,
      signups: 0,
      quizzes: 0,
      other: 0,
    };
    for (const offer of baseScopedOffers) {
      counts[offer.category] = (counts[offer.category] ?? 0) + 1;
    }
    return counts;
  }, [baseScopedOffers]);

  /* START HERE leads the plain list only. Once a player searches or filters,
     its tasks go back among the others, so nothing they ask for is left out. */
  const plainList =
    category === 'all' && shownSort === 'easy_first' && filterCount === 0 && query.trim() === '';
  const starters = useMemo(() => (plainList ? visibleStarters(feed) : []), [plainList, feed]);

  const filteredOffers = useMemo(
    () =>
      dedupeAdjacentOfferArt(
        sortAndFilterMicroTasks(
          feed.offers.filter((offer) => !starters.includes(offer)),
          {
            category,
            sortBy,
            device,
            timeBucket,
            partner,
            query,
            quickFilters,
            savedIds: savedIdSet,
          }
        )
      ),
    [
      feed.offers,
      starters,
      category,
      sortBy,
      device,
      timeBucket,
      partner,
      query,
      quickFilters,
      savedIdSet,
    ]
  );

  // The tasks this device cannot do, that every other choice would have shown.
  const otherDeviceCount = useMemo(() => {
    if (device !== 'my_device') return 0;
    const scope = { category, timeBucket, partner, query, quickFilters, savedIds: savedIdSet };
    return (
      sortAndFilterMicroTasks(feed.offers, scope).length -
      sortAndFilterMicroTasks(feed.offers, { ...scope, device }).length
    );
  }, [feed.offers, category, device, timeBucket, partner, query, quickFilters, savedIdSet]);

  const goalOffers = useMemo(
    () =>
      (feed.goal?.offerIds ?? [])
        .map((id) => feed.offers.find((offer) => offer.id === id))
        .filter((offer) => offer !== undefined)
        .filter((offer) => !starters.includes(offer))
        .slice(0, 3),
    [feed.goal, feed.offers, starters]
  );

  const nextBestAvailableOffer = useMemo(() => {
    const completedSet = new Set(feed.completedOffers.map((item) => item.id));
    const ranked = sortAndFilterMicroTasks(feed.offers, {
      sortBy: 'easy_first',
      device: 'my_device',
    }).filter((offer) => !completedSet.has(offer.id));
    if (ranked.length > 0) return ranked[0];
    return (
      sortAndFilterMicroTasks(feed.offers, { sortBy: 'easy_first' }).find(
        (offer) => !completedSet.has(offer.id)
      ) ?? null
    );
  }, [feed.completedOffers, feed.offers]);

  const pagedOffers = useMemo(
    () => filteredOffers.slice(0, visibleCount),
    [filteredOffers, visibleCount]
  );

  const hasMore = statusTab === 'available' && visibleCount < filteredOffers.length;

  // IntersectionObserver auto-extends 48 cards at a time for smooth 60fps scrolling on 1,000+ tasks.
  useEffect(() => {
    if (!hasMore || typeof IntersectionObserver === 'undefined') return;
    const node = sentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(filteredOffers.length, prev + MICRO_TASK_PAGE_SIZE));
        }
      },
      { rootMargin: '320px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, filteredOffers.length]);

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
      setModal({
        offer,
        launching: false,
        outcome: null,
        inProgressItem: matchingInProgress,
      });
    },
    [feed.inProgressOffers, navigate, onOfferTap, openHubDestination]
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
    [assignOut, navigate, openHubDestination, userId]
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

  const clearFilters = () => {
    setUserChoseDevice(false);
    setDevice('my_device');
    setSortBy('easy_first');
    setQuickFilters([]);
    setTimeBucket('any');
    setPartner('all');
  };
  const resetFilters = () => {
    clearFilters();
    setCategory('all');
    setQuery('');
  };

  // A card outside the menu asked for one task: open it as if it had been pressed here.
  const wanted = openOfferId ? feed.offers.find((offer) => offer.id === openOfferId) : undefined;
  useEffect(() => {
    if (!wanted) return;
    onOpenedOffer?.();
    void handleSelectOffer(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  // A caution is shown as a caution, never as a tick.
  const eligibilityChecklist = modal
    ? parseEligibilityChecklist(modal.offer).filter((pill) => !modal.offer.warnings?.includes(pill))
    : [];
  // Start Here is always short rows, so three easy tasks and the list fit one screen.
  const card = (rawOffer: EarnOffer, reason?: string, mode: MicroTaskViewMode = viewMode) => {
    const override = ratingOverrides[rawOffer.id];
    const offer = override ? { ...rawOffer, ...override } : rawOffer;
    return (
      <MicroTaskCard
        key={offer.id}
        offer={offer}
        reason={reason}
        viewMode={mode}
        saved={savedIdSet.has(offer.id)}
        onToggleSave={handleToggleSave}
        onStart={(item) => {
          setRatingFeedback('');
          void handleSelectOffer(item);
        }}
      />
    );
  };
  // A category the feed has nothing in is not a choice.
  const categories = MICRO_TASK_CATEGORIES.filter(
    (cat) => cat.id === 'all' || feed.offers.some((offer) => offer.category === cat.id)
  );
  const listClass =
    viewMode === 'compact' ? 'micro-tasks-list--compact' : 'micro-tasks-list--cards';

  const totalListed = feed.offers.length + extraCount;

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
        <div className="micro-tasks-menu__subline-row">
          <p className="micro-tasks-menu__subline">
            {totalListed.toLocaleString('en-US')} Micro Tasks &amp; Surveys · Paid In Diamonds When
            The Partner Confirms
          </p>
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
              {feed.streak.bestDays > 0 && <small>Best {feed.streak.bestDays}d</small>}
              {feed.streak.activeToday && (
                <span className="micro-tasks-streak-pill__today">Active</span>
              )}
            </span>
          )}
        </div>

        <div className="micro-tasks-menu__subline-row">
          <RecentPayoutLine payouts={feed.recentPayouts} />
          <button
            type="button"
            className="micro-tasks-menu__how"
            aria-expanded={howOpen}
            onClick={() => setHowOpen(!howOpen)}
          >
            {howOpen ? 'Hide How It Works' : 'How It Works'}
          </button>
        </div>
        {howOpen && <HowItWorks />}
        {feed.goal && statusTab === 'available' && (
          <GoalLine
            goal={feed.goal}
            offers={goalOffers}
            onStart={(offer) => void handleSelectOffer(offer)}
          />
        )}

        {feed.inProgressOffers.length + feed.completedOffers.length > 0 && (
          <h3 className="micro-tasks-menu__where">Where Are My Diamonds?</h3>
        )}
        <div
          className="arena-switch micro-tasks-status-tabs"
          role="tablist"
          aria-label="Where Are My Diamonds?"
        >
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
              aria-selected={statusTab === id}
              onClick={() => setStatusTab(id)}
            >
              {label} ({total.toLocaleString('en-US')})
            </button>
          ))}
        </div>
      </div>

      {bestInProgress && statusTab === 'available' && (
        <div
          className="micro-tasks-resume-banner"
          role="region"
          aria-label="Resume Your Best In-Progress Task"
        >
          <span className="micro-tasks-resume-banner__text">
            <strong>Resume Your Best In-Progress Task</strong>
            <small>
              {bestInProgress.title} · {countPaidMilestones(bestInProgress)} Of{' '}
              {bestInProgress.milestones.length} Steps Paid
            </small>
          </span>
          <button
            type="button"
            className="micro-tasks-resume-banner__cta"
            onClick={() => handleOpenInProgressItem(bestInProgress)}
          >
            Continue
          </button>
        </div>
      )}

      {statusTab === 'available' && (
        <>
          {starters.length > 0 && (
            <section className="micro-start" aria-label="Start Here">
              <h3>
                Start Here <small>Easy Tasks For Your First Diamonds</small>
              </h3>
              <div className="micro-tasks-list--compact">
                {starters.map((offer) => card(offer, starterReason(offer), 'compact'))}
              </div>
              <h3>All Tasks</h3>
            </section>
          )}

          <div
            className="micro-tasks-category-pills"
            role="tablist"
            aria-label="Micro Task Categories"
          >
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={category === cat.id}
                onClick={() => setCategory(cat.id)}
              >
                <span>{cat.label}</span>
                <b>{(categoryCounts[cat.id] ?? 0).toLocaleString('en-US')}</b>
              </button>
            ))}
          </div>

          <div className="micro-tasks-find">
            {!search && (
              <input
                type="search"
                className="arena-ops-well"
                aria-label="Search Micro Tasks"
                placeholder="Search Tasks, Surveys Or Games"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            )}
            <div className="arena-switch">
              <button
                type="button"
                aria-expanded={filtersOpen}
                aria-controls="micro-tasks-filters"
                className={filterCount > 0 ? 'active' : undefined}
                onClick={() => setFiltersOpen(!filtersOpen)}
              >
                Filters{filterCount > 0 ? ` (${filterCount} On)` : ''}
              </button>
              {filterCount > 0 && (
                <button type="button" aria-label="Clear Filters" onClick={clearFilters}>
                  Clear
                </button>
              )}
            </div>
          </div>

          {filtersOpen && (
            <div
              id="micro-tasks-filters"
              className="micro-tasks-filters"
              role="group"
              aria-label="Filters"
            >
              <span className="micro-tasks-control__label">Show Only</span>
              <div
                className="micro-tasks-quick-filters"
                role="group"
                aria-label="Quick Filter Presets"
              >
                {quickFilterOptions.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={quickFilters.includes(preset.id)}
                    onClick={() => handleToggleQuickFilter(preset.id)}
                  >
                    <span>{preset.label}</span>
                    <b>({(quickFilterCounts[preset.id] ?? 0).toLocaleString('en-US')})</b>
                  </button>
                ))}
              </div>
              <span className="micro-tasks-control__label">Device</span>
              <div className="micro-tasks-device-pills" role="group" aria-label="Device Filter">
                {MICRO_TASK_DEVICE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={device === opt.id}
                    onClick={() => handleSelectDevice(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="micro-tasks-controls">
                <label className="micro-tasks-control">
                  <span className="micro-tasks-control__label">Sort By</span>
                  <select
                    aria-label="Sort Micro Tasks"
                    value={shownSort}
                    onChange={(e) => setSortBy(e.target.value as MicroTaskSortId)}
                  >
                    {sortOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                {timed && (
                  <label className="micro-tasks-control">
                    <span className="micro-tasks-control__label">Time Needed</span>
                    <select
                      aria-label="Filter By Time Needed"
                      value={timeBucket}
                      onChange={(e) => setTimeBucket(e.target.value as MicroTaskTimeFilterId)}
                    >
                      {MICRO_TASK_TIME_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {partnerOptions.length > 1 && (
                  <label className="micro-tasks-control">
                    <span className="micro-tasks-control__label">Partner</span>
                    <select
                      aria-label="Filter By Partner"
                      value={partner}
                      onChange={(e) => setPartner(e.target.value)}
                    >
                      <option value="all">All Partners</option>
                      {partnerOptions.map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <span className="micro-tasks-control__label">Layout</span>
              <div className="arena-switch" role="radiogroup" aria-label="Micro Task Layout">
                {(['cards', 'compact'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={viewMode === mode}
                    className={viewMode === mode ? 'active' : undefined}
                    onClick={() => setViewMode(mode)}
                  >
                    {mode === 'cards' ? 'Cards' : 'Compact'}
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredOffers.length === 0 && starters.length === 0 && feed.offers.length > 0 && (
            <div className="micro-tasks-empty" role="status">
              <span>No Micro Tasks Match Your Current Filters.</span>
              <span className="micro-tasks-empty__actions">
                <button type="button" onClick={resetFilters}>
                  Reset Filters
                </button>
                {device !== 'all' && otherDeviceCount === 0 && (
                  <button type="button" onClick={() => handleSelectDevice('all')}>
                    Show All Devices
                  </button>
                )}
              </span>
            </div>
          )}

          <div className={listClass}>{pagedOffers.map((offer) => card(offer))}</div>

          {hasMore && (
            <div ref={sentinelRef} className="micro-tasks-more">
              <button
                type="button"
                onClick={() =>
                  setVisibleCount((prev) =>
                    Math.min(filteredOffers.length, prev + MICRO_TASK_PAGE_SIZE)
                  )
                }
              >
                Show More ({pagedOffers.length.toLocaleString('en-US')} Of{' '}
                {filteredOffers.length.toLocaleString('en-US')})
              </button>
            </div>
          )}
          {otherDeviceCount > 0 && !hasMore && (
            <div className="arena-switch">
              <button type="button" onClick={() => handleSelectDevice('all')}>
                Show {otherDeviceCount.toLocaleString('en-US')}{' '}
                {otherDeviceCount === 1 ? 'Task' : 'Tasks'} For Other Devices
              </button>
            </div>
          )}
        </>
      )}

      {statusTab === 'in_progress' && (
        <div className="micro-tasks-history" aria-label="In Progress Micro Tasks">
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

      {statusTab === 'completed' && (
        <div className="micro-tasks-history" aria-label="Completed Micro Tasks">
          {feed.referralProgress && (
            <section className="micro-tasks-referral-card" aria-label="Referral Progress">
              <div className="micro-tasks-referral-card__head">
                <h4>Referral Progress</h4>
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

      {modal && (
        <div
          className="micro-task-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={modal.offer.title}
        >
          <div className="micro-task-modal" ref={modalRef}>
            <div className="micro-task-modal__hero">
              <img
                className="micro-task-modal__banner"
                src={modal.offer.image || promoBannerUrl('fallback')}
                srcSet={microTaskImageSrcSet(modal.offer.image || promoBannerUrl('fallback'))}
                sizes="(max-width: 680px) 100vw, 680px"
                alt=""
                width={1200}
                height={600}
                onError={showFallbackArt}
              />
              <button
                type="button"
                className="micro-task-modal__close"
                aria-label="Close Task Drawer"
                onClick={() => setModal(null)}
              >
                Close
              </button>
              <div className="micro-task-modal__hero-overlay">
                <h3 className="micro-task-modal__title">{modal.offer.title}</h3>
              </div>
            </div>

            <div className="micro-task-modal__scroll">
              <div className="micro-task-modal__header">
                <div className="micro-task-modal__titles">
                  <p>
                    {modal.offer.payoutDiamonds.toLocaleString('en-US')} Diamonds ·{' '}
                    {microTaskTimeLine(modal.offer)} · {partnerLabel(modal.offer.provider)}
                  </p>
                  {isFastCreditOffer(modal.offer) && (
                    <span className="micro-task-card__badge micro-task-card__badge--fast-credit">
                      Fast Credit
                    </span>
                  )}
                  <span className="micro-task-card__badges">
                    <EffortLabel offer={modal.offer} />
                    <OfferFlagBadges offer={modal.offer} />
                  </span>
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
                  Screened Out? When The Partner Reports It, You Get Half The Listed Diamonds, Up To
                  500 A Day.
                </div>
              )}

              <div className="micro-task-modal__tracking-tip">
                Tracking Heads-Up: Disable VPNs And Ad-Blockers Before Launching So Partner Credits
                Track Properly.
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
                  <h4>Milestone Checklist ({modal.offer.milestones.length})</h4>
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
                  Preparing Task Launch...
                </div>
              )}

              {!modal.launching && !modal.outcome && (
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
                    Task In Progress: Complete The App Install And Objectives Above To Receive Your{' '}
                    {modal.offer.payoutDiamonds.toLocaleString('en-US')} Diamonds Automatically.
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
                      onClick={() => openHubDestination(buildFrameBlockedFallbackPath(modal.offer))}
                    >
                      Open Task Tab Again
                    </button>
                  </div>
                )}

              {!modal.launching && modal.outcome?.mode === 'refused' && (
                <div className="micro-task-modal__notice" role="alert">
                  <p>{modal.outcome.error}</p>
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
      )}
    </div>
  );
}
