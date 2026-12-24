import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  horseObserverReadContextIsValid,
  type HorseObserverReadContext,
} from '../HorseObserverReadContext.js';
import { publicMemoryDomainKey } from '../HorsePublicMemoryDomain.js';
import {
  noteHorseOwnHandCommitted,
  noteHorseOwnObserverHandCommitted,
} from '../../services/HorseOwnPublicHistory.js';
import { ownPublicHistoryIsAsOfItsReadOn } from './ownPublicHistoryAsOfReadSwitch.js';
import type { HorseOwnPublicHistoryWindow } from './ownPublicHistory.js';
import {
  HORSE_HISTORY_LOAD_FAILURES,
  type HorseHistoryLoadFailure,
  type HorseHistoryLoadReporter,
  type HorseOwnHistoryServed,
  type HorseOwnHistoryServedReporter,
  type HorseOwnPublicHistoryLoader,
} from './ownPublicHistoryProvenance.js';

export const POOL_OWN_PUBLIC_HISTORY_MAX_ENTRIES = 16_384;
export const POOL_OWN_PUBLIC_HISTORY_MAX_BYTES = 64 * 1024 * 1024;
export const POOL_OWN_PUBLIC_HISTORY_POSITIVE_TTL_MS = 15 * 60_000;
export const POOL_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS = 10 * 60_000;
const COMPRESS_THRESHOLD_BYTES = 1_024;

interface PoolCachedRawEntry {
  readonly baseKey: string;
  readonly payload: Buffer;
  readonly compressed: boolean;
  readonly bytes: number;
  readonly fetchedAtMs: number;
  readonly readAtMs: number;
  readonly expiresAtMs: number;
  readonly unpartitioned: boolean;
  ownHandsSinceRead: number;
}

type PoolFlightOutcome =
  | {
      readonly status: 'ok';
      readonly window: HorseOwnPublicHistoryWindow;
      readonly readAtMs: number;
      readonly fetchedAtMs: number;
      readonly served: HorseOwnHistoryServed | null;
    }
  | {
      readonly status: 'null';
      readonly failure: HorseHistoryLoadFailure | null;
    }
  | {
      readonly status: 'rejected';
      readonly error: unknown;
      readonly failure: HorseHistoryLoadFailure | null;
    };

interface PoolInFlightRead {
  readonly baseKey: string;
  readonly key: string;
  readonly startedAtMs: number;
  readonly promise: Promise<PoolFlightOutcome>;
  ownHandsSinceStart: number;
}

export interface PoolOwnPublicHistorySource {
  readonly load: HorseOwnPublicHistoryLoader;
  noteHandCommitted(context: HorseObserverReadContext): void;
  noteObserverHandCommitted(observerId: string): void;
  dispose(): void;
}

function normalizeObserverId(observerId: string): string {
  return observerId.trim().toLowerCase();
}

function observerIdFromBaseKey(baseKey: string): string {
  const sep = baseKey.indexOf('|');
  return sep >= 0 ? baseKey.slice(0, sep) : baseKey;
}

function baseKeyOf(context: HorseObserverReadContext): string {
  return `${normalizeObserverId(context.observerId)}|${context.variant}|${context.format}|${context.dealtCount}`;
}

function scopedKeyOf(context: HorseObserverReadContext): string {
  const base = baseKeyOf(context);
  return context.version === 2
    ? `${base}|v2:${publicMemoryDomainKey(context.publicMemoryDomain)}`
    : `${base}|v1`;
}

function isWindowLike(value: unknown): value is HorseOwnPublicHistoryWindow {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value as { version?: unknown }).version === 1 &&
    (value as { source?: unknown }).source === 'original_dealt_public_v1' &&
    Array.isArray((value as { hands?: unknown }).hands) &&
    typeof (value as { capped?: unknown }).capped === 'boolean' &&
    horseObserverReadContextIsValid((value as { context?: unknown }).context)
  );
}

