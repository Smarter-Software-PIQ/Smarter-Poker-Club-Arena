/**
 * Kings Club Micro Tasks read the World Hub Earn Diamonds feed.
 *
 * GET /api/offerwall/feed authenticates the signed-in player from the
 * Authorization Bearer JWT (World Hub pages/api/offerwall/feed.js). Identity
 * is never taken from a query id. The same-origin fetch also sends cookies.
 *
 * Only the screened feed may list a task. A cached, saved or locally started
 * row is shown or started only after the server still returns it. The last
 * screened feed may paint at once while that live read is on its way; when
 * the live answer arrives, any offer it no longer returns is dropped. Embedded
 * tasks open in the restricted frame. A task whose page will not show inside
 * ours is a link the player taps to the address it was listed with, and an app
 * is a validated App Store or Google Play listing. Every other exit is refused
 * before a start is recorded.
 *
 * Native Club Arena sends X-Smarter-Native-App: 1 on every /api/offerwall/*
 * request. Query params never ask for the full feed. Store-safe mode hides
 * game-install, CPI and app-install offers; surveys and first-party tasks stay.
 * A missing-credit claim opens a ticket and never credits Diamonds. Holds,
 * pending checks and reversals come from the feed's `holds` array. The client
 * never invents a payment, a postback or a partner support destination.
 */

import { supabase } from './supabase';
import { IS_NATIVE_BUILD, isNativePlatform, publicOrigin } from './appBase';
import { reportError } from '../utils/errorReporter';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import { titleCase } from '../utils/titleCase';
import { uuid } from '../utils/uuid';
import { rememberScreenedMicroTasksFeed, shareMicroTasksFeedRead } from './microTasksFeedCache';

export const EARN_DIAMONDS_FEED_PATH = '/api/offerwall/feed';
export const OFFERWALL_LAUNCH_PATH = '/api/offerwall/launch';
export const OFFERWALL_MISSING_CLAIM_PATH = '/api/offerwall/missing-claim';
export const OFFERWALL_ACTIVITY_PATH = '/api/offerwall/activity';
export const OFFERWALL_RATE_PATH = '/api/offerwall/rate';
export const OFFERWALL_SAVED_PATH = '/api/offerwall/saved';
export const OFFERWALL_HELP_PATH = '/api/offerwall/help';
export const OFFERWALL_ART_PATH = '/api/offerwall/art';
export const OFFERWALL_EARN_CONSENT_PATH = '/api/offerwall/earn-consent';
export const PLAYER_SURVEY_PATH = '/hub/player-survey';
export const NATIVE_APP_HEADER = 'X-Smarter-Native-App';
export const DIAMONDS_TERMS_PATH = '/diamonds-terms';
export const TERMS_PATH = '/terms';
export const PRIVACY_PATH = '/privacy';
export const HUB_SETTINGS_PATH = '/hub/settings';
export const MICRO_TASK_PAGE_SIZE = 48;
export const STORE_SAFE_BLOCKED = 'This Task Is Not Available In The App. Choose Another Task.';
export const DIAMONDS_TERMS_NEEDED = 'Accept The Diamonds Terms Before Starting A Partner Task.';

const STORE_HTTPS_HOSTS = new Set(['apps.apple.com', 'itunes.apple.com', 'play.google.com']);
const APPLE_STORE_HOSTS = new Set(['apps.apple.com', 'itunes.apple.com']);
const INTERNAL_HOSTS = new Set(['smarter.poker', 'www.smarter.poker']);
const FEATURED_SURVEY_TITLE = /smarter\.?poker\s+player\s+survey/i;
const LOCAL_STARTED_STORAGE_PREFIX = 'smarter_kings_started_micro_tasks:';
/** First-party Micro Tasks device id. World Hub reads it as X-Sp-Device. */
export const MICRO_TASK_DEVICE_STORAGE_KEY = 'sp-mt-device';
export const MICRO_TASK_FRAUD_BLOCKED = 'micro_task_fraud_blocked';
const LOCAL_SAVED_STORAGE_PREFIX = 'sp_micro_tasks_saved_';
const LOCAL_SAVED_PENDING_PREFIX = 'sp_micro_tasks_saved_pending_';
const LOCAL_COMPLETED_SNAPSHOT_PREFIX = 'sp_micro_tasks_completed_snapshot_';
/** Offer ids whose cards were already recorded as viewed in this browser session. */
export const MICRO_TASK_VIEWED_SESSION_KEY = 'sp_micro_tasks_viewed';
const MISSING_CLAIM_WAIT_MS = 24 * 60 * 60 * 1000;
const FAST_CREDIT_MAX_MINUTES = 15;
/** A server that says nothing for this long is treated as one that cannot be reached. */
const OFFERWALL_WAIT_MS = 20_000;

export type MicroTaskOfferCategory =
  | 'surveys'
  | 'games'
  | 'app-installs'
  | 'videos'
  | 'signups'
  | 'quizzes'
  | 'other';

/** The keys over the list. One is lit at a time and there is nothing else to set. */
export type MicroTaskKey = 'easy' | 'top' | 'games' | 'surveys' | 'saved';

export const MICRO_TASK_KEY_LABELS: Record<MicroTaskKey, string> = {
  easy: 'Easy',
  top: 'Highest Pay',
  games: 'Games',
  surveys: 'Surveys',
  saved: 'Saved',
};

export type MicroTaskStatusTab = 'available' | 'in_progress' | 'holds' | 'completed';

/** The missing-credit button. Title Case, and the same words on the row and in the open task. */
export const MISSING_CREDIT_BUTTON = "I Finished It But Didn't Get Paid";

export const HOLD_EMPTY_WORDS = 'No Diamonds Are On Hold, Pending, Or Reversed.';

export const HOLD_STATUS_WORDS = {
  held: 'On Hold',
  pending: 'Pending',
  reversed: 'Reversed',
} as const;
export type EarnHoldStatus = keyof typeof HOLD_STATUS_WORDS;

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

export type EarnMilestone = {
  id?: string;
  title: string;
  payoutDiamonds: number;
  paid?: boolean;
};

export type EarnEffort = 'easy' | 'medium' | 'long';

export const EFFORT_LABELS: Record<EarnEffort, string> = {
  easy: 'Easy',
  medium: 'Medium',
  long: 'Long Haul',
};

/** Who supplied a time or a success rate. Absent when the feed did not say. */
export type EarnStatSource = 'measured' | 'partner' | 'unknown';

const STAT_SOURCES: ReadonlySet<string> = new Set(['measured', 'partner', 'unknown']);

/** The only cautions the server sends. Anything else is not shown. */
const OFFER_WARNINGS: ReadonlySet<string> = new Set([
  'New Users Only',
  'Deposit Needed',
  'Card Needed',
  'Deals May Require A Purchase',
  'Purchase Needed',
  'Purchase May Be Required',
  'Subscription Needed',
  'Trading Or Investing',
]);

/** Where a task's Diamonds are, in one word the server chose. */
export const TASK_STAGES = {
  started: 'Started',
  waiting: 'Waiting',
  held: 'Held',
  paid: 'Paid',
  not_paid: 'Not Paid',
  screened_out: 'Screened Out',
  reversed: 'Reversed',
} as const;
export type EarnStage = keyof typeof TASK_STAGES;

export type EarnGoal = {
  label: string;
  target: number;
  have: number;
  need: number;
  offerIds: string[];
};

/** Up to three tasks like the one that paid last. `title` is the server's whole heading. */
export type EarnBecause = { title: string; offerIds: string[] };

export type EarnRecentPayout = { name: string; diamonds: number; at: string };

export type EarnOfferFunnel = {
  viewed: number;
  clicked: number;
  started: number;
  credited: number;
};

export type MicroTaskThumb = 'up' | 'down';

export type EarnFeedStreak = {
  currentDays: number;
  bestDays: number;
  activeToday: boolean;
  nextDailyDiamonds?: number;
  nextBonusDiamonds?: number;
  nextMilestoneDays?: number;
};

/** Featured offer of the day. Bonus Diamonds appear only when the server sent them. */
export type EarnFeaturedDaily = {
  offer: EarnOffer;
  bonusDiamonds?: number;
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
  /** The app's own picture, served from our origin. It stands in place of our art. */
  appImage?: string;
  partnerImage?: string;
  category: MicroTaskOfferCategory;
  categoryLabel: string;
  payoutDiamonds: number;
  /** What the reward is enough for, in the server's words: "Enough For 2 Diamond Spins". */
  buys?: string;
  /** Null when no partner said how long it takes. Never a guess. */
  estimatedMinutes: number | null;
  /** Who supplied the time. Absent when the feed did not send timeSource. */
  timeSource?: EarnStatSource;
  /** The server's time words, such as "12 Min" or "Partner: 12 Min". Empty when unknown. */
  timeLabel?: string;
  typicalCreditMinutes?: number | null;
  fastCredit?: boolean;
  devices: string[];
  /** The average of real player ratings, or null while nobody has rated it. */
  rating: number | null;
  ratingCount: number;
  userRating?: number | null;
  conversion: number | null;
  /** 0-1 when the feed sent a real successRate. Null when nobody supplied one. */
  successRate?: number | null;
  successSource?: EarnStatSource;
  /** The server's success words, such as "Measured: 42%". Empty when unknown. */
  successLabel?: string;
  /** The server's value score. Stored when sent; Highest Pay still sorts by payout. */
  valueScore?: number;
  /** The server's quality score. Stored when sent; the default list keeps the server's order. */
  qualityScore?: number;
  /** Funnel counts the feed sent. Absent when the feed did not send them. */
  funnel?: EarnOfferFunnel;
  /** Real thumbs the feed counted. Absent when the feed did not send them. */
  thumbsUp?: number;
  thumbsDown?: number;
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
  /** Everything below is the server's reading of the partner's words; absent when unknown. */
  effort?: EarnEffort;
  /** What the player does, in one to three short steps. */
  toDo?: string[];
  firstPayout?: { title: string; diamonds: number };
  warnings?: string[];
  moneyTask?: boolean;
  /** Days a reward this large waits for its check. */
  holdDays?: number;
  deviceMatch?: boolean;
  phonePreview?: boolean;
  /** Real players have been paid for it. */
  paidBefore?: boolean;
  /** Its place in the server's easy-first order, when the server sent one. */
  serverRank?: number;
};

