/**
 * Kings Club Micro Tasks read the World Hub Earn Diamonds feed.
 *
 * GET /api/offerwall/feed authenticates the signed-in player from the
 * Authorization Bearer JWT (World Hub pages/api/offerwall/feed.js). Identity
 * is never taken from a query id. The same-origin fetch also sends cookies.
 *
 * Starting an offer stays inside Kings Club on smarter.poker:
 * - First-party paths (/hub/player-survey) navigate internally,
 * - App Store / Play Store installs hand off cleanly through /api/offerwall/launch -> /api/offerwall/out
 *   while keeping the Kings Club In-Progress checklist modal open underneath,
 * - Web & survey partner tasks open inside Kings Club's sandboxed in-place modal drawer.
 */

import { supabase } from './supabase';
import { reportError } from '../utils/errorReporter';

export const EARN_DIAMONDS_FEED_PATH = '/api/offerwall/feed';
export const OFFERWALL_OUT_PATH = '/api/offerwall/out';
export const OFFERWALL_LAUNCH_PATH = '/api/offerwall/launch';
export const OFFERWALL_MISSING_CLAIM_PATH = '/api/offerwall/missing-claim';
export const OFFERWALL_ACTIVITY_PATH = '/api/offerwall/activity';
export const OFFERWALL_RATE_PATH = '/api/offerwall/rate';
export const PLAYER_SURVEY_PATH = '/hub/player-survey';
export const EARN_DIAMONDS_PAGE_PATH = '/hub/smarter-rewards';
export const MICRO_TASK_PAGE_SIZE = 48;

const STORE_HTTPS_HOSTS = new Set(['apps.apple.com', 'itunes.apple.com', 'play.google.com']);
const APPLE_STORE_HOSTS = new Set(['apps.apple.com', 'itunes.apple.com']);
const INTERNAL_HOSTS = new Set(['smarter.poker', 'www.smarter.poker']);
const FEATURED_SURVEY_TITLE = /smarter\.?poker\s+player\s+survey/i;
const LOCAL_STARTED_STORAGE_PREFIX = 'smarter_kings_started_micro_tasks:';
const LOCAL_SAVED_STORAGE_PREFIX = 'sp_micro_tasks_saved_';
const LOCAL_COMPLETED_SNAPSHOT_PREFIX = 'sp_micro_tasks_completed_snapshot_';
const MISSING_CLAIM_WAIT_MS = 24 * 60 * 60 * 1000;
const FAST_CREDIT_MAX_MINUTES = 15;

export type MicroTaskCategoryId =
  | 'all'
  | 'surveys'
  | 'games'
  | 'app-installs'
  | 'videos'
  | 'signups'
  | 'shopping'
  | 'quizzes'
  | 'other';

export type MicroTaskOfferCategory = Exclude<MicroTaskCategoryId, 'all'>;

export type MicroTaskSortId =
  | 'reward_desc'
  | 'reward_asc'
  | 'time_asc'
  | 'time_desc'
  | 'rating_desc'
  | 'rate'
  | 'likelihood'
  | 'recommended'
  | 'for_you';

export type MicroTaskDeviceFilterId = 'all' | 'my_device' | 'ios' | 'android' | 'web' | 'desktop';

export type MicroTaskTimeFilterId = 'any' | 'under_5' | '5_15' | '15_30' | '30_plus';

export type MicroTaskStatusTab = 'available' | 'in_progress' | 'completed';

export type MicroTaskViewMode = 'cards' | 'compact';

const CATEGORY_LABELS: Record<string, string> = {
  surveys: 'Surveys',
  games: 'Games',
  'app-installs': 'App Installs',
  videos: 'Videos',
  signups: 'Sign-Ups',
  shopping: 'Shopping/Cashback',
  quizzes: 'Quizzes',
  other: 'Other',
};

const PARTNER_LABELS: Record<string, string> = {
  smarterpoker: 'Smarter.Poker',
  smarter: 'Smarter.Poker',
  offerwallgg: 'Offerwall.GG',
  admantum: 'AdMantum',
  offery: 'Offery',
  ogads: 'OGAds',
  gemiad: 'GemiAd',
  mylead: 'MyLead',
  rewardtym: 'RewardTym',
  rapidoreach: 'RapidoReach',
  bitlabs: 'BitLabs',
  cpx: 'CPX Research',
  inbrain: 'InBrain',
};

export const MICRO_TASK_SORT_OPTIONS: readonly { id: MicroTaskSortId; label: string }[] = [
  { id: 'reward_desc', label: 'Earn: High To Low' },
  { id: 'reward_asc', label: 'Earn: Low To High' },
  { id: 'time_asc', label: 'Time Needed: Low To High' },
  { id: 'time_desc', label: 'Time Needed: High To Low' },
  { id: 'rating_desc', label: 'Highest Rated' },
  { id: 'rate', label: 'Best Diamonds / Min' },
  { id: 'likelihood', label: 'Highest Success Rate' },
  { id: 'recommended', label: 'Matched For You' },
  { id: 'for_you', label: 'For You' },
] as const;

export const MICRO_TASK_CATEGORIES: readonly { id: MicroTaskCategoryId; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'surveys', label: 'Surveys' },
  { id: 'games', label: 'Games' },
  { id: 'app-installs', label: 'App Installs' },
  { id: 'videos', label: 'Videos' },
  { id: 'signups', label: 'Sign-Ups' },
  { id: 'shopping', label: 'Shopping/Cashback' },
  { id: 'quizzes', label: 'Quizzes' },
  { id: 'other', label: 'Other' },
] as const;

export type MicroTaskQuickFilterId = 'quick_wins' | 'high_payout' | 'top_rated' | 'saved';

export const MICRO_TASK_QUICK_FILTER_OPTIONS: readonly {
  id: MicroTaskQuickFilterId;
  label: string;
}[] = [
  { id: 'quick_wins', label: 'Quick Wins < 5 Min' },
  { id: 'high_payout', label: '1,000+ Diamonds' },
  { id: 'top_rated', label: 'Top Rated 4.5+' },
  { id: 'saved', label: 'Saved' },
] as const;

export const MICRO_TASK_DEVICE_OPTIONS: readonly {
  id: MicroTaskDeviceFilterId;
  label: string;
}[] = [
  { id: 'my_device', label: 'My Device' },
  { id: 'all', label: 'All Devices' },
  { id: 'ios', label: 'IOS' },
  { id: 'android', label: 'Android' },
  { id: 'web', label: 'Web' },
] as const;

export const MICRO_TASK_TIME_OPTIONS: readonly {
  id: MicroTaskTimeFilterId;
  label: string;
}[] = [
  { id: 'any', label: 'Any Time' },
  { id: 'under_5', label: 'Under 5 Min' },
  { id: '5_15', label: '5-15 Min' },
  { id: '15_30', label: '15-30 Min' },
  { id: '30_plus', label: '30+ Min' },
] as const;

export type EarnMilestone = {
  id?: string;
  title: string;
  payoutDiamonds: number;
  paid?: boolean;
};

export type EarnFeedStreak = {
  currentDays: number;
  bestDays: number;
  activeToday: boolean;
};

export type EarnFeedReferralProgress = {
  completedCount: number;
  pendingCount: number;
  chipsEarned: number;
  totalReferrals: number;
};

export type EarnOffer = {
  id: string;
  provider: string;
  title: string;
  /** Short, for the card. */
  description: string;
  /** Everything the partner says, terms included, for the open task. */
  details?: string;
  /** The feed's signature over this offer's reward, handed back when it starts. */
  listingProof?: string;
  image: string;
  partnerImage?: string;
  category: MicroTaskOfferCategory;
  categoryLabel: string;
  payoutDiamonds: number;
  /** Null when no partner said how long it takes. Never a guess. */
  estimatedMinutes: number | null;
  typicalCreditMinutes?: number | null;
  fastCredit?: boolean;
  devices: string[];
  /** The average of real player ratings, or null while nobody has rated it. */
  rating: number | null;
  ratingCount: number;
  userRating?: number | null;
  conversion: number | null;
  recommended: boolean;
  /** Real partner-reported flags from /api/offerwall/feed; never invented client-side. */
  payoutBoosted?: boolean;
  endingSoon?: boolean;
  previouslyInstalled?: boolean;
  eligibilityPills?: string[];
  clickId?: string;
  milestones: EarnMilestone[];
  paidMilestones?: string[];
  clickUrl: string;
  startUrl: string;
  kind: 'offer' | 'wall';
  featured: boolean;
  repeatable: boolean;
  completed: boolean;
  blocked: boolean;
};

