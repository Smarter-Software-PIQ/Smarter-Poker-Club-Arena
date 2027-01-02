import { stripEmDashes, titleCase } from '../utils/titleCase';
import { isSafeAdImage, isSafeAdTarget } from '../services/AdService';
import { publicOrigin } from './appBase';
import { supabase } from './supabase';
import dailyTrivia from '../assets/smarter-poker-ads/daily-trivia.webp';
import magazine from '../assets/smarter-poker-ads/magazine.webp';
import magazineCover from '../assets/smarter-poker-ads/magazine-cover.webp';
import pokerNearMe from '../assets/smarter-poker-ads/poker-near-me.webp';
import trainingGames from '../assets/smarter-poker-ads/training-games.webp';
import bankrollManager from '../assets/smarter-poker-ads/bankroll-manager.webp';
import personalAssistant from '../assets/smarter-poker-ads/personal-assistant.webp';
import breakingNews from '../assets/smarter-poker-ads/breaking-news.webp';
import socialMedia from '../assets/smarter-poker-ads/social-media.webp';
import videoLibrary from '../assets/smarter-poker-ads/video-library.webp';
import pokerAcademy from '../assets/smarter-poker-ads/poker-academy.webp';
import preflopCharts from '../assets/smarter-poker-ads/preflop-charts.webp';
import homeGames from '../assets/smarter-poker-ads/home-games.webp';
import clubCommander from '../assets/smarter-poker-ads/club-commander.webp';
import diamondStore from '../assets/smarter-poker-ads/diamond-store.webp';

export interface SmarterPokerAdEntry {
  id: string;
  title: string;
  line: string;
  /** World Hub page, from the site root. */
  path: string;
  image: string;
  cover?: string;
  /** Its row in ad_catalog, which is what views and taps are counted against. */
  adId?: string;
  /** Uploaded by staff: the words are in the picture, so the lobby prints none. */
  whole?: boolean;
  /** This player has already used the feature, or opened its ad. */
  used?: boolean;
}

/**
 * Every ad that comes with its own picture. Which of them show is the live
 * list's choice. The picture carries the title; the lobby prints the line.
 */