type EarnTaskStanding = {
  stage?: EarnStage;
  stageNote?: string;
  releaseAt?: string;
  paidMilestonesCount?: number;
};

export type EarnCompletedOffer = EarnTaskStanding & {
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

export type EarnInProgressOffer = EarnTaskStanding & {
  id: string;
  offerId: string;
  provider: string;
  title: string;
  payoutDiamonds: number;
  /** Null when no partner said how long it takes. Never a guess. */
  estimatedMinutes: number | null;
  timeSource?: EarnStatSource;
  timeLabel?: string;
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
  creditedDiamonds?: number;
  timeLeftWords?: string;
  deadlineListed?: boolean;
  ticket?: string;
  ticketStatus?: string;
  ticketStatusWords?: string;
};

/** One Diamond amount the partner has not released, from the feed's holds list. */
export type EarnHold = {
  id: string;
  provider: string;
  offerId: string;
  title: string;
  diamonds: number;
  status: EarnHoldStatus;
  releaseAt: string;
  createdAt: string;
  transactionId: string;
};

export type MissingClaimAnswer = {
  ok: boolean;
  error: string;
  duplicate?: boolean;
  status?: string;
  ticket?: string;
  ticketStatus?: string;
  ticketStatusWords?: string;
  routedTo?: string;
};

export type EarnFeedStatus = 'loading' | 'ready' | 'empty' | 'signed_out' | 'error';

export type EarnFeedState = {
  status: EarnFeedStatus;
  offers: EarnOffer[];
  inProgressOffers: EarnInProgressOffer[];
  completedOffers: EarnCompletedOffer[];
  /** Held, pending and reversed Diamonds from the feed. Absent only before a read. */
  holds?: EarnHold[];
  streak?: EarnFeedStreak | null;
  referralProgress?: EarnFeedReferralProgress | null;
  /** Up to three tasks for a first win. */
  starters?: string[];
  goal?: EarnGoal | null;
  because?: EarnBecause | null;
  recentPayouts?: EarnRecentPayout[];
  /** Saved on the account. Absent when the server does not keep saves. */
  saved?: string[];
  /** The player's own surveys were still being fetched: one more read has them. */
  surveysPending?: boolean;
  /** What the player started and finished could not be read, which is not none. */
  historyUnread?: boolean;
  /** No task is listed because the partners could not be read. */
  tasksUnread?: boolean;
  /** True when this answer is the native store-safe feed. */
  storeSafe?: boolean;
  /** Server-chosen offer of the day, only while the screened feed still lists it. */
  featuredDaily?: EarnFeaturedDaily | null;
  error: string;
};

export type EarnConsent = {
  diamondsTermsAccepted: boolean;
  surveyMatchOptIn: boolean;
  privacyAccepted: boolean;
  storeSafe: boolean;
};

export type PartnerLaunchOutcome =
  | { mode: 'store'; storeUrl: string; storeName: 'Apple App Store' | 'Google Play' }
  | { mode: 'internal'; path: string }
  | { mode: 'frame'; frameUrl: string }
  /** The partner's page will not show inside ours: the player taps a link to it. */
  | { mode: 'tab'; tabUrl: string }
  /** `retry`: nothing was opened or started, and the same press may work next time. */
  /** `ended`: ended, or closed in the player's country, so it leaves the list. */
  | { mode: 'refused'; error: string; retry?: boolean; ended?: boolean };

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

/** True in the Capacitor app. The header is additive; it never unlocks more. */
export function offerwallFromNativeApp(): boolean {
  return IS_NATIVE_BUILD || isNativePlatform();
}

/** Headers for every /api/offerwall/* call. Native always names itself. */
export function offerwallRequestHeaders(
  token: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    ...extra,
    ...(offerwallFromNativeApp() ? { [NATIVE_APP_HEADER]: '1' } : {}),
  };
}

/**
 * The feed path with no query. A query must never ask for the full list:
 * store-safe is decided by Origin, UA and the native header alone.
 */
export function earnDiamondsFeedUrl(): string {
  return EARN_DIAMONDS_FEED_PATH;
}

export function hubLegalHref(path: string): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  return `${publicOrigin()}${clean}`;
}

const STORE_SAFE_INSTALL =
  /\bcpi\b|app[- ]installs?|install (?:the |this )?app|download (?:the |this )?app/i;

/** Game-install, CPI and app-install offers stay off the native store-safe list. */
export function offerHiddenInStoreSafe(
  offer: Pick<EarnOffer, 'category' | 'title' | 'provider' | 'featured' | 'description'>
): boolean {
  if (isFeaturedPlayerSurvey(offer)) return false;
  const provider = text(offer.provider).toLowerCase();
  if (provider === 'smarterpoker' || provider === 'smarter') return false;
  if (offer.category === 'surveys') return false;
  if (offer.category === 'games' || offer.category === 'app-installs') return true;
  return STORE_SAFE_INSTALL.test(`${offer.category} ${offer.title} ${offer.description ?? ''}`);
}

export function applyStoreSafeOffers(
  offers: readonly EarnOffer[],
  storeSafe: boolean
): EarnOffer[] {
  return storeSafe ? offers.filter((offer) => !offerHiddenInStoreSafe(offer)) : [...offers];
}

