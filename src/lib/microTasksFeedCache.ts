/**
 * Last screened Micro Tasks feed, kept so Kings Club Micro Tasks can open
 * from the last live read while a fresh screened read is already on its way.
 *
 * A cached row is never authority to start a task: launch still re-reads the
 * live screened feed. When the live answer arrives, any offer the server no
 * longer returns is dropped, including a rejected or excluded one.
 */

import type { EarnFeedState } from './earnDiamondsFeed';

export const MICRO_TASKS_FEED_CACHE_PREFIX = 'sp_mt_feed_';

type Held = { userId: string; feed: EarnFeedState; at: number };

let memory: Held | null = null;
let inflight: { userId: string; promise: Promise<EarnFeedState> } | null = null;

function storageKey(userId: string): string {
  return `${MICRO_TASKS_FEED_CACHE_PREFIX}${userId}`;
}

function usable(feed: EarnFeedState | null | undefined): feed is EarnFeedState {
  return Boolean(feed && (feed.status === 'ready' || feed.status === 'empty'));
}

function readStored(userId: string): EarnFeedState | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: unknown; feed?: EarnFeedState };
    if (parsed.userId !== userId || !usable(parsed.feed)) return null;
    return parsed.feed;
  } catch {
    return null;
  }
}

function writeStored(userId: string, feed: EarnFeedState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(
      storageKey(userId),
      JSON.stringify({ userId, feed, at: Date.now() })
    );
  } catch {
    // Private mode can refuse storage; the in-memory copy still paints this visit.
  }
}

/** Last live screened feed for this player, from memory or this device. */
export function peekScreenedMicroTasksFeed(userId: string): EarnFeedState | null {
  if (!userId) return null;
  const stored = readStored(userId);
  if (stored) {
    memory = { userId, feed: stored, at: Date.now() };
    return stored;
  }
  // Tests and sign-out clear storage. Do not keep a previous player's list in memory.
  if (typeof window !== 'undefined' && window.localStorage) {
    if (memory?.userId === userId) memory = null;
    return null;
  }
  if (memory?.userId === userId && usable(memory.feed)) return memory.feed;
  return null;
}

/** Keep only a live screened answer. Errors and signed-out reads do not overwrite. */
export function rememberScreenedMicroTasksFeed(userId: string, feed: EarnFeedState): void {
  if (!userId || !usable(feed)) return;
  memory = { userId, feed, at: Date.now() };
  writeStored(userId, feed);
}

export function clearMicroTasksFeedCache(): void {
  memory = null;
  inflight = null;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(MICRO_TASKS_FEED_CACHE_PREFIX)) doomed.push(key);
    }
    for (const key of doomed) window.localStorage.removeItem(key);
  } catch {
    /* sign-out still completes */
  }
}

/** One live read per player at a time, so preload and the page share it. */
export function shareMicroTasksFeedRead(
  userId: string,
  read: () => Promise<EarnFeedState>
): Promise<EarnFeedState> {
  if (inflight && inflight.userId === userId) return inflight.promise;
  const promise = read().finally(() => {
    if (inflight?.promise === promise) inflight = null;
  });
  inflight = { userId, promise };
  return promise;
}

/**
 * Drop every cached offer the live screened feed no longer returns.
 * Used when painting a cached list beside a newer answer.
 */
export function dropOffersMissingFromLive(
  cached: EarnFeedState,
  live: EarnFeedState
): EarnFeedState {
  if (live.status !== 'ready' && live.status !== 'empty') return live;
  const liveIds = new Set(live.offers.map((offer) => offer.id));
  return {
    ...cached,
    offers: cached.offers.filter((offer) => liveIds.has(offer.id)),
    featuredDaily:
      cached.featuredDaily && liveIds.has(cached.featuredDaily.offer.id)
        ? cached.featuredDaily
        : (live.featuredDaily ?? null),
  };
}