export type EarnCompletedOffer = {
  id: string;
  provider: string;
  title: string;
  payoutDiamonds: number;
  completedAt: string;
  status: string;
  category: MicroTaskOfferCategory;
  categoryLabel: string;
  image: string;
};

export type EarnInProgressOffer = {
  id: string;
  offerId: string;
  provider: string;
  title: string;
  payoutDiamonds: number;
  /** Null when no partner said how long it takes. Never a guess. */
  estimatedMinutes: number | null;
  typicalCreditMinutes?: number | null;
  category: MicroTaskOfferCategory;
  categoryLabel: string;
  startedAt: string;
  claimEligibleAt?: string;
  canClaimMissing: boolean;
  claimSubmitted: boolean;
  image: string;
  clickUrl: string;
  startUrl: string;
  milestones: EarnMilestone[];
  paidMilestones?: string[];
};

export type EarnFeedStatus = 'loading' | 'ready' | 'empty' | 'signed_out' | 'error';

export type EarnFeedState = {
  status: EarnFeedStatus;
  offers: EarnOffer[];
  inProgressOffers: EarnInProgressOffer[];
  completedOffers: EarnCompletedOffer[];
  streak?: EarnFeedStreak | null;
  referralProgress?: EarnFeedReferralProgress | null;
  error: string;
};

export type MicroTaskFilter = {
  sortBy?: MicroTaskSortId | 'reward' | 'fastest' | 'success' | string;
  category?: MicroTaskCategoryId | string;
  device?: MicroTaskDeviceFilterId | string;
  timeBucket?: MicroTaskTimeFilterId | string;
  partner?: string;
  query?: string;
  userAgent?: string;
  quickFilters?: readonly MicroTaskQuickFilterId[];
  savedIds?: ReadonlySet<string> | readonly string[];
};

export type PartnerLaunchOutcome =
  | { mode: 'internal'; path: string }
  | { mode: 'store'; storeOutPath: string; storeUrl: string }
  | { mode: 'frame'; frameUrl: string }
  | { mode: 'blocked'; fallbackPath: string }
  | { mode: 'refused'; error: string };

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

export function normalizeMicroTaskCategory(rawCategory: unknown): MicroTaskOfferCategory {
  const key = text(rawCategory)
    .toLowerCase()
    .replace(/[_\s]+/g, '-');
  if (key === 'survey' || key === 'surveys') return 'surveys';
  if (key === 'game' || key === 'games') return 'games';
  if (
    key === 'app-install' ||
    key === 'app-installs' ||
    key === 'install' ||
    key === 'installs' ||
    key === 'app' ||
    key === 'apps'
  ) {
    return 'app-installs';
  }
  if (key === 'video' || key === 'videos') return 'videos';
  if (
    key === 'signup' ||
    key === 'signups' ||
    key === 'sign-up' ||
    key === 'sign-ups' ||
    key === 'trial' ||
    key === 'trials'
  ) {
    return 'signups';
  }
  if (
    key === 'shopping' ||
    key === 'shop' ||
    key === 'cashback' ||
    key === 'shopping-cashback' ||
    key === 'shopping/cashback'
  ) {
    return 'shopping';
  }
  if (key === 'quiz' || key === 'quizzes') return 'quizzes';
  return 'other';
}

export function categoryLabel(category: string): string {
  const rawKey = text(category).toLowerCase();
  if (CATEGORY_LABELS[rawKey]) return CATEGORY_LABELS[rawKey];
  const canonical = normalizeMicroTaskCategory(category);
  return CATEGORY_LABELS[canonical] || 'Other';
}