/** Store-safe mode hides the same install offers after they have been started. */
export function inProgressHiddenInStoreSafe(
  item: Pick<EarnInProgressOffer, 'category' | 'title' | 'provider'>,
  storeSafe: boolean
): boolean {
  if (!storeSafe) return false;
  return offerHiddenInStoreSafe({
    category: item.category,
    title: item.title,
    provider: item.provider,
    featured: false,
    description: '',
  });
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

function statedMinutesLabel(minutes: number | null | undefined): string {
  return minutes === null || minutes === undefined ? '' : `${minutes.toLocaleString('en-US')} Min`;
}

/**
 * The time words a player may see. A partner figure is named as the partner's.
 * A measured figure is not called a partner estimate. Unknown or missing time
 * is shown as nothing. Never invents minutes.
 */
export function microTaskShownTime(
  offer: Pick<EarnOffer, 'estimatedMinutes' | 'timeSource' | 'timeLabel'>
): string {
  if (offer.timeSource === 'unknown') return '';
  const label = text(offer.timeLabel);
  const minutes = statedMinutesLabel(offer.estimatedMinutes);
  if (offer.timeSource === 'partner') {
    if (label) return /partner/i.test(label) ? label : `Partner: ${label}`;
    return minutes ? `Partner: ${minutes}` : '';
  }
  if (offer.timeSource === 'measured') {
    if (label) return label.replace(/^partner:\s*/i, '');
    return minutes;
  }
  // New fields missing: today's behavior. A stated time only when minutes are real.
  if (label) return label;
  return minutes;
}

/** "Surveys · 12 Min", or just "Surveys" when nobody said how long it takes. */
export function microTaskTimeLine(
  offer: Pick<EarnOffer, 'categoryLabel' | 'estimatedMinutes' | 'timeSource' | 'timeLabel'>
): string {
  const time = microTaskShownTime(offer);
  return time ? `${offer.categoryLabel} · ${time}` : offer.categoryLabel;
}

/** The server's success words, or nothing. Never a rate computed from payout. */
export function microTaskSuccessLine(
  offer: Pick<EarnOffer, 'successLabel' | 'successSource'>
): string {
  if (offer.successSource === 'unknown') return '';
  return text(offer.successLabel);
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

/**
 * Our own survey, by who runs it, never by the `featured` flag alone. The World
 * Hub engine also marks its best paying PARTNER tasks featured, so reading the
 * flag would name a partner's task "Smarter.Poker Player Survey", pin it first
 * and send its press to our survey page. Same rule as the World Hub's
 * isFeaturedPlayerSurvey (src/lib/offerwall/feed/aggregate.mjs).
 */
export function isFeaturedPlayerSurvey(offer: {
  featured?: unknown;
  provider?: unknown;
  title?: unknown;
  category?: unknown;
  kind?: unknown;
}): boolean {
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

/** The https page of a market:// or itms-apps:// listing. Partners' Android links answer market://. */
function storePage(raw: string): string {
  const safe = allowedStoreUrl(raw);
  const url = safe ? new URL(safe) : null;
  if (url?.protocol === 'market:' && url.hostname === 'details') {
    return `https://play.google.com/store/apps/details${url.search}`;
  }
  if (url?.protocol === 'itms-apps:' && url.hostname) {
    return `https://${url.hostname}${url.pathname}${url.search}`;
  }
  return raw;
}

// A recognized store host alone can also serve search, account and redirect
// pages. Only the partner launch response may supply an app listing.
function appListing(raw: unknown): Extract<PartnerLaunchOutcome, { mode: 'store' }> | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  const safe = httpsUrl(storePage(raw));
  if (!safe) return null;
  const url = new URL(safe);
  if (
    url.origin === 'https://apps.apple.com' &&
    /^\/(?:[a-z]{2}\/)?app\/(?:[\w.%-]+\/)?id[1-9]\d*\/?$/i.test(url.pathname)
  ) {
    return { mode: 'store', storeName: 'Apple App Store', storeUrl: safe };
  }
  const ids = url.searchParams.getAll('id');
  if (
    url.origin === 'https://play.google.com' &&
    url.pathname === '/store/apps/details' &&
    ids.length === 1 &&
    /^[a-z]\w*(?:\.[a-z]\w*)+$/i.test(ids[0])
  ) {
    return { mode: 'store', storeName: 'Google Play', storeUrl: safe };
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
 * Only the player survey has an internal frame destination.
 */
export function microTaskStartPath(
  offer: Pick<EarnOffer, 'clickUrl' | 'startUrl' | 'featured' | 'title' | 'provider'>
): string | null {
  return isFeaturedPlayerSurvey(offer) ? PLAYER_SURVEY_PATH : null;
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

function normalizeStatSource(value: unknown): EarnStatSource | undefined {
  const key = text(value).toLowerCase();
  return STAT_SOURCES.has(key) ? (key as EarnStatSource) : undefined;
}

function normalizeSuccessRate(value: unknown): number | null {
  return normalizeConversion(value);
}

function normalizeServerRank(value: unknown): number | undefined {
  const rank = finiteNumber(value);
  return rank === null ? undefined : Math.floor(rank);
}

function normalizeValueScore(value: unknown): number | undefined {
  const score = finiteNumber(value);
  return score === null ? undefined : score;
}

function normalizeCount(value: unknown): number | undefined {
  const count = finiteNumber(value);
  if (count === null || count < 0) return undefined;
  return Math.floor(count);
}

function normalizeFunnel(value: unknown): EarnOfferFunnel | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const viewed = normalizeCount(raw.viewed);
  const clicked = normalizeCount(raw.clicked);
  const started = normalizeCount(raw.started);
  const credited = normalizeCount(raw.credited);
  if (
    viewed === undefined &&
    clicked === undefined &&
    started === undefined &&
    credited === undefined
  ) {
    return undefined;
  }
  return {
    viewed: viewed ?? 0,
    clicked: clicked ?? 0,
    started: started ?? 0,
    credited: credited ?? 0,
  };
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

function normalizeGuidance(raw: Record<string, unknown>): Partial<EarnOffer> {
  const effort = text(raw.effort) as EarnEffort;
  const first =
    raw.firstPayout && typeof raw.firstPayout === 'object'
      ? (raw.firstPayout as Record<string, unknown>)
      : null;
  const firstTitle = taskWords(text(first?.title));
  const firstDiamonds = Math.floor(finiteNumber(first?.diamonds) ?? 0);
  const warnings = [...new Set(asList(raw.warnings).map(text))].filter((w) =>
    OFFER_WARNINGS.has(w)
  );
  const holdDays = Math.floor(finiteNumber(raw.holdDays) ?? 0);
  const serverRank = normalizeServerRank(raw.serverRank ?? raw.server_rank);
  // Already in Title Case, with names such as iPhone spelled their own way.
  const toDo = asList(raw.toDo).map(text).filter(Boolean).slice(0, 3);
  return {
    ...(Object.keys(EFFORT_LABELS).includes(effort) ? { effort } : {}),
    ...(toDo.length > 0 ? { toDo } : {}),
    ...(firstTitle && firstDiamonds > 0
      ? { firstPayout: { title: firstTitle, diamonds: firstDiamonds } }
      : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(raw.moneyTask === true ? { moneyTask: true } : {}),
    ...(raw.paidBefore === true ? { paidBefore: true } : {}),
    ...(holdDays > 0 ? { holdDays } : {}),
    ...(typeof raw.deviceMatch === 'boolean' ? { deviceMatch: raw.deviceMatch } : {}),
    ...(serverRank !== undefined ? { serverRank } : {}),
  };
}

function normalizeStanding(raw: Record<string, unknown>): EarnTaskStanding {
  const stage = text(raw.stage) as EarnStage;
  const releaseAt = text(raw.releaseAt);
  const paidCount = Math.floor(finiteNumber(raw.paidMilestonesCount) ?? 0);
  return {
    ...(Object.keys(TASK_STAGES).includes(stage) ? { stage } : {}),
    ...(text(raw.stageNote) ? { stageNote: text(raw.stageNote) } : {}),
    ...(Number.isFinite(Date.parse(releaseAt)) ? { releaseAt } : {}),
    ...(paidCount > 0 ? { paidMilestonesCount: paidCount } : {}),
  };
}

/** "First Payout: 40 Diamonds At Level 5". Null when it is the whole reward or unknown. */
export function firstPayoutLine(
  offer: Pick<EarnOffer, 'firstPayout' | 'payoutDiamonds'>
): string | null {
  const first = offer.firstPayout;
  if (!first || first.diamonds >= offer.payoutDiamonds) return null;
  const amount = `First Payout: ${first.diamonds.toLocaleString('en-US')} Diamonds`;
  const place = first.title.match(/^(?:Reach(?:ed)? )?((?:Level|Stage|Wave|Round|Chapter) \S+)$/i);
  return place ? `${amount} At ${place[1]}` : `${amount}, ${first.title}`;
}

/** "Get Paid: 66 Diamonds When The Partner Confirms", or what pays first when that is known. */
export function payLine(
  offer: Pick<EarnOffer, 'firstPayout' | 'payoutDiamonds' | 'featured'>
): string {
  const amount = `${offer.payoutDiamonds.toLocaleString('en-US')} Diamonds`;
  return (
    firstPayoutLine(offer) ??
    (offer.featured
      ? `Get Paid: ${amount} As Soon As You Finish`
      : `Get Paid: ${amount} When The Partner Confirms`)
  );
}

export function holdLine(offer: Pick<EarnOffer, 'holdDays'>): string | null {
  return offer.holdDays ? `Large Reward: Arrives After A ${offer.holdDays} Day Check` : null;
}

const creditedStatus = (status: string) => /^(credited|completed?|paid)$/i.test(status);

/** Diamonds really arrived for this finished task. */
export function completedWasPaid(
  item: Pick<EarnCompletedOffer, 'stage' | 'status' | 'payoutDiamonds'>
): boolean {
  if (item.stage) {
    return item.stage === 'paid' || (item.stage === 'screened_out' && item.payoutDiamonds > 0);
  }
  if (/^reversed$/i.test(String(item.status || ''))) {
    return false;
  }
  return true;
}

/** Easy tasks for a first win, so there are none once any task has paid. */
export function visibleStarters(feed: EarnFeedState): EarnOffer[] {
  const paid =
    feed.completedOffers.some((item) =>
      item.stage ? item.stage === 'paid' : creditedStatus(item.status)
    ) || feed.inProgressOffers.some((item) => countPaidMilestones(item) > 0);
  if (paid) return [];
  const started = new Set(feed.inProgressOffers.map((item) => item.id));
  return (feed.starters ?? [])
    .map((id) => feed.offers.find((offer) => offer.id === id))
    .filter(
      (offer): offer is EarnOffer =>
        offer !== undefined && offer.deviceMatch !== false && !started.has(offer.id)
    )
    .slice(0, 3);
}

/** The tasks picked for finishing one like them, still open and doable here. */
export function becausePicks(feed: EarnFeedState): EarnOffer[] {
  const started = new Set(feed.inProgressOffers.map((item) => item.id));
  return (feed.because?.offerIds ?? [])
    .map((id) => feed.offers.find((offer) => offer.id === id))
    .filter(
      (offer): offer is EarnOffer =>
        offer !== undefined && worksHere(offer) && !started.has(offer.id)
    )
    .slice(0, 3);
}

/**
 * The one easy task for a player who needs Diamonds now. A first win while there is
 * none; after that one like the task that paid last, or the first easy one that asks
 * for no money. Null when this device has none left to do.
 */
export function easyTaskNow(feed: EarnFeedState): EarnOffer | null {
  const taken = new Set([...feed.inProgressOffers, ...feed.completedOffers].map((item) => item.id));
  const open = (offer: EarnOffer) => !offer.moneyTask && !taken.has(offer.id);
  return (
    visibleStarters(feed)[0] ??
    becausePicks(feed).find(open) ??
    listMicroTasks(feed.offers, { key: 'easy' }).tasks.find(
      (offer) => offer.effort === 'easy' && open(offer)
    ) ??
    null
  );
}

/**
 * A newer list in the places the player already sees. The first `reached` cards stay
 * as they are, and what is new comes after them, so a late answer never moves a card
 * that is being read. What is gone is gone.
 */
export function keepPlaces(
  next: readonly EarnOffer[],
  held: readonly string[],
  reached: number
): EarnOffer[] {
  const byId = new Map(next.map((offer) => [offer.id, offer]));
  const seen = held.slice(0, reached).flatMap((id) => byId.get(id) ?? []);
  const kept = new Set(seen);
  return [...seen, ...next.filter((offer) => !kept.has(offer))];
}

/** "You Are 15 Diamonds From A Diamond Spin". */
export function goalLine(goal: EarnGoal): string {
  const what = /^(an?|the|your) /i.test(goal.label)
    ? goal.label
    : `${/^[aeiou]/i.test(goal.label) ? 'An' : 'A'} ${goal.label}`;
  return `You Are ${goal.need.toLocaleString('en-US')} ${goal.need === 1 ? 'Diamond' : 'Diamonds'} From ${what}`;
}

/** The newest real payout in words. "Just" only means today. */
export function recentPayoutLine(
  payouts: readonly EarnRecentPayout[] | undefined,
  nowMs: number = Date.now()
): string | null {
  const latest = [...(payouts ?? [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (!latest) return null;
  const amount = `${latest.diamonds.toLocaleString('en-US')} ${latest.diamonds === 1 ? 'Diamond' : 'Diamonds'}`;
  const recent = nowMs - Date.parse(latest.at) < 24 * 60 * 60 * 1000;
  return recent
    ? `${latest.name} Just Earned ${amount}`
    : `${latest.name} Earned ${amount} On ${monthDay(latest.at)}`;
}

/** "January 1", on the player's own calendar. */
export function monthDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
}

function normalizeGoal(input: unknown): EarnGoal | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const label = titleCase(text(raw.label));
  const target = finiteNumber(raw.target);
  const have = finiteNumber(raw.have);
  const need = Math.ceil(finiteNumber(raw.need) ?? 0);
  if (!label || target === null || have === null || need <= 0) return null;
  return { label, target, have, need, offerIds: asList(raw.offerIds).map(text).filter(Boolean) };
}

function normalizeBecause(input: unknown): EarnBecause | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const title = text(raw.title);
  const offerIds = asList(raw.offerIds).map(text).filter(Boolean);
  return title && offerIds.length > 0 ? { title, offerIds } : null;
}

/** Our own art route and nothing else: a picture never loads from a partner's site. */
function appPicture(value: unknown): string | null {
  const path = text(value);
  return path.startsWith(`${OFFERWALL_ART_PATH}?`) ? path : null;
}

function normalizeRecentPayouts(input: unknown): EarnRecentPayout[] {
  return asList(input).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const raw = entry as Record<string, unknown>;
    const name = text(raw.name);
    const diamonds = Math.floor(finiteNumber(raw.diamonds) ?? 0);
    const at = text(raw.at);
    return name && diamonds > 0 && Number.isFinite(Date.parse(at)) ? [{ name, diamonds, at }] : [];
  });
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

export function taskWords(value: string) {
  return titleCase(value.replace(/[$]\s*(?=\d)/g, 'USD ')).replace(/\bI(Phone|Pad|OS)\b/g, 'i$1');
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
    // Whole: a card without steps has only this to say what to do.
    return rawDesc;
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

export function countPaidMilestones(
  item: Pick<EarnInProgressOffer, 'milestones' | 'paidMilestones' | 'paidMilestonesCount'>
): number {
  const named = item.milestones.filter((step) =>
    isMilestonePaid(step, item.paidMilestones ?? [])
  ).length;
  // The server's count also knows a step the partner paid under another name.
  return Math.min(item.milestones.length, Math.max(named, item.paidMilestonesCount ?? 0));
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
  const timeSource = normalizeStatSource(raw.timeSource ?? raw.time_source);
  const timeLabel = text(raw.timeLabel ?? raw.time_label);
  const estimatedMinutes =
    timeSource === 'unknown'
      ? null
      : reportedMicroTaskMinutes(
          raw.estimatedMinutes ?? raw.estimated_minutes ?? raw.lengthMinutes ?? raw.loi
        );
  const successSource = normalizeStatSource(raw.successSource ?? raw.success_source);
  const successLabel = text(raw.successLabel ?? raw.success_label);
  const successRate =
    successSource === 'unknown' ? null : normalizeSuccessRate(raw.successRate ?? raw.success_rate);
  const valueScore = normalizeValueScore(raw.valueScore ?? raw.value_score);
  const qualityScore = normalizeValueScore(raw.qualityScore ?? raw.quality_score);
  const funnel = normalizeFunnel(raw.funnel);
  const thumbsUp = normalizeCount(raw.thumbsUp ?? raw.thumbs_up);
  const thumbsDown = normalizeCount(raw.thumbsDown ?? raw.thumbs_down);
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
  const appImage = appPicture(raw.appImage);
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
    ...(appImage ? { appImage } : {}),
    ...(partnerImg ? { partnerImage: partnerImg } : {}),
    category,
    categoryLabel: categoryLabel(rawCategory),
    payoutDiamonds: effectiveDiamonds,
    ...(text(raw.buys) ? { buys: text(raw.buys) } : {}),
    estimatedMinutes,
    ...(timeSource ? { timeSource } : {}),
    ...(timeLabel ? { timeLabel } : {}),
    ...(typicalCreditMinutes !== null ? { typicalCreditMinutes } : {}),
    ...(fastCredit ? { fastCredit: true } : {}),
    devices: normalizeDevices(raw),
    rating,
    ratingCount,
    ...(userRating !== null ? { userRating } : {}),
    conversion: normalizeConversion(raw.conversion ?? raw.cvr ?? raw.successRate ?? raw.likelihood),
    ...(raw.successRate !== undefined || raw.success_rate !== undefined || successRate !== null
      ? { successRate }
      : {}),
    ...(successSource ? { successSource } : {}),
    ...(successLabel ? { successLabel } : {}),
    ...(valueScore !== undefined ? { valueScore } : {}),
    ...(qualityScore !== undefined ? { qualityScore } : {}),
    ...(funnel ? { funnel } : {}),
    ...(thumbsUp !== undefined ? { thumbsUp } : {}),
    ...(thumbsDown !== undefined ? { thumbsDown } : {}),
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
    ...normalizeGuidance(raw),
  };
}

/** A payment that named no task, numbered by its place in the list. The place moves. */
const PLACE_IN_LIST = /:ledger-\d+$/;

function normalizeCompletedOffer(input: unknown): EarnCompletedOffer | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const named = text(raw.id || raw.offerId || raw.offer_id);
  if (!named) return null;
  const provider = text(raw.provider);
  const payment = text(raw.transactionId || raw.transaction_id);
  const id = PLACE_IN_LIST.test(named) && payment ? `${provider}:tx-${payment}` : named;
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
    status: text(raw.status) || (id === 'smarterpoker:player-survey' ? 'unknown' : 'credited'),
    category,
    categoryLabel: categoryLabel(rawCategory),
    image: text(raw.image || raw.imageUrl || raw.image_url),
    ...normalizeStanding(raw),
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
  const creditedRaw = finiteNumber(raw.creditedDiamonds ?? raw.credited_diamonds);
  const timeLeft = text(raw.timeLeftWords ?? raw.time_left_words);
  const deadlineListed = raw.deadlineListed ?? raw.deadline_listed;
  const timeSource = normalizeStatSource(raw.timeSource ?? raw.time_source) ?? matched?.timeSource;
  const timeLabel = text(raw.timeLabel ?? raw.time_label) || matched?.timeLabel || '';
  const estimatedMinutes =
    timeSource === 'unknown'
      ? null
      : reportedMicroTaskMinutes(
          raw.estimatedMinutes ??
            raw.claimedMinutes ??
            raw.claimed_minutes ??
            matched?.estimatedMinutes
        );
  return {
    id: matched?.id || compositeId,
    offerId: rawOfferId,
    provider: provider || matched?.provider || '',
    title: text(raw.title) || matched?.title || rawOfferId,
    payoutDiamonds:
      diamonds !== null && diamonds > 0 ? Math.floor(diamonds) : (matched?.payoutDiamonds ?? 0),
    estimatedMinutes,
    ...(timeSource ? { timeSource } : {}),
    ...(timeLabel ? { timeLabel } : {}),
    ...(typicalCreditMinutes !== null ? { typicalCreditMinutes } : {}),
    category,
    categoryLabel: categoryLabel(rawCategory),
    startedAt,
    ...(claimEligibleAt ? { claimEligibleAt } : {}),
    canClaimMissing: computeCanClaimMissing(raw, startedAt),
    claimSubmitted,
    image: text(raw.image) || matched?.image || '',
    // The feed sends a started task's address as startUrl.
    clickUrl: text(raw.clickUrl) || text(raw.startUrl) || matched?.clickUrl || '',
    startUrl: text(raw.startUrl) || matched?.startUrl || '',
    milestones:
      normalizeMilestones(raw).length > 0 ? normalizeMilestones(raw) : (matched?.milestones ?? []),
    ...(paidMilestones.length > 0
      ? { paidMilestones }
      : matched?.paidMilestones && matched.paidMilestones.length > 0
        ? { paidMilestones: matched.paidMilestones }
        : {}),
    ...(creditedRaw !== null ? { creditedDiamonds: Math.max(0, Math.floor(creditedRaw)) } : {}),
    ...(timeLeft ? { timeLeftWords: timeLeft } : {}),
    ...(deadlineListed === true || deadlineListed === false
      ? { deadlineListed }
      : deadlineListed === 'true' || deadlineListed === 1
        ? { deadlineListed: true }
        : deadlineListed === 'false' || deadlineListed === 0
          ? { deadlineListed: false }
          : {}),
    ...normalizeStanding(raw),
    ...normalizeTicket(raw),
  };
}

function normalizeTicket(raw: Record<string, unknown>): {
  ticket?: string;
  ticketStatus?: string;
  ticketStatusWords?: string;
} {
  const ticket = text(raw.ticket);
  const ticketStatus = text(raw.ticketStatus || raw.ticket_status);
  const ticketStatusWords = text(raw.ticketStatusWords || raw.ticket_status_words);
  return {
    ...(ticket ? { ticket } : {}),
    ...(ticketStatus ? { ticketStatus } : {}),
    ...(ticketStatusWords ? { ticketStatusWords } : {}),
  };
}

function normalizeHold(input: unknown): EarnHold | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const id = text(raw.id);
  const title = text(raw.title);
  const status = text(raw.status).toLowerCase() as EarnHoldStatus;
  if (!id || !title || !(status in HOLD_STATUS_WORDS)) return null;
  const diamonds = finiteNumber(raw.diamonds ?? raw.payoutDiamonds);
  const releaseAt = text(raw.releaseAt || raw.release_at);
  const createdAt = text(raw.createdAt || raw.created_at);
  return {
    id,
    provider: text(raw.provider),
    offerId: text(raw.offerId || raw.offer_id),
    title,
    diamonds: diamonds === null ? 0 : Math.max(0, Math.floor(diamonds)),
    status,
    releaseAt: Number.isFinite(Date.parse(releaseAt)) ? releaseAt : '',
    createdAt: Number.isFinite(Date.parse(createdAt)) ? createdAt : '',
    transactionId: text(raw.transactionId || raw.transaction_id),
  };
}

/** Words after a missing-credit claim. A claim never credits Diamonds. */
export function missingClaimFeedback(answer: MissingClaimAnswer): string {
  const ticket = text(answer.ticket);
  const words = text(answer.ticketStatusWords);
  const ticketBit = ticket ? ` Your Ticket Is ${ticket}.` : '';
  const wordsBit = words ? ` ${words}` : '';
  if (answer.duplicate) {
    return `You Already Have A Request Open For This Task.${ticketBit}${wordsBit}`.trim();
  }
  return `We Have Your Request.${ticketBit}${wordsBit}`.trim();
}

export function holdUnlockLine(hold: Pick<EarnHold, 'releaseAt'>): string | null {
  return hold.releaseAt ? `Unlock Date: ${monthDay(hold.releaseAt)}` : null;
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
    ...(offer.timeSource ? { timeSource: offer.timeSource } : {}),
    ...(offer.timeLabel ? { timeLabel: offer.timeLabel } : {}),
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

function completedIds(
  payload: Record<string, unknown>,
  counts: (status: string) => boolean = () => true
): Set<string> {
  const ids = new Set<string>();
  for (const row of asList(payload.completed)) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    if (!counts(text(item.status).toLowerCase())) continue;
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

function savedPendingKey(userId?: string): string {
  return `${LOCAL_SAVED_PENDING_PREFIX}${text(userId) || 'anon'}`;
}

/**
 * Saves this device has made that the account does not have yet: offer id to
 * saved or not. Null until the device's own saves have been handed over once.
 */
function readPendingSaves(userId?: string): Record<string, boolean> | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(savedPendingKey(userId)) ?? 'null');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, boolean>)
      : null;
  } catch {
    return null;
  }
}

function writePendingSaves(userId: string | undefined, pending: Record<string, boolean>): void {
  try {
    localStorage.setItem(savedPendingKey(userId), JSON.stringify(pending));
  } catch {
    // Storage may be unavailable; the account still has what it was sent.
  }
}

/**
 * Notes one save or unsave for the account, for the next time it can be reached.
 * Until an account has answered once, this device's whole list is what it will get.
 */
export function queueSavedMicroTask(userId: string, offerId: string, saved: boolean): void {
  if (!readPendingSaves(userId)) return;
  writePendingSaves(userId, { ...readPendingSaves(userId), [offerId]: saved });
}

/**
 * The account's saves with this device's unsent changes on top. The first time
 * an account answers, everything this device had saved is queued for it, once.
 */
export function mergeSavedMicroTasks(userId: string, serverSaved: readonly string[]): string[] {
  let pending = readPendingSaves(userId);
  if (!pending) {
    pending = {};
    for (const id of readSavedMicroTaskIds(userId))
      if (!serverSaved.includes(id)) pending[id] = true;
    writePendingSaves(userId, pending);
  }
  const merged = new Set(serverSaved);
  for (const [id, saved] of Object.entries(pending)) {
    if (saved) merged.add(id);
    else merged.delete(id);
  }
  const ids = [...merged];
  writeSavedMicroTaskIds(userId, ids);
  return ids;
}

/**
 * Sends the queued saves one at a time, removals first so they make room. The
 * queue is read again after every answer, so a Save or Unsave pressed while an
 * earlier send is in flight is not left behind. What could not be sent stays
 * queued. One the server refuses is undone here, and its words come back.
 */
export async function sendPendingSaves(
  userId: string,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<string> {
  let refused = '';
  const attempted = new Set<string>();
  while (true) {
    const queued = Object.entries(readPendingSaves(userId) ?? {}).sort(
      (a, b) => Number(a[1]) - Number(b[1])
    );
    const next = queued.find(([offerId, saved]) => !attempted.has(`${offerId}:${saved}`));
    if (!next) return refused;
    const [offerId, saved] = next;
    attempted.add(`${offerId}:${saved}`);
    const answer = await postOfferwall(OFFERWALL_SAVED_PATH, { offerId, saved }, opts.fetchImpl);
    const isRefused = answer.status === 400 || answer.status === 409;
    if (!answer.ok && !isRefused) return refused;
    const now = readPendingSaves(userId) ?? {};
    // Pressed again while this was on its way: the newer choice stays queued.
    if (now[offerId] !== saved) continue;
    delete now[offerId];
    writePendingSaves(userId, now);
    if (!isRefused) continue;
    refused =
      answer.error || (saved ? 'This Task Could Not Be Saved.' : 'This Task Could Not Be Removed.');
    if (Array.isArray(answer.payload.saved)) {
      writeSavedMicroTaskIds(
        userId,
        answer.payload.saved.map((item) => text(item)).filter(Boolean)
      );
    } else if (saved) {
      writeSavedMicroTaskIds(
        userId,
        readSavedMicroTaskIds(userId).filter((id) => id !== offerId)
      );
    } else {
      const ids = readSavedMicroTaskIds(userId);
      if (!ids.includes(offerId)) writeSavedMicroTaskIds(userId, [offerId, ...ids]);
    }
  }
}

/** Held for this page when storage cannot keep the id. */
let microTaskDeviceMemory = '';

/** Create the first-party Micro Tasks device id once, then reuse it. */
function microTaskDeviceId(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const held = text(window.localStorage.getItem(MICRO_TASK_DEVICE_STORAGE_KEY));
      if (held) {
        microTaskDeviceMemory = held;
        return held;
      }
      const created = uuid();
      window.localStorage.setItem(MICRO_TASK_DEVICE_STORAGE_KEY, created);
      microTaskDeviceMemory = created;
      return created;
    }
  } catch {
    // Private mode can refuse storage; still send an id for this page.
  }
  if (!microTaskDeviceMemory) microTaskDeviceMemory = uuid();
  return microTaskDeviceMemory;
}

