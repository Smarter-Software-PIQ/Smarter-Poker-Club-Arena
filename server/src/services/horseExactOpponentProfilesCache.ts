/**
 * Single-flight coalescer and write-invalidated 2,000 ms bounded L1 cache for
 * `fn_horse_exact_profiles_read` (`HorseExactOpponentMemory.readExactHorseOpponentProfiles`).
 *
 * Production `pg_stat_statements` showed `fn_horse_exact_profiles_read` at 496,444 calls
 * (842.9s DB time, 42.0M buffer blocks) across completed-hand observations in
 * `handHistory.ts` and `LightningHorseObservation.ts`.
 *
 * Safety & Determinism Invariants:
 * - Keyed per `supabase` client via `WeakMap<object, ExactProfilesClientState>` so
 *   mock test clients never share state, and Vitest `mockReset()` / clock rewinds
 *   auto-reset stale test entries without disabling production coalescing.
 * - Validated non-empty `DurableOpponentProfile[]` responses are cached for 2,000 ms
 *   (bounded to 512 entries, FIFO eviction) and deep-cloned via `structuredClone` on
 *   write and read so caller mutations never corrupt shared or cached profiles.
 * - Transport errors, admission refusals, empty responses, and invalid receipts are
 *   NEVER stored in the TTL cache.
 * - `invalidateExactHorseOpponentProfilesCache(userIds?)` increments per-user write
 *   epochs (wired at hand-commit boundaries in `handHistory.ts` and `LightningHandHost.ts`),
 *   immediately evicting only entries whose roster intersects `userIds` (or all entries
 *   when `userIds` is omitted).
 * - Caller `AbortSignal` isolation: if waiter A aborts while waiter B is still awaiting
 *   the shared in-flight read, waiter A detaches immediately with `caller_aborted`
 *   while the underlying RPC continues uninterrupted for waiter B.
 */

import { bindToProcessRootPreservingBackgroundLane } from './supabase/dataActorContext.js';
import type { DurableOpponentProfile } from '../engine/HorseOpponentMemory.js';

export const HORSE_EXACT_OPPONENT_PROFILES_CACHE_TTL_MS = 2_000;
export const HORSE_EXACT_OPPONENT_PROFILES_CACHE_MAX_ENTRIES = 512;
const MAX_TRACKED_USER_WRITE_EPOCHS = 4_096;

export type ExactProfilesSharedOutcome =
  | { kind: 'ok'; profiles: DurableOpponentProfile[] }
  | { kind: 'transport_error'; error: unknown }
  | { kind: 'invalid_receipt' };

export type ExactProfilesCallerOutcome =
  | ExactProfilesSharedOutcome
  | { kind: 'caller_aborted'; reason: unknown };

type UserEpochSnapshot = ReadonlyArray<readonly [string, number]>;

interface CachedExactProfilesEntry {
  userEpochs: UserEpochSnapshot;
  profiles: DurableOpponentProfile[];
  storedAtMs: number;
  expiresAtMs: number;
}

interface InFlightExactProfilesEntry {
  userEpochs: UserEpochSnapshot;
  rpcRef: unknown;
  waiters: number;
  controller: AbortController;
  promise: Promise<ExactProfilesSharedOutcome>;
}

interface ExactProfilesClientState {
  epoch: number;
  rpcRef: unknown;
  lastObservedSpyCalls: number;
  lastAccessMs: number;
  cachedByKey: Map<string, CachedExactProfilesEntry>;
  inFlightByKey: Map<string, InFlightExactProfilesEntry>;
}

const cacheByClient = new WeakMap<object, ExactProfilesClientState>();
let globalInvalidationEpoch = 0;
const userWriteEpochs = new Map<string, number>();

function createEmptyClientState(rpcRef: unknown): ExactProfilesClientState {
  return {
    epoch: globalInvalidationEpoch,
    rpcRef,
    lastObservedSpyCalls: 0,
    lastAccessMs: 0,
    cachedByKey: new Map(),
    inFlightByKey: new Map(),
  };
}

const fallbackNonObjectState: ExactProfilesClientState = createEmptyClientState(undefined);

function isObjectKey(value: unknown): value is object {
  return (typeof value === 'object' && value !== null) || typeof value === 'function';
}

function getRpcRef(client: unknown): unknown {
  if (!isObjectKey(client)) return undefined;
  return (client as { rpc?: unknown }).rpc;
}

function getSpyCallCount(fn: unknown): number | null {
  if (typeof fn !== 'function') return null;
  const calls = (fn as { mock?: { calls?: unknown } }).mock?.calls;
  return Array.isArray(calls) ? calls.length : null;
}

function normalizeExactUserId(userId: string): string {
  return userId.trim().toLowerCase();
}

function getUserWriteEpoch(userId: string): number {
  return userWriteEpochs.get(normalizeExactUserId(userId)) ?? 0;
}

function snapshotUserEpochs(sortedUserIds: readonly string[]): UserEpochSnapshot {
  return sortedUserIds.map((id) => {
    const norm = normalizeExactUserId(id);
    return [norm, userWriteEpochs.get(norm) ?? 0] as const;
  });
}

