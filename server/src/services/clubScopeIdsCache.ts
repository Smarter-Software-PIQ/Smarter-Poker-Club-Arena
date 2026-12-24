/**
 * Single-flight coalescer and bounded short-TTL cache for `fn_club_scope_ids`.
 *
 * `TableViewerAccess` and `TournamentViewerAccess` resolve union/club scope topology
 * on every observer connection check while keeping `club_members`, `table_seats`,
 * and `tournament_players` reads 100% live on every call.
 *
 * Keying state by `WeakMap<object, ClubScopeCacheState>` on the `supabase` client:
 * - Coalesces concurrent `fn_club_scope_ids` calls for the same `clubId` across both
 *   table and tournament viewer gates into a single PostgREST round-trip at process root.
 * - Caches valid `string[]` scope arrays for `15,000 ms` (max `2,000` club entries, LRU).
 * - Never caches `{ error }`, non-array `data`, or thrown exceptions.
 * - Always returns a defensive `string[]` clone so caller mutations cannot corrupt
 *   cached state or concurrent readers.
 * - Isolates mock `supabase` clients per test and invalidates automatically on
 *   `supabase.rpc` spy identity changes or fake-timer rewinds.
 */

import { bindToProcessRoot } from './supabase/dataActorContext.js';

export const CLUB_SCOPE_IDS_CACHE_TTL_MS = 15_000;
export const CLUB_SCOPE_IDS_CACHE_MAX_ENTRIES = 2_000;

export interface ClubScopeIdsRpcResponse {
  data: unknown;
  error: unknown;
}

interface CachedClubScopeEntry {
  readonly ids: readonly string[];
  readonly storedAtMs: number;
  readonly expiresAtMs: number;
}

interface InFlightClubScopeRead {
  readonly generation: number;
  readonly rpcRef: unknown;
  readonly promise: Promise<ClubScopeIdsRpcResponse>;
}

interface ClubScopeCacheState {
  epoch: number;
  generation: number;
  rpcRef: unknown;
  lastSeenNowMs: number;
  entries: Map<string, CachedClubScopeEntry>;
  inFlight: Map<string, InFlightClubScopeRead>;
}

const cacheByClient = new WeakMap<object, ClubScopeCacheState>();
let globalInvalidationEpoch = 0;

function createEmptyState(rpcRef: unknown): ClubScopeCacheState {
  return {
    epoch: globalInvalidationEpoch,
    generation: 0,
    rpcRef,
    lastSeenNowMs: 0,
    entries: new Map(),
    inFlight: new Map(),
  };
}

let fallbackNonObjectState: ClubScopeCacheState = createEmptyState(undefined);