/** Headers World Hub reads on Micro Tasks start and launch. */
function microTaskFraudHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'X-Sp-Device': microTaskDeviceId() };
  if (typeof navigator !== 'undefined' && navigator.webdriver === true) {
    headers['X-Sp-Webdriver'] = '1';
  }
  return headers;
}

/** A request that is never waited on forever, so a slow network ends in Try Again. */
function waitedFetch(fetchImpl: typeof fetch, path: string, init: RequestInit): Promise<Response> {
  return runWithRequestDeadline((signal) => fetchImpl(path, { ...init, signal }), {
    timeoutMs: OFFERWALL_WAIT_MS,
    signal: init.signal ?? undefined,
  });
}

/** This player cannot do it any more: its partner ended it, or it is closed where they are. */
const taskHasEnded = (response: Response, payload: Record<string, unknown>) =>
  response.status === 410 ||
  payload.code === 'task_ended' ||
  payload.code === 'not_in_your_country';

export const TASK_ENDED = 'This Task Has Ended. Please Pick Another One.';

/** One signed-in POST. `error` is the server's words, never its code. */
async function postOfferwall(
  path: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch
): Promise<{
  ok: boolean;
  ended: boolean;
  /** 0 when nothing answered. */
  status: number;
  payload: Record<string, unknown>;
  error: string;
}> {
  const failed = (
    error: string,
    status = 0,
    ended = false,
    payload: Record<string, unknown> = {}
  ) => ({
    ok: false,
    ended,
    status,
    payload,
    error,
  });
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) reportError(error, 'earnDiamondsFeed.post_session');
    const token = error ? undefined : data.session?.access_token;
    if (!token) return failed('Sign In Again And Retry.');
    const response = await waitedFetch(fetchImpl, path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: offerwallRequestHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok && payload.ok === true) {
      return { ok: true, ended: false, status: response.status, payload, error: '' };
    }
    if (response.status === 401) return failed('Sign In Again And Retry.', 401);
    const said = text(payload.error);
    return failed(
      said && !/^[A-Z0-9_]+$/i.test(said) ? titleCase(said) : '',
      response.status,
      taskHasEnded(response, payload),
      payload
    );
  } catch {
    return failed('');
  }
}

