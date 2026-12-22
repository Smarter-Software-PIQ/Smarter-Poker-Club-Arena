/**
 * Single-flight coalescer and short-TTL cache for `fn_plo_lightning_post_human_demand`.
 *
 * Production `pg_stat_statements` showed `SELECT * FROM fn_plo_lightning_post_human_demand()`
 * as the #2 database CPU consumer across `HorseFleetManager` (`seedAllTables` +
 * `claimOfferedSeats`) and `HorseSessionRotator` (`rotate`).
 *
 * Keying state by `WeakMap<object, CacheState>` on the `supabase` client instance:
 * - Shares one single-flight Promise and 3,000 ms TTL cache across all production
 *   engine callers sharing the singleton `supabase` client.
 * - Automatically isolates unit tests that pass fresh mock `supabase` objects, and
 *   invalidates when `supabase.rpc` spy identity changes or fake timers rewind.
 * - Never caches RPC `{ error }`, null/empty `data`, or thrown exceptions.
 * - Returns defensive shallow clones of object/row payloads so caller mutations
 *   never leak across concurrent or subsequent readers.
 */

import { bindToProcessRootPreservingBackgroundLane } from './supabase/dataActorContext.js';

export const PLO_LIGHTNING_POST_HUMAN_DEMAND_CACHE_TTL_MS = 3_000;

export interface PloLightningDemandRpcResponse<TData = unknown> {
  data: TData;
  error: unknown;
}

interface CachedDemandEntry {
  data: unknown;
  storedAtMs: number;
  expiresAtMs: number;
}

interface InFlightDemandRead {
  generation: number;
  rpcRef: unknown;
  promise: Promise<PloLightningDemandRpcResponse<unknown>>;
}

interface DemandCacheState {
  epoch: number;
  generation: number;
  rpcRef: unknown;
  cached: CachedDemandEntry | null;
  inFlight: InFlightDemandRead | null;
}

const cacheByClient = new WeakMap<object, DemandCacheState>();
let globalInvalidationEpoch = 0;

function createEmptyState(rpcRef: unknown): DemandCacheState {
  return {
    epoch: globalInvalidationEpoch,
    generation: 0,
    rpcRef,
    cached: null,
    inFlight: null,
  };
}

let fallbackNonObjectState: DemandCacheState = createEmptyState(undefined);

function isObjectKey(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function getRpcRef(client: unknown): unknown {
  if (!isObjectKey(client)) return undefined;
  return (client as { rpc?: unknown }).rpc;
}

function getStateForClient(client: unknown): DemandCacheState {
  const rpcRef = getRpcRef(client);
  if (!isObjectKey(client)) {
    return fallbackNonObjectState;
  }
  let state = cacheByClient.get(client);
  if (!state) {
    state = createEmptyState(rpcRef);
    cacheByClient.set(client, state);
  }
  return state;
}

/**
 * Defensive shallow clone for object or row-array RPC payloads so no caller
 * mutation can corrupt cached state or concurrent readers.
 */
export function clonePloLightningDemandData<TData>(data: TData): TData {
  if (Array.isArray(data)) {
    return data.map((row) =>
      row !== null && typeof row === 'object' ? { ...(row as Record<string, unknown>) } : row
    ) as unknown as TData;
  }
  if (data !== null && typeof data === 'object') {
    return { ...(data as Record<string, unknown>) } as TData;
  }
  return data;
}

/**
 * Immediately invalidates cached and in-flight post-human demand state.
 * - When `supabaseClient` is provided, invalidates that client's cache slot.
 * - When omitted, increments the module epoch to invalidate all client slots.
 */
export function invalidatePloLightningPostHumanDemandCache(supabaseClient?: unknown): void {
  if (arguments.length === 0 || supabaseClient === undefined) {
    globalInvalidationEpoch += 1;
    fallbackNonObjectState.epoch = globalInvalidationEpoch;
    fallbackNonObjectState.generation += 1;
    fallbackNonObjectState.cached = null;
    fallbackNonObjectState.inFlight = null;
    return;
  }
  const state = isObjectKey(supabaseClient)
    ? cacheByClient.get(supabaseClient)
    : fallbackNonObjectState;
  if (!state) return;
  state.generation += 1;
  state.cached = null;
  state.inFlight = null;
}

/**
 * Coalesces concurrent `fn_plo_lightning_post_human_demand` reads into a single
 * in-flight RPC per `supabase` client and caches valid non-error payloads for
 * `ttlMs` (default 3,000 ms).
 */
export async function readPloLightningPostHumanDemandCoalesced<TData = unknown>(
  supabaseClient: unknown,
  fetcher: () => PromiseLike<PloLightningDemandRpcResponse<TData>>,
  ttlMs: number = PLO_LIGHTNING_POST_HUMAN_DEMAND_CACHE_TTL_MS
): Promise<PloLightningDemandRpcResponse<TData>> {
  const state = getStateForClient(supabaseClient);
  const rpcRef = getRpcRef(supabaseClient);
  const nowMs = Date.now();

  if (
    state.epoch !== globalInvalidationEpoch ||
    state.rpcRef !== rpcRef ||
    (state.cached !== null && nowMs < state.cached.storedAtMs)
  ) {
    state.epoch = globalInvalidationEpoch;
    state.generation += 1;
    state.rpcRef = rpcRef;
    state.cached = null;
    state.inFlight = null;
  }

  if (state.cached !== null && ttlMs > 0 && nowMs < state.cached.expiresAtMs) {
    return {
      data: clonePloLightningDemandData(state.cached.data as TData),
      error: null,
    };
  }

  if (state.inFlight !== null && state.inFlight.rpcRef === rpcRef) {
    const shared = await state.inFlight.promise;
    return {
      data: clonePloLightningDemandData(shared.data as TData),
      error: shared.error,
    };
  }

  const requestGeneration = state.generation;
  const requestEpoch = state.epoch;
  const pendingPromise: Promise<PloLightningDemandRpcResponse<unknown>> = (async () => {
    const raw = await bindToProcessRootPreservingBackgroundLane(() => Promise.resolve(fetcher()))();
    const normalized: PloLightningDemandRpcResponse<unknown> = {
      data: raw?.data as unknown,
      error: raw?.error ?? null,
    };
    if (
      normalized.error == null &&
      normalized.data != null &&
      ttlMs > 0 &&
      state.generation === requestGeneration &&
      state.epoch === requestEpoch &&
      state.rpcRef === rpcRef
    ) {
      const completedAtMs = Date.now();
      state.cached = {
        data: clonePloLightningDemandData(normalized.data),
        storedAtMs: completedAtMs,
        expiresAtMs: completedAtMs + ttlMs,
      };
    }
    return normalized;
  })();

  const tracked: InFlightDemandRead = {
    generation: requestGeneration,
    rpcRef,
    promise: pendingPromise,
  };
  state.inFlight = tracked;

  try {
    const settled = await pendingPromise;
    return {
      data: clonePloLightningDemandData(settled.data as TData),
      error: settled.error,
    };
  } finally {
    if (state.inFlight === tracked) {
      state.inFlight = null;
    }
  }
}
