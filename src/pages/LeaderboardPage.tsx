import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  LEADERBOARD PAGE: Club + Global Rankings with Real-Time Updates
 * ═══════════════════════════════════════════════════════════════════════════════
 * Rebuilt 2026-08-19 on the real-profit pipeline:
 * - Profit / hands / tournaments / ROI values are real (snapshot-delta RPCs).
 * - My Clubs vs Global scope both work (global = per-user stats across clubs).
 * - Rank-change arrows are real (current rank vs yesterday's snapshot rank).
 * - No emoji in source (SWC/build rule): Unicode symbols only.
 */

import { PlayerNoteMarker } from '../components/common/PlayerNoteMarker';
import { useNoteMarkerLookup } from '../hooks/useNoteMarkerLookup';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { masterBus } from '../core/MasterBus';
import { haptic } from '../utils/haptic';

import type {
  LeaderboardSettings,
  LeaderboardProgramHistoryEntry,
  LeaderboardRewardContext,
  LeaderboardRewardPlan,
  LeaderboardSettlementStatus,
} from '../services/LeaderboardService';
import { readLeaderboardField } from '../utils/readLeaderboardField';
import { LeaderboardService } from '../services/LeaderboardService';
import type {
  LeaderboardEntry,
  LeaderboardMetric,
  LeaderboardPeriod,
  TournamentStats,
} from '../services/LeaderboardService';
import { getUserMemberships } from '../services/ClubsService';
import { exportToCSV } from '../lib/export';
import { shareLink } from '../lib/share';
import { isDiamondArenaClubKey } from '../lib/constants';
import { playerDisplayName } from '../utils/playerDisplayName';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import { PlayerAvatar } from '../components/avatars/PlayerAvatar';
import { getAvatarWithFallback, handleAvatarImageError } from '../utils/avatarGenerator';
import { UnionBoards } from '../components/leaderboard/UnionBoards';
import { LeaderboardPrizeWizard } from '../components/leaderboard/LeaderboardPrizeWizard';
import { holdUnsavedWork } from '../lib/navigationGuard';
import { LeaderboardSettlementCard } from '../components/leaderboard/LeaderboardSettlementCard';
import {
  LeaderboardPrizePlaces,
  LeaderboardPrizeRules,
} from '../components/leaderboard/LeaderboardPrizePlaces';
import { useLeaderboardPrizePlaces } from '../hooks/useLeaderboardPrizePlaces';
import { chicagoBoundary } from '../utils/chicagoBoundary';
import {
  ChevronIcon,
  PrizeTrophyIcon,
  RankShield,
  RefreshSpinIcon,
  SearchGlassIcon,
  ShareBadgeIcon,
  StandingSparkline,
} from '../components/leaderboard/LeaderboardIcons';
import { ClubPageSection as SpadeConsole } from '../components/club/ClubPageSection';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { mediaUrl } from '../utils/mediaBase';
import skyline from '../components/lobby/console-art/vegas-strip.webp';
import netChips from '../components/lobby/console-art/chips.webp';
import hands from '../components/lobby/console-art/allin.webp';
import blinds from '../components/lobby/console-art/sit-chip.webp';
import champion from '../components/lobby/console-art/mtt.webp';
import pot from '../components/lobby/console-art/deep.webp';
import raise from '../components/lobby/console-art/satellite-chip.webp';
import type { TutorialStep } from '../components/help/PageHelp';
import { compactChips } from '../utils/format';
import { enumToTitleCase } from '../utils/titleCase';
import { leaderboardDisplayName } from '../utils/leaderboardDisplayName';
import { leaderboardMetricLabel, METRIC_OPTIONS } from '../utils/leaderboardMetrics';
import { buildWeekTrend, metricHasDailyHistory, trendDates } from '../utils/leaderboardTrend';
import '../styles/vipRewards.css';
import './LeaderboardPage.css';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { retryFetch } from '../utils/retryFetch';
import { reportError } from '../utils/errorReporter';
import {
  allocateTiedPrizePlan,
  prizePlanLabel,
  totalPrizePlan,
} from '../utils/leaderboardPrizePlans';
import { CLUB_CONTEXT_PARAM, findClubByParam, readClubContextParam } from '../utils/clubScopedPath';
import { describeProgramChanges } from '../utils/leaderboardProgramHistory';
import {
  getCachedLeaderboardEntries,
  leaderboardCacheKey,
  setCachedLeaderboardEntries,
} from '../utils/leaderboardCache';

/* Owner program history: the newest versions are shown, and one extra is read
   so the oldest shown version can still say what it changed. */
const PROGRAM_HISTORY_COLLAPSED = 3;
const PROGRAM_HISTORY_VISIBLE = 6;

// Program history is stated on a Chicago clock, so the
// published moment reads the same for every member wherever they sit.
function formatChicagoTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return `${new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Chicago',
  }).format(parsed)} Chicago Time`;
}