/** Opens a Help Ticket about one task. The server adds its start time and stage. */
export async function askForTaskHelp(
  item: Pick<EarnInProgressOffer, 'provider' | 'id'> & { offerId?: string },
  note: string,
  /** `picture`: a JPEG data URL from screenshotProof. */
  opts: { picture?: string; fetchImpl?: typeof fetch } = {}
): Promise<{ ok: boolean; words: string }> {
  const answer = await postOfferwall(
    OFFERWALL_HELP_PATH,
    {
      provider: item.provider,
      offerId: item.offerId || item.id,
      note: note.trim(),
      ...(opts.picture ? { proof: { dataUrl: opts.picture } } : {}),
    },
    opts.fetchImpl
  );
  if (!answer.ok) {
    return {
      ok: false,
      words: answer.error || 'Your Request Was Not Sent. Check Your Connection And Try Again.',
    };
  }
  const ticket = text(answer.payload.ticket);
  // Said only when a picture was sent: whether it was kept, in the server's words.
  const proof = (answer.payload.proof ?? {}) as Record<string, unknown>;
  const said = opts.picture
    ? titleCase(text(proof.stored === true ? proof.note : proof.error))
    : '';
  const about = said ? ` ${said.replace(/[.!?]*$/, '.')}` : '';
  if (answer.payload.duplicate === true) {
    return {
      ok: true,
      words: `You Already Have A Request Open For This Task.${ticket ? ` Your Ticket Is ${ticket}.` : ''}${about}`,
    };
  }
  return {
    ok: true,
    words: ticket
      ? `We Have Your Request. Your Ticket Is ${ticket}.${about}`
      : `We Have Your Request. Our Team Will Look Into It.${about}`,
  };
}

/** The address that opens one task: `/promotions?view=micro&task=<offer id>`, or the
 *  same under `/clubs/<club>`. PromotionsPage reads it. */
export function microTaskPath(offerId: string, clubId?: string | null): string {
  const page = clubId ? `/clubs/${clubId}/promotions` : '/promotions';
  return `${page}?view=micro&task=${encodeURIComponent(offerId)}`;
}

/** A task that runs only on a phone, read on a computer. */
export function needsPhone(offer: EarnOffer): boolean {
  return (
    detectCurrentDevice() === 'web' &&
    !worksHere(offer) &&
    offer.devices.some((device) => device === 'ios' || device === 'android')
  );
}

