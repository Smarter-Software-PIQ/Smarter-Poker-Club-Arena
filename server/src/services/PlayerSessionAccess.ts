import { supabase } from './supabase/client.js';
import { bindToProcessRoot } from './supabase/dataActorContext.js';
import { invalidateClubScopeIdsCache } from './clubScopeIdsCache.js';

export type PlayerSessionVerdict = 'alive' | 'revoked' | 'unknown';
interface SessionDatabase {
  rpc: (
    name: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: unknown }>;
}

/**
 * Bounded Realtime-backed `'alive'` session verdict cache + in-flight single-flight
 * coalescer (Wave CPU, 2026-12-19).
 *
 * Security & fail-closed invariants:
 *   1. Cryptographic JWT identity is ALWAYS verified by GoTrue (`authenticateRequest` /
 *      `verifySupabaseToken`) BEFORE `playerSessionVerdict` is called.
 *   2. Single-flight coalescing shares one in-flight `fn_ca_player_session_live` RPC
 *      across concurrent callers for the exact same `(db, userId, sessionId)` tuple.
 *   3. Short-TTL `'alive'` caching (`2.5s`, max `4,000` entries) is enabled ONLY when
 *      `db === supabase` AND `subscribePlayerSessionRevocations` is actively healthy in
 *      the `'SUBSCRIBED'` state (`healthyRevocationSubscribers > 0`). Whenever Realtime
 *      is unsubscribed, disconnected, errored, or disposed — or when a caller passes an
 *      injected `db` — caching fails closed to direct PostgreSQL lookup on every call.
 *   4. Only `'alive'` is ever cached (never `'revoked'` or `'unknown'`), keyed strictly
 *      by `(userId, sessionId)` so sibling sessions of the same user stay isolated.
 *   5. Any Realtime `ca_player_session_revocations` or `club_members` revocation event
 *      (or explicit `invalidatePlayerSessionVerdictCache(userId)`) evicts `userId`'s
 *      cached grants and detaches any pre-revocation in-flight check BEFORE invoking
 *      `onRevoke`, guaranteeing immediate fresh DB re-verification.
 */
export const PLAYER_SESSION_VERDICT_CACHE_TTL_MS = 2_500;
export const PLAYER_SESSION_VERDICT_CACHE_MAX_ENTRIES = 4_000;

interface CachedAliveSessionEntry {
  readonly userId: string;
  readonly expiresAtMs: number;
}

interface InFlightSessionCheck {
  readonly userId: string;
  readonly epoch: number;
  readonly promise: Promise<PlayerSessionVerdict>;
  invalidated: boolean;
}

const aliveVerdictCache = new Map<string, CachedAliveSessionEntry>();
const keysByUserId = new Map<string, Set<string>>();
const inFlightByDb = new WeakMap<SessionDatabase, Map<string, InFlightSessionCheck>>();
let healthyRevocationSubscribers = 0;
let sessionVerdictCacheEpoch = 0;

function normalizeSessionUserId(userId: string): string {
  return userId.trim().toLowerCase();
}

function sessionCacheKey(userId: string, sessionId: string | null): string {
  return `${normalizeSessionUserId(userId)}|${(sessionId ?? '').trim().toLowerCase()}`;
}

function getInFlightMap(db: SessionDatabase): Map<string, InFlightSessionCheck> {
  let map = inFlightByDb.get(db);
  if (!map) {
    map = new Map<string, InFlightSessionCheck>();
    inFlightByDb.set(db, map);
  }
  return map;
}

function deleteCachedKey(cacheKey: string): void {
  const existing = aliveVerdictCache.get(cacheKey);
  if (!existing) return;
  aliveVerdictCache.delete(cacheKey);
  const set = keysByUserId.get(existing.userId);
  if (set) {
    set.delete(cacheKey);
    if (set.size === 0) keysByUserId.delete(existing.userId);
  }
}

