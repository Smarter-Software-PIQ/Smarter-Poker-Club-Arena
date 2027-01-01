import { TrophyRoom } from '../components/member-rewards/RewardCenter';
import { useTrophyRarity } from '../components/member-rewards/wornRewardState';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
import { webAppUrl } from '../lib/appBase';
import { hasShareSheet, shareLink } from '../lib/share';
import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import AchievementBadge, { AchievementGrid } from '../components/achievements/AchievementBadge';
import { AchievementShareCard } from '../components/achievements/AchievementShareCard';
import BottomSheet from '../components/common/BottomSheet';
import ActivityHeatmap from '../components/common/ActivityHeatmap';
import { ConfettiEffect } from '../components/gamification/ConfettiEffect';
import { achievementService } from '../services/AchievementService';
import { haptic } from '../services/HapticService';
import { soundService } from '../services/SoundService';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { DailyRewardsNav } from '../components/daily-bonus/DailyRewardsNav';
import RewardsSurfaceHeader from '../components/rewards/RewardsSurfaceHeader';
import allIn from '../components/lobby/console-art/allin.webp';
import tournament from '../components/lobby/console-art/mtt.webp';
import chips from '../components/lobby/console-art/chips.webp';
import '../styles/vipRewards.css';
import './AchievementsPage.css';
import { useVisibleRead } from '../hooks/useVisibleRead';
import { useMasterBusChannel } from '../hooks/useMasterBusChannel';
import { reportError } from '../utils/errorReporter';
import { ErrorState } from '../components/common/EmptyState';
import RewardsOverlayPortal from '../components/rewards/RewardsOverlayPortal';
import { mediaUrl } from '../utils/mediaBase';

/** The platform's diamond mark (the same art the wallet and menu use). */
const DIAMOND_ICON = mediaUrl('images/diamond-icon.webp');

type SortMode = 'default' | 'rarity' | 'progress' | 'recent';
const RARITY_ORDER: Record<string, number> = {
  legendary: 0,
  epic: 1,
  rare: 2,
  common: 3,
};