function isObjectKey(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function getRpcRef(client: unknown): unknown {
  if (!isObjectKey(client)) return undefined;
  return (client as { rpc?: unknown }).rpc;
}

function getStateForClient(client: unknown): ClubScopeCacheState {
  const rpcRef = getRpcRef(client);
  if (!isObjectKey(client)) return fallbackNonObjectState;
  let state = cacheByClient.get(client);
  if (!state) {
    state = createEmptyState(rpcRef);
    cacheByClient.set(client, state);
  }
  return state;
}

function normalizeClubKey(clubId: string): string {
  return clubId.trim().toLowerCase();
}

/**
 * Immediately invalidates cached and in-flight `fn_club_scope_ids` state.
 * - No arguments: bumps global epoch to invalidate all client slots.
 * - `(supabaseClient)`: invalidates all clubs on that client.
 * - `(supabaseClient, clubId)`: invalidates that single club on that client.
 */
export function invalidateClubScopeIdsCache(supabaseClient?: unknown, clubId?: string): void {
  if (arguments.length === 0 || supabaseClient === undefined) {
    globalInvalidationEpoch += 1;
    fallbackNonObjectState = createEmptyState(undefined);
    return;
  }
  const state = isObjectKey(supabaseClient)
    ? cacheByClient.get(supabaseClient)
    : fallbackNonObjectState;
  if (!state) return;
  if (clubId !== undefined) {
    if (typeof clubId !== 'string') return;
    const trimmed = normalizeClubKey(clubId);
    if (trimmed.length === 0) return;
    state.entries.delete(trimmed);
    state.inFlight.delete(trimmed);
    return;
  }
  state.generation += 1;
  state.entries.clear();
  state.inFlight.clear();
}

export async function readClubScopeIdsCoalesced(
  supabaseClient: unknown,
  clubId: string,
  fetcher: () => PromiseLike<ClubScopeIdsRpcResponse>,
  ttlMs: number = CLUB_SCOPE_IDS_CACHE_TTL_MS
): Promise<ClubScopeIdsRpcResponse> {
  if (typeof clubId !== 'string' || clubId.trim().length === 0) {
    return { data: [], error: null };
  }
  const key = normalizeClubKey(clubId);
  const state = getStateForClient(supabaseClient);
  const rpcRef = getRpcRef(supabaseClient);
  const nowMs = Date.now();

  if (
    state.epoch !== globalInvalidationEpoch ||
    state.rpcRef !== rpcRef ||
    (state.lastSeenNowMs > 0 && nowMs < state.lastSeenNowMs)
  ) {
    state.epoch = globalInvalidationEpoch;
    state.generation += 1;
    state.rpcRef = rpcRef;
    state.entries.clear();
    state.inFlight.clear();
  }
  state.lastSeenNowMs = nowMs;

  const hit = state.entries.get(key);
  if (hit) {
    if (ttlMs > 0 && nowMs < hit.expiresAtMs && nowMs >= hit.storedAtMs) {
      state.entries.delete(key);
      state.entries.set(key, hit);
      return { data: [...hit.ids], error: null };
    }
    state.entries.delete(key);
  }

  const existing = state.inFlight.get(key);
  if (existing && existing.rpcRef === rpcRef) {
    const shared = await existing.promise;
    return {
      data: Array.isArray(shared.data) ? [...shared.data] : shared.data,
      error: shared.error,
    };
  }

  const startGeneration = state.generation;
  const requestEpoch = state.epoch;
  const tracked: InFlightClubScopeRead = {
    generation: startGeneration,
    rpcRef,
    promise: Promise.resolve({ data: null, error: null }),
  };

  const pendingPromise: Promise<ClubScopeIdsRpcResponse> = (async () => {
    const raw = await bindToProcessRoot(() => Promise.resolve(fetcher()))();
    const error = raw?.error ?? null;
    if (error == null && Array.isArray(raw?.data)) {
      const ids = Object.freeze(raw.data.filter((id): id is string => typeof id === 'string'));
      if (
        ttlMs > 0 &&
        state.generation === startGeneration &&
        state.inFlight.get(key) === tracked &&
        state.epoch === requestEpoch &&
        state.rpcRef === rpcRef
      ) {
        const completedAtMs = Date.now();
        state.entries.delete(key);
        while (state.entries.size >= CLUB_SCOPE_IDS_CACHE_MAX_ENTRIES) {
          const oldestKey = state.entries.keys().next().value;
          if (oldestKey === undefined) break;
          state.entries.delete(oldestKey);
        }
        state.entries.set(key, {
          ids,
          storedAtMs: completedAtMs,
          expiresAtMs: completedAtMs + ttlMs,
        });
      }
      return { data: [...ids], error: null };
    }
    return { data: raw?.data ?? null, error };
  })();

  (tracked as { promise: Promise<ClubScopeIdsRpcResponse> }).promise = pendingPromise;
  state.inFlight.set(key, tracked);

  try {
    const settled = await pendingPromise;
    return {
      data: Array.isArray(settled.data) ? [...settled.data] : settled.data,
      error: settled.error,
    };
  } finally {
    if (state.inFlight.get(key) === tracked) {
      state.inFlight.delete(key);
    }
  }
}