function storeAliveVerdict(cacheKey: string, userId: string, nowMs: number): void {
  const normUserId = normalizeSessionUserId(userId);
  deleteCachedKey(cacheKey);
  while (aliveVerdictCache.size >= PLAYER_SESSION_VERDICT_CACHE_MAX_ENTRIES) {
    const oldestKey = aliveVerdictCache.keys().next().value;
    if (oldestKey === undefined) break;
    deleteCachedKey(oldestKey);
  }
  aliveVerdictCache.set(cacheKey, {
    userId: normUserId,
    expiresAtMs: nowMs + PLAYER_SESSION_VERDICT_CACHE_TTL_MS,
  });
  let set = keysByUserId.get(normUserId);
  if (!set) {
    set = new Set<string>();
    keysByUserId.set(normUserId, set);
  }
  set.add(cacheKey);
}

function lookupAliveVerdict(cacheKey: string, nowMs: number): boolean {
  const entry = aliveVerdictCache.get(cacheKey);
  if (!entry) return false;
  if (nowMs >= entry.expiresAtMs) {
    deleteCachedKey(cacheKey);
    return false;
  }
  // Refresh LRU recency.
  aliveVerdictCache.delete(cacheKey);
  aliveVerdictCache.set(cacheKey, entry);
  return true;
}

/**
 * Immediately invalidate cached `'alive'` session verdicts and detach in-flight
 * reads for `userId` (or all users when `userId` is omitted).
 */
export function invalidatePlayerSessionVerdictCache(userId?: string): void {
  const defaultFlights = inFlightByDb.get(supabase);
  if (typeof userId === 'string') {
    const normUid = normalizeSessionUserId(userId);
    if (normUid.length === 0) return;
    const tracked = keysByUserId.get(normUid);
    if (tracked) {
      for (const key of Array.from(tracked)) {
        aliveVerdictCache.delete(key);
      }
      keysByUserId.delete(normUid);
    }
    if (defaultFlights) {
      for (const [key, flight] of Array.from(defaultFlights.entries())) {
        if (flight.userId === normUid) {
          flight.invalidated = true;
          defaultFlights.delete(key);
        }
      }
    }
    return;
  }
  sessionVerdictCacheEpoch += 1;
  aliveVerdictCache.clear();
  keysByUserId.clear();
  if (defaultFlights) {
    for (const flight of defaultFlights.values()) {
      flight.invalidated = true;
    }
    defaultFlights.clear();
  }
}

/** Read-only observability / unit-test inspection of the session verdict cache. */
export function getPlayerSessionVerdictCacheStats(): {
  entries: number;
  realtimeHealthy: boolean;
  healthySubscribers: number;
} {
  return {
    entries: aliveVerdictCache.size,
    realtimeHealthy: healthyRevocationSubscribers > 0,
    healthySubscribers: healthyRevocationSubscribers,
  };
}

export function tokenSessionId(token: string): string | null {
  try {
    const value = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString('utf8')
    ).session_id;
    return typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
      ? value
      : null;
  } catch {
    return null;
  }
}

/**
 * Cryptographic identity must be verified before this helper is called.
 * Coalesces concurrent checks per `(db, userId, sessionId)` and serves bounded
 * short-TTL `'alive'` verdicts only while Realtime revocation push is `SUBSCRIBED`
 * (failing closed to direct DB lookup whenever Realtime is not subscribed).
 */