function projectForCaller(
  sourceWindow: HorseOwnPublicHistoryWindow,
  callerContext: HorseObserverReadContext
): HorseOwnPublicHistoryWindow {
  const cloned = structuredClone(sourceWindow);
  if (callerContext.version === 2) {
    if (cloned.hands.length === 0) {
      cloned.context = structuredClone(callerContext);
      return cloned;
    }
    const domainKey = publicMemoryDomainKey(callerContext.publicMemoryDomain);
    const filtered = cloned.hands.filter(
      (hand) => publicMemoryDomainKey(hand.publicMemoryDomain) === domainKey
    );
    cloned.capped = cloned.capped || filtered.length !== cloned.hands.length;
    cloned.hands = filtered;
    cloned.context = structuredClone(callerContext);
    return cloned;
  }
  cloned.context = structuredClone(callerContext);
  return cloned;
}

/**
 * Pool-scoped main-thread coalescer & bounded off-heap raw-read cache shared across
 * all `LiveHorseDecisionWorkerClient` shards owned by one `LiveHorseDecisionWorkerPool`.
 *
 * - When the pool uses the live production reader (`readHorseOwnPublicHistory`),
 *   delegates directly to it so process-wide single-flight, off-heap compressed cache,
 *   and `horse_own_history_served_*` telemetry counters fire once per shard lookup,
 *   while `noteHandCommitted` updates `noteHorseOwnHandCommitted`.
 * - When the pool uses an injected `ownPublicHistory` loader (multi-shard tests,
 *   replays, isolated harnesses), coalesces concurrent cross-shard loads into a
 *   single underlying reader call, caches validated windows off-heap within this pool
 *   instance alone (zero cross-test leakage), immediately invalidates cached/in-flight
 *   entries when any shard commits a hand for that observer, and keeps per-worker
 *   `HorseOwnPublicHistoryCache` ACK state strictly isolated per shard.
 */