/** "Runs On An iPhone Or iPad", in the partner's own device list. */
export function phoneLine(offer: Pick<EarnOffer, 'devices'>): string {
  const ios = offer.devices.includes('ios');
  const android = offer.devices.includes('android');
  if (ios && android) return 'Runs On A Phone';
  return ios ? 'Runs On An iPhone Or iPad' : 'Runs On An Android Phone';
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
  const currentIds = completedOffers.map((item) => item.id).filter(Boolean);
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
  for (const item of completedOffers) {
    if (item.id && !PLACE_IN_LIST.test(item.id) && !previousIds.has(item.id)) {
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

/** Whether a task can be done on the device in the player's hand. */
function worksHere(offer: EarnOffer): boolean {
  // The server read this device when it answered. A device nobody can name shows everything.
  if (typeof offer.deviceMatch === 'boolean') return offer.deviceMatch;
  if (typeof navigator === 'undefined' || !navigator.userAgent) return true;
  if (offer.devices.length === 0) return true;
  return offer.devices.includes(detectCurrentDevice());
}

function matchesSearchQuery(offer: EarnOffer, query: string): boolean {
  const q = text(query).toLowerCase();
  if (!q) return true;
  if (offer.title.toLowerCase().includes(q) || taskWords(offer.title).toLowerCase().includes(q))
    return true;
  if (offer.description.toLowerCase().includes(q)) return true;
  if (offer.categoryLabel.toLowerCase().includes(q)) return true;
  if (offer.provider.toLowerCase().includes(q)) return true;
  if (partnerLabel(offer.provider).toLowerCase().includes(q)) return true;
  return offer.milestones.some((m) => m.title.toLowerCase().includes(q));
}

const byReward = (a: EarnOffer, b: EarnOffer) =>
  b.payoutDiamonds - a.payoutDiamonds || a.id.localeCompare(b.id);

/** The server's own order, easy first. Without one, the highest reward leads. */
const byServer = (a: EarnOffer, b: EarnOffer) =>
  a.serverRank !== undefined && b.serverRank !== undefined
    ? a.serverRank - b.serverRank
    : byReward(a, b);

/** The server weighs effort. An older one does not, and then no task is called easy. */
export const effortIsKnown = (offers: readonly EarnOffer[]) => offers.some((offer) => offer.effort);

/**
 * Whether Easy holds a task besides our own survey that this player can do here. The
 * list opens on Easy only then: opened on the survey alone it read as "no tasks" to a
 * player with seventeen others (live check, 2026-12-27).
 */
export const easyHasTasks = (offers: readonly EarnOffer[]) =>
  offers.some(
    (offer) =>
      offer.effort === 'easy' &&
      !offer.featured &&
      (offer.phonePreview === true || worksHere(offer))
  );

const KEY_SHOWS: Record<MicroTaskKey, (offer: EarnOffer, saved: ReadonlySet<string>) => boolean> = {
  easy: (offer) => offer.effort === 'easy' || offer.featured,
  top: () => true,
  games: (offer) => offer.category === 'games',
  surveys: (offer) => offer.category === 'surveys',
  saved: (offer, saved) => saved.has(offer.id),
};

/**
 * The tasks under one key, and how many more another device could do. A search
 * looks through every task, whichever key was lit.
 */
export function listMicroTasks(
  offers: readonly EarnOffer[],
  options: { key: MicroTaskKey; query?: string; saved?: ReadonlySet<string>; allDevices?: boolean }
): {
  tasks: EarnOffer[];
  elsewhere: number;
  /** Read on a computer, and a phone can do every one of those. */
  onPhone: boolean;
} {
  const query = text(options.query);
  const saved = options.saved ?? new Set<string>();
  const wanted = offers.filter((offer) =>
    query ? matchesSearchQuery(offer, query) : KEY_SHOWS[options.key](offer, saved)
  );
  const tasks = options.allDevices
    ? wanted
    : wanted.filter((offer) => offer.phonePreview || worksHere(offer));
  return {
    tasks: [...tasks].sort(options.key === 'top' && !query ? byReward : byServer),
    elsewhere: wanted.length - tasks.length,
    onPhone: wanted.every((offer) => worksHere(offer) || needsPhone(offer)),
  };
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

/** Player Survey stays first while it is listed. The daily offer sits under it. */
export function pinFeaturedDaily(offers: EarnOffer[], dailyId: string | undefined): EarnOffer[] {
  if (!dailyId) return offers;
  const daily = offers.find((offer) => offer.id === dailyId);
  if (!daily) return offers;
  const survey = offers.filter((offer) => offer.featured);
  const rest = offers.filter((offer) => !offer.featured && offer.id !== dailyId);
  return [...survey, daily, ...rest];
}

function normalizeFeaturedDaily(
  input: unknown,
  listed: ReadonlyMap<string, EarnOffer>
): EarnFeaturedDaily | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const nested = raw.offer && typeof raw.offer === 'object' ? raw.offer : raw;
  const offer = normalizeEarnOffer(nested);
  if (!offer || !listed.has(offer.id)) return null;
  const bonus = finiteNumber(raw.bonusDiamonds ?? raw.bonus_diamonds ?? raw.bonus);
  return {
    offer: listed.get(offer.id) ?? offer,
    ...(bonus !== null && bonus > 0 ? { bonusDiamonds: Math.floor(bonus) } : {}),
  };
}

function normalizeStreak(input: unknown): EarnFeedStreak | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const currentDays = finiteNumber(raw.currentDays ?? raw.current_days);
  const bestDays = finiteNumber(raw.bestDays ?? raw.best_days);
  if (currentDays === null && bestDays === null) return null;
  const earnedToday = finiteNumber(raw.earnedTodayCount ?? raw.earned_today_count);
  const explicitActive = raw.activeToday ?? raw.active_today;
  const nextDailyDiamonds = finiteNumber(raw.nextDailyDiamonds ?? raw.next_daily_diamonds);
  const nextBonusDiamonds = finiteNumber(raw.nextBonusDiamonds ?? raw.next_bonus_diamonds);
  const nextMilestoneDays = finiteNumber(raw.nextMilestoneDays ?? raw.next_milestone_days);
  return {
    currentDays: Math.max(0, Math.floor(currentDays ?? 0)),
    bestDays: bestDays !== null ? Math.max(0, Math.floor(bestDays)) : 0,
    activeToday:
      explicitActive !== undefined && explicitActive !== null
        ? Boolean(explicitActive)
        : (earnedToday ?? 0) > 0,
    ...(nextDailyDiamonds !== null
      ? { nextDailyDiamonds: Math.max(0, Math.floor(nextDailyDiamonds)) }
      : {}),
    ...(nextBonusDiamonds !== null
      ? { nextBonusDiamonds: Math.max(0, Math.floor(nextBonusDiamonds)) }
      : {}),
    ...(nextMilestoneDays !== null
      ? { nextMilestoneDays: Math.max(0, Math.floor(nextMilestoneDays)) }
      : {}),
  };
}

function normalizeReferralProgress(input: unknown): EarnFeedReferralProgress | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  // The names loadReferralProgress in the World Hub feed sends.
  const completedCount = finiteNumber(raw.verifiedCount);
  const totalReferrals = finiteNumber(raw.totalInvited);
  const chipsEarned = finiteNumber(raw.chipsPaid);
  if (completedCount === null && chipsEarned === null && totalReferrals === null) {
    return null;
  }
  const completed = Math.max(0, Math.floor(completedCount ?? 0));
  const total = Math.max(completed, Math.floor(totalReferrals ?? 0));
  return {
    completedCount: completed,
    pendingCount: total - completed,
    chipsEarned: Math.max(0, Math.floor(chipsEarned ?? 0)),
    totalReferrals: total,
  };
}

export function readEarnFeedBundle(
  payload: unknown,
  opts: { userId?: string; storeSafe?: boolean } = {}
): {
  offers: EarnOffer[];
  inProgressOffers: EarnInProgressOffer[];
  completedOffers: EarnCompletedOffer[];
  holds: EarnHold[];
  streak?: EarnFeedStreak | null;
  referralProgress?: EarnFeedReferralProgress | null;
  starters?: string[];
  goal?: EarnGoal | null;
  because?: EarnBecause | null;
  recentPayouts?: EarnRecentPayout[];
  saved?: string[];
  surveysPending?: boolean;
  historyUnread?: boolean;
  tasksUnread?: boolean;
  storeSafe?: boolean;
  featuredDaily?: EarnFeaturedDaily | null;
} {
  const source = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const storeSafe =
    opts.storeSafe === true || source.storeSafe === true || offerwallFromNativeApp();
  const done = completedIds(source);
  // The server lists a task again once its payment was taken back.
  const closed = completedIds(source, (status) => status !== 'reversed');
  const seen = new Set<string>();
  const rawOffers: EarnOffer[] = [];
  // These are requirements, never a second set of launchable offers.
  const previews: EarnOffer[] = [];
  if (!storeSafe && detectCurrentDevice() === 'web') {
    for (const raw of asList(source.phonePreviews)) {
      const offer = normalizeEarnOffer(raw);
      if (!offer || offer.featured || offer.deviceMatch !== false || !needsPhone(offer)) continue;
      previews.push({ ...offer, phonePreview: true, clickUrl: '', startUrl: '' });
    }
  }
  const featuredRow = source.featured ? normalizeEarnOffer(source.featured) : null;
  const dailySource =
    source.featuredDaily && typeof source.featuredDaily === 'object'
      ? ((source.featuredDaily as Record<string, unknown>).offer ?? source.featuredDaily)
      : (source.featured_daily ?? null);
  const dailyRow = dailySource ? normalizeEarnOffer(dailySource) : null;
  const rows = [
    ...(featuredRow ? [featuredRow] : []),
    ...(dailyRow ? [dailyRow] : []),
    ...asList(source.offers).map(normalizeEarnOffer),
    ...previews,
  ];
  for (const offer of rows) {
    if (!offer || seen.has(offer.id)) continue;
    if (offer.completed || (!offer.repeatable && closed.has(offer.id))) continue;
    seen.add(offer.id);
    rawOffers.push(offer);
  }
  // A server that sent ranks keeps them. An older server that weighs effort is
  // listed easy first, so its place in that list is the rank.
  const rankedByServer = rawOffers.some((offer) => offer.serverRank !== undefined);
  if (rankedByServer) {
    rawOffers.forEach((offer, index) => {
      if (offer.serverRank === undefined) offer.serverRank = index;
    });
  } else if (effortIsKnown(rawOffers)) {
    rawOffers.forEach((offer, index) => (offer.serverRank = index));
  }

  const screened = pinFeaturedSurvey(
    applyStoreSafeOffers([...rawOffers].sort(byReward), storeSafe)
  );
  const featuredDaily = normalizeFeaturedDaily(
    source.featuredDaily ?? source.featured_daily,
    new Map(screened.map((offer) => [offer.id, offer]))
  );
  const offers = pinFeaturedDaily(screened, featuredDaily?.offer.id);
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
  const serverInProgressIds = new Set<string>();
  const rememberInProgress = (item: EarnInProgressOffer) => {
    seenInProgress.add(item.id);
    serverInProgressIds.add(item.id);
    serverInProgressIds.add(item.offerId);
  };
  for (const entry of serverInProgress) {
    const normalized = normalizeInProgressOffer(entry, offerLookup);
    if (!normalized) continue;
    if (done.has(normalized.id) || done.has(normalized.offerId)) continue;
    if (seenInProgress.has(normalized.id)) continue;
    rememberInProgress(normalized);
    if (inProgressHiddenInStoreSafe(normalized, storeSafe)) continue;
    inProgressOffers.push(normalized);
  }
  // A start remembered on this device is not a listing. Keep it only while the
  // screened feed still returns the task as available or already in progress.
  for (const entry of readLocalStartedMicroTasks(opts.userId)) {
    const normalized = normalizeInProgressOffer(entry, offerLookup);
    if (!normalized) continue;
    if (done.has(normalized.id) || done.has(normalized.offerId)) continue;
    if (seenInProgress.has(normalized.id)) continue;
    if (
      offerLookup.get(normalized.id)?.phonePreview ||
      offerLookup.get(normalized.offerId)?.phonePreview
    )
      continue;
    if (inProgressHiddenInStoreSafe(normalized, storeSafe)) continue;
    if (
      !offerLookup.has(normalized.id) &&
      !offerLookup.has(normalized.offerId) &&
      !serverInProgressIds.has(normalized.id) &&
      !serverInProgressIds.has(normalized.offerId)
    ) {
      continue;
    }
    seenInProgress.add(normalized.id);
    inProgressOffers.push(normalized);
  }

  const streak = normalizeStreak(source.streak);
  const referralProgress = normalizeReferralProgress(
    source.referralProgress ?? source.referral_progress
  );
  const starters = asList(source.starters)
    .map(text)
    .filter((id) => offerLookup.has(id));
  const goal = normalizeGoal(source.goal);
  const because = normalizeBecause(source.because);
  const recentPayouts = normalizeRecentPayouts(source.recentPayouts);
  const holds: EarnHold[] = [];
  const seenHolds = new Set<string>();
  for (const entry of asList(source.holds)) {
    const normalized = normalizeHold(entry);
    if (!normalized || seenHolds.has(normalized.id)) continue;
    seenHolds.add(normalized.id);
    holds.push(normalized);
  }

  return {
    offers,
    inProgressOffers,
    completedOffers,
    holds,
    ...(streak ? { streak } : {}),
    ...(referralProgress ? { referralProgress } : {}),
    ...(starters.length > 0 ? { starters } : {}),
    ...(goal ? { goal } : {}),
    ...(because ? { because } : {}),
    ...(recentPayouts.length > 0 ? { recentPayouts } : {}),
    ...(source.surveysPending === true ? { surveysPending: true } : {}),
    ...(source.historyKnown === false ? { historyUnread: true } : {}),
    ...(offers.length === 0 && asList(source.failures).length > 0 ? { tasksUnread: true } : {}),
    // An account whose saves could not be read has not said it has none.
    ...(Array.isArray(source.saved) && source.savedKnown !== false
      ? { saved: source.saved.map(text).filter(Boolean) }
      : {}),
    ...(storeSafe ? { storeSafe: true } : {}),
    ...(featuredDaily ? { featuredDaily } : {}),
  };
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
  const response = await waitedFetch(fetchImpl, earnDiamondsFeedUrl(), {
    method: 'GET',
    credentials: 'same-origin',
    headers: offerwallRequestHeaders(token),
    signal: opts.signal,
  });
  if (response.status === 401) {
    return {
      status: 'signed_out',
      offers: [],
      inProgressOffers: [],
      completedOffers: [],
      error: '',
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
    storeSafe:
      (payload &&
        typeof payload === 'object' &&
        (payload as { storeSafe?: unknown }).storeSafe === true) ||
      offerwallFromNativeApp(),
  });
  const totalItems =
    bundle.offers.length +
    bundle.inProgressOffers.length +
    bundle.completedOffers.length +
    bundle.holds.length;
  if (totalItems === 0 && bundle.tasksUnread) {
    return { ...NO_TASKS, status: 'error', error: 'Micro Tasks Could Not Be Loaded' };
  }
  return { status: totalItems === 0 ? 'empty' : 'ready', ...bundle, error: '' };
}

/** True when the screened feed still returns this task as available or in progress. */
export function offerListedOnFeed(
  feed: Pick<EarnFeedState, 'offers' | 'inProgressOffers'>,
  offerId: string
): boolean {
  const id = text(offerId);
  if (!id) return false;
  return (
    feed.offers.some((offer) => offer.id === id) ||
    feed.inProgressOffers.some((item) => item.id === id || item.offerId === id)
  );
}

/** A newer answer over the one on screen. What the newer one could not read stays as it was. */
export function newerTasks(held: EarnFeedState | null | undefined, next: EarnFeedState) {
  if (held?.status !== 'ready' && held?.status !== 'empty') return next;
  if (next.status === 'error') return held;
  if (next.status === 'signed_out') return next;
  let feed = next;
  if (next.historyUnread) {
    const finished = new Set(
      held.completedOffers.filter((item) => item.status !== 'reversed').map((item) => item.id)
    );
    feed = {
      ...next,
      status: 'ready',
      offers: next.offers.filter((offer) => offer.repeatable || !finished.has(offer.id)),
      // History that could not be read keeps the last screened in-progress rows.
      inProgressOffers: [
        ...held.inProgressOffers,
        ...next.inProgressOffers.filter(
          (item) => !finished.has(item.id) && !held.inProgressOffers.some((h) => h.id === item.id)
        ),
      ],
      completedOffers: held.completedOffers,
      holds: held.holds,
      streak: held.streak,
      starters: held.starters,
      because: held.because,
      historyUnread: held.historyUnread,
    };
  }
  // An unread partner list is not a screened list. Yesterday's cards stay off.
  return feed;
}

function consentFromPayload(payload: unknown): EarnConsent {
  const raw = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  return {
    diamondsTermsAccepted: raw.diamondsTermsAccepted === true,
    surveyMatchOptIn: raw.surveyMatchOptIn === true,
    privacyAccepted: raw.privacyAccepted === true,
    storeSafe: raw.storeSafe === true || offerwallFromNativeApp(),
  };
}

async function offerwallSessionToken(): Promise<string | undefined> {
  try {
    const auth = supabase?.auth;
    if (!auth || typeof auth.getSession !== 'function') return undefined;
    const { data, error } = await auth.getSession();
    if (error) {
      reportError(error, 'earnDiamondsFeed.consent_session');
      return undefined;
    }
    return data?.session?.access_token;
  } catch (error) {
    reportError(error, 'earnDiamondsFeed.consent_session');
    return undefined;
  }
}

/** GET /api/offerwall/earn-consent. A missing field is not accepted. */
export async function readEarnConsent(
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {}
): Promise<EarnConsent | null> {
  const token = await offerwallSessionToken();
  if (!token) return null;
  try {
    const response = await waitedFetch(opts.fetchImpl ?? fetch, OFFERWALL_EARN_CONSENT_PATH, {
      method: 'GET',
      credentials: 'same-origin',
      headers: offerwallRequestHeaders(token),
      signal: opts.signal,
    });
    if (!response.ok) return null;
    return consentFromPayload(await response.json().catch(() => ({})));
  } catch {
    return null;
  }
}

async function postEarnConsent(
  body: Record<string, unknown>,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<EarnConsent | null> {
  const token = await offerwallSessionToken();
  if (!token) return null;
  try {
    const response = await waitedFetch(opts.fetchImpl ?? fetch, OFFERWALL_EARN_CONSENT_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: offerwallRequestHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    if (!response.ok) return null;
    return consentFromPayload(await response.json().catch(() => ({})));
  } catch {
    return null;
  }
}

/** POST { diamondsTerms: true } before the first partner offer. */
export async function acceptDiamondsTerms(
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<EarnConsent | null> {
  return postEarnConsent({ diamondsTerms: true }, opts);
}

/** Survey matching is a separate opt-in, default off. Never sends profile attributes. */
export async function setSurveyMatchOptIn(
  surveyMatchOptIn: boolean,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<EarnConsent | null> {
  return postEarnConsent({ surveyMatchOptIn }, opts);
}

/** A player's tasks. Native builds read the store-safe feed, never a full-feed query. */
export function readPlayerTasks(userId: string): Promise<EarnFeedState> {
  return shareMicroTasksFeedRead(userId, async () => {
    const feed = await readEarnDiamondsFeed({ expectedUserId: userId });
    rememberScreenedMicroTasksFeed(userId, feed);
    return feed;
  });
}

export const NO_TASKS: EarnFeedState = {
  status: 'loading',
  offers: [],
  inProgressOffers: [],
  completedOffers: [],
  error: '',
};

export async function recordMicroTaskStart(
  offer: EarnOffer,
  token: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; ended?: string; blocked?: string }> {
  if (offer.phonePreview) return { ok: false, blocked: phoneLine(offer) };
  try {
    const response = await waitedFetch(fetchImpl, OFFERWALL_ACTIVITY_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: offerwallRequestHeaders(token, {
        'Content-Type': 'application/json',
        ...microTaskFraudHeaders(),
      }),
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
    if (response.ok) return { ok: true };
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.status === 403 && payload.code === 'store_safe_blocked') {
      return { ok: false, ended: STORE_SAFE_BLOCKED };
    }
    if (taskHasEnded(response, payload)) {
      return { ok: false, ended: text(payload.error) || TASK_ENDED };
    }
    if (response.status === 403 && payload.code === MICRO_TASK_FRAUD_BLOCKED) {
      const said = text(payload.error);
      return {
        ok: false,
        blocked:
          said && !/^[A-Z0-9_]+$/i.test(said)
            ? said
            : 'This Micro Task Is Unavailable For Your Account.',
      };
    }
    return { ok: false };
  } catch {
    // Our own survey opens without it. A partner's task does not (launchPartnerMicroTask).
    return { ok: false };
  }
}

const viewedThisSession = new Set<string>();

function viewedOfferKey(offer: Pick<EarnOffer, 'id' | 'provider'>): string {
  return `${offer.provider}:${offer.id}`.toLowerCase();
}

function readViewedSession(): Set<string> {
  const seen = new Set(viewedThisSession);
  try {
    const raw = sessionStorage.getItem(MICRO_TASK_VIEWED_SESSION_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const key = text(item).toLowerCase();
        if (key) seen.add(key);
      }
    }
  } catch {
    // Private mode can refuse storage; the in-memory set still holds this page.
  }
  return seen;
}

function rememberViewedOffer(key: string): void {
  viewedThisSession.add(key);
  try {
    sessionStorage.setItem(MICRO_TASK_VIEWED_SESSION_KEY, JSON.stringify([...readViewedSession()]));
  } catch {
    // The in-memory set still stops a second view on this page.
  }
}

function forgetViewedOffer(key: string): void {
  viewedThisSession.delete(key);
  try {
    const next = [...readViewedSession()].filter((item) => item !== key);
    sessionStorage.setItem(MICRO_TASK_VIEWED_SESSION_KEY, JSON.stringify(next));
  } catch {
    // A failed write leaves the next intersection free to try again.
  }
}

/** Tests start each case with a clean session of recorded views. */
export function resetMicroTaskViewsForTests(): void {
  viewedThisSession.clear();
  try {
    sessionStorage.removeItem(MICRO_TASK_VIEWED_SESSION_KEY);
  } catch {
    // Nothing stored.
  }
}

/**
 * Record that a task card was shown. Once per offer per session. The featured
 * Player Survey is not recorded here: that card is not tracked on the page today.
 * A refused or unread answer is left unmarked so a later showing can try again.
 */
export async function recordMicroTaskView(
  offer: Pick<EarnOffer, 'id' | 'provider' | 'title' | 'category' | 'listingProof'>,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<{ ok: boolean }> {
  if (isFeaturedPlayerSurvey(offer)) return { ok: false };
  const key = viewedOfferKey(offer);
  if (!offer.id || !offer.provider || readViewedSession().has(key)) return { ok: false };
  rememberViewedOffer(key);
  const token = await offerwallSessionToken();
  if (!token) {
    forgetViewedOffer(key);
    return { ok: false };
  }
  try {
    const response = await waitedFetch(opts.fetchImpl ?? fetch, OFFERWALL_ACTIVITY_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: offerwallRequestHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: offer.provider,
        offerId: offer.id,
        event: 'view',
        title: offer.title,
        category: offer.category,
        ...(offer.listingProof ? { listingProof: offer.listingProof } : {}),
      }),
    });
    if (response.ok) return { ok: true };
    forgetViewedOffer(key);
    return { ok: false };
  } catch {
    forgetViewedOffer(key);
    return { ok: false };
  }
}

/**
 * Watch a task card and record one view when it is on screen. Without
 * IntersectionObserver the card is treated as shown once it is mounted.
 */
export function watchMicroTaskCardView(
  node: Element,
  offer: Pick<EarnOffer, 'id' | 'provider' | 'title' | 'category' | 'listingProof'>,
  opts: { fetchImpl?: typeof fetch } = {}
): () => void {
  if (isFeaturedPlayerSurvey(offer)) return () => {};
  const send = () => {
    void recordMicroTaskView(offer, opts);
  };
  if (typeof IntersectionObserver === 'undefined') {
    send();
    return () => {};
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        send();
        observer.disconnect();
      }
    },
    { threshold: 0.4 }
  );
  observer.observe(node);
  return () => observer.disconnect();
}