/** Real UTC countdown to the next weekly (Sunday 00:00 UTC) or monthly (1st 00:00 UTC) boundary. */
function formatRemainingUtcPeriod(period: 'weekly' | 'monthly', nowMs: number): string {
  const now = new Date(nowMs);
  let targetMs: number;
  if (period === 'monthly') {
    targetMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0);
  } else {
    const daysUntilSunday = 7 - now.getUTCDay();
    targetMs = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + daysUntilSunday,
      0,
      0,
      0
    );
  }
  const diffMs = Math.max(0, targetMs - nowMs);
  const totalMinutes = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}D ${hours}H Left`;
  return `${hours}H ${minutes}M Left`;
}

function computeRowBarPercent(
  entry: LeaderboardEntry,
  metric: LeaderboardMetric,
  leaderPositiveValue: number
): number {
  if (metric === 'vpip' || metric === 'pfr') {
    return Math.max(0, Math.min(100, Math.round(entry.value * 10) / 10));
  }
  if (metric === 'roi') {
    return Math.max(0, Math.min(100, Math.round(Math.max(0, entry.value) * 10) / 10));
  }
  if (leaderPositiveValue <= 0 || entry.value <= 0) return 0;
  return Math.min(100, Math.round((entry.value / leaderPositiveValue) * 1000) / 10);
}

/** A bar keeps a visible sliver; the figure beside it always states the real percentage. */
function barWidth(percent: number, sliver = 4): string {
  return `${percent > 0 ? Math.max(sliver, percent) : 0}%`;
}

const podiumAnimationStyle = {
  opacity: 0,
  transform: 'translateY(16px)',
  animation: 'animationsFadeInUp 0.7s ease-out forwards',
};

const rankingRowAnimationStyle = (index: number) =>
  index > 12
    ? {}
    : {
        opacity: 0,
        transform: 'translateY(8px)',
        animation: `animationsFadeInUp 0.5s ease-out ${index * 60}ms forwards`,
      };

type LeaderboardScope = 'my-clubs' | 'global';
type LeaderboardTab = 'rankings' | 'tournaments';

interface UserClub {
  id: string;
  name: string;
  role: string;
  canManagePrizes: boolean;
  /* THE URL DOES NOT SPEAK UUID. `SlugEnforcer` rewrites every club path to
     its slug, so the club a player is standing in reaches this page as
     `?club=deep-stack-society`, not as a UUID — and the old membership check
     (`clubs.some((c) => c.id === requestedClubId)`) could only ever be true
     for a UUID. Carrying the slug and the 6-digit code on the record is what
     lets `matchesClubParam` answer that question without a network hop.
     Both are already in the `getUserMemberships` select. */
  slug?: string | null;
  club_id?: string | number | null;
  /** The union a member club belongs to. Its board pays the union's prizes. */
  unionId?: string | null;
  isUnion?: boolean;
}

const metricArt: Record<LeaderboardMetric, string> = {
  profit: netChips,
  hands_played: hands,
  bb100: blinds,
  tournaments_won: champion,
  vpip: pot,
  pfr: raise,
  roi: mediaUrl('rewards/daily-v2/analyst.webp'),
};

const LEADERBOARD_TOUR: TutorialStep[] = [
  {
    title: 'Rankings Or Tournaments',
    body: 'Switch Between Cash Game Rankings And Tournament Results.',
    target: '.leaderboard-tabs',
  },
  {
    title: 'My Clubs Or Global',
    body: 'Rank Players Inside Your Clubs, Or Across All Of Club Arena.',
    target: '.scope-toggle',
  },
  {
    title: 'Period',
    body: 'Pick The Week, Month Or All-Time Window The Board Is Measured Over.',
    target: '.lb-period-group',
  },
  {
    title: 'Your Position',
    body: 'The Field Size, Where You Stand And What The Board Is Measured By, Updated Live.',
    target: '.lb-telemetry',
  },
];

const PAGE_SIZE = 50;
// Enough rows to pass the bottom of a tall screen on the first frame.
const FIRST_PAINT_ROWS = 20;

const PERIOD_OPTIONS: { value: LeaderboardPeriod; label: string; ariaLabel: string }[] = [
  { value: 'daily', label: 'Daily', ariaLabel: 'Today' },
  { value: 'weekly', label: 'Weekly', ariaLabel: 'This Week' },
  { value: 'monthly', label: 'Monthly', ariaLabel: 'This Month' },
  { value: 'all_time', label: 'All-Time', ariaLabel: 'All Time' },
];

export default function LeaderboardPage() {
  useEffect(() => {
    document.title = 'Leaderboard | Smarter Poker';
  }, []);

  const navigate = useNavigate();
  const location = useLocation();
  const noteColorFor = useNoteMarkerLookup();
  const { user } = useAuthUser();
  const toast = useToast();
  const [scope, setScope] = usePlayerPreference<LeaderboardScope>(
    'leaderboard:scope',
    'my-clubs',
    'global'
  );
  const [period, setPeriod] = usePlayerPreference<LeaderboardPeriod>(
    'leaderboard:period',
    'weekly',
    'global'
  );
  const [periodOffset, setPeriodOffset] = usePlayerPreference<number>(
    'leaderboard:periodOffset',
    0,
    'global'
  );
  const [planMetric, setMetric] = useState<LeaderboardMetric>('profit');
  const [chosenMetric, chooseMetric] = usePlayerPreference<string>(
    'leaderboard:metric',
    '',
    'global'
  );
  const supportedMetric = METRIC_OPTIONS.find((option) => option.value === chosenMetric);
  const requestedMetric = supportedMetric?.value ?? planMetric;
  const metric: LeaderboardMetric =
    scope === 'global' &&
    !METRIC_OPTIONS.find((option) => option.value === requestedMetric)?.globalSupported
      ? 'profit'
      : requestedMetric;
  /* THE BOARD OPENS ON WHAT THE PRIZES ARE PAID ON (2026-10-17). A club with a
     published plan "Ranked By Hands Played" opened its board "Measured By
     Profit", so a player read the wrong ranking as the prize race. Until the
     player picks a metric themselves, a published plan's metric is the
     default; the player's own pick always wins. */
  const metricChosenRef = useRef(false);
  metricChosenRef.current = Boolean(supportedMetric);
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const entriesLengthRef = useRef(0);
  entriesLengthRef.current = entries.length;
  const [totalRanked, setTotalRanked] = useState<number | null>(null);
  const [baselineDate, setBaselineDate] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [userRank, setUserRank] = useState<{
    rank: number;
    total: number;
    value: number;
    hands?: number;
  } | null>(null);
  const [userRankError, setUserRankError] = useState(false);
  const [userRankLoading, setUserRankLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
  const refreshTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isMountedRef = useRef(true);
  const membershipRequestRef = useRef(0);
  const userRankRequestRef = useRef(0);
  const userRankLoadingRef = useRef(false);

  // Club selection

  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<LeaderboardSettings | null>(null);
  const [editingSettings, setEditingSettings] = useState<LeaderboardSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsReloadKey, setSettingsReloadKey] = useState(0);
  const settingsStaleRef = useRef(false);
  const [ownerToolsError, setOwnerToolsError] = useState<string | null>(null);
  // Every club whose prizes this user may manage (their own clubs, and each
  // affiliated club of a union whose wallet they manage). The wizard offers the
  // union siblings of the club being edited as template targets.
  const [rewardContexts, setRewardContexts] = useState<LeaderboardRewardContext[]>([]);
  const [programHistory, setProgramHistory] = useState<LeaderboardProgramHistoryEntry[] | null>(
    null
  );
  const [programHistoryLoading, setProgramHistoryLoading] = useState(false);
  const [programHistoryError, setProgramHistoryError] = useState<string | null>(null);
  const [programHistoryReloadKey, setProgramHistoryReloadKey] = useState(0);
  const [showFullProgramHistory, setShowFullProgramHistory] = useState(false);
  const programHistoryRequestRef = useRef(0);
  const [rewardPlan, setRewardPlan] = useState<LeaderboardRewardPlan | null>(null);
  const [settlementStatus, setSettlementStatus] = useState<LeaderboardSettlementStatus | null>(
    null
  );
  const [settlementLoading, setSettlementLoading] = useState(false);
  const [settlementError, setSettlementError] = useState<string | null>(null);
  const settingsRequestRef = useRef(0);
  const openedSetupLinkRef = useRef<string | null>(null);
  const previousUserIdRef = useRef<string | null>(null);

  const [userClubs, setUserClubs] = useState<UserClub[]>([]);
  const [selectedClubId, setSelectedClubId] = useState<string | null>(null);
  const [unionPrizes, setUnionPrizes] = useState<LeaderboardSettings | null>(null);
  const [preferredClubId, savePreferredClub] = usePlayerPreference<string | null>(
    'leaderboard:club',
    null,
    'global'
  );
  const [clubsLoading, setClubsLoading] = useState(true);
  const [weekTotals, setWeekTotals] = useState<Awaited<
    ReturnType<typeof LeaderboardService.getOwnWeekTotals>
  > | null>(null);
  const [weekTotalsError, setWeekTotalsError] = useState(false);
  const [clubsError, setClubsError] = useState(false);

  // Tournament stats (club-scoped)
  const [activeTab, setActiveTab] = useState<LeaderboardTab>('rankings');
  const activeTabRef = useRef<LeaderboardTab>('rankings');
  const [tournamentStats, setTournamentStats] = useState<TournamentStats[]>([]);
  const [tournamentsLoading, setTournamentsLoading] = useState(false);
  const [tournamentError, setTournamentError] = useState<string | null>(null);

  // Option #2 Pro Analytics & Standings UI state
  const [searchQuery, setSearchQuery] = useState('');
  const [exporting, setExporting] = useState(false);
  // A background first page must not restart an active full-field read.
  // The user can still refresh explicitly or switch boards.
  const preserveField = useRef(false);
  preserveField.current = Boolean(searchQuery.trim()) || exporting;
  const [searchFocused, setSearchFocused] = useState(false);
  const [standingExpanded, setStandingExpanded] = useState(true);
  const [prizeDrawerOpen, setPrizeDrawerOpen] = useState(false);
  const [countdownNow, setCountdownNow] = useState(() => Date.now());
  const [pulsedUserIds, setPulsedUserIds] = useState<Set<string>>(() => new Set());
  const previousValuesRef = useRef<Map<string, number>>(new Map());
  const previousValuesContextRef = useRef<string>('');
  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const urlInitAppliedRef = useRef(false);

  // Honor shared deep-link query params (?scope=...&period=...&metric=...&tab=...) on initial arrival.
  useEffect(() => {
    if (urlInitAppliedRef.current) return;
    urlInitAppliedRef.current = true;
    const params = new URLSearchParams(location.search);
    if (params.get('scope') === 'global') {
      setScope('global');
    }
    const urlPeriod = params.get('period') as LeaderboardPeriod | null;
    if (urlPeriod && PERIOD_OPTIONS.some((opt) => opt.value === urlPeriod)) {
      setPeriod(urlPeriod);
    }
    const urlMetric = params.get('metric') as LeaderboardMetric | null;
    if (urlMetric && METRIC_OPTIONS.some((opt) => opt.value === urlMetric)) {
      metricChosenRef.current = true;
      chooseMetric(urlMetric);
    }
    const urlTab = params.get('tab');
    if (urlTab === 'tournaments') {
      setActiveTab('tournaments');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pulse rows whose real value changed on a live poll or HAND_COMPLETED refresh
  // within the same board context (never false-pulse on club/period/metric switches).
  useEffect(() => {
    const contextKey = `${scope}:${selectedClubId || ''}:${period}:${metric}:${periodOffset}`;
    if (previousValuesContextRef.current !== contextKey) {
      previousValuesContextRef.current = contextKey;
      const seeded = new Map<string, number>();
      for (const entry of entries) seeded.set(entry.userId, entry.value);
      previousValuesRef.current = seeded;
      setPulsedUserIds((curr) => (curr.size > 0 ? new Set() : curr));
      return;
    }
    if (entries.length === 0) return;
    const prev = previousValuesRef.current;
    const changed = new Set<string>();
    if (prev.size > 0) {
      for (const entry of entries) {
        const prior = prev.get(entry.userId);
        if (prior !== undefined && prior !== entry.value) {
          changed.add(entry.userId);
        }
      }
    }
    const nextMap = new Map<string, number>();
    for (const entry of entries) nextMap.set(entry.userId, entry.value);
    previousValuesRef.current = nextMap;
    if (changed.size > 0) {
      setPulsedUserIds(changed);
      const timer = setTimeout(() => setPulsedUserIds(new Set()), 1400);
      return () => clearTimeout(timer);
    }
  }, [entries, scope, selectedClubId, period, metric, periodOffset]);

  useEffect(() => {
    const id = setInterval(() => setCountdownNow(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);

  // Refs for realtime callbacks to avoid stale closures
  const loadLeaderboardRef = useRef(async (_silent?: boolean, _getIsMounted?: () => boolean) => {});
  const loadTournamentStatsRef = useRef(
    async (_getIsMounted?: () => boolean, _silent?: boolean) => {}
  );
  const refreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { isRefreshing } = useVisibilityRefresh(async () => {
    if (activeTabRef.current === 'rankings') {
      await loadLeaderboardRef.current(true, () => isMountedRef.current);
    } else {
      await loadTournamentStatsRef.current(() => isMountedRef.current, true);
    }
  });

  useEffect(() => (showSettings ? holdUnsavedWork() : undefined), [showSettings]);

  // Track mounted lifetime without falsely ending loading on a fixed timer.
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Load user's clubs on mount or when user auth changes
  useEffect(() => {
    let isMounted = true;
    const previousUserId = previousUserIdRef.current;
    if (user === null || (previousUserId && user?.id && previousUserId !== user.id)) {
      setShowSettings(false);
      setEditingSettings(null);
    }
    if (user?.id) previousUserIdRef.current = user.id;
    else if (user === null) previousUserIdRef.current = null;
    setUserClubs([]);
    setSelectedClubId(null);
    setUserRank(null);
    setUserRankError(false);
    setSettlementStatus(null);
    setSettlementError(null);
    setSettings(null);
    if (user?.id) {
      loadUserClubs(() => isMounted);
    } else if (user === null) {
      setClubsLoading(false);
      setClubsError(false);
      setUserClubs([]);
      setSelectedClubId(null);
    }
    return () => {
      isMounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Keep activeTabRef in sync
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  // Store latest load functions in refs
  useEffect(() => {
    loadLeaderboardRef.current = loadLeaderboard;
    loadTournamentStatsRef.current = loadTournamentStats;
  });

  // Global scope: force rankings tab and a supported metric
  useEffect(() => {
    if (scope === 'global') {
      if (activeTab === 'tournaments') setActiveTab('rankings');
      const opt = METRIC_OPTIONS.find((m) => m.value === metric);
      if (opt && !opt.globalSupported) setMetric('profit');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  // ── Bus Listener: instant leaderboard refresh when engine completes a hand ──
  useEffect(() => {
    const scheduleRefresh = (view: LeaderboardTab) => {
      if (document.visibilityState !== 'visible' || activeTabRef.current !== view) return;
      if (refreshDebounceRef.current) clearTimeout(refreshDebounceRef.current);
      refreshDebounceRef.current = setTimeout(() => {
        if (view === 'rankings') {
          loadLeaderboardRef.current(true, () => isMountedRef.current);
        } else {
          loadTournamentStatsRef.current(() => isMountedRef.current, true);
        }
      }, 600);
    };
    const unsub = masterBus.subscribeDebounced(
      'HAND_COMPLETED',
      () => scheduleRefresh(activeTabRef.current),
      500
    );
    const unsub2 = masterBus.subscribeDebounced(
      'CHIPS_DISTRIBUTED',
      () => scheduleRefresh('rankings'),
      500
    );
    const unsub3 = masterBus.subscribeDebounced(
      'CASHOUT_APPROVED',
      () => scheduleRefresh('rankings'),
      500
    );
    const unsub4 = masterBus.subscribeDebounced(
      'BALANCE_UPDATED',
      () => scheduleRefresh('rankings'),
      500
    );
    const unsub5 = masterBus.subscribeDebounced(
      'TOURNAMENT_UPDATED',
      () => scheduleRefresh('tournaments'),
      2000
    );
    return () => {
      unsub();
      unsub2();
      unsub3();
      unsub4();
      unsub5();
      if (refreshDebounceRef.current) clearTimeout(refreshDebounceRef.current);
    };
  }, []);

  // AUDIT 2026-08-19: a realtime channel on `promotion_leaderboards` used to live
  // here. This view reads player_stats, so that channel could never fire for it;
  // it was dead weight that made the page look more live than it was. Freshness
  // comes from the 30s poll plus the debounced HAND_COMPLETED bus event above.
  // A channel on player_stats itself is deliberately NOT used: it changes on
  // every seat of every hand (~1.1M writes/day) and would flood the client.

  useEffect(() => {
    const requestId = ++settingsRequestRef.current;
    // Any fetch of the owner record (club switch, account switch, retry, a
    // refused publish) replaces the snapshot, so a pending "stale" mark from a
    // refused publish is satisfied here and must not fire again later.
    settingsStaleRef.current = false;
    setSettings((current) => (current?.club_id === selectedClubId ? current : null));
    setSettingsError(null);
    if (!selectedClubId) {
      setSettingsLoading(false);
      return;
    }

    setSettingsLoading(true);
    LeaderboardService.getLeaderboardRewardSetup(selectedClubId)
      .then((data) => {
        if (requestId !== settingsRequestRef.current) return;
        setSettings(data);
        if (!metricChosenRef.current && data?.rewards_enabled && data.payout_metric) {
          setMetric(data.payout_metric);
        }
      })
      .catch((error) => {
        if (requestId === settingsRequestRef.current) {
          if (error instanceof Error && error.message === 'Prize Setup Returned No Data') {
            reportError(error, 'LeaderboardPage.Reward_setup_invalid');
          }
          setSettingsError('Prize Setup Could Not Be Loaded.');
        }
      })
      .finally(() => {
        if (requestId === settingsRequestRef.current) setSettingsLoading(false);
      });
  }, [selectedClubId, userClubs, settingsReloadKey]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const requestedClubId = readClubContextParam(params);
    if (params.get('setup') !== 'prizes' || !requestedClubId) {
      openedSetupLinkRef.current = null;
      return;
    }

    /* Same identity rule as the club selection above: the prize-setup deep
       link is built by the hamburger with a UUID today, but a slug is an
       equally valid thing for that URL to carry (and will be, the moment a
       player copies the address bar), so both must resolve here too. */
    const requestedClub = findClubByParam(userClubs, requestedClubId);
    if (requestedClub && selectedClubId !== requestedClub.id) {
      setSelectedClubId(requestedClub.id);
      setScope('my-clubs');
      setActiveTab('rankings');
      return;
    }

    const requestKey = requestedClubId;
    if (
      requestedClub &&
      selectedClubId === requestedClub.id &&
      // A club switch and this effect can share one render. React has queued
      // the stale settings reset by then, but this closure can still see the
      // previous club's owner record. Never open that record under the new URL.
      settings?.club_id === requestedClub.id &&
      settings?.can_manage &&
      openedSetupLinkRef.current !== requestKey
    ) {
      openedSetupLinkRef.current = requestKey;
      setEditingSettings(settings);
      setShowSettings(true);
      params.delete('setup');
      navigate({ search: params.toString() }, { replace: true });
    }
  }, [location.search, navigate, selectedClubId, settings, userClubs]);

  // 2026-08-24: a useMasterBusChannel({ table: 'tournament_players',
  // filter: null }) used to sit here. It NEVER SUBSCRIBED - the hook
  // early-returns on `if (!enabled || !channelName || !filter)`
  // (useMasterBusChannel.ts:93), so a null filter silently means "do nothing".
  // It read as live realtime coverage and was not; the 30s poll below has been
  // the only refresh mechanism this page ever had.
  //
  // Deleted rather than repaired, because repairing it means subscribing to
  // tournament_players with NO filter - every chip update, elimination and
  // registration for every tournament on the platform delivered to every
  // client viewing a leaderboard. A leaderboard is aggregate, non-actionable
  // data; a poll is the right mechanism for it and the wrong thing to replace
  // with a firehose.

  // Auto-refresh every 30 seconds
  useEffect(() => {
    refreshTimerRef.current = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (activeTabRef.current === 'rankings') {
        loadLeaderboardRef.current(true, () => isMountedRef.current);
      } else {
        loadTournamentStatsRef.current(() => isMountedRef.current, true);
      }
    }, 30000);

    return () => {
      if (refreshTimerRef.current) clearInterval(refreshTimerRef.current);
    };
  }, []);

  // Fetch Rankings Data (club scope needs a club; global scope does not)
  useEffect(() => {
    let isMounted = true;
    if (activeTab === 'rankings' && (scope === 'global' || selectedClubId)) {
      if (scope === 'global') {
        const opt = METRIC_OPTIONS.find((m) => m.value === metric);
        if (opt && !opt.globalSupported) return;
      }
      loadLeaderboard(false, () => isMounted);
    } else if (scope === 'my-clubs' && !selectedClubId) {
      setEntries([]);
      setLoadError(null);
    }
    return () => {
      isMounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, period, periodOffset, metric, selectedClubId, activeTab, user?.id]);

  // "No club" only means "nothing to load" once the club list has answered.
  // Saying so earlier let the board paint No Rankings Yet for a frame between
  // the clubs arriving and their rankings starting to load.
  useEffect(() => {
    if (scope === 'my-clubs' && !selectedClubId) setLoading(clubsLoading);
  }, [scope, selectedClubId, clubsLoading]);

  // The player's own last seven days, read again when their figure moves.
  const ownValue = userRank?.value;
  useEffect(() => {
    if (!user?.id || activeTab !== 'rankings' || (scope !== 'global' && !selectedClubId)) return;
    let isCurrent = true;
    LeaderboardService.getOwnWeekTotals(user.id, scope === 'global' ? null : selectedClubId)
      .then((totals) => {
        if (!isCurrent) return;
        setWeekTotals(totals);
        setWeekTotalsError(false);
      })
      .catch((error) => {
        if (!isCurrent) return;
        reportError(error, 'LeaderboardPage.Own_week_failed');
        setWeekTotals(null);
        setWeekTotalsError(true);
      });
    return () => {
      isCurrent = false;
    };
  }, [user?.id, activeTab, scope, selectedClubId, ownValue]);

  // Another club's days never stand under this club's name.
  useEffect(() => {
    setWeekTotals(null);
    setWeekTotalsError(false);
  }, [user?.id, scope, selectedClubId]);

  // Fetch Tournament Stats Data (club-scoped only)
  useEffect(() => {
    let isMounted = true;
    ++tournReqSeqRef.current; // Also invalidate silent pages when leaving this club or tab.
    if (selectedClubId && activeTab === 'tournaments') {
      if (scope === 'global') return;
      loadTournamentStats(() => isMounted);
    } else if (!selectedClubId) {
      setTournamentStats([]);
      setTournamentError(null);
      setTournamentsLoading(false);
    }
    return () => {
      isMounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedClubId, activeTab, scope]);

  const loadUserClubs = async (getIsMounted?: () => boolean) => {
    const requestId = ++membershipRequestRef.current;
    setClubsLoading(true);
    setClubsError(false);
    try {
      // getUserMemberships owns bounded retry/backoff. Do not race it against a
      // shorter UI timeout: that reported failure before its fourth retry and
      // left the original read running after the user pressed Retry.
      const memberships = await getUserMemberships(user);
      if (requestId !== membershipRequestRef.current) return;
      let rewardContexts: LeaderboardRewardContext[] = [];
      try {
        rewardContexts = await LeaderboardService.getManageableRewardContexts(true);
        setOwnerToolsError(null);
      } catch {
        setOwnerToolsError('Owner Prize Tools Could Not Be Loaded.');
      }
      const memberClubs: UserClub[] = memberships
        .map(
          (m): UserClub => ({
            id: (m.club?.id || m.club_id) as string,
            name: m.club?.name || 'Unknown Club',
            role: String(m.role || 'member'),
            canManagePrizes: rewardContexts.some(
              (context) => context.club_id === (m.club?.id || m.club_id)
            ),
            slug: m.club?.slug ?? null,
            club_id: m.club?.club_id ?? null,
            unionId: m.club?.union_id ?? null,
            isUnion: Boolean((m.club as { is_union?: boolean | null } | undefined)?.is_union),
          })
        )
        .filter((c) => Boolean(c.id));
      const clubs: UserClub[] = [...memberClubs];
      /* A union's board ranks every one of its clubs' players and pays the
         union's prizes, but its players hold no membership row on the union
         itself. Their club's union pointer is what lists that board here. */
      const unionIds = [
        ...new Set(memberClubs.map((club) => club.unionId).filter((id): id is string => !!id)),
      ].filter((id) => !clubs.some((club) => club.id === id));
      if (unionIds.length > 0) {
        for (const union of await LeaderboardService.getUnionBoards(unionIds)) {
          clubs.push({
            ...union,
            role: 'member',
            canManagePrizes: rewardContexts.some((context) => context.club_id === union.id),
            isUnion: true,
          });
        }
      }
      for (const context of rewardContexts) {
        if (clubs.some((club) => club.id === context.club_id)) continue;
        /* A reward context is a club whose prizes this owner funds, which they
           may not be a MEMBER of, so the membership join above never saw it and
           there is no slug to carry. Such a club is still reachable by its UUID
           — which is what the Owner Prize Tools link builds — so the null here
           narrows how it can be addressed, not whether it can be. */
        clubs.push({
          id: context.club_id,
          name: context.club_name,
          role: context.funding_owner_type === 'union' ? 'union_owner' : 'owner',
          canManagePrizes: true,
          slug: null,
          club_id: null,
        });
      }

      if (requestId !== membershipRequestRef.current || (getIsMounted && !getIsMounted())) return;
      setUserClubs(clubs);
      setRewardContexts(rewardContexts);
      setClubsError(false);

      /* ── THE REPORTED BUG LIVED IN THE LINE BELOW (Dan, 2026-09-02) ───────
         It used to read:

             requestedClubId && clubs.some((club) => club.id === requestedClubId)
               ? requestedClubId
               : … : clubs[0]?.id || null

         Two faults, and they compounded. First, `club.id === requestedClubId`
         is true only for a UUID, while `SlugEnforcer` guarantees the URL
         carries a SLUG — so arriving from inside Deep Stack Society, the test
         failed on a club the player is very much in. Second, the failure was
         silent: it fell through to `clubs[0]`, an arbitrary first membership,
         which rendered Club JAQK under a heading that gave no hint the URL
         had been ignored. A thrown-away parameter looked like a wrong number.

         `findClubByParam` matches id, slug OR 6-digit code, so every form the
         URL can legitimately carry now resolves — and it resolves to the club
         RECORD, so `selectedClubId` stays the UUID the queries below need
         while the address bar keeps the slug Dan reads. */
      const requestedClubId = readClubContextParam(location.search);
      const requestedClub = findClubByParam(clubs, requestedClubId);

      /* An unmatched param is NOT the same as no param: the URL named a club
         this viewer is not in (left the club, wrong account, stale link).
         Falling back to `clubs[0]` silently is what made the original fault
         invisible, so say so instead of just substituting.

         THE TOAST FIRES HERE, NOT INSIDE THE UPDATER BELOW. A `setState`
         updater must be pure — React may invoke it more than once for a
         single update — so a toast raised inside one is a duplicate-render
         bug waiting for the next React upgrade. The Toast layer's dedupe
         would have hidden it, which is worse: hidden, not absent. */
      if (requestedClubId && !requestedClub) {
        toast.error('That Club Leaderboard Is Not Available To You. Showing Your Clubs Instead.');
        /* And take the bad club OUT of the URL. Left there, the hamburger, the
           section rail and the footer keep stamping it onto every link, and
           the workspace keeps trying to load a club this viewer is not in,
           while the page shows a different one - the address bar would be
           lying about what is on screen. */
        const params = new URLSearchParams(location.search);
        params.delete(CLUB_CONTEXT_PARAM);
        navigate({ search: params.toString() }, { replace: true });
      }

      setSelectedClubId((currentClubId) => {
        if (requestedClub) return requestedClub.id;
        if (clubs.some((club) => club.id === currentClubId)) return currentClubId;
        if (clubs.some((club) => club.id === preferredClubId)) return preferredClubId;
        return (clubs.find((club) => club.isUnion) ?? clubs[0])?.id || null;
      });
    } catch (error) {
      if (requestId === membershipRequestRef.current && (!getIsMounted || getIsMounted())) {
        reportError(error, 'LeaderboardPage.Failed_to_load_clubs');
        setUserClubs([]);
        setSelectedClubId(null);
        setClubsError(true);
        toast.error('Your Club List Could Not Be Loaded.');
      }
    } finally {
      if (requestId === membershipRequestRef.current && (!getIsMounted || getIsMounted())) {
        setClubsLoading(false);
      }
    }
  };

  /**
   * Switch club AND say so in the URL.
   *
   * The selector used to call `setSelectedClubId` alone, which left the page
   * showing one club while `?club=` still named another. That disagreement is
   * not cosmetic on this page: the hamburger, the section rail and the footer
   * all read the URL to decide which club THEIR links carry, so a player who
   * switched clubs here and then opened the menu was handed links back to the
   * club they had just switched away from.
   *
   * The slug is preferred over the UUID for the same reason `SlugEnforcer`
   * exists — Dan's "THE SLUGS MUST MATCH" — and `findClubByParam` reads both,
   * so a shared link keeps working either way. `replace` keeps the back
   * button meaning "the page before this one" rather than replaying every
   * club the player skimmed through.
   */
  /* The URL can change while this page stays mounted: the hamburger's club
     selector rewrites `?club=` on a scoped page, the section rail's
     Leaderboards link is clicked while already here, or the back button moves
     between two clubs. `/leaderboard` has no route key, so nothing remounts,
     and `loadUserClubs` reads the param only once per account. Follow the
     param whenever it names a club this viewer is in; an unmatched one was
     already reported and cleared by `loadUserClubs`. `selectClub` below writes
     the same club it selects, so this cannot loop. */
  useEffect(() => {
    if (userClubs.length === 0) return;
    const requested = findClubByParam(userClubs, readClubContextParam(location.search));
    if (requested && requested.id !== selectedClubId) setSelectedClubId(requested.id);
  }, [location.search, userClubs, selectedClubId]);

  useEffect(() => {
    if (
      !readClubContextParam(location.search) &&
      preferredClubId &&
      userClubs.some((club) => club.id === preferredClubId)
    )
      setSelectedClubId(preferredClubId);
  }, [preferredClubId, userClubs, location.search]);

  const selectClub = (clubId: string) => {
    savePreferredClub(clubId);
    setSelectedClubId(clubId);
    const club = userClubs.find((candidate) => candidate.id === clubId);
    const params = new URLSearchParams(location.search);
    params.set(CLUB_CONTEXT_PARAM, club?.slug || clubId);
    navigate({ search: params.toString() }, { replace: true });
  };

  const reqSeqRef = useRef(0);
  const activeRankingRequestRef = useRef(0);

  const readCurrentUserRank = async (
    rankRequestId: number,
    boardRequestId: number,
    getIsMounted?: () => boolean
  ) => {
    if (!user?.id) return;
    try {
      const rank =
        scope === 'global'
          ? await LeaderboardService.getGlobalUserRank(user.id, metric, period, periodOffset)
          : await LeaderboardService.getUserRank(
              user.id,
              selectedClubId as string,
              metric,
              period,
              periodOffset
            );
      if (
        rankRequestId !== userRankRequestRef.current ||
        boardRequestId !== reqSeqRef.current ||
        (getIsMounted && !getIsMounted())
      ) {
        return;
      }
      setUserRank(rank);
      setUserRankError(false);
    } catch (error) {
      if (
        rankRequestId === userRankRequestRef.current &&
        boardRequestId === reqSeqRef.current &&
        (!getIsMounted || getIsMounted())
      ) {
        reportError(error, 'LeaderboardPage.Personal_rank_failed');
        setUserRankError(true);
      }
    } finally {
      if (
        rankRequestId === userRankRequestRef.current &&
        boardRequestId === reqSeqRef.current &&
        (!getIsMounted || getIsMounted())
      ) {
        userRankLoadingRef.current = false;
        setUserRankLoading(false);
      }
    }
  };

  const retryUserRank = () => {
    if (!user?.id || userRankLoadingRef.current || (!selectedClubId && scope !== 'global')) return;
    const rankRequestId = ++userRankRequestRef.current;
    const boardRequestId = reqSeqRef.current;
    userRankLoadingRef.current = true;
    setUserRankLoading(true);
    void readCurrentUserRank(rankRequestId, boardRequestId, () => isMountedRef.current);
  };

  const loadLeaderboard = async (silent = false, getIsMounted?: () => boolean) => {
    const isGlobal = scope === 'global';
    if (!isGlobal && !selectedClubId) {
      ++reqSeqRef.current;
      ++userRankRequestRef.current;
      userRankLoadingRef.current = false;
      setUserRankLoading(false);
      setUserRank(null);
      setUserRankError(false);
      setLoading(clubsLoading);
      return;
    }
    if (silent && activeRankingRequestRef.current !== 0) return;
    if (silent && preserveField.current) return;
    // Monotonic request token: a newer request always wins, and an in-flight
    // response that is no longer current is discarded rather than rendered.
    const myReq = ++reqSeqRef.current; // also invalidates any in-flight loadMore
    activeRankingRequestRef.current = myReq;
    setLoadingMore(false);
    const rankRequestId = ++userRankRequestRef.current;
    userRankLoadingRef.current = false;
    setUserRankLoading(false);

    // Cached identities may have been retired since the last read.
    const cacheKey = leaderboardCacheKey(
      isGlobal
        ? { kind: 'global' }
        : { kind: 'club', clubId: selectedClubId as string, userId: user?.id || 'unknown' },
      metric,
      period,
      periodOffset
    );
    if (isGlobal) {
      setSettlementStatus(null);
      setRewardPlan(null);
      setSettlementError(null);
    }
    if (!user?.id) setUserRank(null);
    if (!silent) {
      setLoadError(null);
      setSettlementStatus(null);
      setRewardPlan(null);
      setSettlementError(null);
      setSettlementLoading(
        !isGlobal && Boolean(selectedClubId) && (period === 'weekly' || period === 'monthly')
      );
      setUserRank(null);
      setUserRankError(false);
      getCachedLeaderboardEntries(cacheKey); // Evict expired records without displaying stale identities.
      setEntries([]);
      setTotalRanked(null);
      setBaselineDate(null);
      setLoading(true);
    }
    try {
      const fetchLimit = silent
        ? Math.max(PAGE_SIZE, Math.min(entriesLengthRef.current, 200))
        : PAGE_SIZE;
      const data = await retryFetch(
        () =>
          isGlobal
            ? LeaderboardService.getGlobalLeaderboard(
                metric,
                period,
                fetchLimit,
                0,
                periodOffset,
                true
              )
            : LeaderboardService.getClubLeaderboard(
                selectedClubId as string,
                metric,
                period,
                fetchLimit,
                0,
                periodOffset,
                true
              ),
        { maxRetries: 2 }
      );
      if (myReq !== reqSeqRef.current) return; // superseded by a newer request
      if (getIsMounted && !getIsMounted()) return;
      if (silent && preserveField.current) return;
      setEntries(data);
      setTotalRanked(data[0]?.totalRanked ?? null);
      setBaselineDate(data[0]?.baselineDate ?? null);
      setCachedLeaderboardEntries(cacheKey, data);
      setLastUpdated(new Date());
      setLoadError(null);

      // The ranked rows are the primary content. Render them as soon as the
      // ranking + profile queries complete instead of holding the skeleton on
      // screen while secondary payout and personal-rank metadata load.
      if (!silent) setLoading(false);

      // Secondary metadata is independent and can arrive in parallel. One
      // settlement read model replaces separate plan and payout queries.
      const periodMetadataPromise =
        !isGlobal && selectedClubId && (period === 'weekly' || period === 'monthly')
          ? LeaderboardService.getPeriodWindow(period, periodOffset).then(async (window) => {
              if (myReq === reqSeqRef.current && (!getIsMounted || getIsMounted())) {
                setSettlementLoading(true);
              }
              try {
                const status = await LeaderboardService.getLeaderboardSettlementStatus(
                  selectedClubId,
                  period,
                  window.start_date
                );
                if (myReq === reqSeqRef.current && (!getIsMounted || getIsMounted())) {
                  setSettlementStatus(status);
                  setRewardPlan(status.program);
                  setSettlementError(null);
                }
              } catch (error) {
                reportError(error, 'LeaderboardPage.Settlement_status_failed');
                if (myReq === reqSeqRef.current && (!getIsMounted || getIsMounted())) {
                  setSettlementError('Period Settlement Could Not Be Verified.');
                }
              } finally {
                if (myReq === reqSeqRef.current && (!getIsMounted || getIsMounted())) {
                  setSettlementLoading(false);
                }
              }
            })
          : Promise.resolve().then(() => {
              if (myReq === reqSeqRef.current && (!getIsMounted || getIsMounted())) {
                setSettlementStatus(null);
                setRewardPlan(null);
                setSettlementError(null);
                setSettlementLoading(false);
              }
            });

      if (user?.id) {
        userRankLoadingRef.current = true;
        setUserRankLoading(true);
      }
      const rankPromise = user?.id
        ? readCurrentUserRank(rankRequestId, myReq, getIsMounted)
        : Promise.resolve();

      await Promise.allSettled([periodMetadataPromise, rankPromise]);
    } catch (error) {
      reportError(error, 'LeaderboardPage.Failed_to_load_leaderboard');
      if (myReq === reqSeqRef.current && (!getIsMounted || getIsMounted())) {
        setLoadError('Rankings Could Not Be Refreshed.');
        if (!silent) toast.error('Failed to load leaderboard');
      }
    } finally {
      if (myReq === reqSeqRef.current) {
        activeRankingRequestRef.current = 0;
        if (!user?.id) {
          userRankLoadingRef.current = false;
          setUserRankLoading(false);
        }
        if (!getIsMounted || getIsMounted()) setLoading(false);
      }
    }
  };

  /**
   * Append the next page.
   *
   * Guarded by the same request token the main load uses. Without it, changing
   * metric/period/scope while a page request is in flight merges rows scored by
   * the OLD filter into the NEW list - and because the offset is derived from
   * entries.length, the list it appends to may already have been replaced.
   * A superseded page is discarded rather than rendered.
   */
  const loadMore = async () => {
    if (loadingMore) return;
    const isGlobal = scope === 'global';
    if (!isGlobal && !selectedClubId) return;
    const myReq = reqSeqRef.current;
    const offset = entries.length;
    setLoadingMore(true);
    try {
      const more = isGlobal
        ? await LeaderboardService.getGlobalLeaderboard(
            metric,
            period,
            PAGE_SIZE,
            offset,
            periodOffset,
            true
          )
        : await LeaderboardService.getClubLeaderboard(
            selectedClubId as string,
            metric,
            period,
            PAGE_SIZE,
            offset,
            periodOffset,
            true
          );
      if (myReq !== reqSeqRef.current) return; // filters moved on; drop this page
      if (more.length > 0) {
        setEntries((prev) => {
          // The list may have been replaced while this was in flight.
          if (prev.length !== offset) return prev;
          const seen = new Set(prev.map((e) => e.userId));
          const next = [...prev, ...more.filter((m) => !seen.has(m.userId))];
          const cacheKey = leaderboardCacheKey(
            isGlobal
              ? { kind: 'global' }
              : { kind: 'club', clubId: selectedClubId as string, userId: user?.id || 'unknown' },
            metric,
            period,
            periodOffset
          );
          setCachedLeaderboardEntries(cacheKey, next);
          return next;
        });
      }
    } catch (e) {
      reportError(e, 'LeaderboardPage.loadMore');
      toast.error('Could not load more');
    } finally {
      if (myReq === reqSeqRef.current) setLoadingMore(false);
    }
  };

  const tournReqSeqRef = useRef(0);

  const loadTournamentStats = async (getIsMounted?: () => boolean, silent = false) => {
    if (!selectedClubId) {
      setTournamentsLoading(false);
      return;
    }
    const myReq = ++tournReqSeqRef.current;
    const current = () => myReq === tournReqSeqRef.current && (!getIsMounted || getIsMounted());
    if (!silent) setTournamentsLoading(true);
    if (!silent) setTournamentStats([]);
    setTournamentError(null);
    try {
      const data = await retryFetch(
        () =>
          readLeaderboardField<TournamentStats>(
            [],
            (limit, offset) =>
              LeaderboardService.getClubTournamentStats(selectedClubId, limit, offset, true),
            current
          ),
        { maxRetries: 2, shouldRetryError: current }
      );
      if (myReq !== tournReqSeqRef.current) return;
      if (getIsMounted && !getIsMounted()) return;
      setTournamentStats(data);
      setLastUpdated(new Date());
      setTournamentError(null);
    } catch (error) {
      if (current()) {
        reportError(error, 'LeaderboardPage.Failed_to_load_tournament_stats');
        setTournamentError('Tournament Stats Could Not Be Refreshed.');
        if (!silent) toast.error('Failed to load tournament stats');
      }
    } finally {
      if (myReq === tournReqSeqRef.current && (!getIsMounted || getIsMounted()))
        setTournamentsLoading(false);
    }
  };

  const formatValue = (value: number, m: LeaderboardMetric): string => {
    const precise = Number(value.toFixed(2));
    if (m === 'vpip' || m === 'pfr' || m === 'roi') {
      return `${precise}%`;
    }
    if (m === 'bb100') {
      return `${precise > 0 ? '+' : ''}${precise} BB/100`;
    }
    return compactChips(value);
  };

  const getRankLabel = (rank: number): string => {
    const base = rank === 1 ? '1st' : rank === 2 ? '2nd' : rank === 3 ? '3rd' : `#${rank}`;
    const isTie = entries.filter((entry) => entry.rank === rank).length > 1;
    return isTie ? `T-${base}` : base;
  };

  const canManagePrizes = Boolean(settings?.can_manage);

  // History is read only while its section can be on screen: the club board,
  // Rankings, for a prize manager of a club that has published at least once.
  const programHistoryClubId =
    activeTab === 'rankings' &&
    scope === 'my-clubs' &&
    settings?.can_manage &&
    settings.setup_complete
      ? settings.club_id
      : null;
  const programHistoryVersion = settings?.program_version ?? 0;
  useEffect(() => {
    const requestId = ++programHistoryRequestRef.current;
    setProgramHistoryError(null);
    if (!programHistoryClubId) {
      setProgramHistory(null);
      setProgramHistoryLoading(false);
      return;
    }
    setProgramHistoryLoading(true);
    // A different club's rows never stay on screen while this club loads.
    setProgramHistory((current) =>
      current && current[0]?.club_id === programHistoryClubId ? current : null
    );
    LeaderboardService.getRewardProgramHistory(programHistoryClubId, PROGRAM_HISTORY_VISIBLE + 1)
      .then((rows) => {
        if (requestId === programHistoryRequestRef.current) setProgramHistory(rows);
      })
      .catch((error) => {
        if (requestId === programHistoryRequestRef.current) {
          if (error instanceof Error && error.message === 'Program History Returned Invalid Data') {
            reportError(error, 'LeaderboardPage.Program_history_invalid');
          }
          setProgramHistoryError('Program History Could Not Be Loaded.');
        }
      })
      .finally(() => {
        if (requestId === programHistoryRequestRef.current) setProgramHistoryLoading(false);
      });
    return () => {
      // A newer request (or unmount) retires this one's result.
      programHistoryRequestRef.current += 1;
    };
  }, [programHistoryClubId, programHistoryVersion, programHistoryReloadKey]);

  // Union template targets: the other clubs of the SAME union that this user
  // manages. A club-funded (standalone) setup has none.
  const templateClubs = useMemo(() => {
    if (
      !editingSettings ||
      editingSettings.funding_owner_type !== 'union' ||
      !editingSettings.union_id
    ) {
      return [];
    }
    return rewardContexts
      .filter(
        (context) =>
          context.funding_owner_type === 'union' &&
          context.union_id === editingSettings.union_id &&
          context.club_id !== editingSettings.club_id
      )
      .map((context) => ({ club_id: context.club_id, club_name: context.club_name }));
  }, [editingSettings, rewardContexts]);

  const visibleMetricOptions = METRIC_OPTIONS.filter(
    (m) => scope === 'my-clubs' || m.globalSupported
  );
  const payoutsByUser = useMemo(
    () => new Map((settlementStatus?.receipts || []).map((payout) => [payout.user_id, payout])),
    [settlementStatus?.receipts]
  );
  const unionBoardSelected =
    scope === 'my-clubs' && Boolean(userClubs.find((club) => club.id === selectedClubId)?.isUnion);
  const prizePlaces = useLeaderboardPrizePlaces(
    unionBoardSelected ? selectedClubId : null,
    period === 'monthly' ? 'monthly' : 'weekly',
    periodOffset === 0,
    lastUpdated
  );
  const plannedPrizesByUser = useMemo(() => {
    if (
      scope !== 'my-clubs' ||
      !rewardPlan?.rewards_enabled ||
      rewardPlan.payout_metric !== metric
    ) {
      return new Map<string, number>();
    }
    // A union board's prizes follow its own prize places, which the server
    // works out; a rank on the board alone never promises a prize there.
    if (unionBoardSelected) {
      return new Map(prizePlaces.places.map((place) => [place.userId, place.amount]));
    }
    return allocateTiedPrizePlan(entries, rewardPlan.prizes);
  }, [entries, metric, rewardPlan, scope, unionBoardSelected, prizePlaces.places]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  // Fetch missing pages once when search begins, then filter locally as the
  // player types. A new board invalidates any in-flight pages from the old one.
  const needsSearchPages =
    activeTab === 'rankings' &&
    Boolean(normalizedSearch) &&
    !loading &&
    entries.length > 0 &&
    totalRanked != null &&
    entries.length < totalRanked;
  const [failedSearch, setFailedSearch] = useState<LeaderboardEntry[] | null>(null);
  const readRankingPage = useCallback(
    (limit: number, offset: number) =>
      scope === 'global'
        ? LeaderboardService.getGlobalLeaderboard(metric, period, limit, offset, periodOffset, true)
        : LeaderboardService.getClubLeaderboard(
            selectedClubId as string,
            metric,
            period,
            limit,
            offset,
            periodOffset,
            true
          ),
    [scope, selectedClubId, metric, period, periodOffset]
  );
  useEffect(() => {
    setFailedSearch(null);
    if (!needsSearchPages || totalRanked == null || loadingMore) return;
    let current = true;
    readLeaderboardField(entries, readRankingPage, () => current, totalRanked)
      .then((field) => {
        if (current) setEntries((prev) => (prev === entries ? field : prev));
      })
      .catch((error) => {
        if (!current) return;
        reportError(error, 'LeaderboardPage.Search');
        setFailedSearch(entries);
      });
    return () => {
      current = false;
    };
  }, [needsSearchPages, entries, totalRanked, loadingMore, readRankingPage]);

  const filteredEntries = useMemo(() => {
    if (!normalizedSearch) return entries;
    const rankDigits = normalizedSearch.replace(/^#/, '');
    const isRankSearch = /^\d+$/.test(rankDigits);
    return entries.filter((entry) => {
      if (isRankSearch && String(entry.rank) === rankDigits) return true;
      return leaderboardDisplayName(entry.username).toLowerCase().includes(normalizedSearch);
    });
  }, [entries, normalizedSearch]);

  const filteredTournamentStats = useMemo(() => {
    if (!normalizedSearch) return tournamentStats;
    const rankDigits = normalizedSearch.replace(/^#/, '');
    const isRankSearch = /^\d+$/.test(rankDigits);
    return tournamentStats.filter((stat, idx) => {
      if (isRankSearch && String(idx + 1) === rankDigits) return true;
      return leaderboardDisplayName(stat.username).toLowerCase().includes(normalizedSearch);
    });
  }, [tournamentStats, normalizedSearch]);

  const leaderPositiveValue = useMemo(() => {
    let maxVal = 0;
    for (const entry of entries) {
      if (entry.value > maxVal) maxVal = entry.value;
    }
    return maxVal;
  }, [entries]);

  const currentUserEntry = useMemo(
    () => (user?.id ? entries.find((entry) => entry.userId === user.id) || null : null),
    [entries, user?.id]
  );

  const top3 = normalizedSearch ? [] : filteredEntries.slice(0, 3);
  const rest = normalizedSearch ? filteredEntries : filteredEntries.slice(3);

  // Rate metrics are meaningless without volume, so every row carries the hand
  // count for the selected period, and rows that fail the ROI qualifier say so
  // rather than silently sorting last.
  const noteMark = (playerId: string | null | undefined) => {
    const color = noteColorFor(playerId);
    return color === null ? null : <PlayerNoteMarker color={color} size={12} />;
  };

  const renderRowContext = (entry: LeaderboardEntry) => {
    const bits: string[] = [];
    if (entry.hands != null && entry.hands > 0) {
      bits.push(`${compactChips(entry.hands)} Hands`);
    }
    if ((metric === 'roi' || metric === 'bb100') && entry.qualified === false) {
      // The threshold itself lives only in SQL (v_min_hands). Restating it here
      // would be a second source of truth with nothing keeping the two in step,
      // so the row reports the RPC's `qualified` verdict rather than the number.
      bits.push('Too Few Hands - Unranked');
    }
    const prizeNode = renderPrizeBadge(entry);
    const changeNode = renderChangeBadge(entry.change);
    if (bits.length === 0 && !prizeNode && !changeNode) return null;
    return (
      <span className="entry-subline">
        {bits.length > 0 && <span>{bits.join(' \u00B7 ')}</span>}
        {prizeNode}
        {changeNode}
      </span>
    );
  };

  // Rows are clickable; make them operable from the keyboard too.
  const rowKeyActivate = (userId: string) => (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      navigate(`/profile/${userId}`);
    }
  };

  const renderChangeBadge = (change: number | null) => {
    if (change == null) {
      return (
        <span className="change" aria-label="Rank Movement Unknown">
          Movement Unknown
        </span>
      );
    }
    if (!change) return null;
    return (
      <span className={`change rank-change-anim ${change > 0 ? 'up' : 'down'}`}>
        {change > 0 ? 'Up' : 'Down'} {Math.abs(change)}
      </span>
    );
  };

  const renderPrizeBadge = (entry: LeaderboardEntry) => {
    const payout = payoutsByUser.get(entry.userId);
    if (payout) {
      return <span className="payout-badge">Paid {compactChips(payout.payout_amount)} Chips</span>;
    }
    const planned = plannedPrizesByUser.get(entry.userId);
    if (!planned) return null;
    const prizeState =
      settlementStatus?.state === 'failed'
        ? 'Delayed'
        : settlementStatus?.state === 'pending'
          ? 'Pending'
          : 'Prize';
    return (
      <span className="payout-badge payout-badge-planned">
        {prizeState} {compactChips(planned)} Chips
      </span>
    );
  };

  const renderPodiumPlace = (entry: LeaderboardEntry) => {
    const displayName = leaderboardDisplayName(entry.username);
    const barPct = computeRowBarPercent(entry, metric, leaderPositiveValue);
    const isPulsed = pulsedUserIds.has(entry.userId);
    const paidCutoffRank =
      !normalizedSearch && scope === 'my-clubs' && rankedForPrizes && !unionBoardSelected
        ? activePrizes.length
        : 0;
    const showPaidCutoffAfter =
      paidCutoffRank >= 1 &&
      paidCutoffRank < 3 &&
      entry.rank === paidCutoffRank &&
      filteredEntries.length > paidCutoffRank;
    return (
      <>
        <div
          className={`podium-place podium-rank-${entry.rank} ${entry.userId === user?.id ? 'current-user' : ''} ${isPulsed ? 'is-value-pulsed' : ''}`}
          data-rank={entry.rank}
          onClick={() => navigate(`/profile/${entry.userId}`)}
          onKeyDown={rowKeyActivate(entry.userId)}
          role="button"
          tabIndex={0}
          aria-label={`${getRankLabel(entry.rank)}, ${displayName}, ${formatValue(entry.value, metric)}`}
        >
          <span className="entry-rank">
            <RankShield rank={entry.rank} label={String(entry.rank)} size="row" />
          </span>
          <div className="entry-avatar">
            <PlayerAvatar
              src={getAvatarWithFallback(entry.avatar, entry.userId, displayName, 36)}
              name={displayName}
              size="sm"
              level={entry.level || 1}
              showPresence={false}
              showLevelBadge={false}
              showVipRing={false}
            />
          </div>
          <div className="entry-info">
            <span className="entry-name">
              {noteMark(entry.userId)}
              {displayName}
              {entry.isVIP && <span className="entry-vip-tag">VIP</span>}
            </span>
            {renderRowContext(entry)}
          </div>
          <div className="entry-rate" aria-hidden="true">
            <div className="lb-rate-track">
              <div className="lb-rate-fill" style={{ width: barWidth(barPct) }} />
            </div>
            {!percentage && leaderPositiveValue > 0 && entry.value >= 0 && (
              <span className="lb-rate-pct">{barPct}%</span>
            )}
          </div>
          <div className={`entry-value ${entry.value >= 0 ? 'positive' : 'negative'}`}>
            <span className="entry-value-main">
              {metric === 'profit' && entry.value > 0 ? '+' : ''}
              {formatValue(entry.value, metric)}
            </span>
          </div>
        </div>
        {showPaidCutoffAfter && (
          <div className="lb-paid-cutoff" role="separator">
            <span>Prize Cutoff · Top {paidCutoffRank} Paid</span>
          </div>
        )}
      </>
    );
  };

  // Period deltas are measured from a daily snapshot. If that job missed a day
  // the baseline is older than the label implies, so show the real span.
  const windowLabel = (() => {
    if (period === 'all_time') return 'All Recorded Play';
    if (!baselineDate) return null;
    return `Since ${baselineDate}`;
  })();

  const activeMetric = METRIC_OPTIONS.find((option) => option.value === metric);
  const programMetricLabel = leaderboardMetricLabel(settings?.payout_metric);
  const selectedClubRecord = userClubs.find((club) => club.id === selectedClubId) || null;
  const selectedClubName = selectedClubRecord?.name;
  // A member club's boards are its union's. A club of its own has its own; the
  // Diamond Arena is the platform's room and has neither.
  const boardsScope = selectedClubRecord?.isUnion
    ? 'union'
    : selectedClubRecord &&
        !selectedClubRecord.unionId &&
        !isDiamondArenaClubKey(selectedClubRecord.id)
      ? 'club'
      : null;
  // The union's own row names itself as its union, so its board never points to itself.
  const unionBoard = selectedClubRecord?.isUnion
    ? null
    : userClubs.find((club) => club.id === selectedClubRecord?.unionId && club.isUnion) || null;
  const unionBoardId = unionBoard?.id ?? null;
  useEffect(() => {
    let live = true;
    setUnionPrizes(null);
    if (unionBoardId) {
      LeaderboardService.getLeaderboardRewardSetup(unionBoardId)
        .then((setup) => {
          if (live && setup?.rewards_enabled) setUnionPrizes(setup);
        })
        // The service already reported it; the club's own board stands without the card.
        .catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [unionBoardId]);
  const selectedClubDisplayName = enumToTitleCase(selectedClubName);
  const selectedClubCode =
    selectedClubRecord?.slug ||
    (selectedClubRecord?.club_id ? String(selectedClubRecord.club_id) : selectedClubId);
  const currentError = activeTab === 'rankings' ? loadError : tournamentError;
  const canExport =
    (entries.length > 0 && activeTab === 'rankings') ||
    (tournamentStats.length > 0 && activeTab === 'tournaments');

  const activePrizePeriod: 'weekly' | 'monthly' = period === 'monthly' ? 'monthly' : 'weekly';
  const activePrizes = useMemo(() => {
    if (settlementStatus?.program?.rewards_enabled && settlementStatus.program.prizes?.length) {
      return settlementStatus.program.prizes;
    }
    if (!settings?.rewards_enabled) return [];
    // A published plan pays from its start date. Before it, this round has no prizes.
    const startsOn =
      activePrizePeriod === 'monthly'
        ? settings.monthly_effective_from
        : settings.weekly_effective_from;
    if (startsOn && startsOn > new Date().toISOString().slice(0, 10)) return [];
    return activePrizePeriod === 'monthly'
      ? settings.monthly_prizes || []
      : settings.weekly_prizes || [];
  }, [activePrizePeriod, settings, settlementStatus]);

  const rankedForPrizes =
    (period === 'weekly' || period === 'monthly') &&
    metric === (settlementStatus?.program?.payout_metric ?? settings?.payout_metric);
  const activePrizeTotal = useMemo(() => totalPrizePlan(activePrizes), [activePrizes]);
  const remainingTimeLabel = useMemo(
    () => formatRemainingUtcPeriod(activePrizePeriod, countdownNow),
    [activePrizePeriod, countdownNow]
  );

  const standingProgress = useMemo(() => {
    const paidSpots =
      scope === 'my-clubs' && rankedForPrizes && !unionBoardSelected ? activePrizes.length : 0;
    if (!userRank) {
      return {
        label: paidSpots > 0 ? `Top ${paidSpots} Prize Bubble` : 'Top 10 Progress',
        pct: 0,
        caption: 'Play Hands To Enter The Ranked Field',
      };
    }
    if (userRank.rank <= 1) {
      return {
        label: 'Board Leader',
        pct: 100,
        caption: 'Holding #1 On This Leaderboard',
      };
    }
    const bubbleTarget = paidSpots > 0 && userRank.rank > paidSpots ? paidSpots : null;
    const targetRank = bubbleTarget ?? (userRank.rank > 10 ? 10 : userRank.rank > 3 ? 3 : 1);
    const targetPrize =
      bubbleTarget != null
        ? activePrizes.find((prize) => prize.rank === bubbleTarget)?.amount || 0
        : 0;
    const targetLabel =
      bubbleTarget != null
        ? `Top ${bubbleTarget} Prize Bubble`
        : targetRank === 1
          ? 'Top Spot Progress'
          : `Top ${targetRank} Progress`;
    const targetEntry =
      entries.find((entry) => entry.rank <= targetRank && entry.rank === targetRank) ||
      entries[targetRank - 1];
    if (targetEntry && targetEntry.value > userRank.value && targetEntry.value > 0) {
      const gap = Math.max(0, targetEntry.value - userRank.value);
      // Behind the target is never 100%, however close.
      const pct = Math.min(99, Math.round((Math.max(0, userRank.value) / targetEntry.value) * 100));
      const prizeSuffix = targetPrize > 0 ? ` · ${compactChips(targetPrize)} Chips Prize` : '';
      return {
        label: targetLabel,
        pct,
        caption: `Top ${targetRank} · ${formatValue(targetEntry.value, metric)} · ${metric === 'vpip' || metric === 'pfr' || metric === 'roi' ? `${Number(gap.toFixed(2))} Pts` : formatValue(gap, metric)} Away${prizeSuffix}`,
      };
    }
    const rankPct = Math.round((targetRank / Math.max(userRank.rank, targetRank)) * 100);
    return {
      label: targetLabel,
      pct: rankPct,
      caption: `Rank #${userRank.rank} / ${userRank.total.toLocaleString('en-US')}`,
    };
  }, [activePrizes, entries, metric, scope, userRank, rankedForPrizes, unionBoardSelected]);

  const jumpToMyRank = () => {
    if (!user?.id) return;
    haptic('light');
    const restIndex = rest.findIndex((entry) => entry.userId === user.id);
    if (restIndex >= 0 && virtuosoRef.current) {
      virtuosoRef.current.scrollToIndex({ index: restIndex, align: 'center', behavior: 'smooth' });
      return;
    }
    const selfRow = document.querySelector<HTMLElement>('.leaderboard-page .current-user');
    selfRow?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const shareMyStanding = async () => {
    haptic('light');
    const params = new URLSearchParams();
    if (scope === 'global') {
      params.set('scope', 'global');
    } else if (selectedClubCode) {
      params.set(CLUB_CONTEXT_PARAM, selectedClubCode);
    }
    params.set('period', period);
    params.set('metric', metric);
    if (activeTab === 'tournaments') {
      params.set('tab', 'tournaments');
    }
    const shareUrl = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
    const summary = userRank
      ? `${selectedClubDisplayName || 'Club Arena'} Leaderboard · Rank #${userRank.rank} / ${userRank.total.toLocaleString('en-US')} (${formatValue(userRank.value, metric)})`
      : `${selectedClubDisplayName || 'Club Arena'} Leaderboard`;
    const outcome = await shareLink({
      source: 'LeaderboardPage.shareStanding',
      title: `${selectedClubDisplayName || 'Club Arena'} Leaderboard`,
      text: summary,
      url: shareUrl,
      clipboardText: `${summary} ${shareUrl}`,
    });
    if (outcome === 'copied') {
      toast.success('Standing Link Copied');
    } else if (outcome === 'shared') {
      toast.success('Standing Shared');
    } else if (outcome === 'failed') {
      toast.info(summary);
    }
  };

  const standingDisplayName = currentUserEntry
    ? leaderboardDisplayName(currentUserEntry.username)
    : leaderboardDisplayName(user ? playerDisplayName(user) : 'You');
  const standingVip =
    currentUserEntry?.isVIP ?? (user?.vip_status === 'vip' || user?.vip_status === 'lifetime');
  const standingPending = !userRank && (loading || clubsLoading || userRankLoading);
  const standingUnavailable = !userRank && (userRankError || Boolean(loadError));
  const standingHands = currentUserEntry?.hands ?? userRank?.hands;
  const preflop = metric === 'vpip' || metric === 'pfr';
  const percentage = preflop || metric === 'roi';
  const rateColumnLabel = percentage ? '' : 'Vs Leader';
  const weekTrend = useMemo(
    () =>
      weekTotals
        ? buildWeekTrend(weekTotals.snapshots, weekTotals.live, weekTotals.today, metric)
        : null,
    [weekTotals, metric]
  );
  const weekDates = useMemo(
    () => trendDates(weekTotals?.today || new Date().toISOString().slice(0, 10)),
    [weekTotals]
  );
  const weekValue = weekTrend?.[weekTrend.length - 1]?.value;
  const weekFormattedValue =
    weekValue == null
      ? '-'
      : `${metric === 'profit' && weekValue > 0 ? '+' : ''}${formatValue(weekValue, metric)}`;
  const weekNote = !metricHasDailyHistory(metric)
    ? 'No Daily History'
    : weekTotalsError
      ? 'Unavailable'
      : '7D';
  const valueColumnLabel = activeMetric?.label || leaderboardMetricLabel(metric);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (scope !== 'my-clubs') return;
    let nextTab: LeaderboardTab | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      nextTab = activeTab === 'rankings' ? 'tournaments' : 'rankings';
    } else if (event.key === 'Home') {
      nextTab = 'rankings';
    } else if (event.key === 'End') {
      nextTab = 'tournaments';
    }
    if (!nextTab) return;
    event.preventDefault();
    setActiveTab(nextTab);
    document.getElementById(`leaderboard-${nextTab}-tab`)?.focus();
  };

  const retryCurrentView = () => {
    if (activeTab === 'rankings') {
      loadLeaderboardRef.current(false, () => isMountedRef.current);
    } else {
      loadTournamentStatsRef.current(() => isMountedRef.current, false);
    }
  };

  const exportLeaderboard = async () => {
    if (exporting || needsSearchPages || currentError) return;
    setExporting(true);
    const request = reqSeqRef.current;
    const current = () =>
      isMountedRef.current && request === reqSeqRef.current && activeTabRef.current === activeTab;
    try {
      if (activeTab === 'rankings') {
        if (totalRanked == null) throw new Error('Missing Ranked Count');
        const field = await readLeaderboardField(entries, readRankingPage, current, totalRanked);
        if (!current()) return;
        exportToCSV(field, `leaderboard_${scope}_${metric}_${period}.csv`, [
          { key: 'rank', label: 'Rank' },
          { key: 'username', label: 'Username' },
          { key: 'value', label: activeMetric?.label || 'Value' },
          { key: 'hands', label: 'Hands' },
          { key: 'change', label: 'Change' },
          { key: 'userId', label: 'User ID' },
        ]);
      } else {
        const field = tournamentStats.map((stat, index) => ({ ...stat, rank: index + 1 }));
        exportToCSV(field, `leaderboard_${scope}_tournaments.csv`, [
          { key: 'rank', label: 'Rank' },
          { key: 'username', label: 'Username' },
          { key: 'tournamentsPlayed', label: 'Tournaments' },
          { key: 'wins', label: 'Wins' },
          { key: 'finalTables', label: 'Final Tables' },
          { key: 'itmFinishes', label: 'ITM' },
          { key: 'totalPrizes', label: 'Total Prizes' },
          { key: 'roi', label: 'ROI' },
          { key: 'biggestWin', label: 'Biggest Win' },
          { key: 'userId', label: 'User ID' },
        ]);
      }
      toast.success('Leaderboard Exported');
    } catch (error) {
      if (!current()) return;
      reportError(error, 'LeaderboardPage.export');
      if (current()) toast.error('Export Failed');
    } finally {
      if (isMountedRef.current) setExporting(false);
    }
  };

  const renderRankingRow = (entry: LeaderboardEntry, index: number) => {
    const displayName = leaderboardDisplayName(entry.username);
    const barPct = computeRowBarPercent(entry, metric, leaderPositiveValue);
    const isTop3 = entry.rank >= 1 && entry.rank <= 3;
    const isPulsed = pulsedUserIds.has(entry.userId);
    const paidCutoffRank =
      !normalizedSearch && scope === 'my-clubs' && rankedForPrizes && !unionBoardSelected
        ? activePrizes.length
        : 0;
    const showPaidCutoffAfter =
      paidCutoffRank > 0 &&
      entry.rank === paidCutoffRank &&
      (paidCutoffRank > 3 ? index < rest.length - 1 : entry.rank < filteredEntries.length);
    return (
      <React.Fragment key={entry.userId}>
        <div
          className={`leaderboard-entry vip-row ${isTop3 ? `podium-rank-${entry.rank}` : ''} ${entry.userId === user?.id ? 'current-user' : ''} ${isPulsed ? 'is-value-pulsed' : ''}`}
          data-rank={entry.rank}
          onClick={() => navigate(`/profile/${entry.userId}`)}
          onKeyDown={rowKeyActivate(entry.userId)}
          role="button"
          tabIndex={0}
          aria-label={`${getRankLabel(entry.rank)} ${displayName}, ${formatValue(entry.value, metric)}`}
          style={{ ...rankingRowAnimationStyle(index), cursor: 'pointer' }}
        >
          <span className={`entry-rank ${isTop3 ? 'top-3' : ''}`}>
            <RankShield rank={entry.rank} label={String(entry.rank)} size="row" />
          </span>
          <div className="entry-avatar">
            <img
              src={getAvatarWithFallback(entry.avatar, entry.userId, displayName || '?', 36)}
              alt=""
              loading="lazy"
              onError={handleAvatarImageError}
            />
          </div>
          <div className="entry-info">
            <span className="entry-name">
              {noteMark(entry.userId)}
              {displayName}
              {entry.isVIP && <span className="entry-vip-tag">VIP</span>}
              {entry.change != null && entry.change >= 3 && (
                <span className="hot-streak-badge" title="Hot Streak: Climbing Fast">
                  Rising
                </span>
              )}
            </span>
            {renderRowContext(entry)}
          </div>
          <div className="entry-rate" aria-hidden="true">
            <div className="lb-rate-track">
              <div className="lb-rate-fill" style={{ width: barWidth(barPct) }} />
            </div>
            {!percentage && leaderPositiveValue > 0 && entry.value >= 0 && (
              <span className="lb-rate-pct">{barPct}%</span>
            )}
          </div>
          <div className={`entry-value ${entry.value >= 0 ? 'positive' : 'negative'}`}>
            <span className="entry-value-main">
              {metric === 'profit' && entry.value > 0 ? '+' : ''}
              {formatValue(entry.value, metric)}
            </span>
          </div>
        </div>
        {showPaidCutoffAfter && (
          <div className="lb-paid-cutoff" role="separator">
            <span>Prize Cutoff · Top {paidCutoffRank} Paid</span>
          </div>
        )}
      </React.Fragment>
    );
  };

  const renderLoadingSkeleton = (message: string) => (
    <div className="lb-loading" role="status" aria-live="polite">
      <span className="lb-loading-label">{message}</span>
      <div className="lb-skeleton-rows" aria-hidden="true">
        {[1, 2, 3, 4, 5, 6, 7].map((slot) => (
          <div key={slot} className="lb-skeleton-row">
            <span className="lb-skel-shield" />
            <span className="lb-skel-avatar" />
            <div className="lb-skel-lines">
              <span className="lb-skel-name" />
              <span className="lb-skel-sub" />
            </div>
            <span className="lb-skel-bar" />
            <span className="lb-skel-val" />
          </div>
        ))}
      </div>
    </div>
  );

  const showStickyPrizeBar =
    activeTab === 'rankings' && scope === 'my-clubs' && Boolean(selectedClubId) && !searchFocused;

  return (
    <div
      className={`leaderboard-page arena-workspace vip-rewards ${showStickyPrizeBar ? 'has-sticky-prize-bar' : ''}`}
      data-arena-surface="leaderboard-console"
    >
      <ArenaWorkspaceHeader
        area="stats"
        id="leaderboard-title"
        title="Club Arena Leaderboard"
        panoramaSrc={skyline}
        emblem={<img src={mediaUrl('rewards/daily-v2/rivercrest.webp')} alt="" />}
        summary="See Who Leads Your Clubs Or All Of Club Arena, By Period, In Cash Games And Tournaments."
        steps={LEADERBOARD_TOUR}
      />
      <section className="vip-hero">
        <img src={mediaUrl('assets/promotions/promo-banner-leaderboards-v1.webp')} alt="" />
        <div>
          <h2>
            {scope === 'global'
              ? 'Global Rankings'
              : selectedClubRecord?.isUnion
                ? 'Union Rankings'
                : 'Club Rankings'}
          </h2>
          <strong>{activeTab === 'rankings' ? activeMetric?.label : 'Tournament Stats'}</strong>
          <span>
            {activeTab === 'rankings'
              ? PERIOD_OPTIONS.find((option) => option.value === period)?.ariaLabel
              : 'All Recorded Tournaments'}
          </span>
        </div>
      </section>
      <SpadeConsole
        className="lb-console"
        title="Board Status"
        pill={
          currentError
            ? 'Delayed'
            : clubsLoading || (activeTab === 'rankings' ? loading : tournamentsLoading)
              ? 'Loading'
              : 'Live'
        }
        pillInk={currentError ? 'red' : 'green'}
        aria-label="Leaderboards"
        aria-busy={
          clubsLoading ||
          (activeTab === 'rankings' ? loading : tournamentsLoading) ||
          (activeTab === 'rankings' &&
            scope === 'my-clubs' &&
            (settingsLoading || settlementLoading || programHistoryLoading))
        }
      >
        <div className="lb-masthead">
          <div className="lb-club-pill-row">
            <div className="lb-club-pill">
              <span className="lb-club-pill-prefix">
                {scope === 'global' ? 'Arena:' : selectedClubRecord?.isUnion ? 'Union:' : 'Club:'}
              </span>
              {scope === 'global' ? (
                <span className="lb-club-pill-name">All Club Arena</span>
              ) : userClubs.length > 1 ? (
                <div className="lb-club-select-wrap">
                  <select
                    aria-label="Club"
                    value={selectedClubId || ''}
                    onChange={(e) => selectClub(e.target.value)}
                  >
                    {userClubs.map((club) => (
                      <option key={club.id} value={club.id}>
                        {enumToTitleCase(club.name)}
                      </option>
                    ))}
                  </select>
                  <ChevronIcon direction="down" className="lb-club-pill-chevron" />
                </div>
              ) : (
                <span className="lb-club-readout lb-club-pill-name">
                  {selectedClubDisplayName || 'My Club'}
                </span>
              )}
              {scope === 'my-clubs' && selectedClubCode && (
                <span className="lb-club-pill-code" title={selectedClubCode}>
                  · {selectedClubCode}
                </span>
              )}
            </div>
          </div>
        </div>

        {scope === 'my-clubs' && boardsScope === 'union' && selectedClubId && (
          <UnionBoards unionId={selectedClubId} canManage={canManagePrizes} />
        )}

        {/* ── RESPONSIVE 2-COLUMN SPLIT DASHBOARD (STACKED ON MOBILE, 65/35 ON >= 1024px) ── */}
        <div className="lb-dashboard-grid">
          {/* ── 2. COLLAPSIBLE "YOUR STANDING" SUMMARY CARD (TOP ON MOBILE, RIGHT SIDEBAR ON DESKTOP) ── */}
          {activeTab === 'rankings' && (
            <aside className="lb-sidebar-standing" aria-label="Your Standing Summary">
              <div className="lb-standing-frame">
                <section className="lb-standing-card lb-metallic-panel vip-panel arena-case">
                  <div className="lb-standing-head">
                    <h2 className="lb-standing-kicker arena-section-title">Your Standing</h2>
                    <div className="lb-standing-head-actions arena-switch">
                      {currentUserEntry && (
                        <button
                          type="button"
                          className="lb-standing-mini-btn vip-control"
                          onClick={jumpToMyRank}
                          title="Jump To Your Row"
                        >
                          Jump
                        </button>
                      )}
                      <button
                        type="button"
                        className="lb-standing-icon-btn vip-control"
                        onClick={() => void shareMyStanding()}
                        aria-label="Share Standing"
                        title="Share Standing"
                      >
                        <ShareBadgeIcon />
                      </button>
                      <button
                        type="button"
                        className={`lb-standing-icon-btn vip-control ${isRefreshing ? 'is-spinning' : ''}`}
                        onClick={() => {
                          haptic('light');
                          retryCurrentView();
                        }}
                        aria-label="Refresh Leaderboard"
                        title="Refresh Leaderboard"
                      >
                        <RefreshSpinIcon />
                      </button>
                      <button
                        type="button"
                        className="lb-standing-toggle vip-control"
                        aria-expanded={standingExpanded}
                        aria-controls="lb-standing-body"
                        aria-label={
                          standingExpanded ? 'Collapse Your Standing' : 'Expand Your Standing'
                        }
                        onClick={() => {
                          haptic('light');
                          setStandingExpanded((open) => !open);
                        }}
                      >
                        <ChevronIcon direction={standingExpanded ? 'down' : 'up'} />
                      </button>
                    </div>
                  </div>

                  <div
                    id="lb-standing-body"
                    className={`lb-standing-body ${weekTrend ? '' : 'without-history'} ${standingExpanded ? 'is-open' : 'is-collapsed'}`}
                  >
                    <div className="lb-standing-main">
                      <div className="lb-standing-identity">
                        <RankShield
                          rank={userRank?.rank ?? null}
                          label={userRank ? `#${userRank.rank}` : '#-'}
                          size="hero"
                        />
                        <div className="lb-standing-avatar">
                          <img
                            src={getAvatarWithFallback(
                              currentUserEntry?.avatar || user?.avatar_url,
                              user?.id || 'self',
                              standingDisplayName,
                              48
                            )}
                            alt=""
                            onError={handleAvatarImageError}
                          />
                        </div>
                        <div className="lb-standing-user">
                          <strong className="lb-standing-name">You ({standingDisplayName})</strong>
                          <span className="lb-standing-tier">
                            {standingVip
                              ? 'VIP Member'
                              : currentUserEntry?.level
                                ? `Level ${currentUserEntry.level}`
                                : 'Player'}
                          </span>
                        </div>
                      </div>

                      <div
                        className="lb-standing-progress"
                        hidden={standingPending || standingUnavailable}
                      >
                        <div className="lb-progress-meta">
                          <span>{standingProgress.label}:</span>
                          <strong>{standingProgress.pct}%</strong>
                        </div>
                        <div
                          className="lb-progress-track"
                          role="progressbar"
                          aria-valuenow={standingProgress.pct}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label={standingProgress.label}
                        >
                          <div
                            className="lb-progress-fill"
                            style={{ width: `${standingProgress.pct}%` }}
                          >
                            {standingProgress.pct > 0 && <span className="lb-progress-orb" />}
                          </div>
                        </div>
                        <span className="lb-progress-caption">{standingProgress.caption}</span>
                        {!userRank && !standingPending && !standingUnavailable && (
                          <button
                            type="button"
                            className="lb-enter-field-btn vip-control"
                            onClick={() => navigate('/')}
                          >
                            Find A Table
                          </button>
                        )}
                      </div>

                      {userRankError && (
                        <span className="lb-position-warning" role="status">
                          {userRank
                            ? 'Your Position Could Not Be Refreshed. Showing The Last Verified Position.'
                            : 'Your Position Could Not Be Loaded.'}
                          <button
                            className="vip-control"
                            type="button"
                            onClick={retryUserRank}
                            disabled={userRankLoading}
                          >
                            Retry Position
                          </button>
                        </span>
                      )}
                    </div>

                    {weekTrend && (
                      <div className="lb-standing-chart-inline">
                        <StandingSparkline
                          dates={weekDates}
                          points={weekTrend}
                          formattedValue={weekFormattedValue}
                          note={weekNote}
                          formatPointValue={(v) =>
                            `${metric === 'profit' && v > 0 ? '+' : ''}${formatValue(v, metric)}`
                          }
                        />
                      </div>
                    )}
                  </div>

                  <div
                    className="lb-standing-footer lb-telemetry"
                    role="group"
                    aria-label="Current Leaderboard Summary"
                  >
                    <div className="lb-telemetry-item arena-meter">
                      <span>{standingHands != null ? 'Hands' : 'Ranked'}</span>
                      <strong>
                        {(standingHands ?? totalRanked)?.toLocaleString('en-US') ?? '-'}
                      </strong>
                    </div>
                    <div className="lb-telemetry-item arena-meter" data-tone="live">
                      <span>{leaderboardMetricLabel(metric)}</span>
                      <strong>{userRank ? formatValue(userRank.value, metric) : '-'}</strong>
                    </div>
                    <div className="lb-telemetry-item arena-meter">
                      <span>
                        {userRank ? `Of ${userRank.total.toLocaleString('en-US')}` : 'Rank'}
                      </span>
                      <strong>
                        {userRank
                          ? `#${userRank.rank}`
                          : standingPending
                            ? 'Loading'
                            : standingUnavailable
                              ? 'Unavailable'
                              : 'Unranked'}
                      </strong>
                    </div>
                  </div>
                </section>
              </div>

              {/* Desktop-only dedicated Weekly Performance chart card */}
              <section
                hidden={!weekTrend}
                className="lb-desktop-chart-card lb-metallic-panel vip-panel"
                aria-label="Weekly Performance"
              >
                <div className="lb-standing-head">
                  <span className="lb-standing-kicker">Weekly Performance</span>
                  <span className="lb-desktop-chart-pill">{leaderboardMetricLabel(metric)}</span>
                </div>
                <div className="lb-desktop-chart-body">
                  <StandingSparkline
                    dates={weekDates}
                    points={weekTrend}
                    formattedValue={weekFormattedValue}
                    note={weekNote}
                    formatPointValue={(v) =>
                      `${metric === 'profit' && v > 0 ? '+' : ''}${formatValue(v, metric)}`
                    }
                  />
                </div>
              </section>
            </aside>
          )}

          {/* ── LEFT COLUMN (65% ON DESKTOP): SEARCH, FILTERS & RANKED LEADERBOARD LIST ── */}
          <div className="lb-main-column">
            {/* ── 3. SEARCH & FILTER CONTROLS ── */}
            <section className="lb-control-deck" aria-label="Leaderboard Controls">
              <div className="lb-search-wrap">
                <SearchGlassIcon className="lb-search-icon" />
                <input
                  type="search"
                  className="lb-search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onFocus={() => {
                    setSearchFocused(true);
                    setPrizeDrawerOpen(false);
                  }}
                  onBlur={() => setSearchFocused(false)}
                  placeholder="Search Players Or #Rank..."
                  aria-label="Search Players"
                />
                {normalizedSearch && (
                  <span className="lb-search-count" aria-live="polite">
                    {needsSearchPages || (activeTab === 'tournaments' && tournamentsLoading)
                      ? failedSearch === entries
                        ? 'Unavailable'
                        : 'Searching...'
                      : activeTab === 'tournaments'
                        ? `${filteredTournamentStats.length} Of ${tournamentStats.length}`
                        : `${filteredEntries.length} Of ${entries.length}`}
                  </span>
                )}
                {searchQuery && (
                  <button
                    type="button"
                    className="lb-search-clear vip-control"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear Search"
                  >
                    Clear
                  </button>
                )}
              </div>

              {activeTab === 'rankings' && (
                <div
                  className="lb-metric-pills vip-tiles"
                  role="group"
                  aria-label="Ranking Metrics"
                >
                  {visibleMetricOptions.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`lb-filter-chip vip-tile ${metric === opt.value ? 'active' : ''}`}
                      title={opt.description}
                      onClick={() => {
                        haptic('light');
                        metricChosenRef.current = true;
                        chooseMetric(opt.value);
                      }}
                      aria-pressed={metric === opt.value}
                    >
                      <img src={metricArt[opt.value]} alt="" />
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              )}

              {activeTab === 'rankings' && (
                <div className="lb-period-group">
                  <div className="lb-timeframe-segmented" role="group" aria-label="Timeframe">
                    {PERIOD_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`lb-timeframe-btn vip-control ${period === opt.value ? 'active' : ''}`}
                        aria-label={opt.ariaLabel}
                        onClick={() => {
                          haptic('light');
                          setPeriod(opt.value);
                          setPeriodOffset(0);
                        }}
                        aria-pressed={period === opt.value}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {activeTab === 'rankings' && preflop && (
                <p className="lb-period-note">
                  Recorded Club Hands · Cash And Tournaments · 20 Hand Minimum
                </p>
              )}
              {activeTab === 'tournaments' && (
                <p className="lb-period-note">All Recorded Tournaments</p>
              )}
            </section>

            {currentError &&
              ((activeTab === 'rankings' && entries.length > 0) ||
                (activeTab === 'tournaments' && tournamentStats.length > 0)) && (
                <div className="lb-refresh-warning" role="status">
                  <div>
                    <strong>Live Update Delayed</strong>
                    <span>Showing The Last Verified Board.</span>
                  </div>
                  <button className="vip-control" type="button" onClick={retryCurrentView}>
                    Retry Now
                  </button>
                </div>
              )}

            {/* ── 4. HIGH-DENSITY RANKED LEADERBOARD LIST ── */}
            <div
              id="leaderboard-content-panel"
              className="leaderboard-list"
              role="tabpanel"
              aria-labelledby={`leaderboard-${activeTab}-tab`}
              aria-busy={
                clubsLoading ||
                (activeTab === 'rankings'
                  ? loading || isRefreshing
                  : tournamentsLoading || isRefreshing)
              }
            >
              {clubsLoading && scope === 'my-clubs' ? (
                renderLoadingSkeleton('Loading Your Clubs...')
              ) : scope === 'my-clubs' && clubsError ? (
                <div className="empty-state lb-error-state" role="alert">
                  <p>Your Club List Could Not Be Loaded.</p>
                  <p className="empty-sub">Your Memberships Are Safe. Retry To Check Them Again.</p>
                  <button
                    className="join-club-btn vip-control"
                    onClick={() => loadUserClubs(() => isMountedRef.current)}
                  >
                    Retry Club List
                  </button>
                </div>
              ) : scope === 'my-clubs' && userClubs.length === 0 ? (
                <div className="empty-state">
                  <p>Join A Club To See Leaderboard Rankings, Or Switch To Global.</p>
                  <button className="join-club-btn vip-control" onClick={() => navigate('/clubs')}>
                    Browse Clubs
                  </button>
                </div>
              ) : activeTab === 'rankings' && loading ? (
                renderLoadingSkeleton('Loading Rankings...')
              ) : activeTab === 'rankings' && loadError && entries.length === 0 ? (
                <div className="empty-state lb-error-state" role="alert">
                  <p>Rankings Could Not Be Loaded.</p>
                  <p className="empty-sub">Check Your Connection And Try Again.</p>
                  <button className="join-club-btn vip-control" onClick={retryCurrentView}>
                    Retry Rankings
                  </button>
                </div>
              ) : activeTab === 'rankings' && entries.length === 0 ? (
                <div className="empty-state">
                  <p>No Rankings Yet For This Period.</p>
                  <p className="empty-sub">Start Playing To Climb The Leaderboard.</p>
                  <button className="join-club-btn vip-control" onClick={() => navigate('/')}>
                    Find A Table
                  </button>
                </div>
              ) : needsSearchPages && failedSearch === entries ? (
                <div className="empty-state lb-error-state" role="alert">
                  <p>Could Not Search All Players.</p>
                  <button className="join-club-btn vip-control" onClick={retryCurrentView}>
                    Retry Search
                  </button>
                </div>
              ) : needsSearchPages ? (
                renderLoadingSkeleton('Searching All Players...')
              ) : (activeTab === 'rankings' && filteredEntries.length === 0) ||
                (activeTab === 'tournaments' &&
                  !tournamentsLoading &&
                  tournamentStats.length > 0 &&
                  filteredTournamentStats.length === 0) ? (
                <div className="empty-state">
                  <p>No Players Match Your Search.</p>
                  <button className="join-club-btn vip-control" onClick={() => setSearchQuery('')}>
                    Clear Search
                  </button>
                </div>
              ) : activeTab === 'tournaments' && tournamentsLoading ? (
                renderLoadingSkeleton('Loading Tournament Stats...')
              ) : activeTab === 'tournaments' && tournamentError && tournamentStats.length === 0 ? (
                <div className="empty-state lb-error-state" role="alert">
                  <p>Tournament Stats Could Not Be Loaded.</p>
                  <p className="empty-sub">Check Your Connection And Try Again.</p>
                  <button className="join-club-btn vip-control" onClick={retryCurrentView}>
                    Retry Tournament Stats
                  </button>
                </div>
              ) : activeTab === 'tournaments' && tournamentStats.length === 0 ? (
                <div className="empty-state">
                  <p>No Tournament Stats Yet.</p>
                  <p className="empty-sub">Register For A Tournament To See Your Stats.</p>
                </div>
              ) : activeTab === 'rankings' && filteredEntries.length > 0 ? (
                <>
                  <div className="lb-list-columns" aria-hidden="true">
                    <span>Rank</span>
                    <span>Player</span>
                    <span className="lb-col-rate">{rateColumnLabel}</span>
                    <span className="lb-col-value">{valueColumnLabel}</span>
                  </div>

                  {/* ── TOP 3 METALLIC PODIUM ROWS (BLUE CHROME / SILVER / BRONZE) ── */}
                  {top3.length >= 3 && (
                    <div className="podium-section" style={podiumAnimationStyle}>
                      {top3.map((entry) => (
                        <div key={entry.userId}>{renderPodiumPlace(entry)}</div>
                      ))}
                    </div>
                  )}

                  {!normalizedSearch &&
                    scope === 'my-clubs' &&
                    rankedForPrizes &&
                    !unionBoardSelected &&
                    activePrizes.length === 3 &&
                    rest.length > 0 && (
                      <div className="lb-paid-cutoff" role="separator">
                        <span>Prize Cutoff · Top 3 Paid</span>
                      </div>
                    )}

                  {/* Show top 3 as list rows if less than 3 total */}
                  {top3.length > 0 &&
                    top3.length < 3 &&
                    top3.map((entry, index) => renderRankingRow(entry, index))}

                  {/* ── REMAINING RANKINGS (4th+) ── */}
                  <Virtuoso
                    ref={virtuosoRef}
                    useWindowScroll
                    // Virtuoso retains its initial row range until measurement. A smaller
                    // result set must never render indices from the previous query.
                    key={normalizedSearch + ':' + Math.min(rest.length, FIRST_PAINT_ROWS)}
                    data={rest}
                    // Without this the first frame draws no rows at all, and
                    // everything under the board jumps up and back down again.
                    initialItemCount={Math.min(rest.length, FIRST_PAINT_ROWS)}
                    computeItemKey={(_index, item) => item.userId}
                    itemContent={(index: number, entry: LeaderboardEntry) =>
                      renderRankingRow(entry, index)
                    }
                  />

                  {!normalizedSearch && totalRanked != null && entries.length < totalRanked && (
                    <button
                      className="lb-load-more vip-control"
                      onClick={loadMore}
                      disabled={loadingMore}
                      aria-label={`Load More, Showing ${entries.length} Of ${totalRanked}`}
                    >
                      {loadingMore
                        ? 'Loading...'
                        : `Show More (${entries.length.toLocaleString('en-US')} Of ${totalRanked.toLocaleString('en-US')})`}
                    </button>
                  )}

                  {/* Ranked, but below the visible cut - pin their own row */}
                  {!normalizedSearch && userRank && !entries.some((e) => e.userId === user?.id) && (
                    <>
                      <div className="rankings-divider">
                        <span>Your Position</span>
                      </div>
                      <div
                        className="leaderboard-entry vip-row current-user pinned-self"
                        onClick={() => user?.id && navigate(`/profile/${user.id}`)}
                        onKeyDown={user?.id ? rowKeyActivate(user.id) : undefined}
                        role="button"
                        tabIndex={0}
                        aria-label={`Your Position, ${getRankLabel(userRank.rank)}, ${formatValue(userRank.value, metric)}`}
                        style={{ cursor: 'pointer' }}
                      >
                        <span className="entry-rank">
                          <RankShield
                            rank={userRank.rank}
                            label={String(userRank.rank)}
                            size="row"
                          />
                        </span>
                        <div className="entry-avatar">
                          <img
                            src={getAvatarWithFallback(
                              user?.avatar_url,
                              user?.id || 'self',
                              'You',
                              36
                            )}
                            alt=""
                            loading="lazy"
                            onError={handleAvatarImageError}
                          />
                        </div>
                        <div className="entry-info">
                          <span className="entry-name">You</span>
                          <span className="entry-subline">
                            Of {userRank.total.toLocaleString('en-US')} Ranked
                          </span>
                        </div>
                        <div className="entry-rate" aria-hidden="true" />
                        <div
                          className={`entry-value ${userRank.value >= 0 ? 'positive' : 'negative'}`}
                        >
                          <span className="entry-value-main">
                            {metric === 'profit' && userRank.value > 0 ? '+' : ''}
                            {formatValue(userRank.value, metric)}
                          </span>
                        </div>
                      </div>
                    </>
                  )}
                </>
              ) : activeTab === 'tournaments' && filteredTournamentStats.length > 0 ? (
                <div className="tournament-stats-scroll">
                  <div className="tournament-stats-header">
                    <div className="stats-column-header">Player</div>
                    <div className="stats-column-header">Tournaments</div>
                    <div className="stats-column-header">Wins</div>
                    <div className="stats-column-header">Final Tables</div>
                    <div className="stats-column-header">ITM</div>
                    <div className="stats-column-header">Total Prizes</div>
                    <div className="stats-column-header">ROI</div>
                    <div className="stats-column-header">Biggest Win</div>
                  </div>

                  <Virtuoso
                    useWindowScroll
                    // Virtuoso retains its initial row range until measurement. A smaller
                    // result set must never render indices from the previous query.
                    key={
                      normalizedSearch +
                      ':' +
                      Math.min(filteredTournamentStats.length, FIRST_PAINT_ROWS)
                    }
                    data={filteredTournamentStats}
                    initialItemCount={Math.min(filteredTournamentStats.length, FIRST_PAINT_ROWS)}
                    computeItemKey={(_index, item) => item.userId}
                    itemContent={(index: number, stat: TournamentStats) => (
                      <div
                        className={`tournament-stats-entry vip-row ${index < 12 ? `animate-fade-in-up stagger-${Math.min(index + 1, 10)}` : ''} ${stat.userId === user?.id ? 'current-user' : ''}`}
                        onClick={() => navigate(`/profile/${stat.userId}`)}
                        onKeyDown={rowKeyActivate(stat.userId)}
                        role="button"
                        tabIndex={0}
                        aria-label={`Rank ${tournamentStats.indexOf(stat) + 1}, ${leaderboardDisplayName(stat.username)}, ${stat.totalPrizes.toLocaleString()} Total Prizes`}
                        style={{ cursor: 'pointer' }}
                      >
                        <div className="stats-cell player-cell">
                          <span className="rank-badge">#{tournamentStats.indexOf(stat) + 1}</span>
                          <div className="entry-avatar">
                            <img
                              src={getAvatarWithFallback(
                                stat.avatar,
                                stat.userId,
                                leaderboardDisplayName(stat.username) || '?',
                                36
                              )}
                              alt=""
                              loading="lazy"
                              onError={handleAvatarImageError}
                            />
                          </div>
                          <span className="player-name">
                            {noteMark(stat.userId)}
                            {leaderboardDisplayName(stat.username)}
                          </span>
                        </div>
                        <div className="stats-cell" data-label="Tournaments">
                          {compactChips(stat.tournamentsPlayed)}
                        </div>
                        <div className="stats-cell wins" data-label="Wins">
                          {compactChips(stat.wins)}
                        </div>
                        <div className="stats-cell" data-label="Final Tables">
                          {compactChips(stat.finalTables)}
                        </div>
                        <div className="stats-cell" data-label="ITM">
                          {compactChips(stat.itmFinishes)}
                        </div>
                        <div className="stats-cell prizes" data-label="Total Prizes">
                          {compactChips(stat.totalPrizes)}
                        </div>
                        <div
                          className={`stats-cell roi ${stat.roi >= 0 ? 'positive' : 'negative'}`}
                          data-label="ROI"
                        >
                          {formatValue(stat.roi, 'roi')}
                        </div>
                        <div className="stats-cell biggest" data-label="Biggest Win">
                          {compactChips(stat.biggestWin)}
                        </div>
                      </div>
                    )}
                  />
                </div>
              ) : null}
            </div>

            {/* ── SECONDARY BOARD CONTROLS (SCOPE, TABS, HISTORY STEPPER, OWNER TOOLS) ── */}
            <div className="lb-secondary-deck">
              <div className="lb-utility-strip">
                <div className="leaderboard-tabs" role="tablist" aria-label="Leaderboard Views">
                  <button
                    id="leaderboard-rankings-tab"
                    className={`tab-btn vip-control ${activeTab === 'rankings' ? 'active' : ''}`}
                    onClick={() => setActiveTab('rankings')}
                    onKeyDown={handleTabKeyDown}
                    role="tab"
                    aria-selected={activeTab === 'rankings'}
                    aria-controls="leaderboard-content-panel"
                    tabIndex={activeTab === 'rankings' ? 0 : -1}
                  >
                    Rankings
                  </button>
                  {scope === 'my-clubs' && (
                    <button
                      id="leaderboard-tournaments-tab"
                      className={`tab-btn vip-control ${activeTab === 'tournaments' ? 'active' : ''}`}
                      onClick={() => setActiveTab('tournaments')}
                      onKeyDown={handleTabKeyDown}
                      role="tab"
                      aria-selected={activeTab === 'tournaments'}
                      aria-controls="leaderboard-content-panel"
                      tabIndex={activeTab === 'tournaments' ? 0 : -1}
                    >
                      Tournament Stats
                    </button>
                  )}
                </div>

                <div className="filter-group scope-toggle">
                  <button
                    className={scope === 'my-clubs' ? 'vip-control active' : 'vip-control'}
                    onClick={() => setScope('my-clubs')}
                    aria-pressed={scope === 'my-clubs'}
                  >
                    My Clubs
                  </button>
                  <button
                    className={scope === 'global' ? 'vip-control active' : 'vip-control'}
                    onClick={() => setScope('global')}
                    aria-pressed={scope === 'global'}
                  >
                    Global
                  </button>
                </div>

                <div className="lb-control-actions">
                  {ownerToolsError && (
                    <button
                      className="lb-action-btn vip-control"
                      onClick={() => void loadUserClubs(() => isMountedRef.current)}
                      title={enumToTitleCase(ownerToolsError)}
                    >
                      Retry Owner Tools
                    </button>
                  )}
                  {settingsError && scope !== 'global' && activeTab === 'rankings' && (
                    <button
                      className="lb-action-btn vip-control lb-action-prize"
                      onClick={() => setSettingsReloadKey((value) => value + 1)}
                      title={enumToTitleCase(settingsError)}
                    >
                      Retry Prize Setup
                    </button>
                  )}
                  {canManagePrizes && scope !== 'global' && activeTab === 'rankings' && (
                    <button
                      className="lb-action-btn vip-control lb-action-prize"
                      onClick={() => {
                        if (!settings) return;
                        setEditingSettings(settings);
                        setShowSettings(true);
                      }}
                      title="Set Up Leaderboard Prizes"
                      disabled={settingsLoading || !settings}
                    >
                      {settingsLoading
                        ? 'Loading Prize Setup'
                        : settings?.setup_complete
                          ? 'Review Prize Setup'
                          : 'Set Up Prizes'}
                    </button>
                  )}
                  {canExport && (
                    <button
                      className="lb-action-btn vip-control"
                      disabled={exporting || needsSearchPages || Boolean(currentError)}
                      onClick={exportLeaderboard}
                    >
                      Export CSV
                    </button>
                  )}
                </div>
              </div>

              {activeTab === 'rankings' && (
                <div className="lb-live-rail" aria-live="polite">
                  <span>
                    {isRefreshing
                      ? 'Refreshing Board'
                      : currentError
                        ? 'Update Delayed'
                        : `Updated ${lastUpdated.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}
                  </span>
                  {windowLabel && (
                    <span
                      className="lb-window-label"
                      title="The Snapshot This Period Is Measured From"
                    >
                      {windowLabel}
                    </span>
                  )}
                  {period !== 'all_time' && (
                    <div className="lb-period-stepper">
                      <button
                        type="button"
                        className="lb-step-btn vip-control"
                        onClick={() => setPeriodOffset((o) => o - 1)}
                        title="Previous Period"
                        aria-label="Previous Period"
                      >
                        Previous
                      </button>
                      <span>
                        {periodOffset === 0
                          ? 'Current'
                          : periodOffset === -1
                            ? 'Last'
                            : `${Math.abs(periodOffset)} Periods Ago`}
                      </span>
                      <button
                        type="button"
                        className="lb-step-btn vip-control"
                        onClick={() => setPeriodOffset((o) => Math.min(0, o + 1))}
                        disabled={periodOffset >= 0}
                        title="Next Period"
                        aria-label="Next Period"
                      >
                        Next
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* ── RIGHT SIDEBAR PRIZE POOL & SETTLEMENT STACK (BELOW LIST ON MOBILE, SIDEBAR ON >= 1024px) ── */}
          {activeTab === 'rankings' && scope === 'my-clubs' && selectedClubId && (
            <aside className="lb-sidebar-prizes" aria-label="Prize Pool And Settlement">
              {unionBoard && unionPrizes && (
                <section
                  className="lb-prize-program lb-metallic-panel vip-panel"
                  aria-label="Union Prizes"
                >
                  <div className="lb-prize-program-copy">
                    <span className="lb-prize-program-kicker">Union Prizes</span>
                    <h2>{`${enumToTitleCase(unionBoard.name)} Leaderboard`}</h2>
                    <p>
                      {`${compactChips(totalPrizePlan(unionPrizes.weekly_prizes))} Chips A Week, Ranked By ${leaderboardMetricLabel(unionPrizes.payout_metric)} Across Every Club In The Union.${
                        unionPrizes.weekly_effective_from &&
                        unionPrizes.weekly_effective_from > new Date().toISOString().slice(0, 10)
                          ? ` Starts ${chicagoBoundary(unionPrizes.weekly_effective_from)}.`
                          : ''
                      }`}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="lb-metallic-btn vip-control"
                    onClick={() => selectClub(unionBoard.id)}
                  >
                    View Union Leaderboard
                  </button>
                </section>
              )}
              {unionBoardSelected && (
                <LeaderboardPrizePlaces state={prizePlaces} currentUserId={user?.id} />
              )}
              {/* Uncollapsed real Prize Pool Breakdown Card */}
              {activePrizes.length > 0 && (
                <section
                  className="lb-prize-breakdown-card lb-metallic-panel vip-panel"
                  aria-label="Prize Pool Breakdown"
                >
                  <div className="lb-standing-head">
                    <span className="lb-standing-kicker lb-prize-kicker-row">
                      <PrizeTrophyIcon className="lb-prize-trophy-sm" />
                      {activePrizePeriod === 'monthly' ? 'Monthly Prize Pool' : 'Weekly Prize Pool'}
                    </span>
                    <div className="lb-standing-head-actions">
                      {canManagePrizes && settings && (
                        <button
                          type="button"
                          className="lb-standing-mini-btn vip-control"
                          onClick={() => {
                            setEditingSettings(settings);
                            setShowSettings(true);
                          }}
                        >
                          Manage
                        </button>
                      )}
                      <span className="lb-prize-countdown">{remainingTimeLabel}</span>
                    </div>
                  </div>
                  <div className="lb-prize-pool-total">
                    <strong>{compactChips(activePrizeTotal)} Chips</strong>
                    <span>Ranked By {programMetricLabel}</span>
                  </div>
                  <ol className="lb-prize-payout-list">
                    {activePrizes.map((prize) => (
                      <li key={prize.rank} className={`lb-payout-row lb-payout-rank-${prize.rank}`}>
                        <span className="lb-payout-place">
                          {prize.rank === 1
                            ? '1st Place'
                            : prize.rank === 2
                              ? '2nd Place'
                              : prize.rank === 3
                                ? '3rd Place'
                                : `#${prize.rank} Place`}
                        </span>
                        <strong className="lb-payout-amount">
                          {compactChips(prize.amount)} Chips
                        </strong>
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {activeTab === 'rankings' &&
                scope === 'my-clubs' &&
                canManagePrizes &&
                settings &&
                !settings.setup_complete && (
                  <section
                    className="lb-prize-program lb-metallic-panel vip-panel"
                    aria-label="Leaderboard Prize Program"
                  >
                    <div className="lb-prize-program-copy">
                      <span className="lb-prize-program-kicker">Prize Program</span>
                      <h2>No Prize Program Yet</h2>
                      <p>
                        {`${enumToTitleCase(settings.funding_label)} Funds Leaderboard Prizes For ${enumToTitleCase(settings.club_name)}. Decide Whether To Reward Players, Then Publish A Plan.`}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="lb-metallic-btn vip-control"
                      onClick={() => {
                        setEditingSettings(settings);
                        setShowSettings(true);
                      }}
                    >
                      Set Up Prizes
                    </button>
                    <span className="lb-prize-program-safety">
                      Nothing Is Paid Until A Plan Is Published And Its Period Closes.
                    </span>
                  </section>
                )}

              {activeTab === 'rankings' && scope === 'my-clubs' && settings?.setup_complete && (
                <section
                  className="lb-prize-program lb-metallic-panel vip-panel"
                  aria-label="Leaderboard Prize Program"
                >
                  <div className="lb-prize-program-copy">
                    <span className="lb-prize-program-kicker">Prize Program</span>
                    <h2>
                      {settings.rewards_enabled && settings.funding_status === 'funded'
                        ? 'Prize Program Published And Funded'
                        : settings.rewards_enabled
                          ? 'Prize Program Funding Required'
                          : 'Prize Program Disabled'}
                    </h2>
                    <p>
                      {settings.rewards_enabled
                        ? `${enumToTitleCase(settings.program_funding_label || settings.funding_label)} Published A ${prizePlanLabel(settings.suggestion_key)} Plan Ranked By ${programMetricLabel}.`
                        : `A Prize Plan Is Saved For ${enumToTitleCase(settings.club_name)}, But Rewards Are Not Published.`}
                    </p>
                    {settings.rewards_enabled && (
                      <LeaderboardPrizeRules
                        metricLabel={programMetricLabel}
                        unionBoard={unionBoardSelected}
                        fundingLabel={enumToTitleCase(
                          settings.program_funding_label || settings.funding_label
                        )}
                        underfunded={settings.funding_status === 'underfunded'}
                      />
                    )}
                  </div>
                  <dl className="lb-prize-program-totals">
                    <div>
                      <dt>Program Version</dt>
                      <dd>
                        V{settings.program_version}
                        {settings.published_at && (
                          <small>Published {formatChicagoTimestamp(settings.published_at)}</small>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Weekly</dt>
                      <dd>
                        {compactChips(totalPrizePlan(settings.weekly_prizes))} Chips
                        {settings.weekly_effective_from && (
                          <small>From {chicagoBoundary(settings.weekly_effective_from)}</small>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Monthly</dt>
                      <dd>
                        {compactChips(totalPrizePlan(settings.monthly_prizes))} Chips
                        {settings.monthly_effective_from && (
                          <small>From {chicagoBoundary(settings.monthly_effective_from)}</small>
                        )}
                      </dd>
                    </div>
                  </dl>
                  {canManagePrizes && (
                    <button
                      type="button"
                      className="lb-metallic-btn vip-control"
                      onClick={() => {
                        setEditingSettings(settings);
                        setShowSettings(true);
                      }}
                    >
                      Review Setup
                    </button>
                  )}
                  <span
                    className="lb-prize-program-safety"
                    role={settlementError ? 'status' : undefined}
                  >
                    {settlementError ||
                      (settings.funding_status === 'underfunded'
                        ? 'Published Prizes Stay Visible. Settlement Waits For The Promo Wallet And Never Uses The Operating Wallet.'
                        : 'Published Rules Activate At The Dates Shown. Settlement Uses The Recorded Promo Wallet After The Period Closes.')}
                  </span>
                  {canManagePrizes && (
                    <section className="lb-program-history" aria-label="Program History">
                      <span className="lb-prize-program-kicker">Program History</span>
                      {programHistoryError ? (
                        <div className="lb-program-history-error">
                          <span role="status">{enumToTitleCase(programHistoryError)}</span>
                          <button
                            className="vip-control"
                            type="button"
                            onClick={() => setProgramHistoryReloadKey((value) => value + 1)}
                          >
                            Retry History
                          </button>
                        </div>
                      ) : !programHistory ? (
                        <span className="lb-program-history-note" role="status">
                          Loading Program History
                        </span>
                      ) : (
                        <>
                          <ol className="lb-program-history-list" role="list">
                            {programHistory
                              .slice(
                                0,
                                showFullProgramHistory
                                  ? PROGRAM_HISTORY_VISIBLE
                                  : PROGRAM_HISTORY_COLLAPSED
                              )
                              .map((entry, index) => {
                                const changes = describeProgramChanges(
                                  entry,
                                  programHistory[index + 1]
                                );
                                return (
                                  <li key={entry.id}>
                                    <div className="lb-program-history-head">
                                      <strong>V{entry.version}</strong>
                                      <span>
                                        {formatChicagoTimestamp(entry.published_at)} ·{' '}
                                        {enumToTitleCase(
                                          entry.publisher_name || 'Publisher Unavailable'
                                        )}
                                      </span>
                                    </div>
                                    {changes.length > 0 && (
                                      <span className="lb-program-history-change">
                                        {changes.join(' · ')}
                                      </span>
                                    )}
                                    <small>
                                      Weekly From {chicagoBoundary(entry.weekly_effective_from)} ·
                                      Monthly From {chicagoBoundary(entry.monthly_effective_from)}
                                    </small>
                                  </li>
                                );
                              })}
                          </ol>
                          {programHistory.length > PROGRAM_HISTORY_COLLAPSED && (
                            <button
                              className="vip-control"
                              type="button"
                              aria-expanded={showFullProgramHistory}
                              onClick={() => setShowFullProgramHistory((value) => !value)}
                            >
                              {showFullProgramHistory
                                ? 'Show Fewer Versions'
                                : 'Show Earlier Versions'}
                            </button>
                          )}
                        </>
                      )}
                    </section>
                  )}
                </section>
              )}

              {activeTab === 'rankings' &&
                scope === 'my-clubs' &&
                selectedClubId &&
                (period === 'weekly' || period === 'monthly') &&
                (!settings || settings.setup_complete) && (
                  <LeaderboardSettlementCard
                    status={settlementStatus}
                    currentUserId={user?.id}
                    loading={settlementLoading}
                    error={settlementError}
                    onRetry={() => loadLeaderboardRef.current(false, () => isMountedRef.current)}
                    onReviewSetup={
                      canManagePrizes && settings
                        ? () => {
                            setEditingSettings(settings);
                            setShowSettings(true);
                          }
                        : undefined
                    }
                  />
                )}
            </aside>
          )}
        </div>
        {/* Below the board: which club is selected is known only after the clubs
            load, and a row arriving above would push every control down. */}
        {scope === 'my-clubs' && boardsScope === 'club' && selectedClubId && (
          <UnionBoards unionId={selectedClubId} canManage={canManagePrizes} scope="club" />
        )}
      </SpadeConsole>

      {/* ── 5. STICKY EXPANDABLE PRIZE POOL BAR (MOBILE / TABLET < 1024px) ── */}
      {showStickyPrizeBar && (
        <div className={`lb-sticky-prize-dock ${prizeDrawerOpen ? 'is-open' : ''}`}>
          {prizeDrawerOpen && (
            <div
              id="lb-sticky-prize-drawer"
              className="lb-sticky-prize-drawer vip-panel"
              role="region"
              aria-label="Club Prize Pool Breakdown"
            >
              <div className="lb-drawer-head">
                <div>
                  <strong>
                    {activePrizePeriod === 'monthly'
                      ? 'Monthly Prize Payouts'
                      : 'Weekly Prize Payouts'}
                  </strong>
                  <span>
                    {selectedClubDisplayName || 'Active Club'} · Ranked By {programMetricLabel}
                  </span>
                </div>
                <div className="lb-standing-head-actions">
                  {period !== 'all_time' && (
                    <button
                      type="button"
                      className="lb-standing-mini-btn vip-control"
                      onClick={() => {
                        haptic('light');
                        setPeriodOffset((curr) => (curr === -1 ? 0 : -1));
                        setPrizeDrawerOpen(false);
                      }}
                    >
                      {periodOffset === -1 ? 'Current' : 'Last Period'}
                    </button>
                  )}
                  <span className="lb-prize-countdown">{remainingTimeLabel}</span>
                </div>
              </div>
              {activePrizes.length > 0 ? (
                <ol className="lb-prize-payout-list">
                  {activePrizes.map((prize) => (
                    <li key={prize.rank} className={`lb-payout-row lb-payout-rank-${prize.rank}`}>
                      <span className="lb-payout-place">
                        {prize.rank === 1
                          ? '1st Place'
                          : prize.rank === 2
                            ? '2nd Place'
                            : prize.rank === 3
                              ? '3rd Place'
                              : `#${prize.rank} Place`}
                      </span>
                      <strong className="lb-payout-amount">
                        {compactChips(prize.amount)} Chips
                      </strong>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="lb-drawer-empty">
                  {settingsLoading
                    ? 'Loading Club Prize Pool...'
                    : settings?.setup_complete && !settings.rewards_enabled
                      ? unionPrizes
                        ? 'Prizes Are Paid On The Union Leaderboard.'
                        : 'Prize Program Is Currently Disabled For This Club.'
                      : 'No Prize Pool Configured For This Period.'}
                </p>
              )}
              {canManagePrizes && settings && (
                <button
                  type="button"
                  className="lb-metallic-btn vip-control lb-drawer-setup-btn"
                  onClick={() => {
                    setPrizeDrawerOpen(false);
                    setEditingSettings(settings);
                    setShowSettings(true);
                  }}
                >
                  {settings.setup_complete ? 'Review Prize Setup' : 'Set Up Prizes'}
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            className="lb-sticky-prize-bar"
            aria-expanded={prizeDrawerOpen}
            aria-controls="lb-sticky-prize-drawer"
            onClick={() => {
              haptic('light');
              setPrizeDrawerOpen((open) => !open);
            }}
          >
            <span className="lb-sticky-prize-left">
              <PrizeTrophyIcon className="lb-sticky-prize-icon" />
              <span className="lb-sticky-prize-label">
                {activePrizePeriod === 'monthly' ? 'Monthly Prize Pool:' : 'Weekly Prize Pool:'}{' '}
                <strong className="lb-sticky-prize-amount">
                  {settingsLoading
                    ? 'Loading...'
                    : activePrizeTotal > 0
                      ? `${compactChips(activePrizeTotal)} Chips`
                      : settings?.setup_complete && !settings.rewards_enabled
                        ? 'Disabled'
                        : 'Not Set'}
                </strong>
              </span>
            </span>
            <span className="lb-sticky-prize-right">
              <span className="lb-sticky-prize-timer">{remainingTimeLabel}</span>
              <ChevronIcon direction={prizeDrawerOpen ? 'down' : 'up'} />
            </span>
          </button>
        </div>
      )}

      {showSettings && editingSettings?.can_manage && (
        <LeaderboardPrizeWizard
          isOpen={showSettings}
          setup={editingSettings}
          onClose={() => {
            setShowSettings(false);
            setEditingSettings(null);
            if (settingsStaleRef.current) {
              settingsStaleRef.current = false;
              setSettingsReloadKey((value) => value + 1);
            }
          }}
          onSaveError={() => {
            settingsStaleRef.current = true;
          }}
          templateClubs={templateClubs}
          onSaved={(savedSetup, templateResults) => {
            settingsStaleRef.current = false;
            setSettings(savedSetup);
            setShowSettings(false);
            setEditingSettings(null);
            if (templateResults) {
              const published = 1 + templateResults.filter((result) => result.ok).length;
              toast.success(`Prize Program Published To ${published} Clubs.`);
            } else {
              toast.success(`Prize Program V${savedSetup.program_version} Published.`);
            }
          }}
        />
      )}
    </div>
  );
}