export function partnerLabel(provider: string): string {
  const key = text(provider).toLowerCase();
  if (!key) return 'Partner';
  if (PARTNER_LABELS[key]) return PARTNER_LABELS[key];
  return key.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** The minutes a partner reported, or null. An unknown time is shown as nothing. */
export function reportedMicroTaskMinutes(explicitMinutes?: unknown): number | null {
  const parsed = finiteNumber(explicitMinutes);
  return parsed !== null && parsed > 0 ? Math.max(1, Math.round(parsed)) : null;
}

/** "Surveys · 12 Min", or just "Surveys" when nobody said how long it takes. */
export function microTaskTimeLine(
  offer: Pick<EarnOffer, 'categoryLabel' | 'estimatedMinutes'>
): string {
  return offer.estimatedMinutes === null
    ? offer.categoryLabel
    : `${offer.categoryLabel} · ${offer.estimatedMinutes.toLocaleString('en-US')} Min`;
}

/**
 * Derive responsive 600w/1200w WebP srcSet for first-party micro-task art.
 */
export function microTaskImageSrcSet(imageUrl: string): string | undefined {
  const value = text(imageUrl);
  if (!value) return undefined;
  const match = value.match(
    /^((?:https?:\/\/(?:www\.)?smarter\.poker)?\/images\/micro-tasks\/[^/?#@]+?)(?:@600)?\.webp(\?[^#]*)?$/i
  );
  if (!match) return undefined;
  const base = match[1];
  const query = match[2] ?? '';
  return `${base}@600.webp${query} 600w, ${base}.webp${query} 1200w`;
}

export function isFeaturedPlayerSurvey(offer: {
  featured?: unknown;
  provider?: unknown;
  title?: unknown;
  category?: unknown;
  kind?: unknown;
}): boolean {
  if (offer.featured === true) return true;
  const provider = text(offer.provider).toLowerCase();
  if (
    provider === 'smarterpoker' ||
    provider === 'smarter' ||
    provider === 'player-survey' ||
    provider === 'smarter-survey'
  ) {
    return true;
  }
  return FEATURED_SURVEY_TITLE.test(text(offer.title));
}

export function offerIsBlocked(raw: Record<string, unknown>): boolean {
  if (raw.blocked === true || raw.blocked === 'true' || raw.blocked === 1) return true;
  const status = text(raw.status).toLowerCase();
  return status === 'blocked' || status === 'rejected' || status === 'hidden';
}

export function offerIsCompleted(raw: Record<string, unknown>): boolean {
  if (raw.completed === true || raw.completed === 'true' || raw.done === true) return true;
  const status = text(raw.status).toLowerCase();
  return status === 'completed' || status === 'credited' || status === 'complete';
}

export function allowedStoreUrl(raw: string): string | null {
  if (!raw || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const protocol = url.protocol.toLowerCase();
  if (protocol === 'https:') {
    if (!STORE_HTTPS_HOSTS.has(url.hostname.toLowerCase())) return null;
    return url.toString();
  }
  if (protocol === 'market:') return url.toString();
  if (protocol === 'itms-apps:') {
    const host = url.hostname.toLowerCase();
    if (host && !APPLE_STORE_HOSTS.has(host)) return null;
    return url.toString();
  }
  return null;
}

function sameOriginPath(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try {
    const url = new URL(value, 'https://smarter.poker');
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!INTERNAL_HOSTS.has(url.hostname.toLowerCase())) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

/**
 * Direct navigation path ONLY for internal Smarter.Poker tasks (like /hub/player-survey)
 * or direct App Store / Play Store links (/api/offerwall/out).
 * Partner web/survey offers return null so Kings Club opens them in-place inside its
 * own modal drawer instead of bouncing the player away to /hub/smarter-rewards.
 */
export function microTaskStartPath(
  offer: Pick<EarnOffer, 'clickUrl' | 'startUrl' | 'featured' | 'title' | 'provider'>
): string | null {
  const candidates = [offer.startUrl, offer.clickUrl];
  for (const candidate of candidates) {
    const internal = sameOriginPath(candidate);
    if (internal) return internal;
  }
  if (isFeaturedPlayerSurvey(offer)) return PLAYER_SURVEY_PATH;
  for (const candidate of candidates) {
    const store = allowedStoreUrl(candidate);
    if (store) return `${OFFERWALL_OUT_PATH}?u=${encodeURIComponent(store)}`;
  }
  return null;
}

export function buildOfferLaunchPath(
  offer: Pick<EarnOffer, 'id' | 'provider' | 'clickUrl' | 'startUrl'>
): string {
  const target = text(offer.clickUrl || offer.startUrl);
  const params = new URLSearchParams({
    provider: text(offer.provider),
    offerId: text(offer.id),
    u: target,
    mode: 'json',
  });
  return `${OFFERWALL_LAUNCH_PATH}?${params.toString()}`;
}

export function buildFrameBlockedFallbackPath(offer: Pick<EarnOffer, 'id'>): string {
  return `${EARN_DIAMONDS_PAGE_PATH}?offer=${encodeURIComponent(text(offer.id))}`;
}

function readStartUrl(raw: Record<string, unknown>): string {
  return text(raw.startUrl || raw.start_url || raw.href || raw.path || raw.route || raw.clickUrl);
}

function normalizeDevices(raw: Record<string, unknown>): string[] {
  const values: string[] = [];
  const sources = [raw.devices, raw.device, raw.platforms, raw.platform, raw.os];
  for (const src of sources) {
    if (Array.isArray(src)) {
      for (const item of src) {
        const token = text(item).toLowerCase();
        if (token) values.push(token);
      }
    } else if (typeof src === 'string') {
      for (const part of src.split(/[,|/\s]+/)) {
        const token = part.trim().toLowerCase();
        if (token) values.push(token);
      }
    }
  }
  const normalized = new Set<string>();
  for (const item of values) {
    if (item === 'all' || item === 'any' || item === 'web') continue;
    if (
      item === 'ios' ||
      item === 'iphone' ||
      item === 'ipad' ||
      item === 'ipod' ||
      item === 'apple'
    ) {
      normalized.add('ios');
    } else if (item === 'android' || item === 'apk') {
      normalized.add('android');
    } else if (
      item === 'desktop' ||
      item === 'pc' ||
      item === 'mac' ||
      item === 'macos' ||
      item === 'windows' ||
      item === 'linux'
    ) {
      normalized.add('web');
    } else {
      normalized.add(item);
    }
  }
  return [...normalized];
}

function normalizeConversion(value: unknown): number | null {
  const num = finiteNumber(value);
  if (num === null || num < 0) return null;
  if (num > 1 && num <= 100) return num / 100;
  if (num <= 1) return num;
  return null;
}

function normalizeRating(value: unknown): number | null {
  const num = finiteNumber(value);
  if (num === null || num <= 0 || num > 5) return null;
  return Math.round(num * 100) / 100;
}

function normalizeMilestones(raw: Record<string, unknown>): EarnMilestone[] {
  const source = raw.milestones ?? raw.events ?? raw.goals ?? raw.steps;
  const out: EarnMilestone[] = [];
  for (const entry of asList(source)) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const title = text(item.title || item.name || item.label || item.description);
    if (!title) continue;
    const diamonds = finiteNumber(
      item.payoutDiamonds ?? item.diamonds ?? item.reward ?? item.points
    );
    const payoutDiamonds = diamonds === null ? 0 : Math.max(0, Math.floor(diamonds));
    const id = text(item.id || item.eventId || item.event_id);
    const status = text(item.status).toLowerCase();
    const paid =
      item.paid === true ||
      item.completed === true ||
      item.credited === true ||
      status === 'paid' ||
      status === 'credited';
    out.push({
      ...(id ? { id } : {}),
      title,
      payoutDiamonds,
      ...(paid ? { paid: true } : {}),
    });
  }
  return out;
}

function normalizePaidMilestones(raw: Record<string, unknown>): string[] {
  const source = raw.paidMilestones ?? raw.paid_milestones;
  const out: string[] = [];
  for (const entry of asList(source)) {
    const token = text(entry);
    if (token && !out.includes(token)) out.push(token);
  }
  return out;
}

export function isFastCreditOffer(
  offer: Pick<EarnOffer, 'fastCredit' | 'typicalCreditMinutes'>
): boolean {
  if (offer.fastCredit === true) return true;
  const mins = offer.typicalCreditMinutes;
  return (
    typeof mins === 'number' && Number.isFinite(mins) && mins > 0 && mins <= FAST_CREDIT_MAX_MINUTES
  );
}

export function isMilestonePaid(
  milestone: EarnMilestone,
  paidMilestones?: readonly string[]
): boolean {
  if (milestone.paid === true) return true;
  if (!paidMilestones || paidMilestones.length === 0) return false;
  if (milestone.id && paidMilestones.includes(milestone.id)) return true;
  return paidMilestones.includes(milestone.title);
}

/** Time filters and sorts earn their place once partners state times: a tenth of the tasks. */
export function timesAreStated(offers: readonly EarnOffer[]): boolean {
  const timed = offers.filter((offer) => !offer.featured && offer.estimatedMinutes !== null).length;
  return timed > 0 && timed * 10 >= offers.length;
}

/**
 * Deterministic adjacent-card hero art de-duplication (pure FNV-1a hashing).
 * Ensures no two consecutive cards share the exact same hero image URL when
 * alternate category/pool art variants exist.
 */
export function dedupeAdjacentOfferArt(offers: readonly EarnOffer[]): EarnOffer[] {
  if (offers.length <= 1) return [...offers];

  const feedPoolByCategory = new Map<MicroTaskOfferCategory, string[]>();
  for (const offer of offers) {
    const img = text(offer.image);
    if (!img) continue;
    const list = feedPoolByCategory.get(offer.category) ?? [];
    if (!list.includes(img)) list.push(img);
    feedPoolByCategory.set(offer.category, list);
  }

  const out: EarnOffer[] = [];
  for (let i = 0; i < offers.length; i += 1) {
    const offer = offers[i];
    const currentImage = text(offer.image);
    const prevImage = i > 0 ? text(out[i - 1]?.image) : '';
    const nextImage = i + 1 < offers.length ? text(offers[i + 1]?.image) : '';

    if (!currentImage || !prevImage || currentImage !== prevImage) {
      out.push(offer);
      continue;
    }

    const candidates: string[] = [];
    const addCandidate = (url: string) => {
      const clean = text(url);
      if (clean && clean !== prevImage && !candidates.includes(clean)) {
        candidates.push(clean);
      }
    };

    if (offer.partnerImage) addCandidate(offer.partnerImage);
    for (const poolImg of feedPoolByCategory.get(offer.category) ?? []) {
      addCandidate(poolImg);
    }

    // Only pictures the feed itself sent. A file name written here is a guess
    // about another repository's folder, and the guess drew broken cards.
    if (candidates.length === 0) {
      for (const pool of feedPoolByCategory.values()) for (const img of pool) addCandidate(img);
    }

    if (candidates.length === 0) {
      out.push(offer);
      continue;
    }

    const preferred = candidates.filter((url) => url !== nextImage);
    const pool = preferred.length > 0 ? preferred : candidates;
    const picked = pool[fnv1a32(`${offer.id}:${i}`) % pool.length];
    out.push({ ...offer, image: picked });
  }
  return out;
}

const TRACKING_SUFFIX_RE =
  /(?:\s*[-–—|]\s*(?:android|ios|iphone|ipad|desktop|web|mobile|cpi|cpa|cpe|cpl|us|usa|uk|ca|au|global|tier\s*\d+|incent|non[\s-]?incent|free|v\d+))+$/i;
const PAREN_NOISE_RE =
  /\s*\((?:android|ios|iphone|ipad|cpi|cpa|cpe|us|usa|incent|desktop|mobile)(?:[^)]{0,24})\)\s*$/i;

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function cleanMicroTaskTitle(rawTitle: string): string {
  let title = rawTitle
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!title) return 'Micro Task';
  for (let pass = 0; pass < 3; pass += 1) {
    const next = title.replace(PAREN_NOISE_RE, '').replace(TRACKING_SUFFIX_RE, '').trim();
    if (!next || next === title) break;
    title = next;
  }
  return title || rawTitle.trim();
}

/**
 * Stars come from players or not at all. The feed counts real player ratings in
 * `playerRatingsCount`; a rating without that count is not a player's rating.
 */
export function realPlayerRating(raw: Record<string, unknown>): {
  rating: number | null;
  ratingCount: number;
} {
  const count = Math.floor(finiteNumber(raw.playerRatingsCount) ?? 0);
  const average = normalizeRating(raw.rating);
  return count > 0 && average !== null
    ? { rating: Math.round(average * 10) / 10, ratingCount: count }
    : { rating: null, ratingCount: 0 };
}

export function describeMicroTaskFallback(params: {
  title: string;
  description: string;
  category: MicroTaskOfferCategory;
  payoutDiamonds: number;
  /** Null when no partner said how long it takes. Never a guess. */
  estimatedMinutes: number | null;
  milestones: EarnMilestone[];
  featured: boolean;
}): string {
  if (params.featured) {
    // The server states the survey's length, so this names none.
    return (
      params.description ||
      'Answer our poker player profile survey to earn 1,000 Diamonds, unlock tailored tasks, and earn 10 bonus chips per verified friend referral.'
    );
  }
  const rawDesc = params.description
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    rawDesc.length >= 24 &&
    rawDesc.toLowerCase() !== params.title.toLowerCase() &&
    !/^https?:\/\//i.test(rawDesc)
  ) {
    return rawDesc.length > 150 ? `${rawDesc.slice(0, 147).trimEnd()}...` : rawDesc;
  }
  const reward = `${params.payoutDiamonds.toLocaleString('en-US')} Diamonds`;
  const takes = params.estimatedMinutes === null ? '' : ` (~${params.estimatedMinutes} min)`;
  if (params.milestones.length >= 2) {
    const firstStep = params.milestones[0]?.title?.trim();
    return firstStep
      ? `Complete ${params.milestones.length} tracked milestones in ${params.title} (starting with "${firstStep}") to earn up to ${reward}.`
      : `Play ${params.title} and complete ${params.milestones.length} in-app milestones to earn up to ${reward}.`;
  }
  switch (params.category) {
    case 'surveys':
      return `Share your feedback in this survey${takes} to earn ${reward}.`;
    case 'games':
      return `Install and play ${params.title} to reach the listed game goals and earn ${reward}.`;
    case 'app-installs':
      return `Download, install, and open ${params.title} on your device to verify and earn ${reward}.`;
    case 'videos':
      return `Watch the featured clip in ${params.title} through to completion${takes} to earn ${reward}.`;
    case 'signups':
      return `Create a free account and complete the quick registration steps on ${params.title} to earn ${reward}.`;
    case 'shopping':
      return `Complete the shopping or cashback offer on ${params.title}${takes} to earn ${reward}.`;
    case 'quizzes':
      return `Complete the interactive quiz in ${params.title}${takes} to earn ${reward}.`;
    default:
      return `Complete the listed micro-task steps in ${params.title}${takes} to earn ${reward}.`;
  }
}

function flag(value: unknown): boolean {
  return value === true || value === 1 || value === 'true' || value === '1';
}

function normalizeEligibilityPills(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const pills: string[] = [];
  for (const item of value) {
    const label = text(item).replace(/\s+/g, ' ').slice(0, 40);
    const key = label.toLowerCase();
    if (!label || seen.has(key)) continue;
    seen.add(key);
    pills.push(label);
    if (pills.length >= 6) break;
  }
  return pills;
}

/** Eligibility checklist for the detail modal: feed-supplied pills plus facts parsed from the offer text. */
export function parseEligibilityChecklist(
  offer: Pick<
    EarnOffer,
    'title' | 'description' | 'devices' | 'eligibilityPills' | 'previouslyInstalled'
  >,
  userAgent?: string
): string[] {
  const out: string[] = [];
  const add = (label: string) => {
    if (!out.some((existing) => existing.toLowerCase() === label.toLowerCase())) out.push(label);
  };
  for (const pill of offer.eligibilityPills ?? []) add(pill);
  const blob = `${offer.title} ${offer.description}`.toLowerCase();
  if (
    /new (users?|players?|customers?|accounts?)( only)?|never (used|installed|signed)/.test(blob)
  ) {
    add('New Users Only');
  }
  if (/first[- ]time|first install|fresh install/.test(blob)) add('First-Time Install');
  if (offer.devices.length > 0) {
    const target = detectCurrentDevice(userAgent);
    const match =
      offer.devices.includes(target) || (target === 'web' && offer.devices.includes('desktop'));
    if (match) add('Device Match');
  }
  if (/\b(us|usa|u\.s\.)\b( only| residents)?/.test(blob) && /only|residents/.test(blob)) {
    add('US Only');
  }
  if (offer.previouslyInstalled) add('Previously Installed');
  return out;
}

/** Counts shown inside each quick-filter pill; each count applies that pill on top of the other active filters. */
export function countQuickFilterMatches(
  offers: readonly EarnOffer[],
  filter: MicroTaskFilter,
  quickFilterId: MicroTaskQuickFilterId
): number {
  const active = filter.quickFilters ?? [];
  const merged = active.includes(quickFilterId) ? active : [...active, quickFilterId];
  return sortAndFilterMicroTasks(offers, { ...filter, quickFilters: merged }).length;
}

function milestonePaidRatio(item: EarnInProgressOffer): number {
  const total = item.milestones.length;
  if (total === 0) return 0;
  const paid = item.milestones.filter((step) =>
    isMilestonePaid(step, item.paidMilestones ?? [])
  ).length;
  return paid / total;
}

export function countPaidMilestones(
  item: Pick<EarnInProgressOffer, 'milestones' | 'paidMilestones'>
): number {
  return item.milestones.filter((step) => isMilestonePaid(step, item.paidMilestones ?? [])).length;
}

/** Best multi-milestone task still in progress: furthest along, then biggest payout, then id. */
export function pickBestInProgressTask(
  items: readonly EarnInProgressOffer[]
): EarnInProgressOffer | null {
  const candidates = items.filter(
    (item) => item.milestones.length > 1 && milestonePaidRatio(item) < 1
  );
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => {
    const diff = milestonePaidRatio(b) - milestonePaidRatio(a);
    if (Math.abs(diff) > 1e-9) return diff;
    if (b.payoutDiamonds !== a.payoutDiamonds) return b.payoutDiamonds - a.payoutDiamonds;
    return a.id.localeCompare(b.id);
  })[0];
}