export const SMARTER_POKER_ADS: readonly SmarterPokerAdEntry[] = [
  {
    id: 'daily-trivia',
    title: 'Daily Trivia',
    line: 'Test Your Poker Knowledge',
    path: '/hub/trivia/daily',
    image: dailyTrivia,
  },
  {
    id: 'magazine',
    title: 'Poker Magazine',
    line: 'Read The December Issue',
    path: '/hub/magazine/2026-12?view=reader',
    image: magazine,
    cover: magazineCover,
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
  {
    id: 'poker-academy',
    title: 'Poker Academy',
    line: 'Learn Poker Step By Step',
    path: '/hub/training/academy',
    image: pokerAcademy,
  },
  {
    id: 'preflop-charts',
    title: 'Preflop Charts',
    line: 'Know What To Play From Every Seat',
    path: '/hub/preflop-charts',
    image: preflopCharts,
  },
  {
    id: 'home-games',
    title: 'Home Games',
    line: 'Find Or Host A Game With Friends',
    path: '/hub/home-games',
    image: homeGames,
  },
  {
    id: 'club-commander',
    title: 'Club Commander',
    line: 'Run Your Own Poker Room',
    path: '/hub/commander',
    image: clubCommander,
  },
  {
    id: 'diamond-store',
    title: 'Diamond Store',
    line: 'Diamonds, VIP And Poker Gear',
    path: '/hub/diamond-store',
    image: diamondStore,
  },
];

/**
 * What shows before this device has read the live list, and when it cannot.
 * Poker Near Me alone, as Dan ordered on January 1, 2027, until further notice.
 */
export const WITHOUT_A_LIST = SMARTER_POKER_ADS.filter((ad) => ad.id === 'poker-near-me');

export const SMARTER_POKER_AD_KEY = 'ca.lobby.smarter-poker-ad';
/** Numbered: a list saved before that order still holds all fourteen, and is not read. */
export const LOBBY_ADS_KEY = 'ca.lobby.smarter-poker-ads.2';
/** "48 Tournaments In TX Today" and a headline are not shown once they are this old. */
const LIVE_LINE_MS = 3 * 60 * 60 * 1000;
/** A list this fresh is not read again. */
const REREAD_MS = 5 * 60 * 1000;

interface LobbyAdRow {
  id: string;
  key: string;
  title: string;
  words: string | null;
  line: string | null;
  path: string | null;
  image: string | null;
  issue: string | null;
  cover: string | null;
  used: boolean;
}
interface SavedAds {
  userId: string;
  at: number;
  rows: LobbyAdRow[];
}

let saved: SavedAds | null = null;
let shown: string | null = null;

function savedFor(userId: string | null): SavedAds | null {
  if (!userId) return null;
  if (!saved) {
    try {
      saved = JSON.parse(window.localStorage.getItem(LOBBY_ADS_KEY) ?? 'null') as SavedAds | null;
    } catch {
      saved = null; // Storage is off or not ours: the built-in list stands in.
    }
  }
  return saved?.userId === userId && Array.isArray(saved.rows) ? saved : null;
}

/** "Read The January Issue", or null when the period is not a month. */
function issueLine(period: string | null): string | null {
  if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return null;
  const month = new Date(`${period}-01T00:00:00Z`).toLocaleString('en-US', {
    month: 'long',
    timeZone: 'UTC',
  });
  return `Read The ${month} Issue`;
}

/**
 * The magazine opens on its articles, ready to read. The issue's plain address
 * opens the page-by-page flipbook, where a phone has to press Open Reader View.
 */
const readable = (path: string) =>
  /^\/hub\/magazine\/[^/?#]+$/.test(path) ? `${path}?view=reader` : path;

function entryFrom(row: LobbyAdRow, fresh: boolean): SmarterPokerAdEntry | null {
  const id = String(row.key)
    .replace(/^feature_/, '')
    .replace(/_/g, '-');
  const own = SMARTER_POKER_ADS.find((ad) => ad.id === id);
  const uploaded = isSafeAdImage(row.image);
  const path =
    isSafeAdTarget(row.path) && row.path.startsWith('/hub/') ? readable(row.path) : own?.path;
  const image = uploaded ? publicOrigin() + row.image : own?.image;
  if (!path || !image) return null;
  const issue = issueLine(row.issue);
  // A month that cannot be read keeps the whole built-in magazine ad.
  if (own?.id === 'magazine' && !uploaded && !issue)
    return { ...own, adId: row.id, used: row.used };
  const live = fresh && row.line ? titleCase(stripEmDashes(row.line)) : null;
  return {
    id,
    title: titleCase(row.title),
    line: issue ?? live ?? own?.line ?? titleCase(row.words ?? ''),
    path,
    image,
    cover: issue && !uploaded && row.cover?.startsWith('https://') ? row.cover : undefined,
    adId: row.id,
    whole: uploaded,
    used: row.used,
  };
}

/** Every ad this player can see, what they have not tried first. */
export function smarterPokerAdsFor(
  userId: string | null,
  now = Date.now()
): readonly SmarterPokerAdEntry[] {
  const mine = savedFor(userId);
  const fresh = mine !== null && now - mine.at < LIVE_LINE_MS;
  const ads = (mine?.rows ?? [])
    .map((row) => entryFrom(row, fresh))
    .filter((ad): ad is SmarterPokerAdEntry => ad !== null);
  if (!ads.length) return WITHOUT_A_LIST;
  return [...ads.filter((ad) => !ad.used), ...ads.filter((ad) => ad.used)];
}

/** The ids shown this round, oldest first. The last one is on screen. */
const round = () => (shown ? shown.split(',') : []);

/**
 * The first ad not shown this round. Never "the one after the last": opening an
 * ad moves it among the ones already tried, and its old neighbours were skipped.
 */
function following(userId: string | null): SmarterPokerAdEntry {
  const ads = smarterPokerAdsFor(userId);
  const seen = round();
  return (
    ads.find((ad) => !seen.includes(ad.id)) ??
    ads.find((ad) => ad.id !== seen[seen.length - 1]) ??
    ads[0]
  );
}

/** The app restarts itself for a new version. The player did not come or go. */
const RESTART_MS = 30_000;
function restartedItself(): boolean {
  const at = Number(new URLSearchParams(window.location.search).get('_cb') ?? NaN);
  return Math.abs(Date.now() - at) < RESTART_MS;
}

/** The next ad for this device: every one gets its turn before any repeats. */
export function nextSmarterPokerAd(userId: string | null = null): SmarterPokerAdEntry {
  const opening = shown === null;
  for (const store of ['localStorage', 'sessionStorage'] as const) {
    try {
      // This tab's own memory last, so it wins: an iPhone can hand a page an old shared one.
      shown = window[store].getItem(SMARTER_POKER_AD_KEY) ?? shown;
    } catch {
      /* Storage is off: this page load keeps its own place. */
    }
  }
  const held =
    opening &&
    restartedItself() &&
    smarterPokerAdsFor(userId).find((ad) => ad.id === round().pop());
  const ad = held || following(userId);
  if (!held) shown = (round().includes(ad.id) ? [ad.id] : [...round(), ad.id]).join(',');
  for (const store of ['localStorage', 'sessionStorage'] as const) {
    try {
      window[store].setItem(SMARTER_POKER_AD_KEY, shown ?? ad.id);
    } catch {
      /* As above. */
    }
  }
  return ad;
}

/** Fetches the next ad's picture now, so it is there the moment it is shown. */
export function loadFollowingAd(userId: string | null): void {
  const next = following(userId);
  for (const src of [next.image, next.cover]) if (src) new Image().src = src;
}

/** Reads the live list, keeps it for the next visit, and returns the ad on screen as it is now. */
export async function readSmarterPokerAds(
  userId: string,
  onScreen: string
): Promise<SmarterPokerAdEntry | null> {
  const mine = savedFor(userId);
  if (!mine || Date.now() - mine.at > REREAD_MS) {
    const { data, error } = await supabase.rpc('fn_lobby_ads');
    if (error) throw error;
    saved = { userId, at: Date.now(), rows: (Array.isArray(data) ? data : []) as LobbyAdRow[] };
    try {
      window.localStorage.setItem(LOBBY_ADS_KEY, JSON.stringify(saved));
    } catch {
      /* Storage is off: this page load keeps it. */
    }
  }
  return smarterPokerAdsFor(userId).find((ad) => ad.id === onScreen && ad.adId) ?? null;
}

/** Test seam: what a new page load starts with. */
export function forgetSmarterPokerAdsForTests(): void {
  saved = null;
  shown = null;
}