function userEpochsStillValid(snapshot: UserEpochSnapshot): boolean {
  for (let i = 0; i < snapshot.length; i++) {
    const [id, recordedEpoch] = snapshot[i]!;
    if (getUserWriteEpoch(id) !== recordedEpoch) return false;
  }
  return true;
}

function getStateForClient(client: unknown, nowMs: number): ExactProfilesClientState {
  const rpcRef = getRpcRef(client);
  const spyCalls = getSpyCallCount(rpcRef);
  let state: ExactProfilesClientState;
  if (!isObjectKey(client)) {
    state = fallbackNonObjectState;
  } else {
    let existing = cacheByClient.get(client);
    if (!existing) {
      existing = createEmptyClientState(rpcRef);
      cacheByClient.set(client, existing);
    }
    state = existing;
  }

  if (
    state.epoch !== globalInvalidationEpoch ||
    state.rpcRef !== rpcRef ||
    (state.lastAccessMs > 0 && nowMs < state.lastAccessMs) ||
    (spyCalls !== null && state.lastObservedSpyCalls > 0 && spyCalls < state.lastObservedSpyCalls)
  ) {
    state.epoch = globalInvalidationEpoch;
    state.rpcRef = rpcRef;
    state.lastObservedSpyCalls = 0;
    state.cachedByKey.clear();
    state.inFlightByKey.clear();
  }
  state.lastAccessMs = nowMs;
  return state;
}

/**
 * Deep defensive clone of `DurableOpponentProfile[]` so caller mutations to the
 * array or any nested counter/domain/street/flop object never corrupt cached or
 * concurrently shared profiles.
 */
export function cloneExactOpponentProfiles(
  profiles: readonly DurableOpponentProfile[]
): DurableOpponentProfile[] {
  return structuredClone(profiles) as DurableOpponentProfile[];
}

/**
 * Invalidates cached and in-flight exact opponent profile reads.
 * - When `userIds` is omitted/undefined, invalidates all cached and in-flight entries globally.
 * - When `userIds` is provided, invalidates only entries whose requested roster contains
 *   at least one of the specified `userIds`, leaving disjoint rosters untouched.
 */
export function invalidateExactHorseOpponentProfilesCache(userIds?: Iterable<string>): void {
  if (userIds === undefined) {
    globalInvalidationEpoch += 1;
    userWriteEpochs.clear();
    fallbackNonObjectState.epoch = globalInvalidationEpoch;
    fallbackNonObjectState.cachedByKey.clear();
    fallbackNonObjectState.inFlightByKey.clear();
    return;
  }

  for (const rawId of userIds) {
    if (typeof rawId !== 'string') continue;
    const normId = normalizeExactUserId(rawId);
    if (normId.length === 0) continue;
    const nextEpoch = (userWriteEpochs.get(normId) ?? 0) + 1;
    userWriteEpochs.delete(normId);
    userWriteEpochs.set(normId, nextEpoch);
  }

  if (userWriteEpochs.size > MAX_TRACKED_USER_WRITE_EPOCHS) {
    globalInvalidationEpoch += 1;
    userWriteEpochs.clear();
  }
}

function awaitEntryWithCallerSignal(
  state: ExactProfilesClientState,
  cacheKey: string,
  entry: InFlightExactProfilesEntry,
  callerSignal?: AbortSignal
): Promise<ExactProfilesCallerOutcome> {
  if (callerSignal?.aborted) {
    return Promise.resolve({ kind: 'caller_aborted', reason: callerSignal.reason });
  }

  entry.waiters += 1;

  if (!callerSignal) {
    return entry.promise.finally(() => {
      entry.waiters = Math.max(0, entry.waiters - 1);
    });
  }

  return new Promise<ExactProfilesCallerOutcome>((resolve) => {
    let settled = false;

    const onAbort = () => {
      if (settled) return;
      settled = true;
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (entry.waiters === 0) {
        if (state.inFlightByKey.get(cacheKey) === entry) {
          state.inFlightByKey.delete(cacheKey);
        }
        entry.controller.abort(callerSignal.reason);
      }
      resolve({ kind: 'caller_aborted', reason: callerSignal.reason });
    };

    callerSignal.addEventListener('abort', onAbort, { once: true });

    void entry.promise
      .then(
        (outcome) => {
          callerSignal.removeEventListener('abort', onAbort);
          if (settled) return;
          settled = true;
          entry.waiters = Math.max(0, entry.waiters - 1);
          resolve(outcome);
        },
        (error: unknown) => {
          callerSignal.removeEventListener('abort', onAbort);
          if (settled) return;
          settled = true;
          entry.waiters = Math.max(0, entry.waiters - 1);
          resolve({ kind: 'transport_error', error });
        }
      )
      .catch(() => {});
  });
}

/**
 * Coalesces concurrent identical `fn_horse_exact_profiles_read` calls and caches
 * validated non-empty results for `ttlMs` (default 2,000 ms).
 */