export function normalizeEarnOffer(input: unknown): EarnOffer | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  if (offerIsBlocked(raw)) return null;
  const id = text(raw.id);
  const rawTitle = text(raw.title);
  if (!id || !rawTitle) return null;
  const title = cleanMicroTaskTitle(rawTitle);
  const diamonds = finiteNumber(raw.payoutDiamonds ?? raw.diamonds);
  const payoutDiamonds = diamonds === null ? 0 : Math.max(0, Math.floor(diamonds));
  const featured = isFeaturedPlayerSurvey(raw);
  if (payoutDiamonds <= 0 && !featured) return null;
  const effectiveDiamonds = featured && payoutDiamonds <= 0 ? 1000 : payoutDiamonds;
  const rawCategory = text(raw.category) || (featured ? 'surveys' : 'other');
  const category = normalizeMicroTaskCategory(rawCategory);
  const estimatedMinutes = reportedMicroTaskMinutes(
    raw.estimatedMinutes ?? raw.estimated_minutes ?? raw.lengthMinutes ?? raw.loi
  );
  const milestones = normalizeMilestones(raw);
  const paidMilestones = normalizePaidMilestones(raw);
  const partnerImg = text(raw.partnerImage || raw.partner_image || raw.iconUrl || raw.icon_url);
  const typicalCreditRaw = finiteNumber(
    raw.typicalCreditMinutes ??
      raw.typical_credit_minutes ??
      raw.creditEtaMinutes ??
      raw.credit_eta_minutes
  );
  const typicalCreditMinutes =
    typicalCreditRaw !== null && typicalCreditRaw > 0
      ? Math.max(1, Math.round(typicalCreditRaw))
      : null;
  const fastCredit =
    raw.fastCredit === true ||
    raw.fast_credit === true ||
    (typicalCreditMinutes !== null && typicalCreditMinutes <= FAST_CREDIT_MAX_MINUTES);
  const eligibilityPills = normalizeEligibilityPills(raw.eligibilityPills ?? raw.eligibility_pills);
  const clickId = text(raw.clickId || raw.click_id);
  const { rating, ratingCount } = realPlayerRating(raw);
  const userRating = normalizeRating(raw.userRating ?? raw.user_rating);
  const description = describeMicroTaskFallback({
    title,
    description: text(raw.description),
    category,
    payoutDiamonds: effectiveDiamonds,
    estimatedMinutes,
    milestones,
    featured,
  });
  return {
    id,
    provider: text(raw.provider) || (featured ? 'smarterpoker' : ''),
    title,
    description,
    ...(text(raw.details) ? { details: text(raw.details) } : {}),
    ...(text(raw.listingProof) ? { listingProof: text(raw.listingProof) } : {}),
    image: text(raw.image || raw.imageUrl || raw.image_url),
    ...(partnerImg ? { partnerImage: partnerImg } : {}),
    category,
    categoryLabel: categoryLabel(rawCategory),
    payoutDiamonds: effectiveDiamonds,
    estimatedMinutes,
    ...(typicalCreditMinutes !== null ? { typicalCreditMinutes } : {}),
    ...(fastCredit ? { fastCredit: true } : {}),
    devices: normalizeDevices(raw),
    rating,
    ratingCount,
    ...(userRating !== null ? { userRating } : {}),
    conversion: normalizeConversion(raw.conversion ?? raw.cvr ?? raw.successRate ?? raw.likelihood),
    recommended: Boolean(raw.recommended || raw.matched || text(raw.matchReason)),
    ...(flag(raw.payoutBoosted ?? raw.payout_boosted ?? raw.boosted)
      ? { payoutBoosted: true }
      : {}),
    ...(flag(raw.endingSoon ?? raw.ending_soon) ? { endingSoon: true } : {}),
    ...(flag(raw.previouslyInstalled ?? raw.previously_installed)
      ? { previouslyInstalled: true }
      : {}),
    ...(eligibilityPills.length > 0 ? { eligibilityPills } : {}),
    ...(clickId ? { clickId } : {}),
    milestones,
    ...(paidMilestones.length > 0 ? { paidMilestones } : {}),
    clickUrl: text(raw.clickUrl || raw.click_url),
    startUrl: readStartUrl(raw),
    kind: raw.kind === 'wall' ? 'wall' : 'offer',
    featured,
    repeatable: Boolean(raw.repeatable),
    completed: offerIsCompleted(raw),
    blocked: false,
  };
}

