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
  countPaidMilestones,
  countQuickFilterMatches,
  parseEligibilityChecklist,
  pickBestInProgressTask,
  dedupeAdjacentOfferArt,
  detectNewlyCompletedOffer,
  formatMissingClaimCountdown,
  isFastCreditOffer,
  isMilestonePaid,
  launchPartnerMicroTask,
  microTaskImageSrcSet,
  microTaskStartPath,
  microTaskTimeLine,
  partnerLabel,
  readSavedMicroTaskIds,
  recordMicroTaskStart,
  sortAndFilterMicroTasks,
  submitMicroTaskRating,
  submitMissingDiamondsClaim,
  timesAreStated,
  toggleSavedMicroTaskId,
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
import MicroTaskCard, { OfferFlagBadges } from './MicroTaskCard';
import './ClubPromotions.css';

export interface MicroTasksMenuProps {
  userId: string;
  feed: EarnFeedState;
  extraCount?: number;
  onOfferTap?: () => void;
  onRefresh: () => void | Promise<void>;
  /** Optional navigation override for unit tests. */
  onAssignOut?: (href: string) => void;
}

type ModalState = {
  offer: EarnOffer;
  launching: boolean;
  outcome: PartnerLaunchOutcome | null;
  inProgressItem: EarnInProgressOffer | null;
};