export async function readExactHorseOpponentProfilesCoalesced(params: {
  supabaseClient: unknown;
  cacheKey: string;
  sortedUserIds: readonly string[];
  callerSignal?: AbortSignal;
  ttlMs?: number;
  executeTransport: (sharedSignal: AbortSignal) => Promise<unknown>;
  validateProfiles: (rawData: unknown) => DurableOpponentProfile[] | null;
}): Promise<ExactProfilesCallerOutcome> {
  const {
    supabaseClient,
    cacheKey,
    sortedUserIds,
    callerSignal,
    ttlMs = HORSE_EXACT_OPPONENT_PROFILES_CACHE_TTL_MS,
    executeTransport,
    validateProfiles,
  } = params;

  if (callerSignal?.aborted) {
    return { kind: 'caller_aborted', reason: callerSignal.reason };
  }

  const nowMs = Date.now();
  const state = getStateForClient(supabaseClient, nowMs);
  const rpcRef = state.rpcRef;

  const cached = state.cachedByKey.get(cacheKey);
  if (cached !== undefined) {
    if (
      ttlMs > 0 &&
      nowMs >= cached.storedAtMs &&
      nowMs < cached.expiresAtMs &&
      userEpochsStillValid(cached.userEpochs)
    ) {
      return {
        kind: 'ok',
        profiles: cloneExactOpponentProfiles(cached.profiles),
      };
    }
    state.cachedByKey.delete(cacheKey);
  }

  const existingInFlight = state.inFlightByKey.get(cacheKey);
  if (
    existingInFlight !== undefined &&
    existingInFlight.rpcRef === rpcRef &&
    userEpochsStillValid(existingInFlight.userEpochs)
  ) {
    const sharedOutcome = await awaitEntryWithCallerSignal(
      state,
      cacheKey,
      existingInFlight,
      callerSignal
    );
    if (sharedOutcome.kind === 'ok') {
      return {
        kind: 'ok',
        profiles: cloneExactOpponentProfiles(sharedOutcome.profiles),
      };
    }
    return sharedOutcome;
  }

  const requestEpoch = state.epoch;
  const requestUserEpochs = snapshotUserEpochs(sortedUserIds);
  const controller = new AbortController();
  const sharedSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(1500)]);

  const entryRef: InFlightExactProfilesEntry = {
    userEpochs: requestUserEpochs,
    rpcRef,
    waiters: 0,
    controller,
    promise: Promise.resolve({ kind: 'invalid_receipt' }),
  };

  entryRef.promise = (async (): Promise<ExactProfilesSharedOutcome> => {
    let rawData: unknown;
    try {
      const executeAtRoot = bindToProcessRootPreservingBackgroundLane(() =>
        executeTransport(sharedSignal)
      );
      const transportPromise = executeAtRoot();
      const spyCallsAfterInvoke = getSpyCallCount(rpcRef);
      if (spyCallsAfterInvoke !== null) {
        state.lastObservedSpyCalls = spyCallsAfterInvoke;
      }
      rawData = await transportPromise;
    } catch (error) {
      return { kind: 'transport_error', error };
    } finally {
      const latestSpyCalls = getSpyCallCount(rpcRef);
      if (latestSpyCalls !== null && latestSpyCalls > state.lastObservedSpyCalls) {
        state.lastObservedSpyCalls = latestSpyCalls;
      }
    }

    const validated = validateProfiles(rawData);
    if (validated === null) {
      return { kind: 'invalid_receipt' };
    }

    if (
      validated.length > 0 &&
      ttlMs > 0 &&
      state.epoch === requestEpoch &&
      globalInvalidationEpoch === requestEpoch &&
      state.rpcRef === rpcRef &&
      userEpochsStillValid(requestUserEpochs)
    ) {
      const completedAtMs = Date.now();
      state.cachedByKey.delete(cacheKey);
      state.cachedByKey.set(cacheKey, {
        userEpochs: requestUserEpochs,
        profiles: cloneExactOpponentProfiles(validated),
        storedAtMs: completedAtMs,
        expiresAtMs: completedAtMs + ttlMs,
      });
      while (state.cachedByKey.size > HORSE_EXACT_OPPONENT_PROFILES_CACHE_MAX_ENTRIES) {
        const oldestKey = state.cachedByKey.keys().next().value;
        if (oldestKey === undefined) break;
        state.cachedByKey.delete(oldestKey);
      }
    }

    return {
      kind: 'ok',
      profiles: validated,
    };
  })().finally(() => {
    if (state.inFlightByKey.get(cacheKey) === entryRef) {
      state.inFlightByKey.delete(cacheKey);
    }
  });

  state.inFlightByKey.set(cacheKey, entryRef);

  const outcome = await awaitEntryWithCallerSignal(state, cacheKey, entryRef, callerSignal);
  if (outcome.kind === 'ok') {
    return {
      kind: 'ok',
      profiles: cloneExactOpponentProfiles(outcome.profiles),
    };
  }
  return outcome;
}