function httpsUrl(value: unknown): string | null {
  try {
    const url = new URL(text(value));
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

const NOT_OPENED = 'This Task Could Not Be Opened Safely, So Nothing Was Started. Try Again.';

/**
 * Opens one partner task, and only after its start is on record: a payment for a
 * task nobody recorded cannot be matched to the player, so until 2026-12-25 a
 * server that could not answer still sent players to work for nothing.
 */
export async function launchPartnerMicroTask(
  offer: EarnOffer,
  opts: {
    userId?: string;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<PartnerLaunchOutcome> {
  if (offer.phonePreview) return { mode: 'refused', error: phoneLine(offer) };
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

  const refused = (error: string, retry = true): PartnerLaunchOutcome => ({
    mode: 'refused',
    error: error && !/^[A-Z0-9_]+$/i.test(error) ? error : NOT_OPENED,
    ...(retry ? { retry } : {}),
  });
  const ended = (words: string): PartnerLaunchOutcome => ({
    mode: 'refused',
    error: words && !/^[A-Z0-9_]+$/i.test(words) ? words : TASK_ENDED,
    ended: true,
  });
  /** Null once the start is on record; otherwise why this task may not open. */
  const start = async (): Promise<PartnerLaunchOutcome | null> => {
    const answer = token ? await recordMicroTaskStart(offer, token, fetchImpl) : { ok: false };
    if ('ended' in answer && answer.ended) return ended(answer.ended);
    if ('blocked' in answer && answer.blocked) return refused(answer.blocked, false);
    if (!answer.ok) return refused('');
    if (!offer.featured) rememberStartedMicroTask(offer, resolvedUserId);
    return null;
  };

  const unavailable = () =>
    refused('This Task Cannot Open Inside Smarter.Poker. Choose Another Task.', false);
  if (directPath) {
    const stopped = await start();
    return stopped ?? { mode: 'internal', path: PLAYER_SURVEY_PATH };
  }
  if (!token) return refused('');
  const consent = await readEarnConsent({ fetchImpl, signal: opts.signal });
  if (!consent?.diamondsTermsAccepted) return refused(DIAMONDS_TERMS_NEEDED, false);
  if ((consent.storeSafe || offerwallFromNativeApp()) && offerHiddenInStoreSafe(offer)) {
    return ended(STORE_SAFE_BLOCKED);
  }
  const targetUrl = text(offer.clickUrl || offer.startUrl);
  if (
    offer.moneyTask ||
    offer.warnings?.some((w) => OFFER_WARNINGS.has(w) && w !== 'New Users Only')
  )
    return refused('Do Not Pay To Earn Diamonds. Choose Another Task.', false);
  if (needsPhone(offer) || allowedStoreUrl(targetUrl) || sameOriginPath(targetUrl))
    return unavailable();
  if (!targetUrl) {
    return {
      mode: 'refused',
      error: 'This Micro Task Has No Launch Destination Right Now.',
    };
  }

  // Re-read the screened feed before a partner task can open. A cached, saved
  // or stale card the server no longer returns is not started.
  const screened = await readEarnDiamondsFeed({
    expectedUserId: resolvedUserId,
    signal: opts.signal,
    fetchImpl,
  });
  if (screened.status === 'signed_out') return refused('Sign In Again And Retry.');
  if (screened.status !== 'ready' && screened.status !== 'empty') return refused('');
  if (!offerListedOnFeed(screened, offer.id)) return ended(TASK_ENDED);
  const current = screened.offers.find((row) => row.id === offer.id);
  if (current?.phonePreview) return refused(phoneLine(current), false);
  if (
    current?.moneyTask ||
    current?.warnings?.some((w) => OFFER_WARNINGS.has(w) && w !== 'New Users Only')
  )
    return refused('Do Not Pay To Earn Diamonds. Choose Another Task.', false);
  try {
    const response = await waitedFetch(fetchImpl, buildOfferLaunchPath(offer), {
      method: 'GET',
      credentials: 'same-origin',
      headers: offerwallRequestHeaders(token, {
        Accept: 'application/json',
        ...microTaskFraudHeaders(),
      }),
      signal: opts.signal,
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;

    if (taskHasEnded(response, body)) return ended(text(body.error));
    if (response.status === 403 && body.code === 'store_safe_blocked') {
      return ended(STORE_SAFE_BLOCKED);
    }
    if (response.status === 403 && body.code === MICRO_TASK_FRAUD_BLOCKED) {
      const said = text(body.error);
      return refused(
        said && !/^[A-Z0-9_]+$/i.test(said)
          ? said
          : 'This Micro Task Is Unavailable For Your Account.',
        false
      );
    }
    if (response.status === 403) {
      return refused(text(body.error) || 'This Micro Task Is Unavailable For Your Account.', false);
    }
    // 502: the partner's own page is gone, so asking again changes nothing.
    if (!response.ok) return refused(text(body.error), response.status !== 502);

    if (body.mode === 'store') {
      const listing = appListing(body.storeUrl);
      if (!listing || body.ok === false) return unavailable();
      return (await start()) ?? listing;
    }
    if (body.mode !== 'frame') return refused('');
    // Read before frameBlocked: a page that refuses a frame still opens in a tab. From
    // 2026-12-26 to 12-31 this was refused, and no Offerwall.GG task opened from here.
    if (body.openIn === 'tab') {
      const tabUrl = httpsUrl(body.tabUrl);
      // Only the address this task was listed with, never one the answer brings.
      if (!tabUrl || tabUrl !== httpsUrl(targetUrl)) return unavailable();
      return (await start()) ?? { mode: 'tab', tabUrl };
    }
    if (body.frameBlocked === true || (body.openIn && body.openIn !== 'frame'))
      return unavailable();
    const frameUrl = httpsUrl(body.frameUrl || targetUrl);
    if (
      !frameUrl ||
      frameUrl !== httpsUrl(targetUrl) ||
      allowedStoreUrl(frameUrl) ||
      sameOriginPath(frameUrl)
    )
      return unavailable();
    const stopped = await start();
    return stopped ?? { mode: 'frame', frameUrl };
  } catch {
    return refused('');
  }
}

export async function submitMissingDiamondsClaim(
  item: Pick<EarnInProgressOffer, 'id' | 'offerId' | 'provider' | 'title'>,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<MissingClaimAnswer> {
  const answer = await postOfferwall(
    OFFERWALL_MISSING_CLAIM_PATH,
    { provider: item.provider, offerId: item.offerId || item.id, title: item.title },
    opts.fetchImpl
  );
  if (!answer.ok) {
    return { ok: false, error: answer.error || 'Your Report Was Not Sent. Please Try Again.' };
  }
  // A claim opens a ticket. It never credits Diamonds, and the client never invents a payment.
  const ticket = text(answer.payload.ticket);
  const ticketStatus = text(answer.payload.ticketStatus);
  const ticketStatusWords = text(answer.payload.ticketStatusWords);
  const status = text(answer.payload.status);
  const routedTo = text(answer.payload.routedTo);
  return {
    ok: true,
    error: '',
    duplicate: answer.payload.duplicate === true,
    ...(status ? { status } : {}),
    ...(ticket ? { ticket } : {}),
    ...(ticketStatus ? { ticketStatus } : {}),
    ...(ticketStatusWords ? { ticketStatusWords } : {}),
    ...(routedTo ? { routedTo } : {}),
  };
}

export async function submitMicroTaskRating(
  offer: Pick<EarnOffer, 'id' | 'provider'>,
  rating: number,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<{ ok: boolean; rating?: number; ratingCount?: number; error: string }> {
  return submitMicroTaskRateBody(offer, { rating }, opts);
}

/** Thumb up stores rating 5; thumb down stores rating 1. Stars still use submitMicroTaskRating. */
export async function submitMicroTaskThumb(
  offer: Pick<EarnOffer, 'id' | 'provider'>,
  thumb: MicroTaskThumb,
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<{ ok: boolean; rating?: number; ratingCount?: number; error: string }> {
  return submitMicroTaskRateBody(offer, { thumb }, opts);
}

async function submitMicroTaskRateBody(
  offer: Pick<EarnOffer, 'id' | 'provider'>,
  body: { rating: number } | { thumb: MicroTaskThumb },
  opts: { fetchImpl?: typeof fetch } = {}
): Promise<{ ok: boolean; rating?: number; ratingCount?: number; error: string }> {
  const answer = await postOfferwall(
    OFFERWALL_RATE_PATH,
    { provider: offer.provider, offerId: offer.id, ...body },
    opts.fetchImpl
  );
  if (!answer.ok) {
    return { ok: false, error: answer.error || 'Your Rating Was Not Saved. Please Try Again.' };
  }
  const next = realPlayerRating(answer.payload);
  return {
    ok: true,
    ...(next.rating !== null ? { rating: next.rating, ratingCount: next.ratingCount } : {}),
    error: '',
  };
}

/** A player may rate only a task they opened or finished. */
export function playerMayRateMicroTask(opts: { opened: boolean; finished: boolean }): boolean {
  return opts.opened || opts.finished;
}
