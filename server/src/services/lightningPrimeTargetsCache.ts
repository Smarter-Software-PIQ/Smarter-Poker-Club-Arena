/**
 * Shared `WeakMap`-isolated single-flight coalescer and 60,000 ms reader for
 * `fn_lightning_prime_time_targets` across `HorseFleetManager` and `HorseLightningPrimeRead`.
 *
 * Preserves the exact 60,000 ms refresh cadence and 600,000 ms (10-minute) last-good
 * fallback window on transient RPC errors while ensuring concurrent fleet and session-rotator
 * cycles never fire duplicate PostgREST RPCs.
 */

import { bindToProcessRootPreservingBackgroundLane } from './supabase/dataActorContext.js';
import {
  parseLightningPrimeRules,
  type LightningPrimeRule,
  type LightningPrimeRules,
} from './HorseLightningHandoff.js';

export const LIGHTNING_PRIME_TARGETS_CACHE_TTL_MS = 60_000;
export const LIGHTNING_PRIME_TARGETS_STALE_FALLBACK_MS = 600_000;

interface PrimeTargetsCacheState {
  epoch: number;
  generation: number;
  rpcRef: unknown;
  at: number;
  okAt: number;
  rules: Map<string, LightningPrimeRule>;
  inFlight: {
    rpcRef: unknown;
    promise: Promise<Map<string, LightningPrimeRule>>;
  } | null;
}

const cacheByClient = new WeakMap<object, PrimeTargetsCacheState>();
let globalInvalidationEpoch = 0;

function createEmptyState(rpcRef: unknown): PrimeTargetsCacheState {
  return {
    epoch: globalInvalidationEpoch,
    generation: 0,
    rpcRef,
    at: 0,
    okAt: 0,
    rules: new Map(),
    inFlight: null,
  };
}

let fallbackNonObjectState: PrimeTargetsCacheState = createEmptyState(undefined);

function isObjectKey(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function getRpcRef(client: unknown): unknown {
  if (!isObjectKey(client)) return undefined;
  return (client as { rpc?: unknown }).rpc;
}

function getStateForClient(client: unknown): PrimeTargetsCacheState {
  const rpcRef = getRpcRef(client);
  if (!isObjectKey(client)) return fallbackNonObjectState;
  let state = cacheByClient.get(client);
  if (!state) {
    state = createEmptyState(rpcRef);
    cacheByClient.set(client, state);
  }
  return state;
}

function clonePrimeRules(
  rules: ReadonlyMap<string, LightningPrimeRule>
): Map<string, LightningPrimeRule> {
  const out = new Map<string, LightningPrimeRule>();
  for (const [gameId, rule] of rules) {
    out.set(gameId, { target: rule.target, floor: rule.floor });
  }
  return out;
}

export function invalidateLightningPrimeTargetsCache(supabaseClient?: unknown): void {
  if (arguments.length === 0 || supabaseClient === undefined) {
    globalInvalidationEpoch += 1;
    fallbackNonObjectState = createEmptyState(undefined);
    return;
  }
  const state = isObjectKey(supabaseClient)
    ? cacheByClient.get(supabaseClient)
    : fallbackNonObjectState;
  if (!state) return;
  state.generation += 1;
  state.at = 0;
  state.okAt = 0;
  state.rules = new Map();
  state.inFlight = null;
}

export async function readLightningPrimeRulesCoalesced(
  supabaseClient: unknown,
  fetcher: () => PromiseLike<{ data: unknown; error: unknown }>,
  nowFn: () => number = Date.now
): Promise<LightningPrimeRules> {
  const state = getStateForClient(supabaseClient);
  const rpcRef = getRpcRef(supabaseClient);
  const nowMs = nowFn();

  if (
    state.epoch !== globalInvalidationEpoch ||
    state.rpcRef !== rpcRef ||
    (state.at > 0 && nowMs < state.at)
  ) {
    state.epoch = globalInvalidationEpoch;
    state.generation += 1;
    state.rpcRef = rpcRef;
    state.at = 0;
    state.okAt = 0;
    state.rules = new Map();
    state.inFlight = null;
  }

  if (state.at > 0 && nowMs - state.at < LIGHTNING_PRIME_TARGETS_CACHE_TTL_MS) {
    return clonePrimeRules(state.rules);
  }

  if (state.inFlight !== null && state.inFlight.rpcRef === rpcRef) {
    const shared = await state.inFlight.promise;
    return clonePrimeRules(shared);
  }

  const requestGeneration = state.generation;
  const requestEpoch = state.epoch;
  const pendingPromise: Promise<Map<string, LightningPrimeRule>> = (async () => {
    try {
      const { data, error } = await bindToProcessRootPreservingBackgroundLane(() =>
        Promise.resolve(fetcher())
      )();
      if (error) throw error;
      const parsed = parseLightningPrimeRules(data ?? []);
      const completedAtMs = nowFn();
      if (
        state.generation === requestGeneration &&
        state.epoch === requestEpoch &&
        state.rpcRef === rpcRef
      ) {
        state.at = completedAtMs;
        state.okAt = completedAtMs;
        state.rules = clonePrimeRules(parsed);
      }
      return parsed;
    } catch {
      const completedAtMs = nowFn();
      const stale =
        state.okAt <= 0 || completedAtMs - state.okAt > LIGHTNING_PRIME_TARGETS_STALE_FALLBACK_MS;
      const fallback = stale ? new Map<string, LightningPrimeRule>() : clonePrimeRules(state.rules);
      if (
        state.generation === requestGeneration &&
        state.epoch === requestEpoch &&
        state.rpcRef === rpcRef
      ) {
        state.at = completedAtMs;
        state.rules = clonePrimeRules(fallback);
      }
      return fallback;
    }
  })();

  const tracked = { rpcRef, promise: pendingPromise };
  state.inFlight = tracked;
  try {
    const settled = await pendingPromise;
    return clonePrimeRules(settled);
  } finally {
    if (state.inFlight === tracked) {
      state.inFlight = null;
    }
  }
}