/** How often the player's own payments are read while a task is open. */
const CREDIT_READ_MS = 60_000;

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
}: MicroTasksMenuProps) {
  const navigate = useNavigate();
  const inTabLobby = useInTabLobby();

  const [statusTab, setStatusTab] = useState<MicroTaskStatusTab>('available');
  const [viewMode, setViewMode] = useState<MicroTaskViewMode>('cards');
  const [category, setCategory] = useState<MicroTaskCategoryId>('all');
  const [sortBy, setSortBy] = useState<MicroTaskSortId>('reward_desc');
  const [device, setDevice] = useState<MicroTaskDeviceFilterId>(() => {
    const myDeviceCount = sortAndFilterMicroTasks(feed.offers, { device: 'my_device' }).length;
    return myDeviceCount > 0 || feed.offers.length === 0 ? 'my_device' : 'all';
  });
  const [userChoseDevice, setUserChoseDevice] = useState<boolean>(false);
  const [quickFilters, setQuickFilters] = useState<MicroTaskQuickFilterId[]>([]);
  const [savedIds, setSavedIds] = useState<string[]>(() => readSavedMicroTaskIds(userId));
  const [timeBucket, setTimeBucket] = useState<MicroTaskTimeFilterId>('any');
  const [partner, setPartner] = useState<string>('all');
  const [query, setQuery] = useState<string>('');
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

  // Reload per-user saved bookmarks and reset player-scoped ephemeral state when userId changes.
  useEffect(() => {
    setSavedIds(readSavedMicroTaskIds(userId));
    setRatingOverrides({});
    setClaimedIds({});
    setPostCreditToast(null);
    setModal(null);
  }, [userId]);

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
    const newlyCompleted = detectNewlyCompletedOffer(userId, feed.completedOffers);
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

  const effectiveOffers = useMemo(
    () =>
      feed.offers.map((rawOffer) => {
        const override = ratingOverrides[rawOffer.id];
        return override ? { ...rawOffer, ...override } : rawOffer;
      }),
    [feed.offers, ratingOverrides]
  );

  // Keep open modal offer & in-progress item reconciled against live feed updates.
  useEffect(() => {
    setModal((current) => {
      if (!current) return null;
      const liveOffer = effectiveOffers.find((o) => o.id === current.offer.id);
      const liveInProgress =
        feed.inProgressOffers.find(
          (row) => row.id === current.offer.id || row.offerId === current.offer.id
        ) ?? null;
      const nextOffer = liveOffer ?? current.offer;
      if (nextOffer === current.offer && liveInProgress === current.inProgressItem) {
        return current;
      }
      return {
        ...current,
        offer: nextOffer,
        inProgressItem: liveInProgress,
      };
    });
  }, [effectiveOffers, feed.inProgressOffers]);

  const partnerOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const offer of effectiveOffers) {
      const key = offer.provider.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.set(key, partnerLabel(key));
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [effectiveOffers]);

  // "Highest Rated" and "Top Rated" appear once players have rated something.
  const anyRated = effectiveOffers.some((offer) => offer.rating !== null);
  // Time choices match nothing while partners state no times.
  const timed = timesAreStated(effectiveOffers);
  const sortOptions = MICRO_TASK_SORT_OPTIONS.filter(
    (o) =>
      (anyRated || o.id !== 'rating_desc') &&
      (timed || !['time_asc', 'time_desc', 'rate'].includes(o.id))
  );
  const quickFilterOptions = MICRO_TASK_QUICK_FILTER_OPTIONS.filter(
    (o) => (anyRated || o.id !== 'top_rated') && (timed || o.id !== 'quick_wins')
  );

  const savedIdSet = useMemo(() => new Set(savedIds), [savedIds]);

  const handleToggleSave = useCallback(
    (offerId: string) => {
      setSavedIds(toggleSavedMicroTaskId(userId, offerId));
    },
    [userId]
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

  // Live category counts respect current device/time/partner/search/quick-filter selections.
  const baseScopedOffers = useMemo(
    () =>
      sortAndFilterMicroTasks(effectiveOffers, {
        category: 'all',
        sortBy,
        device,
        timeBucket,
        partner,
        query,
        quickFilters,
        savedIds: savedIdSet,
      }),
    [effectiveOffers, sortBy, device, timeBucket, partner, query, quickFilters, savedIdSet]
  );

  const quickFilterCounts = useMemo(() => {
    const scope = { category, sortBy, device, timeBucket, partner, query, savedIds: savedIdSet };
    const counts = {} as Record<MicroTaskQuickFilterId, number>;
    for (const preset of MICRO_TASK_QUICK_FILTER_OPTIONS) {
      counts[preset.id] = countQuickFilterMatches(
        effectiveOffers,
        { ...scope, quickFilters },
        preset.id
      );
    }
    return counts;
  }, [
    effectiveOffers,
    category,
    sortBy,
    device,
    timeBucket,
    partner,
    query,
    quickFilters,
    savedIdSet,
  ]);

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
      shopping: 0,
      quizzes: 0,
      other: 0,
    };
    for (const offer of baseScopedOffers) {
      counts[offer.category] = (counts[offer.category] ?? 0) + 1;
    }
    return counts;
  }, [baseScopedOffers]);

  const filteredOffers = useMemo(
    () =>
      dedupeAdjacentOfferArt(
        sortAndFilterMicroTasks(effectiveOffers, {
          category,
          sortBy,
          device,
          timeBucket,
          partner,
          query,
          quickFilters,
          savedIds: savedIdSet,
        })
      ),
    [
      effectiveOffers,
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

  const nextBestAvailableOffer = useMemo(() => {
    const completedSet = new Set(feed.completedOffers.map((item) => item.id));
    const ranked = sortAndFilterMicroTasks(effectiveOffers, {
      sortBy: 'reward_desc',
      device: 'my_device',
    }).filter((offer) => !completedSet.has(offer.id));
    if (ranked.length > 0) return ranked[0];
    return (
      sortAndFilterMicroTasks(effectiveOffers, { sortBy: 'reward_desc' }).find(
        (offer) => !completedSet.has(offer.id)
      ) ?? null
    );
  }, [feed.completedOffers, effectiveOffers]);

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
      setRatingFeedback('');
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
      const matchedOffer = effectiveOffers.find(
        (o) => o.id === item.id || o.id === item.offerId
      ) ?? {
        id: item.id,
        provider: item.provider,
        title: item.title,
        description: '',
        image: item.image,
        category: item.category,
        categoryLabel: item.categoryLabel,
        payoutDiamonds: item.payoutDiamonds,
        estimatedMinutes: item.estimatedMinutes,
        ...(item.typicalCreditMinutes != null
          ? { typicalCreditMinutes: item.typicalCreditMinutes }
          : {}),
        devices: [],
        rating: null,
        ratingCount: 0,
        conversion: null,
        recommended: false,
        milestones: item.milestones,
        ...(item.paidMilestones && item.paidMilestones.length > 0
          ? { paidMilestones: item.paidMilestones }
          : {}),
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
    [effectiveOffers]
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

  const hasActiveFilters =
    category !== 'all' ||
    (device !== 'all' && device !== 'my_device') ||
    timeBucket !== 'any' ||
    partner !== 'all' ||
    quickFilters.length > 0 ||
    query.trim().length > 0;

  const resetFilters = () => {
    setCategory('all');
    setUserChoseDevice(true);
    setDevice('all');
    setQuickFilters([]);
    setTimeBucket('any');
    setPartner('all');
    setQuery('');
  };

  const eligibilityChecklist = modal ? parseEligibilityChecklist(modal.offer) : [];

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
              role="status"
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

        <div className="micro-tasks-menu__top-row">
          <div className="micro-tasks-status-tabs" role="tablist" aria-label="Micro Task Status">
            <button
              type="button"
              role="tab"
              aria-selected={statusTab === 'available'}
              onClick={() => setStatusTab('available')}
            >
              Available ({feed.offers.length.toLocaleString('en-US')})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={statusTab === 'in_progress'}
              onClick={() => setStatusTab('in_progress')}
            >
              In Progress ({feed.inProgressOffers.length.toLocaleString('en-US')})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={statusTab === 'completed'}
              onClick={() => setStatusTab('completed')}
            >
              Completed ({feed.completedOffers.length.toLocaleString('en-US')})
            </button>
          </div>

          <div className="micro-tasks-view-toggle" role="radiogroup" aria-label="Micro Task Layout">
            <button
              type="button"
              role="radio"
              aria-checked={viewMode === 'cards'}
              onClick={() => setViewMode('cards')}
            >
              Cards
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={viewMode === 'compact'}
              onClick={() => setViewMode('compact')}
            >
              Compact
            </button>
          </div>
        </div>
      </div>

      {bestInProgress && statusTab !== 'in_progress' && (
        <div
          className="micro-tasks-resume-banner"
          role="region"
          aria-label="Resume Your Best In-Progress Task"
        >
          <span className="micro-tasks-resume-banner__text">
            <strong>Resume Your Best In-Progress Task</strong>
            <small>
              {bestInProgress.title} · {countPaidMilestones(bestInProgress)} /{' '}
              {bestInProgress.milestones.length} Milestones Paid
            </small>
          </span>
          <button
            type="button"
            className="micro-tasks-resume-banner__cta"
            onClick={() => handleOpenInProgressItem(bestInProgress)}
          >
            Resume
          </button>
        </div>
      )}

      {statusTab === 'available' && (
        <>
          <div
            className="micro-tasks-category-pills"
            role="tablist"
            aria-label="Micro Task Categories"
          >
            {MICRO_TASK_CATEGORIES.map((cat) => (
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

          <div className="micro-tasks-quick-filters" role="group" aria-label="Quick Filter Presets">
            {quickFilterOptions.map((preset) => {
              const active = quickFilters.includes(preset.id);
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleToggleQuickFilter(preset.id)}
                >
                  <span>{preset.label}</span>
                  <b>({(quickFilterCounts[preset.id] ?? 0).toLocaleString('en-US')})</b>
                </button>
              );
            })}
          </div>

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
            <label className="micro-tasks-control micro-tasks-control--search">
              <span className="micro-tasks-control__label">Search</span>
              <input
                type="search"
                aria-label="Search Micro Tasks"
                placeholder="Search Tasks, Surveys Or Games"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>

            <label className="micro-tasks-control">
              <span className="micro-tasks-control__label">Sort By</span>
              <select
                aria-label="Sort Micro Tasks"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as MicroTaskSortId)}
              >
                {sortOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="micro-tasks-control">
              <span className="micro-tasks-control__label">Device</span>
              <select
                aria-label="Filter By Device"
                value={device}
                onChange={(e) => handleSelectDevice(e.target.value as MicroTaskDeviceFilterId)}
              >
                {MICRO_TASK_DEVICE_OPTIONS.map((opt) => (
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
            {hasActiveFilters && (
              <div className="micro-tasks-control micro-tasks-control--reset">
                <button type="button" className="micro-tasks-reset-btn" onClick={resetFilters}>
                  Reset Filters ({filteredOffers.length.toLocaleString('en-US')} Shown)
                </button>
              </div>
            )}
          </div>

          {filteredOffers.length === 0 && feed.offers.length > 0 && (
            <div className="micro-tasks-empty" role="status">
              <span>No Micro Tasks Match Your Current Filters.</span>
              {(hasActiveFilters || device !== 'all') && (
                <span className="micro-tasks-empty__actions">
                  <button type="button" onClick={resetFilters}>
                    Reset Filters
                  </button>
                  {device !== 'all' && (
                    <button type="button" onClick={() => handleSelectDevice('all')}>
                      Show All Devices
                    </button>
                  )}
                </span>
              )}
            </div>
          )}

          <div
            className={
              viewMode === 'compact' ? 'micro-tasks-list--compact' : 'micro-tasks-list--cards'
            }
          >
            {pagedOffers.map((offer) => (
              <MicroTaskCard
                key={offer.id}
                offer={offer}
                viewMode={viewMode}
                saved={savedIdSet.has(offer.id)}
                onToggleSave={handleToggleSave}
                onStart={(item) => {
                  setRatingFeedback('');
                  void handleSelectOffer(item);
                }}
              />
            ))}
          </div>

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
        </>
      )}

      {statusTab === 'in_progress' && (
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
            feed.inProgressOffers.map((item) => {
              const image = item.image || promoBannerUrl('fallback');
              const srcSet = microTaskImageSrcSet(image);
              const alreadyClaimed = item.claimSubmitted || Boolean(claimedIds[item.id]);
              const claimCountdown = formatMissingClaimCountdown(item);
              return (
                <div key={item.id} className="micro-task-history-row">
                  <img
                    className="micro-task-compact-row__thumb"
                    src={image}
                    srcSet={srcSet}
                    sizes={srcSet ? '56px' : undefined}
                    alt=""
                    width={112}
                    height={112}
                    loading="lazy"
                    decoding="async"
                    onError={showFallbackArt}
                  />
                  <div className="micro-task-compact-row__body">
                    <span className="micro-task-compact-row__title">{item.title}</span>
                    <span className="micro-task-compact-row__meta">
                      {microTaskTimeLine(item)} · {item.payoutDiamonds.toLocaleString('en-US')}{' '}
                      Diamonds
                    </span>
                    {item.milestones.length > 1 && (
                      <span
                        className="micro-task-history-row__progress"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={item.milestones.length}
                        aria-valuenow={countPaidMilestones(item)}
                        aria-label={`${countPaidMilestones(item)} / ${item.milestones.length} Milestones Paid`}
                      >
                        <span className="micro-task-history-row__progress-track">
                          <span
                            className="micro-task-history-row__progress-fill"
                            style={{
                              width: `${Math.round((countPaidMilestones(item) / item.milestones.length) * 100)}%`,
                            }}
                          />
                        </span>
                        <small>
                          {countPaidMilestones(item)} / {item.milestones.length} Milestones Paid
                        </small>
                      </span>
                    )}
                    <span className="micro-task-history-row__eta">
                      {item.typicalCreditMinutes ? (
                        <span>Typical Credit: ~{item.typicalCreditMinutes} Min</span>
                      ) : null}
                      {!alreadyClaimed && !item.canClaimMissing && claimCountdown && (
                        <span className="micro-task-history-row__countdown">
                          · Missing Diamonds? Unlocks In {claimCountdown}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="micro-task-history-row__actions">
                    {(item.clickUrl || item.startUrl) && (
                      <button
                        type="button"
                        className="micro-task-history-btn"
                        onClick={() => handleOpenInProgressItem(item)}
                      >
                        Resume
                      </button>
                    )}
                    {alreadyClaimed ? (
                      <span className="micro-task-card__badge micro-task-card__badge--matched">
                        Claim Sent
                      </span>
                    ) : (
                      item.canClaimMissing && (
                        <button
                          type="button"
                          className="micro-task-history-btn micro-task-history-btn--claim"
                          disabled={claimingId === item.id}
                          onClick={() => void handleMissingClaim(item)}
                        >
                          {claimingId === item.id ? 'Sending...' : 'Report Missing Diamonds'}
                        </button>
                      )
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {statusTab === 'completed' && (
        <div className="micro-tasks-history" role="tabpanel" aria-label="Completed Micro Tasks">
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
            feed.completedOffers.map((item) => {
              const image = item.image || promoBannerUrl('fallback');
              const srcSet = microTaskImageSrcSet(image);
              const isReversed = item.status.toLowerCase() === 'reversed';
              return (
                <div key={item.id} className="micro-task-history-row">
                  <img
                    className="micro-task-compact-row__thumb"
                    src={image}
                    srcSet={srcSet}
                    sizes={srcSet ? '56px' : undefined}
                    alt=""
                    width={112}
                    height={112}
                    loading="lazy"
                    decoding="async"
                    onError={showFallbackArt}
                  />
                  <div className="micro-task-compact-row__body">
                    <span className="micro-task-compact-row__title">{item.title}</span>
                    <span className="micro-task-compact-row__meta">
                      {item.categoryLabel} ·{' '}
                      {isReversed
                        ? 'Reversed'
                        : item.status === 'screened_out'
                          ? 'Screen-Out Paid'
                          : 'Credited'}
                    </span>
                  </div>
                  <div className="micro-task-history-row__actions">
                    {!isReversed && (
                      <b className="micro-task-compact-row__payout">
                        +{item.payoutDiamonds.toLocaleString('en-US')} Diamonds
                      </b>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {modal && (
        <div
          className="micro-task-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="micro-task-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal(null);
          }}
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
                <h3 id="micro-task-modal-title" className="micro-task-modal__title">
                  {modal.offer.title}
                </h3>
              </div>
            </div>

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
                <OfferFlagBadges offer={modal.offer} />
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

              {modal.launching && (
                <div className="micro-task-modal__notice" role="status">
                  Preparing Task Launch...
                </div>
              )}

              {!modal.launching && !modal.outcome && (
                <div className="micro-task-modal__notice">
                  <p>
                    Review The Reward And Objectives Above, Then Tap Launch Task To Begin And Track
                    Your Progress Here.
                  </p>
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