function normalizeCompletedOffer(input: unknown): EarnCompletedOffer | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const id = text(raw.id || raw.offerId || raw.offer_id);
  if (!id) return null;
  const provider = text(raw.provider);
  const title = text(raw.title) || id;
  const diamonds = finiteNumber(raw.payoutDiamonds ?? raw.diamonds ?? raw.amount);
  const rawCategory = text(raw.category) || 'other';
  const category = normalizeMicroTaskCategory(rawCategory);
  return {
    id,
    provider,
    title,
    payoutDiamonds: diamonds === null ? 0 : Math.max(0, Math.floor(diamonds)),
    completedAt: text(raw.completedAt || raw.completed_at || raw.createdAt || raw.created_at),
    status: text(raw.status) || 'credited',
    category,
    categoryLabel: categoryLabel(rawCategory),
    image: text(raw.image || raw.imageUrl || raw.image_url),
  };
}

const OWN_PROVIDERS = new Set(['smarterpoker', 'smarter']);

function computeCanClaimMissing(raw: Record<string, unknown>, startedAt: string): boolean {
  if (raw.claimSubmitted === true || raw.claim_submitted === true) return false;
  // Our own survey pays on the spot: no partner is late with it.
  if (OWN_PROVIDERS.has(text(raw.provider).toLowerCase())) return false;
  const answer = raw.canClaimMissing ?? raw.can_claim_missing;
  if (typeof answer === 'boolean') return answer;
  if (!startedAt) return false;
  const ts = Date.parse(startedAt);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts >= MISSING_CLAIM_WAIT_MS;
}

function computeClaimEligibleAt(raw: Record<string, unknown>, startedAt: string): string {
  const explicit = text(raw.claimEligibleAt || raw.claim_eligible_at);
  if (explicit && Number.isFinite(Date.parse(explicit))) return explicit;
  if (!startedAt) return '';
  const ts = Date.parse(startedAt);
  if (!Number.isFinite(ts)) return '';
  return new Date(ts + MISSING_CLAIM_WAIT_MS).toISOString();
}

export function formatMissingClaimCountdown(
  item: Pick<EarnInProgressOffer, 'startedAt' | 'claimEligibleAt' | 'canClaimMissing'>,
  nowMs: number = Date.now()
): string | null {
  if (item.canClaimMissing) return null;
  let targetMs = NaN;
  if (item.claimEligibleAt) {
    targetMs = Date.parse(item.claimEligibleAt);
  }
  if (!Number.isFinite(targetMs) && item.startedAt) {
    const startMs = Date.parse(item.startedAt);
    if (Number.isFinite(startMs)) targetMs = startMs + MISSING_CLAIM_WAIT_MS;
  }
  if (!Number.isFinite(targetMs)) return null;
  const remainingMs = targetMs - nowMs;
  if (remainingMs <= 0) return null;
  const totalMinutes = Math.ceil(remainingMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}

function normalizeInProgressOffer(
  input: unknown,
  offerLookup: Map<string, EarnOffer>
): EarnInProgressOffer | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const rawOfferId = text(raw.offerId || raw.offer_id || raw.id);
  const provider = text(raw.provider);
  if (!rawOfferId) return null;
  const compositeId =
    provider && !rawOfferId.startsWith(`${provider}:`) ? `${provider}:${rawOfferId}` : rawOfferId;
  const matched = offerLookup.get(rawOfferId) ?? offerLookup.get(compositeId);
  const rawCategory = text(raw.category) || matched?.category || 'other';
  const category = normalizeMicroTaskCategory(rawCategory);
  const startedAt = text(raw.startedAt || raw.started_at || raw.createdAt || raw.created_at);
  const claimEligibleAt = computeClaimEligibleAt(raw, startedAt);
  const diamonds = finiteNumber(
    raw.payoutDiamonds ?? raw.listedDiamonds ?? raw.listed_diamonds ?? raw.diamonds
  );
  const claimSubmitted = Boolean(raw.claimSubmitted || raw.claim_submitted);
  const typicalCreditRaw = finiteNumber(
    raw.typicalCreditMinutes ??
      raw.typical_credit_minutes ??
      raw.creditEtaMinutes ??
      raw.credit_eta_minutes ??
      matched?.typicalCreditMinutes
  );
  const typicalCreditMinutes =
    typicalCreditRaw !== null && typicalCreditRaw > 0
      ? Math.max(1, Math.round(typicalCreditRaw))
      : null;
  const paidMilestones = normalizePaidMilestones(raw);
  return {
    id: matched?.id || compositeId,
    offerId: rawOfferId,
    provider: provider || matched?.provider || '',
    title: text(raw.title) || matched?.title || rawOfferId,
    payoutDiamonds:
      diamonds !== null && diamonds > 0 ? Math.floor(diamonds) : (matched?.payoutDiamonds ?? 0),
    estimatedMinutes: reportedMicroTaskMinutes(
      raw.estimatedMinutes ?? raw.claimedMinutes ?? raw.claimed_minutes ?? matched?.estimatedMinutes
    ),
    ...(typicalCreditMinutes !== null ? { typicalCreditMinutes } : {}),
    category,
    categoryLabel: categoryLabel(rawCategory),
    startedAt,
    ...(claimEligibleAt ? { claimEligibleAt } : {}),
    canClaimMissing: computeCanClaimMissing(raw, startedAt),
    claimSubmitted,
    image: text(raw.image) || matched?.image || '',
    clickUrl: text(raw.clickUrl) || matched?.clickUrl || '',
    startUrl: text(raw.startUrl) || matched?.startUrl || '',
    milestones:
      normalizeMilestones(raw).length > 0 ? normalizeMilestones(raw) : (matched?.milestones ?? []),
    ...(paidMilestones.length > 0
      ? { paidMilestones }
      : matched?.paidMilestones && matched.paidMilestones.length > 0
        ? { paidMilestones: matched.paidMilestones }
        : {}),
  };
}

function localStartedStorageKey(userId?: string): string {
  return `${LOCAL_STARTED_STORAGE_PREFIX}${text(userId) || 'current'}`;
}

export function readLocalStartedMicroTasks(userId?: string): EarnInProgressOffer[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(localStartedStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const emptyMap = new Map<string, EarnOffer>();
    return parsed
      .map((entry) =>
        // Stored when the task was opened, so its age is worked out again now.
        normalizeInProgressOffer({ ...entry, canClaimMissing: undefined }, emptyMap)
      )
      .filter((item): item is EarnInProgressOffer => item !== null);
  } catch {
    return [];
  }
}

export function rememberStartedMicroTask(
  offer: EarnOffer,
  userId?: string,
  startedAt: string = new Date().toISOString()
): EarnInProgressOffer {
  const entry: EarnInProgressOffer = {
    id: offer.id,
    offerId: offer.id,
    provider: offer.provider,
    title: offer.title,
    payoutDiamonds: offer.payoutDiamonds,
    estimatedMinutes: offer.estimatedMinutes,
    category: offer.category,
    categoryLabel: offer.categoryLabel,
    startedAt,
    canClaimMissing: computeCanClaimMissing({ provider: offer.provider }, startedAt),
    claimSubmitted: false,
    image: offer.image,
    clickUrl: offer.clickUrl,
    startUrl: offer.startUrl,
    milestones: offer.milestones,
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const existing = readLocalStartedMicroTasks(userId).filter((row) => row.id !== entry.id);
      const next = [entry, ...existing].slice(0, 100);
      window.localStorage.setItem(localStartedStorageKey(userId), JSON.stringify(next));
    } catch {
      // Storage quota restrictions must never block offer launch.
    }
  }
  return entry;
}