export async function playerSessionVerdict(
  userId: string,
  token: string,
  db: SessionDatabase = supabase
): Promise<PlayerSessionVerdict> {
  if (typeof userId !== 'string') return 'unknown';
  const trimmedUserId = userId.trim();
  if (trimmedUserId.length === 0) return 'unknown';
  const normUserId = trimmedUserId.toLowerCase();
  const sessionId = tokenSessionId(token);
  const cacheKey = sessionCacheKey(normUserId, sessionId);
  const canUseRealtimeBackedCache = db === supabase && healthyRevocationSubscribers > 0;
  const nowMs = Date.now();

  if (canUseRealtimeBackedCache && lookupAliveVerdict(cacheKey, nowMs)) {
    return 'alive';
  }

  const flights = getInFlightMap(db);
  const existing = flights.get(cacheKey);
  if (existing && !existing.invalidated) {
    return existing.promise;
  }

  const epochAtStart = sessionVerdictCacheEpoch;
  const runSessionRpcAtRoot = bindToProcessRoot(() =>
    db.rpc('fn_ca_player_session_live', {
      p_user_id: trimmedUserId,
      p_session_id: sessionId,
    })
  );
  let currentFlight: InFlightSessionCheck | undefined;
  const promise = (async (): Promise<PlayerSessionVerdict> => {
    try {
      const { data, error } = await runSessionRpcAtRoot();
      if (error || typeof data !== 'boolean') return 'unknown';
      const verdict: PlayerSessionVerdict = data ? 'alive' : 'revoked';
      if (
        verdict === 'alive' &&
        db === supabase &&
        healthyRevocationSubscribers > 0 &&
        currentFlight &&
        !currentFlight.invalidated &&
        sessionVerdictCacheEpoch === currentFlight.epoch
      ) {
        storeAliveVerdict(cacheKey, normUserId, Date.now());
      }
      return verdict;
    } catch {
      return 'unknown';
    } finally {
      if (currentFlight && flights.get(cacheKey) === currentFlight) {
        flights.delete(cacheKey);
      }
    }
  })();
  const flight: InFlightSessionCheck = {
    userId: normUserId,
    epoch: epochAtStart,
    invalidated: false,
    promise,
  };
  currentFlight = flight;
  flights.set(cacheKey, flight);
  return flight.promise;
}

const REVOKED_CLUB_MEMBER_STATUSES = new Set([
  'banned',
  'suspended',
  'kicked',
  'removed',
  'left',
  'rejected',
]);

/**
 * Extract (userId, clubId) when a `public.club_members` row is deleted or
 * transitions out of active membership (matching ChannelWebSocketServer's
 * membership gate: `is_active === true && membership_lifecycle_status === 'active'`).
 */
export function extractClubAccessRevocation(
  eventType: string,
  payload: { new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }
): { userId: string; clubId: string | null } | null {
  if (eventType === 'DELETE') {
    const row = payload?.old;
    if (!row || typeof row !== 'object') return null;
    const userId = typeof row.user_id === 'string' && row.user_id.length > 0 ? row.user_id : null;
    const clubId = typeof row.club_id === 'string' && row.club_id.length > 0 ? row.club_id : null;
    return userId ? { userId, clubId } : null;
  }
  const row = payload?.new;
  if (!row || typeof row !== 'object') return null;
  const status = typeof row.status === 'string' ? row.status.toLowerCase() : '';
  const lifecycle =
    typeof row.membership_lifecycle_status === 'string'
      ? row.membership_lifecycle_status.toLowerCase()
      : null;
  const revoked =
    row.is_active === false ||
    (lifecycle !== null && lifecycle !== 'active') ||
    REVOKED_CLUB_MEMBER_STATUSES.has(status);
  if (!revoked) return null;
  const userId = typeof row.user_id === 'string' && row.user_id.length > 0 ? row.user_id : null;
  const clubId = typeof row.club_id === 'string' && row.club_id.length > 0 ? row.club_id : null;
  return userId ? { userId, clubId } : null;
}