/** Animated count-up hook */
function useAnimatedCount(target: number, owner: string, duration = 600) {
  const [value, setValue] = useState({ owner, count: 0 });
  const prevRef = useRef({ owner, count: 0 });
  useEffect(() => {
    const start = prevRef.current.owner === owner ? prevRef.current.count : 0;
    const diff = target - start;
    if (diff === 0) {
      setValue({ owner, count: target });
      prevRef.current = { owner, count: target };
      return;
    }
    const startTime = Date.now();
    let frame: number;
    const tick = () => {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(1, elapsed / duration);
      // ease-out quad
      const ease = 1 - (1 - progress) * (1 - progress);
      const current = Math.round(start + diff * ease);
      setValue({ owner, count: current });
      if (progress < 1) frame = requestAnimationFrame(tick);
      else prevRef.current = { owner, count: target };
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, owner, duration]);
  return value.owner === owner ? value.count : 0;
}

// ── SWR Cache ──
const ACH_CACHE_KEY = 'ach_cache_';
function getCachedAch(userId: string): Achievement[] | null {
  try {
    const raw = sessionStorage.getItem(ACH_CACHE_KEY + userId);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function setCachedAch(userId: string, data: Achievement[]) {
  try {
    sessionStorage.setItem(ACH_CACHE_KEY + userId, JSON.stringify(data));
  } catch {
    /* quota */
  }
}

type AchievementCategory = 'all' | 'poker' | 'social' | 'financial' | 'tournament';

/** One label per category, so nothing ever prints a raw lowercase enum. */
const CATEGORY_LABEL: Record<AchievementCategory, string> = {
  all: 'All',
  poker: 'Poker',
  social: 'Social',
  financial: 'Financial',
  tournament: 'Tournament',
};

const categoryArt: Record<AchievementCategory, string> = {
  all: mediaUrl('rewards/daily-v2/missionace.webp'),
  poker: allIn,
  social: mediaUrl('assets/promotions/promo-icon-refer-a-friend-v1.webp'),
  financial: chips,
  tournament,
};

const badgeArt: Record<string, string> = {
  hands_100: 'midnightdeck',
  hands_1000: 'cobaltdeck',
  hands_10000: 'bluesteeldeck',
  hands_100000: 'icedeck',
  wins_10: 'positionpin',
  wins_100: 'sapphirebutton',
  wins_1000: 'royalbutton',
  royal_flush: 'crownframe',
  straight_flush: 'rivercrest',
  quads: 'boardlayout',
  friends_5: 'reaction',
  friends_25: 'shelfgallery',
  clubs_3: 'shelfgrid',
  profit_1000: 'sessionnotes',
  profit_10000: 'diamonds',
  biggest_pot_500: 'potoddsnotes',
  tourney_win_1: 'medal',
  tourney_top3_10: 'analyst',
  tourney_played_50: 'watch',
  streak_7: 'profilepin',
  streak_30: 'honor30',
  streak_100: 'honor100',
};

function badgeImage({ id, category }: Achievement) {
  return badgeArt[id]
    ? mediaUrl(`rewards/daily-v2/${badgeArt[id]}.webp`)
    : categoryArt[category] || categoryArt.all;
}

interface Achievement {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: AchievementCategory;

  rarity: 'common' | 'rare' | 'epic' | 'legendary';
  progress: number; // 0-100
  unlocked: boolean;
  unlockedAt?: string;
  requirement: string;
  /** Diamonds the server pays once on the unlock (catalog, 2026-10-19). */
  diamondReward?: number;
  /** Diamonds the server reported crediting for THIS unlock (its notification). */
  diamondsAwarded?: number;
}

// Achievement display definitions — IDs MUST match AchievementService.ts exactly
const ACHIEVEMENTS: Omit<Achievement, 'progress' | 'unlocked' | 'unlockedAt'>[] = [
  // ── Hands Played ──
  {
    id: 'hands_100',
    name: 'Getting Started',
    description: 'Play 100 Hands Of Poker',
    icon: '♠',
    category: 'poker',
    rarity: 'common',
    requirement: 'Play 100 Hands',
  },
  {
    id: 'hands_1000',
    name: 'Regular',
    description: 'Play 1,000 Hands',
    icon: '◆',
    category: 'poker',
    rarity: 'rare',
    requirement: 'Play 1,000 Hands',
  },
  {
    id: 'hands_10000',
    name: 'Grinder',
    description: 'Play 10,000 Hands',
    icon: '▲',
    category: 'poker',
    rarity: 'epic',
    requirement: 'Play 10,000 Hands',
  },
  {
    id: 'hands_100000',
    name: 'Professional',
    description: 'Play 100,000 Hands',
    icon: '◆',
    category: 'poker',
    rarity: 'legendary',
    requirement: 'Play 100,000 Hands',
  },

  // ── Wins ──
  {
    id: 'wins_10',
    name: 'First Blood',
    description: 'Win 10 Hands',
    icon: '☆',
    category: 'poker',
    rarity: 'common',
    requirement: 'Win 10 Hands',
  },
  {
    id: 'wins_100',
    name: 'Winner',
    description: 'Win 100 Hands',
    icon: '★',
    category: 'poker',
    rarity: 'rare',
    requirement: 'Win 100 Hands',
  },
  {
    id: 'wins_1000',
    name: 'Dominator',
    description: 'Win 1,000 Hands',
    icon: '▲',
    category: 'poker',
    rarity: 'epic',
    requirement: 'Win 1,000 Hands',
  },

  // ── Special Hands ──
  {
    id: 'royal_flush',
    name: 'Royal Blood',
    description: 'Hit A Royal Flush',
    icon: '♛',
    category: 'poker',
    rarity: 'legendary',
    requirement: 'Get Royal Flush',
  },
  {
    id: 'straight_flush',
    name: 'Straight Shooter',
    description: 'Hit A Straight Flush',
    icon: '◆',
    category: 'poker',
    rarity: 'epic',
    requirement: 'Get Straight Flush',
  },
  {
    id: 'quads',
    name: 'Four Of A Kind',
    description: 'Hit Quads',
    icon: '◎',
    category: 'poker',
    rarity: 'rare',
    requirement: 'Get Quads',
  },

  // ── Social ──
  {
    id: 'friends_5',
    name: 'Social Butterfly',
    description: 'Add 5 Friends',
    icon: '◆',
    category: 'social',
    rarity: 'common',
    requirement: 'Add 5 Friends',
  },
  {
    id: 'friends_25',
    name: 'Popular',
    description: 'Add 25 Friends',
    icon: '★',
    category: 'social',
    rarity: 'rare',
    requirement: 'Add 25 Friends',
  },
  {
    id: 'clubs_3',
    name: 'Club Hopper',
    description: 'Join 3 Clubs',
    icon: '⌂',
    category: 'social',
    rarity: 'common',
    requirement: 'Join 3 Clubs',
  },

  // ── Financial ──
  {
    id: 'profit_1000',
    name: 'In The Green',
    description: 'Profit 1,000 Chips',
    icon: '▲',
    category: 'financial',
    rarity: 'rare',
    requirement: 'Profit 1K Chips',
  },
  {
    id: 'profit_10000',
    name: 'High Roller',
    description: 'Profit 10,000 Chips',
    icon: '◆',
    category: 'financial',
    rarity: 'epic',
    requirement: 'Profit 10K Chips',
  },
  {
    id: 'biggest_pot_500',
    name: 'Big Pot',
    description: 'Win A 500+ Chip Pot',
    icon: '★',
    category: 'financial',
    rarity: 'rare',
    requirement: 'Win 500+ Pot',
  },

  // ── Tournament ──
  {
    id: 'tourney_win_1',
    name: 'Champion',
    description: 'Win A Tournament',
    icon: '★',
    category: 'tournament',
    rarity: 'epic',
    requirement: 'Win Tournament',
  },
  {
    id: 'tourney_top3_10',
    name: 'Consistent',
    description: 'Finish Top 3 In 10 Tournaments',
    icon: '◆',
    category: 'tournament',
    rarity: 'rare',
    requirement: 'Top 3 X10',
  },
  {
    id: 'tourney_played_50',
    name: 'Tournament Regular',
    description: 'Play 50 Tournaments',
    icon: '◆',
    category: 'tournament',
    rarity: 'rare',
    requirement: 'Play 50 Tournaments',
  },

  // ── Streaks ──
  {
    id: 'streak_7',
    name: 'Weekly Warrior',
    description: 'Log In 7 Days In A Row',
    icon: '▲',
    category: 'social',
    rarity: 'common',
    requirement: '7-Day Streak',
  },
  {
    id: 'streak_30',
    name: 'Monthly Grinder',
    description: 'Log In 30 Days In A Row',
    icon: '▤',
    category: 'social',
    rarity: 'rare',
    requirement: '30-Day Streak',
  },
  {
    id: 'streak_100',
    name: 'Centurion',
    description: 'Log In 100 Days In A Row',
    icon: '◆',
    category: 'social',
    rarity: 'legendary',
    requirement: '100-Day Streak',
  },
];

export default function AchievementsPage() {
  useEffect(() => {
    document.title = 'Achievements | Smarter Poker';
  }, []);
  const { user } = useAuthUser();
  const trophyRarity = useTrophyRarity(Boolean(user?.id));
  const toast = useToast();
  const [category, setCategory] = usePlayerPreference<AchievementCategory>(
    'achievements:category',
    'all',
    'global'
  );
  const [storedAchievements, setAchievements] = useState<Achievement[]>([]);
  const [isLoading, setLoading] = useState(true);
  const [storedError, setLoadError] = useState<string | null>(null);
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const userId = user?.id || '';
  const scopeRef = useRef(userId);
  const syncedOwner = useRef('');
  scopeRef.current = userId;
  const achievements = useMemo(
    () => (loadedScope === userId ? storedAchievements : []),
    [loadedScope, userId, storedAchievements]
  );
  const loading = loadedScope !== userId || isLoading;
  const loadError = loadedScope === userId ? storedError : null;
  const [storedStreak, setDailyStreak] = useState<number | null>(null);
  const dailyStreak = loadedScope === userId ? storedStreak : null;

  const [storedUnlock, setNewUnlock] = useState<Achievement | null>(null);
  const newUnlock = loadedScope === userId ? storedUnlock : null;

  const [storedSharing, setSharingAchievement] = useState<Achievement | null>(null);
  const sharingAchievement = loadedScope === userId ? storedSharing : null;
  const [storedSelection, setSelectedAchievement] = useState<Achievement | null>(null);
  const selectedAchievement = loadedScope === userId ? storedSelection : null;
  const shareTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unlockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingUnlocks = useRef(new Set<string>());
  const celebratedUnlocks = useRef(new Set<string>());
  // What the server's unlock notification says it credited, by achievement.
  const unlockDiamonds = useRef(new Map<string, number>());

  // Progress before an unlock produces no notification. Observe it only while
  // this page is visible; the low-write owner feed invalidates unlocks at once.
  const loadAchievements = useVisibleRead({
    scopeKey: userId,
    enabled: Boolean(userId),
    intervalMs: 60_000,
    read: async (signal) => {
      // Once per visit. The minute-by-minute refresh only reads.
      if (syncedOwner.current !== userId) {
        syncedOwner.current = userId;
        await achievementService.syncServerRecords().catch(() => undefined);
      }
      const [userAchievements, streakResult] = await Promise.all([
        achievementService.getUserAchievements(userId, { signal }),
        supabase
          .from('profiles')
          .select('login_streak')
          .eq('id', userId)
          .abortSignal(signal)
          .maybeSingle(),
      ]);
      if (streakResult.error) throw streakResult.error;
      const streakValue = streakResult.data?.login_streak;
      const streak = streakValue === null || streakValue === undefined ? null : Number(streakValue);
      if (
        streak !== null &&
        (!['number', 'string'].includes(typeof streakValue) ||
          (typeof streakValue === 'string' && !streakValue.trim()) ||
          !Number.isFinite(streak) ||
          streak < 0)
      )
        throw new Error('Login streak was not valid');
      const allAchievements = achievementService.getAll();

      // Create a map of user progress
      const progressMap = new Map(
        userAchievements.map((ua) => [
          ua.achievementId,
          { progress: ua.progress, unlockedAt: ua.unlockedAt },
        ])
      );

      // Merge with local ACHIEVEMENTS for display
      const merged: Achievement[] = ACHIEVEMENTS.map((a) => {
        const userProgress = progressMap.get(a.id);
        const serviceAchievement = allAchievements.find((sa) => sa.id === a.id);
        const rawProgress = userProgress?.progress || 0;
        const requirement = serviceAchievement?.requirement || 100;
        // Convert absolute progress to 0-100 percentage for display
        const pct =
          requirement > 0 ? Math.min(100, Math.round((rawProgress / requirement) * 100)) : 0;
        return {
          ...a,
          progress: pct,
          unlocked: Boolean(userProgress?.unlockedAt) || rawProgress >= requirement,
          unlockedAt: userProgress?.unlockedAt,
          diamondReward: serviceAchievement?.diamondReward || 0,
        };
      });

      return { merged, streak };
    },
    onData: ({ merged, streak }) => {
      setAchievements(merged);
      setCachedAch(userId, merged);
      setDailyStreak(streak);
      setLoadError(null);
      setLoading(false);
      setLoadedScope(userId);
      // Notification rows are invalidations, not authority to award or unlock.
      // Duplicate server/client notifications celebrate this stored unlock once.
      for (const id of pendingUnlocks.current) {
        const achievement = merged.find(
          (item) => item.id === id && item.unlocked && item.unlockedAt
        );
        if (!achievement) continue;
        pendingUnlocks.current.delete(id);
        if (celebratedUnlocks.current.has(id)) continue;
        celebratedUnlocks.current.add(id);
        setNewUnlock({
          ...achievement,
          diamondsAwarded: unlockDiamonds.current.get(id) ?? 0,
        });
        if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
        unlockTimerRef.current = setTimeout(() => setNewUnlock(null), 5000);
      }
    },
    onError: (error) => {
      reportError(error, 'AchievementsPage.Failed_to_load_achievements');
      /* A failed refresh never takes the badges off the page: the last answer
         stays, the toast says it is not fresh, and the next read replaces it. */
      setLoadError(achievements.length > 0 ? null : 'Achievement Progress Could Not Be Loaded.');
      setLoading(false);
      setLoadedScope(userId);
      toast?.error('Failed to load achievements');
    },
    onReset: () => {
      const cached = userId ? getCachedAch(userId) : null;
      setAchievements(Array.isArray(cached) ? cached : []);
      setLoading(Boolean(userId) && !(Array.isArray(cached) && cached.length));
      setLoadError(null);
      setLoadedScope(userId);
      setDailyStreak(null);
      setNewUnlock(null);
      setSharingAchievement(null);
      setSelectedAchievement(null);
      if (shareTimerRef.current) clearTimeout(shareTimerRef.current);
      pendingUnlocks.current.clear();
      celebratedUnlocks.current.clear();
      unlockDiamonds.current.clear();
      if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
    },
  });

  useMasterBusChannel({
    channelName: userId ? `achievement-notifications-${userId}` : null,
    table: 'notifications',
    filter: userId ? `user_id=eq.${userId}` : null,
    event: 'INSERT',
    enabled: Boolean(userId),
    onPayload: (payload) => {
      if (scopeRef.current !== userId) return;
      const row = payload?.new;
      if (row?.user_id !== userId || row?.type !== 'achievement') return;
      const id = row.data?.achievement_id ?? row.metadata?.achievement_id;
      if (typeof id !== 'string' || !ACHIEVEMENTS.some((item) => item.id === id)) return;
      if (celebratedUnlocks.current.has(id)) return;
      const credited = Number(row.data?.diamonds_awarded);
      if (Number.isFinite(credited) && credited > 0) {
        unlockDiamonds.current.set(id, Math.floor(credited));
      }
      pendingUnlocks.current.add(id);
      loadAchievements();
    },
    onSubscriptionStatus: (status) => {
      if (status === 'SUBSCRIBED' && scopeRef.current === userId) loadAchievements();
    },
  });

  useEffect(
    () => () => {
      if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
      if (shareTimerRef.current) clearTimeout(shareTimerRef.current);
    },
    []
  );

  useEffect(
    () => masterBus.subscribeDebounced('HAND_COMPLETED', loadAchievements, 3000),
    [loadAchievements]
  );

  const [sortMode, setSortMode] = usePlayerPreference<SortMode>(
    'AchievementsPage:sortMode',
    'default'
  );

  const filteredAchievements = useMemo(() => {
    const list =
      category === 'all' ? [...achievements] : achievements.filter((a) => a.category === category);
    switch (sortMode) {
      case 'rarity':
        list.sort((a, b) => (RARITY_ORDER[a.rarity] ?? 9) - (RARITY_ORDER[b.rarity] ?? 9));
        break;
      case 'progress':
        list.sort((a, b) => b.progress - a.progress);
        break;
      case 'recent':
        list.sort((a, b) => {
          if (a.unlockedAt && b.unlockedAt)
            return new Date(b.unlockedAt).getTime() - new Date(a.unlockedAt).getTime();
          if (a.unlockedAt) return -1;
          if (b.unlockedAt) return 1;
          return b.progress - a.progress;
        });
        break;
    }
    return list;
  }, [achievements, category, sortMode]);

  const unlockedCount = achievements.filter((a) => a.unlocked).length;
  const animatedUnlocked = useAnimatedCount(unlockedCount, userId);
  const animatedTotal = useAnimatedCount(achievements.length, userId);

  // Category counts for filter chips
  const getCatCount = useCallback(
    (cat: AchievementCategory) => {
      const items = cat === 'all' ? achievements : achievements.filter((a) => a.category === cat);
      const u = items.filter((a) => a.unlocked).length;
      return `${u}/${items.length}`;
    },
    [achievements]
  );

  // Haptic + sound on unlock
  useEffect(() => {
    if (!newUnlock) return;
    haptic.success();
    // SOUND AUDIT 2026-08-19: '/sounds/unlock-chime.mp3' never existed —
    // the request 404'd silently on every unlock. Use the synth achievement
    // fanfare the rest of the app plays.
    try {
      soundService.playAchievement();
    } catch (e) {
      reportError(e, 'AchievementsPage.useEffect');
      /* no audio support */
    }
  }, [newUnlock]);

  const heatmapData = useMemo(() => {
    const days: Record<string, number> = {};
    achievements.forEach((a) => {
      if (a.unlocked && a.unlockedAt) {
        const d = new Date(a.unlockedAt).toISOString().slice(0, 10);
        days[d] = (days[d] || 0) + 1;
      }
    });
    return Object.entries(days).map(([date, count]) => ({ date, count }));
  }, [achievements]);

  const nextUp = useMemo(() => {
    return achievements
      .filter((a) => !a.unlocked && a.progress > 0)
      .sort((a, b) => b.progress - a.progress)
      .slice(0, 3);
  }, [achievements]);

  const detailRef = useFocusTrap(!!selectedAchievement, '.ach-close');
  useEffect(() => {
    if (!selectedAchievement) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedAchievement(null);
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [selectedAchievement]);

  const milestones = [
    { day: 7, unlocked: dailyStreak !== null && dailyStreak >= 7 },
    { day: 30, unlocked: dailyStreak !== null && dailyStreak >= 30 },
    { day: 100, unlocked: dailyStreak !== null && dailyStreak >= 100 },
  ];

  const hasBadges = !loading && !loadError && filteredAchievements.length > 0;

  return (
    <div className="achievements-page arena-workspace vip-rewards">
      <RewardsSurfaceHeader
        arena
        mast={{
          area: 'stats',
          emblem: <img src={mediaUrl('rewards/daily-v2/royalbutton.webp')} alt="" />,
        }}
        title="Achievement Archive"
        description="Track Your Login Streak, Check Your Progress And Share Unlocked Badges."
        steps={[
          {
            title: 'Daily Activity',
            body: 'See When You Earned Badges And Track Your Login Milestones.',
            target: '.ach-heatmap',
          },
          {
            title: 'Badge Collection',
            body: 'Select A Category And Open Any Badge To See Its Requirements.',
            target: '.ach-filter',
          },
          {
            title: 'Find A Badge',
            body: 'Sort Your Collection By Rarity, Progress Or Unlock Date.',
            target: '.ach-sort',
          },
        ]}
      />
      <DailyRewardsNav current="achievements" />
      {userId && <TrophyRoom key={userId} member={userId} revision={unlockedCount} />}
      <section className="vip-hero">
        <img src={mediaUrl('assets/promotions/promo-banner-achievements-v1.webp')} alt="" />
        <div>
          <h2>Badges Unlocked</h2>
          <strong>
            <output aria-label="Unlocked">{animatedUnlocked}</output> / {animatedTotal}
          </strong>
          <div
            className="ach-meter vip-progress"
            role="progressbar"
            aria-label="Badges Unlocked"
            aria-valuenow={unlockedCount}
            aria-valuemin={0}
            aria-valuemax={Math.max(1, achievements.length)}
          >
            <div
              className="ach-meter__fill"
              style={{
                width: `${(unlockedCount / Math.max(1, achievements.length)) * 100}%`,
              }}
            />
          </div>
        </div>
      </section>

      <section className="ach-console vip-panel">
        <h2 className="arena-section-title">
          Daily Login Streak
          <small>{dailyStreak === null ? 'Unavailable' : `${dailyStreak} Days`}</small>
        </h2>
        <div className="ach-rows">
          {milestones.map((m) => (
            <div className="ach-row vip-row" key={m.day}>
              <img
                alt=""
                src={mediaUrl(
                  `rewards/daily-v2/${m.day === 7 ? 'sapphirebutton' : 'honor' + m.day}.webp`
                )}
              />
              <span className="ach-row__label">{m.day} Days</span>
              <span className="ach-row__value" data-unlocked={m.unlocked}>
                {dailyStreak === null ? 'Unavailable' : m.unlocked ? 'Reached' : 'In Progress'}
              </span>
            </div>
          ))}
        </div>

        <div className="ach-heatmap">
          <ActivityHeatmap
            data={heatmapData}
            label="Achievement Activity"
            colorScheme="cyan"
            weeks={18}
          />
          {heatmapData.length === 0 && <p>Start Playing To Light Up Your Activity Grid!</p>}
        </div>
      </section>

      {/* ── Next up: the three closest, as rows with an engraved meter ── */}
      {nextUp.length > 0 && category === 'all' && (
        <section className="ach-console vip-panel">
          <h2 className="arena-section-title">
            Next Up
            <small>
              {unlockedCount}/{achievements.length}
            </small>
          </h2>
          {nextUp.map((achievement) => (
            <div className="ach-next vip-row" key={achievement.id}>
              <div className="ach-row ach-row--flush">
                <span className="ach-row__label">{achievement.name}</span>
                <span className="ach-row__value">{achievement.progress}%</span>
              </div>

              <div
                className="ach-meter vip-progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={achievement.progress}
                aria-label={`${achievement.name} Progress`}
              >
                <div className="ach-meter__fill" style={{ width: `${achievement.progress}%` }} />
              </div>
              <p className="ach-next__note">
                {100 - achievement.progress}% Remaining For {achievement.name}
              </p>
            </div>
          ))}
        </section>
      )}

      {/* ── The archive: filters, order, and whatever state the list is in ── */}
      <section className="ach-console vip-panel">
        <h2 className="arena-section-title">
          Your Badges
          <small>
            {unlockedCount}/{achievements.length}
          </small>
        </h2>

        <div className="ach-filter vip-tiles" role="group" aria-label="Achievement Category">
          {(Object.keys(CATEGORY_LABEL) as AchievementCategory[]).map((cat) => (
            <button
              key={cat}
              type="button"
              className="vip-tile"
              aria-pressed={category === cat}
              onClick={() => setCategory(cat)}
            >
              <img src={categoryArt[cat]} alt="" />
              <span>
                {CATEGORY_LABEL[cat]} ({getCatCount(cat)})
              </span>
            </button>
          ))}
        </div>

        <label className="ach-sort">
          <span className="ach-sort__label">Order</span>
          <select value={sortMode} onChange={(e) => setSortMode(e.target.value as SortMode)}>
            <option value="default">Default Order</option>
            <option value="rarity">Rarity</option>
            <option value="progress">Progress</option>
            <option value="recent">Recently Unlocked</option>
          </select>
        </label>

        {loading ? (
          <div className="ach-skeleton-grid">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="ach-skeleton-card" />
            ))}
          </div>
        ) : loadError ? (
          <ErrorState message={loadError} onRetry={() => void loadAchievements()} />
        ) : filteredAchievements.length === 0 ? (
          <div className="ach-empty">
            <span>
              {category === 'all'
                ? 'No Achievements Yet'
                : `No ${CATEGORY_LABEL[category]} Achievements`}
            </span>
            <p>
              {category === 'all'
                ? 'Start Playing To Unlock Your First Badge!'
                : `Play More To Unlock ${CATEGORY_LABEL[category]} Achievements.`}
            </p>
          </div>
        ) : null}
      </section>

      {hasBadges && (
        <AchievementGrid>
          {filteredAchievements.map((achievement) => (
            /* A DEFECT FIXED ON THE WAY: this was a bare clickable <div>, so a
               keyboard could never open an achievement's detail sheet. It
               reports itself as a button and answers Enter and Space now. The
               badge inside declares no handler of its own, so nothing nests. */
            <div
              key={achievement.id}
              role="button"
              tabIndex={0}
              aria-label={`Open ${achievement.name}`}
              className="ach-card-wrap vip-row"
              onClick={() => setSelectedAchievement(achievement)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedAchievement(achievement);
                }
              }}
            >
              {/* NEW badge for recently unlocked (last 24h) */}
              {achievement.unlocked &&
                achievement.unlockedAt &&
                Date.now() - new Date(achievement.unlockedAt).getTime() < 86400000 && (
                  <span className="ach-new-badge">New</span>
                )}
              <AchievementBadge
                icon={<img src={badgeImage(achievement)} alt="" loading="lazy" />}
                name={achievement.name}
                description={achievement.description}
                progress={achievement.progress}
                unlocked={achievement.unlocked}
                rarity={achievement.rarity}
                unlockedAt={achievement.unlockedAt}
                diamondReward={achievement.diamondReward}
              />
            </div>
          ))}
        </AchievementGrid>
      )}

      <RewardsOverlayPortal>
        <div className="vip-rewards ach-overlays">
          {/* Achievement Detail Bottom Sheet */}
          <BottomSheet
            isOpen={!!selectedAchievement}
            onClose={() => setSelectedAchievement(null)}
            detent="full"
          >
            {selectedAchievement && (
              <div
                className="ach-detail vip-panel"
                ref={detailRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="ach-name"
              >
                <button
                  type="button"
                  className="ach-close vip-control"
                  onClick={() => setSelectedAchievement(null)}
                >
                  Close
                </button>
                <img className="ach-detail__icon" src={badgeImage(selectedAchievement)} alt="" />
                <h2 id="ach-name" className="ach-detail__name">
                  {selectedAchievement.name}
                </h2>
                <p>{selectedAchievement.description}</p>

                <div
                  className="ach-meter vip-progress"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(selectedAchievement.progress)}
                  aria-label="Achievement Progress"
                >
                  <div
                    className="ach-meter__fill"
                    style={{ width: `${selectedAchievement.progress}%` }}
                  />
                </div>

                <div className="ach-row ach-row--flush">
                  <span className="ach-row__label">
                    {Math.round(selectedAchievement.progress)}% Complete
                  </span>
                  <span className="ach-row__value">{selectedAchievement.requirement}</span>
                </div>

                {trophyRarity?.[selectedAchievement.id] != null && (
                  <div className="ach-row ach-row--flush">
                    <span className="ach-row__label">Earned By</span>
                    <span className="ach-row__value">
                      {trophyRarity[selectedAchievement.id]}% Of Players
                    </span>
                  </div>
                )}

                {(selectedAchievement.diamondReward ?? 0) > 0 && (
                  <div className="ach-row ach-row--flush">
                    <span className="ach-row__label">Reward</span>
                    <span className="ach-row__value ach-reward">
                      <img
                        className="ach-reward__icon"
                        src={DIAMOND_ICON}
                        alt=""
                        aria-hidden="true"
                      />
                      {(selectedAchievement.diamondReward ?? 0).toLocaleString()} Diamonds
                    </span>
                  </div>
                )}

                {!selectedAchievement.unlocked && selectedAchievement.progress > 0 && (
                  <p className="ach-detail__note">
                    Almost There. {100 - Math.round(selectedAchievement.progress)}% Remaining!
                  </p>
                )}

                {selectedAchievement.unlocked ? (
                  <>
                    <p className="ach-detail__note">
                      {selectedAchievement.unlockedAt
                        ? `Unlocked On ${new Date(selectedAchievement.unlockedAt).toLocaleDateString()}`
                        : 'Unlocked'}
                    </p>

                    <button
                      type="button"
                      className="vip-control vip-active"
                      onClick={async () => {
                        const ach = selectedAchievement;
                        const sharingScope = userId;
                        const shareText = `I just unlocked "${ach.name}" on Club Arena! ${ach.description}`;
                        const outcome = await shareLink({
                          source: 'AchievementsPage.share',
                          title: `Achievement: ${ach.name}`,
                          text: shareText,
                          url: webAppUrl('achievements'),
                        });
                        if (outcome === 'copied') toast?.success('Achievement Copied To Clipboard');
                        if (outcome === 'failed') {
                          if (scopeRef.current !== sharingScope) return;
                          setSelectedAchievement(null);
                          if (shareTimerRef.current) clearTimeout(shareTimerRef.current);
                          shareTimerRef.current = setTimeout(() => {
                            if (scopeRef.current === sharingScope) setSharingAchievement(ach);
                          }, 300);
                        }
                      }}
                    >
                      {hasShareSheet() ? 'Share Achievement' : 'Copy Achievement'}
                    </button>
                  </>
                ) : (
                  <p className="ach-detail__note">Keep Playing To Unlock This Badge!</p>
                )}
              </div>
            )}
          </BottomSheet>

          {/* New Achievement Unlock Popup + Confetti */}
          <ConfettiEffect active={!!newUnlock} />
          {newUnlock && (
            <div className="unlock-popup vip-panel" role="status" aria-live="polite">
              <div className="unlock-content">
                <img className="unlock-icon" src={badgeImage(newUnlock)} alt="" />
                <span className="unlock-text">
                  <span className="unlock-label">Achievement Unlocked!</span>
                  <span className="unlock-name">{newUnlock.name}</span>
                  {(newUnlock.diamondsAwarded ?? 0) > 0 && (
                    <span className="unlock-reward">
                      <img
                        className="ach-reward__icon"
                        src={DIAMOND_ICON}
                        alt=""
                        aria-hidden="true"
                      />
                      +{(newUnlock.diamondsAwarded ?? 0).toLocaleString()} Diamonds
                    </span>
                  )}
                </span>
              </div>
              <button
                type="button"
                className="unlock-dismiss vip-control"
                aria-label="Dismiss"
                onClick={() => setNewUnlock(null)}
              >
                ✕
              </button>
            </div>
          )}
          {/* Achievement Share Card Modal */}
          {sharingAchievement && (
            <AchievementShareCard
              icon={sharingAchievement.icon}
              iconArt={badgeImage(sharingAchievement)}
              name={sharingAchievement.name}
              description={sharingAchievement.description}
              rarity={sharingAchievement.rarity}
              unlockedAt={sharingAchievement.unlockedAt}
              onClose={() => setSharingAchievement(null)}
            />
          )}
        </div>
      </RewardsOverlayPortal>
    </div>
  );
}