function completedIds(payload: Record<string, unknown>): Set<string> {
  const ids = new Set<string>();
  for (const row of asList(payload.completed)) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const id = text(item.id || item.offerId || item.offer_id);
    const provider = text(item.provider);
    if (id) {
      ids.add(id);
      if (provider && !id.startsWith(`${provider}:`)) {
        ids.add(`${provider}:${id}`);
      }
    }
  }
  return ids;
}

export function savedMicroTasksStorageKey(userId?: string): string {
  return `${LOCAL_SAVED_STORAGE_PREFIX}${text(userId) || 'anon'}`;
}

export function readSavedMicroTaskIds(userId?: string): string[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(savedMicroTasksStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((id) => text(id)).filter(Boolean);
  } catch {
    return [];
  }
}

export function writeSavedMicroTaskIds(userId: string | undefined, ids: readonly string[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const unique = [...new Set(ids.map((id) => text(id)).filter(Boolean))];
    window.localStorage.setItem(savedMicroTasksStorageKey(userId), JSON.stringify(unique));
  } catch {
    // Storage quota restrictions must never block bookmarking.
  }
}

export function toggleSavedMicroTaskId(userId: string | undefined, offerId: string): string[] {
  const cleanId = text(offerId);
  const current = readSavedMicroTaskIds(userId);
  if (!cleanId) return current;
  const next = current.includes(cleanId)
    ? current.filter((id) => id !== cleanId)
    : [cleanId, ...current];
  writeSavedMicroTaskIds(userId, next);
  return next;
}

export function completedSnapshotStorageKey(userId?: string): string {
  return `${LOCAL_COMPLETED_SNAPSHOT_PREFIX}${text(userId) || 'anon'}`;
}

export function detectNewlyCompletedOffer(
  userId: string | undefined,
  completedOffers: readonly EarnCompletedOffer[]
): EarnCompletedOffer | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  const key = completedSnapshotStorageKey(userId);
  const creditableOffers = completedOffers.filter(
    (item) => text(item.status).toLowerCase() !== 'reversed'
  );
  const currentIds = creditableOffers.map((item) => item.id).filter(Boolean);
  let previousIds: Set<string> | null = null;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        previousIds = new Set(parsed.map((id) => text(id)).filter(Boolean));
      }
    }
  } catch {
    previousIds = null;
  }

  try {
    window.localStorage.setItem(key, JSON.stringify(currentIds));
  } catch {
    // Ignore storage quota errors.
  }

  if (!previousIds) return null;
  for (const item of creditableOffers) {
    if (item.id && !previousIds.has(item.id)) {
      return item;
    }
  }
  return null;
}

export function detectCurrentDevice(userAgent?: string): 'ios' | 'android' | 'web' {
  const ua = (
    userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  ).toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/android/.test(ua)) return 'android';
  return 'web';
}

function normalizeSortId(raw?: string): MicroTaskSortId {
  const key = text(raw).toLowerCase();
  if (key === 'reward' || key === 'reward_desc' || key === '') return 'reward_desc';
  if (key === 'reward_asc') return 'reward_asc';
  if (key === 'fastest' || key === 'time_asc') return 'time_asc';
  if (key === 'time_desc') return 'time_desc';
  if (key === 'rating' || key === 'rating_desc') return 'rating_desc';
  if (key === 'rate') return 'rate';
  if (key === 'likelihood' || key === 'success') return 'likelihood';
  if (key === 'recommended') return 'recommended';
  if (key === 'for_you') return 'for_you';
  return 'reward_desc';
}

function offerLikelihoodScore(offer: EarnOffer): number {
  if (offer.featured && !offer.completed) return 1.01;
  if (offer.conversion !== null) return offer.conversion;
  // Nobody has reported a success rate, so it sorts after every task that has one.
  return -1;
}

/** Deterministic For You score from real feed signals only. */
export function offerForYouScore(offer: EarnOffer): number {
  let score = 0;
  if (offer.recommended) score += 8;
  if (offer.previouslyInstalled) score += 4;
  if (offer.payoutBoosted) score += 2;
  if (offer.endingSoon) score += 1;
  if (offer.fastCredit) score += 1;
  return score;
}

function offerDiamondsPerMinute(offer: EarnOffer): number {
  return offer.estimatedMinutes === null
    ? -1
    : offer.payoutDiamonds / Math.max(1, offer.estimatedMinutes);
}

/** Shortest first; a task with no reported time goes last either way. */
function compareMinutes(a: EarnOffer, b: EarnOffer, direction: 1 | -1 = 1): number {
  if (a.estimatedMinutes === b.estimatedMinutes) return 0;
  if (a.estimatedMinutes === null) return 1;
  if (b.estimatedMinutes === null) return -1;
  return (a.estimatedMinutes - b.estimatedMinutes) * direction;
}

function matchesDeviceFilter(offer: EarnOffer, deviceFilter: string, userAgent?: string): boolean {
  const key = text(deviceFilter).toLowerCase();
  if (!key || key === 'all') return true;
  if (offer.devices.length === 0) return true;
  const rawTarget = key === 'my_device' ? detectCurrentDevice(userAgent) : key;
  const target = rawTarget === 'desktop' ? 'web' : rawTarget;
  if (target === 'web') {
    return offer.devices.includes('web') || offer.devices.includes('desktop');
  }
  return offer.devices.includes(target);
}

function matchesTimeBucket(offer: EarnOffer, timeBucket: string): boolean {
  const key = text(timeBucket).toLowerCase();
  if (!key || key === 'any') return true;
  const mins = offer.estimatedMinutes;
  if (mins === null) return false;
  if (key === 'under_5') return mins < 5;
  if (key === '5_15') return mins >= 5 && mins <= 15;
  if (key === '15_30') return mins > 15 && mins <= 30;
  if (key === '30_plus') return mins > 30;
  return true;
}

function matchesSearchQuery(offer: EarnOffer, query: string): boolean {
  const q = text(query).toLowerCase();
  if (!q) return true;
  if (offer.title.toLowerCase().includes(q)) return true;
  if (offer.description.toLowerCase().includes(q)) return true;
  if (offer.categoryLabel.toLowerCase().includes(q)) return true;
  if (offer.provider.toLowerCase().includes(q)) return true;
  if (partnerLabel(offer.provider).toLowerCase().includes(q)) return true;
  return offer.milestones.some((m) => m.title.toLowerCase().includes(q));
}

