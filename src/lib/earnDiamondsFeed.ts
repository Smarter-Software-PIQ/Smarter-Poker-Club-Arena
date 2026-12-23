/**
 * Kings Club Micro Tasks read the World Hub Earn Diamonds feed.
 *
 * GET /api/offerwall/feed authenticates the signed-in player from the
 * Authorization Bearer JWT (World Hub pages/api/offerwall/feed.js). Identity
 * is never taken from a query id. The same-origin fetch also sends cookies.
 *
 * Starting an offer stays on smarter.poker: an internal path the feed names,
 * or /api/offerwall/out for an app-store install. Partner pages never open.
 */

import { supabase } from './supabase';
import { reportError } from '../utils/errorReporter';

export const EARN_DIAMONDS_FEED_PATH = '/api/offerwall/feed';
export const OFFERWALL_OUT_PATH = '/api/offerwall/out';
export const OFFERWALL_ACTIVITY_PATH = '/api/offerwall/activity';
export const PLAYER_SURVEY_PATH = '/hub/player-survey';
export const EARN_DIAMONDS_PAGE_PATH = '/hub/smarter-rewards';

const STORE_HTTPS_HOSTS = new Set(['apps.apple.com', 'itunes.apple.com', 'play.google.com']);
const APPLE_STORE_HOSTS = new Set(['apps.apple.com', 'itunes.apple.com']);
const INTERNAL_HOSTS = new Set(['smarter.poker', 'www.smarter.poker']);
const FEATURED_SURVEY_TITLE = /smarter\.?poker\s+player\s+survey/i;
const CATEGORY_LABELS: Record<string, string> = {
  surveys: 'Surveys',
  games: 'Games',
  'app-installs': 'App Installs',
  videos: 'Videos',
  signups: 'Sign-ups/Trials',
  shopping: 'Shopping/Cashback',
  quizzes: 'Quizzes',
  other: 'Other',
};

export type EarnOffer = {
  id: string;
  provider: string;
  title: string;
  description: string;
  image: string;
  category: string;
  categoryLabel: string;
  payoutDiamonds: number;
  estimatedMinutes: number | null;
  clickUrl: string;
  startUrl: string;
  kind: 'offer' | 'wall';
  featured: boolean;
  repeatable: boolean;
  completed: boolean;
  blocked: boolean;
};

export type EarnFeedStatus = 'loading' | 'ready' | 'empty' | 'signed_out' | 'error';

export type EarnFeedState = {
  status: EarnFeedStatus;
  offers: EarnOffer[];
  error: string;
};

function finiteNumber(value: unknown): number | null {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

export function categoryLabel(category: string): string {
  return (
    CATEGORY_LABELS[category] ||
    category.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) ||
    'Other'
  );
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

function allowedStoreUrl(raw: string): string | null {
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

/** Internal start path, or the app-store outbound handler. Never a partner URL. */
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
  // Partner click URLs stay inside Smarter.Poker: Earn Diamonds frames them.
  if (candidates.some((candidate) => /^https:\/\//i.test(candidate))) {
    return EARN_DIAMONDS_PAGE_PATH;
  }
  return null;
}

function readStartUrl(raw: Record<string, unknown>): string {
  return text(raw.startUrl || raw.start_url || raw.href || raw.path || raw.route || raw.clickUrl);
}

export function normalizeEarnOffer(input: unknown): EarnOffer | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  if (offerIsBlocked(raw)) return null;
  const id = text(raw.id);
  const title = text(raw.title);
  if (!id || !title) return null;
  const diamonds = finiteNumber(raw.payoutDiamonds ?? raw.diamonds);
  const payoutDiamonds = diamonds === null ? 0 : Math.max(0, Math.floor(diamonds));
  if (payoutDiamonds <= 0 && !isFeaturedPlayerSurvey(raw)) return null;
  const minutes = finiteNumber(raw.estimatedMinutes ?? raw.estimated_minutes);
  const category = text(raw.category) || 'other';
  const featured = isFeaturedPlayerSurvey(raw);
  return {
    id,
    provider: text(raw.provider),
    title,
    description: text(raw.description),
    image: text(raw.image || raw.imageUrl || raw.image_url),
    category,
    categoryLabel: categoryLabel(category),
    payoutDiamonds: featured && payoutDiamonds <= 0 ? 1000 : payoutDiamonds,
    estimatedMinutes: minutes !== null && minutes > 0 ? minutes : null,
    clickUrl: text(raw.clickUrl || raw.click_url),
    startUrl: readStartUrl(raw),
    kind: raw.kind === 'wall' ? 'wall' : 'offer',
    featured,
    repeatable: Boolean(raw.repeatable),
    completed: offerIsCompleted(raw),
    blocked: false,
  };
}

function completedIds(payload: Record<string, unknown>): Set<string> {
  const ids = new Set<string>();
  for (const row of asList(payload.completed)) {
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const id = text(item.id || item.offerId || item.offer_id);
    if (id) ids.add(id);
  }
  return ids;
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

export function readEarnFeedPayload(payload: unknown): EarnOffer[] {
  const source = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const done = completedIds(source);
  const seen = new Set<string>();
  const offers: EarnOffer[] = [];
  const featuredRow = source.featured ? normalizeEarnOffer(source.featured) : null;
  const rows = [
    ...(featuredRow ? [featuredRow] : []),
    ...asList(source.offers).map(normalizeEarnOffer),
  ];
  for (const offer of rows) {
    if (!offer || seen.has(offer.id)) continue;
    if (offer.completed || done.has(offer.id)) continue;
    seen.add(offer.id);
    offers.push(offer);
  }
  return pinFeaturedSurvey(offers);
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
      error: 'Micro Tasks Could Not Read This Sign-In. Try Again.',
    };
  }
  const token = session?.access_token;
  if (!token) return { status: 'signed_out', offers: [], error: '' };
  if (opts.expectedUserId && session?.user?.id && session.user.id !== opts.expectedUserId) {
    return {
      status: 'error',
      offers: [],
      error: 'The Signed-In Player Changed Before Micro Tasks Loaded.',
    };
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const response = await fetchImpl(EARN_DIAMONDS_FEED_PATH, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Authorization: `Bearer ${token}` },
    signal: opts.signal,
  });
  if (response.status === 401) return { status: 'signed_out', offers: [], error: '' };
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload
        ? text((payload as { error?: unknown }).error)
        : '';
    return {
      status: 'error',
      offers: [],
      error: message || 'Micro Tasks Could Not Be Loaded',
    };
  }
  const offers = readEarnFeedPayload(payload);
  return { status: offers.length === 0 ? 'empty' : 'ready', offers, error: '' };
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
        repeatable: offer.repeatable,
      }),
    });
  } catch {
    // A missed start record must not stop the player opening an internal offer.
  }
}

export async function startMicroTask(
  offer: EarnOffer,
  opts: { assign?: (href: string) => void; fetchImpl?: typeof fetch } = {}
): Promise<boolean> {
  const path = microTaskStartPath(offer);
  if (!path) return false;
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