/** Explicit transaction event, no correctness/repair polling or scheduled work. */
export function subscribePlayerSessionRevocations(
  onRevoke: (userId: string) => void,
  onRecovered?: (isCurrent: () => boolean) => void
): () => void {
  let disposed = false,
    subscribed = false,
    generation = 0;
  const markUnsubscribed = (): void => {
    if (subscribed) {
      subscribed = false;
      healthyRevocationSubscribers = Math.max(0, healthyRevocationSubscribers - 1);
    }
    invalidatePlayerSessionVerdictCache();
  };
  const channel = supabase
    .channel('engine-player-session-revocations')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'ca_player_session_revocations' },
      (payload) => {
        if (disposed) return;
        const nextUserId = (payload.new as Record<string, unknown> | null | undefined)?.user_id;
        const prevUserId = (payload.old as Record<string, unknown> | null | undefined)?.user_id;
        if (typeof prevUserId === 'string' && prevUserId.length > 0 && prevUserId !== nextUserId) {
          invalidatePlayerSessionVerdictCache(prevUserId);
        }
        if (typeof nextUserId === 'string' && nextUserId.length > 0) {
          // Evict BEFORE invoking onRevoke so revokePlayerSessions queries Postgres fresh.
          invalidatePlayerSessionVerdictCache(nextUserId);
          onRevoke(nextUserId);
        }
      }
    )
    .subscribe((status) => {
      if (disposed) return;
      if (status !== 'SUBSCRIBED') {
        markUnsubscribed();
        generation++;
        return;
      }
      if (subscribed) return;
      // Clear any stale entries before enabling the healthy Realtime subscription
      // and before running onRecovered's full socket revalidation sweep.
      invalidatePlayerSessionVerdictCache();
      subscribed = true;
      healthyRevocationSubscribers += 1;
      const original = ++generation;
      onRecovered?.(() => !disposed && subscribed && generation === original);
    });
  return () => {
    if (disposed) return;
    disposed = true;
    markUnsubscribed();
    generation++;
    void supabase.removeChannel(channel);
  };
}

/**
 * Prompt club-kick / club-ban / membership-deactivation push subscription on
 * `public.club_members` (which is published in `supabase_realtime`).
 * Avoids waiting up to REAUTH_INTERVAL_MS (5 minutes) before rechecking table
 * access or evicting club channel rooms. Session-wide revocations (Sign Out
 * Everywhere / account lockouts) are already propagated via
 * `public.ca_player_session_revocations` in `subscribePlayerSessionRevocations`.
 */
export function subscribePlayerAccessRevocations(handlers: {
  onClubAccessRevoked: (userId: string, clubId: string | null) => void;
  onRecovered?: (isCurrent: () => boolean) => void;
}): () => void {
  let disposed = false,
    subscribed = false,
    generation = 0;
  const channel = supabase
    .channel('engine-player-access-revocations')
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'club_members' },
      (payload) => {
        if (disposed) return;
        const hit = extractClubAccessRevocation(
          'UPDATE',
          payload as { new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }
        );
        if (hit) {
          invalidatePlayerSessionVerdictCache(hit.userId);
          handlers.onClubAccessRevoked(hit.userId, hit.clubId);
        }
      }
    )
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'club_members' },
      (payload) => {
        if (disposed) return;
        const hit = extractClubAccessRevocation(
          'DELETE',
          payload as { new?: Record<string, unknown> | null; old?: Record<string, unknown> | null }
        );
        if (hit) {
          invalidatePlayerSessionVerdictCache(hit.userId);
          handlers.onClubAccessRevoked(hit.userId, hit.clubId);
        }
      }
    )
    .subscribe((status) => {
      if (disposed) return;
      if (status !== 'SUBSCRIBED') {
        if (subscribed) {
          invalidatePlayerSessionVerdictCache();
          invalidateClubScopeIdsCache();
        }
        subscribed = false;
        generation++;
        return;
      }
      if (subscribed) return;
      invalidatePlayerSessionVerdictCache();
      invalidateClubScopeIdsCache();
      subscribed = true;
      const original = ++generation;
      handlers.onRecovered?.(() => !disposed && subscribed && generation === original);
    });
  return () => {
    disposed = true;
    if (subscribed) {
      subscribed = false;
      invalidatePlayerSessionVerdictCache();
      invalidateClubScopeIdsCache();
    }
    generation++;
    void supabase.removeChannel(channel);
  };
}