export function sortAndFilterMicroTasks(
  offers: readonly EarnOffer[],
  filter: MicroTaskFilter = {}
): EarnOffer[] {
  const category = text(filter.category).toLowerCase();
  const partner = text(filter.partner).toLowerCase();
  const device = text(filter.device) || 'all';
  const timeBucket = text(filter.timeBucket) || 'any';
  const query = text(filter.query);
  const sortBy = normalizeSortId(filter.sortBy);
  const quickFilters = filter.quickFilters ?? [];
  const savedSet =
    filter.savedIds instanceof Set
      ? filter.savedIds
      : Array.isArray(filter.savedIds)
        ? new Set(filter.savedIds)
        : null;

  const filtered = offers.filter((offer) => {
    if (category && category !== 'all' && offer.category !== category) return false;
    if (partner && partner !== 'all' && offer.provider.toLowerCase() !== partner) return false;
    if (!matchesDeviceFilter(offer, device, filter.userAgent)) return false;
    if (!matchesTimeBucket(offer, timeBucket)) return false;
    if (!matchesSearchQuery(offer, query)) return false;
    for (const qf of quickFilters) {
      if (qf === 'quick_wins' && !(offer.estimatedMinutes !== null && offer.estimatedMinutes < 5))
        return false;
      if (qf === 'high_payout' && !(offer.payoutDiamonds >= 1000)) return false;
      if (qf === 'top_rated' && !(offer.rating !== null && offer.rating >= 4.5)) return false;
      if (qf === 'saved' && (!savedSet || !savedSet.has(offer.id))) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    const aPinned = a.featured && !a.completed;
    const bPinned = b.featured && !b.completed;

    if (
      sortBy === 'reward_desc' ||
      sortBy === 'reward_asc' ||
      sortBy === 'recommended' ||
      sortBy === 'for_you' ||
      sortBy === 'likelihood'
    ) {
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
    }

    switch (sortBy) {
      case 'reward_desc': {
        if (b.payoutDiamonds !== a.payoutDiamonds) return b.payoutDiamonds - a.payoutDiamonds;
        const byTime = compareMinutes(a, b);
        if (byTime !== 0) return byTime;
        return a.id.localeCompare(b.id);
      }
      case 'reward_asc': {
        if (a.payoutDiamonds !== b.payoutDiamonds) return a.payoutDiamonds - b.payoutDiamonds;
        const byTime = compareMinutes(a, b);
        if (byTime !== 0) return byTime;
        return a.id.localeCompare(b.id);
      }
      case 'time_asc': {
        const byTime = compareMinutes(a, b);
        if (byTime !== 0) return byTime;
        if (b.payoutDiamonds !== a.payoutDiamonds) return b.payoutDiamonds - a.payoutDiamonds;
        return a.id.localeCompare(b.id);
      }
      case 'time_desc': {
        const byTime = compareMinutes(a, b, -1);
        if (byTime !== 0) return byTime;
        if (b.payoutDiamonds !== a.payoutDiamonds) return b.payoutDiamonds - a.payoutDiamonds;
        return a.id.localeCompare(b.id);
      }
      case 'rating_desc': {
        if (b.rating !== a.rating) return (b.rating ?? 0) - (a.rating ?? 0);
        if (b.ratingCount !== a.ratingCount) return b.ratingCount - a.ratingCount;
        if (b.payoutDiamonds !== a.payoutDiamonds) return b.payoutDiamonds - a.payoutDiamonds;
        return a.id.localeCompare(b.id);
      }
      case 'rate': {
        const diff = offerDiamondsPerMinute(b) - offerDiamondsPerMinute(a);
        if (Math.abs(diff) > 1e-9) return diff;
        if (b.payoutDiamonds !== a.payoutDiamonds) return b.payoutDiamonds - a.payoutDiamonds;
        const byTime = compareMinutes(a, b);
        if (byTime !== 0) return byTime;
        return a.id.localeCompare(b.id);
      }
      case 'likelihood': {
        const diff = offerLikelihoodScore(b) - offerLikelihoodScore(a);
        if (Math.abs(diff) > 1e-9) return diff;
        const byTime = compareMinutes(a, b);
        if (byTime !== 0) return byTime;
        if (b.payoutDiamonds !== a.payoutDiamonds) return b.payoutDiamonds - a.payoutDiamonds;
        return a.id.localeCompare(b.id);
      }
      case 'for_you': {
        const diff = offerForYouScore(b) - offerForYouScore(a);
        if (diff !== 0) return diff;
        if (b.payoutDiamonds !== a.payoutDiamonds) return b.payoutDiamonds - a.payoutDiamonds;
        const byTime = compareMinutes(a, b);
        if (byTime !== 0) return byTime;
        return a.id.localeCompare(b.id);
      }
      case 'recommended': {
        if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
        if (b.payoutDiamonds !== a.payoutDiamonds) return b.payoutDiamonds - a.payoutDiamonds;
        const byTime = compareMinutes(a, b);
        if (byTime !== 0) return byTime;
        return a.id.localeCompare(b.id);
      }
    }
  });
  return sorted;
}

export function pinFeaturedSurvey(offers: EarnOffer[]): EarnOffer[] {
  const featured: EarnOffer[] = [];
  const rest: EarnOffer[] = [];
  for (const offer of offers) {
    if (offer.featured) featured.push(offer);
    else rest.push(offer);
  }
  return [...featured, ...rest];
}

function normalizeStreak(input: unknown): EarnFeedStreak | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const currentDays = finiteNumber(raw.currentDays ?? raw.current_days);
  const bestDays = finiteNumber(raw.bestDays ?? raw.best_days);
  if (currentDays === null && bestDays === null) return null;
  const rawActiveToday = raw.activeToday ?? raw.active_today;
  const earnedTodayCount = finiteNumber(raw.earnedTodayCount ?? raw.earned_today_count);
  const activeToday =
    rawActiveToday !== undefined && rawActiveToday !== null
      ? Boolean(rawActiveToday)
      : (earnedTodayCount ?? 0) > 0;
  return {
    currentDays: Math.max(0, Math.floor(currentDays ?? 0)),
    bestDays: bestDays !== null ? Math.max(0, Math.floor(bestDays)) : 0,
    activeToday,
  };
}

function normalizeReferralProgress(input: unknown): EarnFeedReferralProgress | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  // Accepts both World Hub live keys (totalInvited/verifiedCount/paidCount/chipsPaid) and aliases.
  const completedCount = finiteNumber(
    raw.completedCount ??
      raw.completed_count ??
      raw.verifiedCount ??
      raw.verified_count ??
      raw.paidCount ??
      raw.paid_count
  );
  const pendingCount = finiteNumber(raw.pendingCount ?? raw.pending_count);
  const chipsEarned = finiteNumber(
    raw.chipsEarned ?? raw.chips_earned ?? raw.chipsPaid ?? raw.chips_paid
  );
  const totalReferrals = finiteNumber(
    raw.totalReferrals ?? raw.total_referrals ?? raw.totalInvited ?? raw.total_invited
  );
  if (
    completedCount === null &&
    pendingCount === null &&
    chipsEarned === null &&
    totalReferrals === null
  ) {
    return null;
  }
  const completed = Math.max(0, Math.floor(completedCount ?? 0));
  const total =
    totalReferrals !== null
      ? Math.max(completed, Math.floor(totalReferrals))
      : Math.max(completed, completed + Math.max(0, Math.floor(pendingCount ?? 0)));
  const pending =
    pendingCount !== null ? Math.max(0, Math.floor(pendingCount)) : Math.max(0, total - completed);
  return {
    completedCount: completed,
    pendingCount: pending,
    chipsEarned: Math.max(0, Math.floor(chipsEarned ?? 0)),
    totalReferrals: total,
  };
}

export function readEarnFeedBundle(
  payload: unknown,
  opts: { userId?: string } = {}
): {
  offers: EarnOffer[];
  inProgressOffers: EarnInProgressOffer[];
  completedOffers: EarnCompletedOffer[];
  streak?: EarnFeedStreak | null;
  referralProgress?: EarnFeedReferralProgress | null;
} {
  const source = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const done = completedIds(source);
  const seen = new Set<string>();
  const rawOffers: EarnOffer[] = [];
  const featuredRow = source.featured ? normalizeEarnOffer(source.featured) : null;
  const rows = [
    ...(featuredRow ? [featuredRow] : []),
    ...asList(source.offers).map(normalizeEarnOffer),
  ];
  for (const offer of rows) {
    if (!offer || seen.has(offer.id)) continue;
    if (offer.completed || done.has(offer.id)) continue;
    seen.add(offer.id);
    rawOffers.push(offer);
  }

  const offers = sortAndFilterMicroTasks(rawOffers, { sortBy: 'reward_desc' });
  const offerLookup = new Map<string, EarnOffer>();
  for (const offer of offers) {
    offerLookup.set(offer.id, offer);
  }

  const completedOffers: EarnCompletedOffer[] = [];
  const seenCompleted = new Set<string>();
  for (const entry of asList(source.completed)) {
    const normalized = normalizeCompletedOffer(entry);
    if (!normalized || seenCompleted.has(normalized.id)) continue;
    seenCompleted.add(normalized.id);
    completedOffers.push(normalized);
  }

  const inProgressOffers: EarnInProgressOffer[] = [];
  const seenInProgress = new Set<string>();
  const serverInProgress = asList(source.inProgress ?? source.in_progress);
  const localStarted = readLocalStartedMicroTasks(opts.userId);
  for (const entry of [...serverInProgress, ...localStarted]) {
    const normalized = normalizeInProgressOffer(entry, offerLookup);
    if (!normalized) continue;
    if (done.has(normalized.id) || done.has(normalized.offerId)) continue;
    if (seenInProgress.has(normalized.id)) continue;
    seenInProgress.add(normalized.id);
    inProgressOffers.push(normalized);
  }

  const streak = normalizeStreak(source.streak);
  const referralProgress = normalizeReferralProgress(
    source.referralProgress ?? source.referral_progress
  );

  return {
    offers,
    inProgressOffers,
    completedOffers,
    ...(streak ? { streak } : {}),
    ...(referralProgress ? { referralProgress } : {}),
  };
}

export function readEarnFeedPayload(payload: unknown): EarnOffer[] {
  return readEarnFeedBundle(payload).offers;
}