export function createPoolOwnPublicHistorySource(
  underlying: HorseOwnPublicHistoryLoader,
  options: {
    now: () => number;
    isLiveServiceReader: boolean;
    maxEntries?: number;
    maxBytes?: number;
    positiveTtlMs?: number;
    negativeTtlMs?: number;
  }
): PoolOwnPublicHistorySource {
  if (options.isLiveServiceReader) {
    return {
      load: underlying,
      noteHandCommitted(context: HorseObserverReadContext): void {
        noteHorseOwnHandCommitted(context);
      },
      noteObserverHandCommitted(observerId: string): void {
        noteHorseOwnObserverHandCommitted(observerId);
      },
      dispose(): void {
        /* process-wide service cache owns its own lifecycle */
      },
    };
  }

  const now = options.now;
  const maxEntries = options.maxEntries ?? POOL_OWN_PUBLIC_HISTORY_MAX_ENTRIES;
  const maxBytes = options.maxBytes ?? POOL_OWN_PUBLIC_HISTORY_MAX_BYTES;
  const positiveTtlMs = options.positiveTtlMs ?? POOL_OWN_PUBLIC_HISTORY_POSITIVE_TTL_MS;
  const negativeTtlMs = options.negativeTtlMs ?? POOL_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS;

  const cache = new Map<string, PoolCachedRawEntry>();
  const keysByBase = new Map<string, Set<string>>();
  const baseKeysByObserver = new Map<string, Set<string>>();
  const inFlight = new Map<string, PoolInFlightRead>();
  let totalBytes = 0;
  let disposed = false;

  const untrackKeyForBase = (baseKey: string, cacheKey: string): void => {
    if (cache.has(cacheKey) || inFlight.has(cacheKey)) return;
    const set = keysByBase.get(baseKey);
    if (!set) return;
    set.delete(cacheKey);
    if (set.size === 0) {
      keysByBase.delete(baseKey);
      const obs = observerIdFromBaseKey(baseKey);
      const obsBases = baseKeysByObserver.get(obs);
      if (obsBases) {
        obsBases.delete(baseKey);
        if (obsBases.size === 0) baseKeysByObserver.delete(obs);
      }
    }
  };

  const evictKey = (cacheKey: string): void => {
    const existing = cache.get(cacheKey);
    if (!existing) return;
    cache.delete(cacheKey);
    totalBytes = Math.max(0, totalBytes - existing.bytes);
    untrackKeyForBase(existing.baseKey, cacheKey);
  };

  const trackKeyForBase = (baseKey: string, cacheKey: string): void => {
    let set = keysByBase.get(baseKey);
    if (!set) {
      set = new Set<string>();
      keysByBase.set(baseKey, set);
    }
    set.add(cacheKey);
    const obs = observerIdFromBaseKey(baseKey);
    let obsBases = baseKeysByObserver.get(obs);
    if (!obsBases) {
      obsBases = new Set<string>();
      baseKeysByObserver.set(obs, obsBases);
    }
    obsBases.add(baseKey);
  };

  const storeEntry = (
    baseKey: string,
    cacheKey: string,
    window: HorseOwnPublicHistoryWindow,
    readAtMs: number,
    fetchedAtMs: number,
    unpartitioned: boolean,
    ownHandsSinceStart = 0,
    expectedFlight?: PoolInFlightRead
  ): void => {
    if (disposed) return;
    if (expectedFlight !== undefined && inFlight.get(expectedFlight.key) !== expectedFlight) {
      return;
    }
    const existingCached = cache.get(cacheKey);
    if (existingCached && existingCached.readAtMs > readAtMs) {
      return;
    }
    if (ownHandsSinceStart > 0 && ownPublicHistoryIsAsOfItsReadOn()) {
      evictKey(cacheKey);
      return;
    }
    const utf8 = Buffer.from(JSON.stringify(window), 'utf8');
    const compressed = utf8.byteLength >= COMPRESS_THRESHOLD_BYTES;
    const payload = compressed ? deflateRawSync(utf8, { level: 1 }) : utf8;
    const bytes = payload.byteLength;
    if (bytes > maxBytes) return;
    evictKey(cacheKey);
    while (cache.size >= maxEntries || totalBytes + bytes > maxBytes) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      evictKey(oldestKey);
    }
    const ttlMs = window.hands.length === 0 ? negativeTtlMs : positiveTtlMs;
    cache.set(cacheKey, {
      baseKey,
      payload,
      compressed,
      bytes,
      fetchedAtMs,
      readAtMs,
      expiresAtMs: fetchedAtMs + ttlMs,
      unpartitioned,
      ownHandsSinceRead: ownHandsSinceStart,
    });
    totalBytes += bytes;
    trackKeyForBase(baseKey, cacheKey);
  };

  const lookupEntry = (
    baseKey: string,
    scopedKey: string,
    cutoffMs: number
  ): { window: HorseOwnPublicHistoryWindow; entry: PoolCachedRawEntry } | null => {
    for (const candidateKey of [scopedKey, `${baseKey}|v1`]) {
      const entry = cache.get(candidateKey);
      if (!entry) continue;
      if (candidateKey !== scopedKey && !entry.unpartitioned) continue;
      if (cutoffMs >= entry.expiresAtMs) {
        evictKey(candidateKey);
        continue;
      }
      if (entry.ownHandsSinceRead > 0 && ownPublicHistoryIsAsOfItsReadOn()) {
        evictKey(candidateKey);
        continue;
      }
      if (entry.fetchedAtMs > cutoffMs) continue;
      cache.delete(candidateKey);
      cache.set(candidateKey, entry);
      const utf8 = entry.compressed ? inflateRawSync(entry.payload) : entry.payload;
      const window = JSON.parse(utf8.toString('utf8')) as HorseOwnPublicHistoryWindow;
      return { window, entry };
    }
    return null;
  };

  const load: HorseOwnPublicHistoryLoader = async (
    context: HorseObserverReadContext,
    report?: HorseHistoryLoadReporter,
    served?: HorseOwnHistoryServedReporter
  ): Promise<unknown> => {
    if (disposed || !horseObserverReadContextIsValid(context)) return null;
    const cutoffMs = now();
    const baseKey = baseKeyOf(context);
    const scopedKey = scopedKeyOf(context);

    const hit = lookupEntry(baseKey, scopedKey, cutoffMs);
    if (hit) {
      try {
        served?.(
          Object.freeze({
            source: 'shared_cache' as const,
            readAtMs: hit.entry.readAtMs,
            ownHandsSinceRead: hit.entry.ownHandsSinceRead,
          })
        );
      } catch {
        /* diagnostic only */
      }
      return projectForCaller(hit.window, context);
    }

    const existing =
      inFlight.get(scopedKey) ??
      (context.version === 2 ? inFlight.get(`${baseKey}|v1`) : undefined);
    let flight: PoolInFlightRead;
    let joined = false;
    if (
      existing &&
      existing.startedAtMs <= cutoffMs &&
      (existing.ownHandsSinceStart === 0 || !ownPublicHistoryIsAsOfItsReadOn())
    ) {
      flight = existing;
      joined = true;
    } else {
      const readAtMs = cutoffMs;
      let capturedFailure: HorseHistoryLoadFailure | null = null;
      let capturedServed: HorseOwnHistoryServed | null = null;
      const currentFlight: PoolInFlightRead = {
        baseKey,
        key: scopedKey,
        startedAtMs: cutoffMs,
        ownHandsSinceStart: 0,
        promise: Promise.resolve().then(async (): Promise<PoolFlightOutcome> => {
          try {
            const raw = await underlying(
              Object.freeze({ ...context }),
              (reason) => {
                if (HORSE_HISTORY_LOAD_FAILURES.includes(reason)) capturedFailure = reason;
              },
              (info) => {
                capturedServed = info;
              }
            );
            if (!isWindowLike(raw)) {
              return { status: 'null', failure: capturedFailure };
            }
            const fetchedAtMs = now();
            const unpartitioned = raw.context.version === 1;
            const storeKey = unpartitioned ? `${baseKey}|v1` : scopedKey;
            storeEntry(
              baseKey,
              storeKey,
              raw,
              capturedServed?.readAtMs ?? readAtMs,
              fetchedAtMs,
              unpartitioned,
              currentFlight.ownHandsSinceStart,
              currentFlight
            );
            return {
              status: 'ok',
              window: raw,
              readAtMs: capturedServed?.readAtMs ?? readAtMs,
              fetchedAtMs,
              served: capturedServed,
            };
          } catch (error) {
            return { status: 'rejected', error, failure: capturedFailure };
          } finally {
            if (inFlight.get(scopedKey) === currentFlight) {
              inFlight.delete(scopedKey);
            }
            untrackKeyForBase(baseKey, scopedKey);
          }
        }),
      };
      inFlight.set(scopedKey, currentFlight);
      trackKeyForBase(baseKey, scopedKey);
      flight = currentFlight;
    }

    const outcome = await flight.promise;
    if (outcome.status === 'rejected') {
      if (outcome.failure) {
        try {
          report?.(outcome.failure);
        } catch {
          /* diagnostic only */
        }
      }
      throw outcome.error;
    }
    if (outcome.status === 'null') {
      if (outcome.failure) {
        try {
          report?.(outcome.failure);
        } catch {
          /* diagnostic only */
        }
      }
      return null;
    }
    try {
      served?.(
        Object.freeze(
          outcome.served && !joined
            ? {
                ...outcome.served,
                ownHandsSinceRead:
                  (outcome.served.ownHandsSinceRead ?? 0) + flight.ownHandsSinceStart,
              }
            : {
                source: joined ? ('joined_flight' as const) : ('fresh' as const),
                readAtMs: outcome.readAtMs,
                ownHandsSinceRead: flight.ownHandsSinceStart,
              }
        )
      );
    } catch {
      /* diagnostic only */
    }
    return projectForCaller(outcome.window, context);
  };

  const noteBaseCommitted = (baseKey: string): void => {
    const tracked = keysByBase.get(baseKey);
    if (!tracked) return;
    const dropNow = ownPublicHistoryIsAsOfItsReadOn();
    for (const k of Array.from(tracked)) {
      const entry = cache.get(k);
      if (entry) {
        entry.ownHandsSinceRead += 1;
        if (dropNow) evictKey(k);
      }
      const flight = inFlight.get(k);
      if (flight) {
        flight.ownHandsSinceStart += 1;
        if (dropNow) inFlight.delete(k);
      }
      untrackKeyForBase(baseKey, k);
    }
  };

  return {
    load,
    noteHandCommitted(context: HorseObserverReadContext): void {
      if (disposed || !horseObserverReadContextIsValid(context)) return;
      noteBaseCommitted(baseKeyOf(context));
    },
    noteObserverHandCommitted(observerId: string): void {
      if (disposed || typeof observerId !== 'string') return;
      const normalized = normalizeObserverId(observerId);
      if (normalized.length === 0) return;
      const baseKeys = baseKeysByObserver.get(normalized);
      if (!baseKeys) return;
      for (const baseKey of Array.from(baseKeys)) {
        noteBaseCommitted(baseKey);
      }
    },
    dispose(): void {
      disposed = true;
      cache.clear();
      keysByBase.clear();
      baseKeysByObserver.clear();
      inFlight.clear();
      totalBytes = 0;
    },
  };
}
