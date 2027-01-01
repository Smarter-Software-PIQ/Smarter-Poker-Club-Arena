import { supabase } from './supabase';
import dailyTrivia from '../assets/smarter-poker-ads/daily-trivia.webp';
import magazine from '../assets/smarter-poker-ads/magazine.webp';
import magazineLater from '../assets/smarter-poker-ads/magazine-later.webp';
import pokerNearMe from '../assets/smarter-poker-ads/poker-near-me.webp';
import trainingGames from '../assets/smarter-poker-ads/training-games.webp';
import bankrollManager from '../assets/smarter-poker-ads/bankroll-manager.webp';
import personalAssistant from '../assets/smarter-poker-ads/personal-assistant.webp';
import breakingNews from '../assets/smarter-poker-ads/breaking-news.webp';
import socialMedia from '../assets/smarter-poker-ads/social-media.webp';
import videoLibrary from '../assets/smarter-poker-ads/video-library.webp';

export interface SmarterPokerAdEntry {
  id: string;
  title: string;
  line: string;
  /** World Hub page, from the site root. */
  path: string;
  image: string;
}

/** In the order they are shown. The words are also in the picture: art-source/smarter-poker-ads. */
export const SMARTER_POKER_ADS: readonly SmarterPokerAdEntry[] = [
  {
    id: 'daily-trivia',
    title: 'Daily Trivia',
    line: 'Test Your Poker Knowledge',
    path: '/hub/trivia/daily',
    image: dailyTrivia,
  },
  {
    // The picture shows this issue's cover. A later issue is read live: readLaterIssue.
    id: 'magazine',
    title: 'Poker Magazine',
    line: 'Read The December Issue',
    path: '/hub/magazine/2026-12',
    image: magazine,
  },
  {
    id: 'poker-near-me',
    title: 'Poker Near Me',
    line: 'Find Live Games And Events',
    path: '/hub/poker-near-me/lobby',
    image: pokerNearMe,
  },
  {
    id: 'training-games',
    title: 'Training Games',
    line: 'Sharpen Every Part Of Your Game',
    path: '/hub/training',
    image: trainingGames,
  },
  {
    id: 'bankroll-manager',
    title: 'Bankroll Manager',
    line: 'Track Every Session And Result',
    path: '/hub/bankroll-manager',
    image: bankrollManager,
  },
  {
    id: 'personal-assistant',
    title: 'Personal Assistant',
    line: 'Watches You Play And Finds Your Leaks',
    path: '/hub/personal-assistant',
    image: personalAssistant,
  },
  {
    id: 'breaking-news',
    title: 'Breaking News',
    line: 'Follow The Poker World',
    path: '/hub/news',
    image: breakingNews,
  },
  {
    id: 'social-media',
    title: 'Social Media',
    line: 'Connect With Poker Players',
    path: '/hub/social-media',
    image: socialMedia,
  },
  {
    id: 'video-library',
    title: 'Video Library',
    line: 'Watch Strategy And Big Hands',
    path: '/hub/video-library',
    image: videoLibrary,
  },
];

export const SMARTER_POKER_AD_KEY = 'ca.lobby.smarter-poker-ad';
let shown: string | null = null;

/** The app restarts itself for a new version. The player did not come or go. */
const RESTART_MS = 30_000;
function restartedItself(): boolean {
  const at = Number(new URLSearchParams(window.location.search).get('_cb') ?? NaN);
  return Math.abs(Date.now() - at) < RESTART_MS;
}

/** The ad after the last one this device showed, so each gets its turn. */
export function nextSmarterPokerAd(): SmarterPokerAdEntry {
  const opening = shown === null;
  for (const store of ['localStorage', 'sessionStorage'] as const) {
    try {
      // This tab's own memory last, so it wins: an iPhone can hand a page an old shared one.
      shown = window[store].getItem(SMARTER_POKER_AD_KEY) ?? shown;
    } catch {
      /* Storage is off: this page load keeps its own place. */
    }
  }
  const held = opening && restartedItself() && SMARTER_POKER_ADS.find((ad) => ad.id === shown);
  const at = SMARTER_POKER_ADS.findIndex((ad) => ad.id === shown);
  const ad = held || SMARTER_POKER_ADS[(at + 1) % SMARTER_POKER_ADS.length];
  shown = ad.id;
  for (const store of ['localStorage', 'sessionStorage'] as const) {
    try {
      window[store].setItem(SMARTER_POKER_AD_KEY, ad.id);
    } catch {
      /* As above. */
    }
  }
  return ad;
}

/** The issue painted into the magazine picture. */
const PAINTED_ISSUE = '2026-12';

export interface LaterIssue {
  line: string;
  path: string;
  cover: string | null;
  /** The same picture with room for this issue's own line and cover. */
  image: string;
}

/** The newest published magazine issue, or null while the painted one is still it. */
export async function readLaterIssue(): Promise<LaterIssue | null> {
  const { data, error } = await supabase
    .from('magazine_issues')
    .select('slug,issue_period,cover_image_url')
    .eq('status', 'published')
    .order('issue_period', { ascending: false })
    .limit(1)
    .maybeSingle();
  const period = String(data?.issue_period ?? '');
  // Not read, or not a month: the painted issue stays, and its link still opens.
  if (error || !data?.slug || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period) || period <= PAINTED_ISSUE)
    return null;
  const month = new Date(`${period}-01T00:00:00Z`).toLocaleString('en-US', {
    month: 'long',
    timeZone: 'UTC',
  });
  const cover = String(data.cover_image_url ?? '');
  return {
    line: `Read The ${month} Issue`,
    path: `/hub/magazine/${encodeURIComponent(data.slug)}`,
    cover: cover.startsWith('https://') ? cover : null,
    image: magazineLater,
  };
}

/** Test seam: what a new page load starts with. */
export function forgetSmarterPokerAdsForTests(): void {
  shown = null;
}