export async function readEarnDiamondsFeed(
  opts: {
    expectedUserId?: string;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<EarnFeedState> {
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();
  if (sessionError) {
    reportError(sessionError, 'earnDiamondsFeed.readSession');
    return {
      status: 'error',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      error: 'Micro Tasks Could Not Read This Sign-In. Try Again.',
    };
  }
  const token = session?.access_token;
  if (!token) {
    return {
      status: 'signed_out',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      error: '',
    };
  }
  if (opts.expectedUserId && session?.user?.id && session.user.id !== opts.expectedUserId) {
    return {
      status: 'error',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      error: 'The Signed-In Player Changed Before Micro Tasks Loaded.',
    };
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(EARN_DIAMONDS_FEED_PATH, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Authorization: `Bearer ${token}` },
      signal: opts.signal,
    });
    if (response.status === 401) {
      const authPayload = await response.json().catch(() => ({}));
      const authError =
        authPayload && typeof authPayload === 'object' && 'error' in authPayload
          ? text((authPayload as { error?: unknown }).error)
          : '';
      if (authError !== 'SESSION_REVOKED' && typeof supabase.auth.refreshSession === 'function') {
        let refreshedToken: string | undefined;
        let refreshedUserId: string | undefined;
        try {
          const refreshed = await supabase.auth.refreshSession();
          if (!refreshed?.error) {
            refreshedToken = refreshed?.data?.session?.access_token;
            refreshedUserId = refreshed?.data?.session?.user?.id;
          }
        } catch {
          // Treat failed refresh as signed out below.
        }
        if (
          refreshedToken &&
          (!opts.expectedUserId || !refreshedUserId || refreshedUserId === opts.expectedUserId)
        ) {
          response = await fetchImpl(EARN_DIAMONDS_FEED_PATH, {
            method: 'GET',
            credentials: 'same-origin',
            headers: { Authorization: `Bearer ${refreshedToken}` },
            signal: opts.signal,
          });
        }
      }
      if (response.status === 401) {
        return {
          status: 'signed_out',
          offers: [],
          inProgressOffers: [],
          completedOffers: [],
          error: '',
        };
      }
    }
  } catch {
    return {
      status: 'error',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      error: 'Micro Tasks Could Not Be Loaded',
    };
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload
        ? text((payload as { error?: unknown }).error)
        : '';
    return {
      status: 'error',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      // A server code is for us, not for the player.
      error:
        message && !/^[A-Z0-9_]+$/i.test(message) ? message : 'Micro Tasks Could Not Be Loaded',
    };
  }
  const bundle = readEarnFeedBundle(payload, {
    userId: opts.expectedUserId ?? session?.user?.id,
  });
  const totalItems =
    bundle.offers.length + bundle.inProgressOffers.length + bundle.completedOffers.length;
  return {
    status: totalItems === 0 ? 'empty' : 'ready',
    offers: bundle.offers,
    inProgressOffers: bundle.inProgressOffers,
    completedOffers: bundle.completedOffers,
    ...(bundle.streak ? { streak: bundle.streak } : {}),
    ...(bundle.referralProgress ? { referralProgress: bundle.referralProgress } : {}),
    error: '',
  };
}

export async function recordMicroTaskStart(
  offer: EarnOffer,
  token: string,
  fetchImpl: typeof fetch = fetch
) {
  try {
    await fetchImpl(OFFERWALL_ACTIVITY_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        provider: offer.provider,
        offerId: offer.id,
        event: 'start',
        title: offer.title,
        category: offer.category,
        // The server reads the reward itself; it takes no amount from here.
        listingProof: offer.listingProof,
        repeatable: offer.repeatable,
      }),
    });
  } catch {
    // A missed start record must not stop the player opening an internal offer.
  }
}

export async function launchPartnerMicroTask(
  offer: EarnOffer,
  opts: {
    userId?: string;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<PartnerLaunchOutcome> {
  const directPath = microTaskStartPath(offer);
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();
  if (sessionError) {
    reportError(sessionError, 'earnDiamondsFeed.launchPartner_session');
  }
  const token = sessionError ? undefined : session?.access_token;
  const resolvedUserId = opts.userId ?? session?.user?.id;
  const fetchImpl = opts.fetchImpl ?? fetch;

  const recordAcceptedStart = async () => {
    if (token) {
      await recordMicroTaskStart(offer, token, fetchImpl);
    }
    if (!offer.featured) {
      rememberStartedMicroTask(offer, resolvedUserId);
    }
  };

  if (directPath) {
    await recordAcceptedStart();
    if (directPath.startsWith(`${OFFERWALL_OUT_PATH}?`)) {
      const storeUrl =
        allowedStoreUrl(offer.startUrl) ?? allowedStoreUrl(offer.clickUrl) ?? offer.clickUrl;
      return { mode: 'store', storeOutPath: directPath, storeUrl };
    }
    return { mode: 'internal', path: directPath };
  }

  const targetUrl = text(offer.clickUrl || offer.startUrl);
  if (!targetUrl) {
    return {
      mode: 'refused',
      error: 'This Micro Task Has No Launch Destination Right Now.',
    };
  }

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchImpl(buildOfferLaunchPath(offer), {
      method: 'GET',
      credentials: 'same-origin',
      headers,
      signal: opts.signal,
    });

    if (!response.ok && response.status !== 404) {
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      return {
        mode: 'refused',
        error: text(body.error) || 'This Offer Is No Longer Available. Try Another Task.',
      };
    }

    if (response.ok) {
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (body.mode === 'store') {
        const store = allowedStoreUrl(text(body.storeUrl));
        if (store) {
          await recordAcceptedStart();
          return {
            mode: 'store',
            storeOutPath: `${OFFERWALL_OUT_PATH}?u=${encodeURIComponent(store)}`,
            storeUrl: store,
          };
        }
      }
      if (body.frameBlocked === true) {
        await recordAcceptedStart();
        return {
          mode: 'blocked',
          fallbackPath: buildFrameBlockedFallbackPath(offer),
        };
      }
      const frameUrl = text(body.frameUrl) || targetUrl;
      await recordAcceptedStart();
      return { mode: 'frame', frameUrl };
    }
  } catch {
    // Graceful fallback while /api/offerwall/launch rolls out or if transient probe times out.
  }

  await recordAcceptedStart();
  return { mode: 'frame', frameUrl: targetUrl };
}

export async function submitMissingDiamondsClaim(
  item: Pick<EarnInProgressOffer, 'id' | 'offerId' | 'provider' | 'title'>,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<{ ok: boolean; error: string }> {
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();
  if (sessionError) {
    reportError(sessionError, 'earnDiamondsFeed.missingClaim_session');
    return { ok: false, error: 'Could Not Verify Sign-In For Missing Diamonds Claim.' };
  }
  const token = session?.access_token;
  if (!token) {
    return { ok: false, error: 'Sign In Required To Report Missing Diamonds.' };
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(OFFERWALL_MISSING_CLAIM_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        provider: item.provider,
        offerId: item.offerId || item.id,
        title: item.title,
      }),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      return {
        ok: false,
        error: text(payload.error) || 'Could Not Submit Missing Diamonds Claim.',
      };
    }
    return { ok: true, error: '' };
  } catch {
    return { ok: false, error: 'Network Error Submitting Missing Diamonds Claim.' };
  }
}

export async function submitMicroTaskRating(
  offer: Pick<EarnOffer, 'id' | 'provider'>,
  rating: number,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<{ ok: boolean; rating?: number; ratingCount?: number; error: string }> {
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();
  if (sessionError) {
    reportError(sessionError, 'earnDiamondsFeed.submitRating_session');
    return { ok: false, error: 'Could Not Verify Sign-In To Rate Micro Task.' };
  }
  const token = session?.access_token;
  if (!token) {
    return { ok: false, error: 'Sign In Required To Rate Micro Tasks.' };
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(OFFERWALL_RATE_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        provider: offer.provider,
        offerId: offer.id,
        rating,
      }),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      return { ok: false, error: text(payload.error) || 'Could Not Save Rating.' };
    }
    const next = realPlayerRating(payload);
    return {
      ok: true,
      ...(next.rating !== null ? { rating: next.rating, ratingCount: next.ratingCount } : {}),
      error: '',
    };
  } catch {
    return { ok: false, error: 'Network Error Saving Rating.' };
  }
}

export async function startMicroTask(
  offer: EarnOffer,
  opts: {
    assign?: (href: string) => void;
    onOpenInPlace?: (offer: EarnOffer) => void;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<boolean> {
  const path = microTaskStartPath(offer);
  if (!path) {
    if (opts.onOpenInPlace) {
      opts.onOpenInPlace(offer);
      return true;
    }
    return false;
  }
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();
  if (sessionError) {
    reportError(sessionError, 'earnDiamondsFeed.startMicroTask_session');
  }
  const token = sessionError ? undefined : session?.access_token;
  if (token) await recordMicroTaskStart(offer, token, opts.fetchImpl ?? fetch);
  const assign = opts.assign ?? ((href: string) => window.location.assign(href));
  assign(path);
  return true;
}
