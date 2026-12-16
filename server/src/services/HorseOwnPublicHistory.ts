import type {
  HorseHistoryLoadFailure,
  HorseHistoryLoadReporter,
} from '../engine/horseDecision/ownPublicHistoryProvenance.js';
import {
  attachRiverNodeSidecar,
  riverNodeBindings,
} from '../engine/horseDecision/riverNodeSidecar.js';
import { supabase } from './supabase/client.js';
import { bindToProcessRoot } from './supabase/dataActorContext.js';
import { runInBackgroundDbLane } from './supabase/backgroundDatabaseBulkhead.js';
import {
  horseObserverReadContextIsValid,
  horseObserverReadContextKey,
  type HorseObserverReadContext,
} from '../engine/HorseObserverReadContext.js';
import { noteFire } from '../engine/BrainTelemetry.js';
import {
  makeOwnPublicHistoryPacket,
  type HorseOwnPublicHistoryWindow,
} from '../engine/horseDecision/ownPublicHistory.js';
import { shownRiverCallSamples } from '../engine/HorseRiverCallEvidence.js';
import { reportThrottled } from './errorReporter.js';
import {
  publicMemoryDomainIsValid,
  publicMemoryDomainKey,
} from '../engine/HorsePublicMemoryDomain.js';

// Native PG17 qualification checks this against the exact installed function.
export const HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5 = '3a2ea02c1c36661b37ef51d328c92fce';
/**
 * How long the engine waits for one horse's history before giving up on it.
 *
 * Measured live 2026-10-26 01:06-01:55 UTC, the first hour after this reader
 * shipped: 6,692 calls reached the database and every one answered 200, the
 * slowest in 1,330 ms (p50 46 ms, p99 613 ms). Over the same hour the engine
 * gave up on roughly a quarter of them at the old 1,500 ms deadline, and a
 * context that gives up is not asked again for the life of the process, so
 * that horse played that game type without its own history. The time was
 * lost between the engine and the database, not inside the query.
 *
 * Nothing waits on this read: the turn never blocks on it, and a load only
 * holds one of the cache's 16 slots. So the deadline is sized like the
 * engine's other non-blocking calls (SEEDING_DB_TIMEOUT_MS, 5 s), not like a
 * hand-path call. The three failure fires below say which way a load failed.
 */
export const HORSE_OWN_PUBLIC_HISTORY_TIMEOUT_MS = 5_000;

/**
 * Shared raw-read cache bounds (Wave 7B, 2026-12-16).
 *
 * `fn_horse_own_public_history_read_v3` reads the unpartitioned v1 window keyed
 * strictly on `(observerId, variant, format, dealtCount)` — independent of both
 * worker shard and `publicMemoryDomain`. Caching the validated, enriched raw
 * window off-heap as UTF-8 bytes eliminates duplicate DB reads across the 8
 * decision worker shards and makes `publicMemoryDomain` switches a 0-DB hit,
 * while strict `entry.fetchedAtMs <= cutoffMs` monotonicity ensures zero future
 * hands can ever leak. Failures are never cached.
 */
export const HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_ENTRIES = 4_000;
export const HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_BYTES = 64 * 1024 * 1024;
export const HORSE_OWN_PUBLIC_HISTORY_POSITIVE_TTL_MS = 15 * 60_000;
export const HORSE_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS = 10 * 60_000;

interface CachedRawReadEntry {
  readonly payload: Buffer;
  readonly bytes: number;
  readonly fetchedAtMs: number;
  readonly empty: boolean;
  readonly expiresAtMs: number;
}

type RawReadOutcome =
  | {
      readonly status: 'ok';
      readonly window: HorseOwnPublicHistoryWindow;
      readonly fetchedAtMs: number;
    }
  | { readonly status: 'failed'; readonly reason: HorseHistoryLoadFailure };

interface InFlightRawRead {
  readonly startedAtMs: number;
  readonly promise: Promise<RawReadOutcome>;
}

const rawReadCache = new Map<string, CachedRawReadEntry>();
let rawReadCacheBytes = 0;
const inFlightRawReads = new Map<string, InFlightRawRead>();

function rawReadBaseKey(context: HorseObserverReadContext): string {
  return `${context.observerId.toLowerCase()}|${context.variant}|${context.format}|${context.dealtCount}`;
}

function evictRawReadEntry(key: string): void {
  const existing = rawReadCache.get(key);
  if (!existing) return;
  rawReadCache.delete(key);
  rawReadCacheBytes = Math.max(0, rawReadCacheBytes - existing.bytes);
}

function storeRawReadEntry(
  key: string,
  window: HorseOwnPublicHistoryWindow,
  fetchedAtMs: number
): void {
  const payload = Buffer.from(JSON.stringify(window), 'utf8');
  const bytes = payload.byteLength;
  if (bytes > HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_BYTES) return;
  evictRawReadEntry(key);
  while (
    rawReadCache.size >= HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_ENTRIES ||
    rawReadCacheBytes + bytes > HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_BYTES
  ) {
    const oldestKey = rawReadCache.keys().next().value;
    if (oldestKey === undefined) break;
    evictRawReadEntry(oldestKey);
  }
  const empty = window.hands.length === 0;
  const ttlMs = empty
    ? HORSE_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS
    : HORSE_OWN_PUBLIC_HISTORY_POSITIVE_TTL_MS;
  rawReadCache.set(key, {
    payload,
    bytes,
    fetchedAtMs,
    empty,
    expiresAtMs: fetchedAtMs + ttlMs,
  });
  rawReadCacheBytes += bytes;
}

function lookupRawReadEntry(key: string, cutoffMs: number): HorseOwnPublicHistoryWindow | null {
  const entry = rawReadCache.get(key);
  if (!entry) return null;
  if (cutoffMs >= entry.expiresAtMs) {
    evictRawReadEntry(key);
    return null;
  }
  // Monotonicity / provenance safety: every hand in the cached read was
  // validated with playedAtMs <= entry.fetchedAtMs, so requiring
  // entry.fetchedAtMs <= cutoffMs proves zero future hands can ever leak.
  if (entry.fetchedAtMs > cutoffMs) return null;
  // Refresh LRU recency.
  rawReadCache.delete(key);
  rawReadCache.set(key, entry);
  return JSON.parse(entry.payload.toString('utf8')) as HorseOwnPublicHistoryWindow;
}

function projectWindowForContext(
  rawWindow: HorseOwnPublicHistoryWindow,
  context: HorseObserverReadContext
): HorseOwnPublicHistoryWindow {
  if (context.version === 2) {
    if (!rawWindow.hands.length) {
      return { ...rawWindow, context: structuredClone(context) };
    }
    // Partition the window to this context's domain (#9693). Hands that do
    // not prove this speed/ante are dropped, never guessed; a dropped hand
    // marks the window capped because the observer's history is wider.
    const key = publicMemoryDomainKey(context.publicMemoryDomain);
    const hands = rawWindow.hands.filter(
      (hand) => publicMemoryDomainKey(hand.publicMemoryDomain) === key
    );
    noteFire(
      hands.length === rawWindow.hands.length
        ? 'horse_observer_history_domain_complete'
        : 'horse_observer_history_domain_partitioned'
    );
    rawWindow.capped = rawWindow.capped || hands.length !== rawWindow.hands.length;
    rawWindow.hands = hands;
    rawWindow.context = structuredClone(context);
  }
  return rawWindow;
}

/** Clear the process-wide shared raw-read cache and single-flight map (tests). */
export function resetHorseOwnPublicHistoryReadCache(): void {
  rawReadCache.clear();
  rawReadCacheBytes = 0;
  inFlightRawReads.clear();
}

/** Read-only cache statistics for observability and unit tests. */
export function getHorseOwnPublicHistoryReadCacheStats(): {
  entries: number;
  bytes: number;
  inFlight: number;
} {
  return {
    entries: rawReadCache.size,
    bytes: rawReadCacheBytes,
    inFlight: inFlightRawReads.size,
  };
}

type RawBaseReadContext = Omit<HorseObserverReadContext, 'version' | 'publicMemoryDomain'> & {
  readonly version: 1;
};

async function fetchRawHorseOwnPublicHistory(
  baseKey: string,
  baseContext: RawBaseReadContext
): Promise<RawReadOutcome> {
  // 2026-12-16 (Wave 7B): route background history loads through the 4-slot
  // BackgroundDatabaseBulkhead so concurrent cache misses across worker shards
  // never starve the 16 non-tournament PostgREST slots shared with live cash
  // settlement. Start AbortSignal.timeout inside the bulkhead callback.
  return runInBackgroundDbLane('horse_own_public_history', async (): Promise<RawReadOutcome> => {
    let deadline: AbortSignal | undefined;
    try {
      deadline = AbortSignal.timeout(HORSE_OWN_PUBLIC_HISTORY_TIMEOUT_MS);
      const before = new Date().toISOString();
      const { data, error } = await supabase
        .rpc('fn_horse_own_public_history_read_v3', {
          p_observer: baseContext.observerId,
          p_variant: baseContext.variant,
          p_format: baseContext.format,
          p_dealt_count: baseContext.dealtCount,
          p_before: before,
        })
        .abortSignal(deadline);
      if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
        noteFire('horse_observer_history_unavailable');
        noteFire(error ? 'horse_observer_history_error' : 'horse_observer_history_empty_response');
        return {
          status: 'failed',
          reason: deadline.aborted
            ? 'provider_deadline'
            : error
              ? 'provider_error'
              : 'provider_empty_response',
        };
      }
      // The installed reader answers the unpartitioned (version 1) context. A
      // version-2 request is the same observer, variant, format and dealt count
      // under one speed/ante domain; the partition is proved per hand below.
      const readContext = horseObserverReadContextKey(baseContext);
      if (
        Object.keys(data).length !== 2 ||
        data.definitionMd5 !== HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5 ||
        !data.window ||
        horseObserverReadContextKey(data.window.context) !== readContext
      ) {
        noteFire('horse_observer_history_source_mismatch');
        return { status: 'failed', reason: 'provider_source_mismatch' };
      }
      // Validate original dealt participation and the bounded closed schema
      // BEFORE selecting public categories by those exact hand IDs. The SQL
      // reader stays unchanged; older engines never receive additional fields.
      const fetchedAtMs = Date.now();
      const packet = makeOwnPublicHistoryPacket(data.window, fetchedAtMs);
      if (!packet) {
        return { status: 'failed', reason: 'provider_invalid_window' };
      }
      if (!packet.hands.length) {
        const emptyWindow = structuredClone(data.window) as HorseOwnPublicHistoryWindow;
        storeRawReadEntry(baseKey, emptyWindow, fetchedAtMs);
        return { status: 'ok', window: emptyWindow, fetchedAtMs };
      }
      let window = structuredClone(data.window) as HorseOwnPublicHistoryWindow;
      let categoryEnrichmentOk = true;
      try {
        const { data: rows, error: categoryError } = await supabase
          .from('hand_history')
          .select(
            'id,game_variant,showdown,community_cards2,community_cards3,rit_boards,public_memory_domain'
          )
          .in(
            'id',
            packet.hands.map((h) => h.handId)
          )
          .limit(64)
          .abortSignal(deadline);
        if (categoryError || !Array.isArray(rows)) throw Error('public categories unavailable');
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const hand of window.hands) {
          // Each hand's own original speed/ante rules travel with it. A hand
          // whose row is missing or whose domain is absent stays untagged and a
          // partitioned (version 2) window excludes it below.
          const domain = byId.get(hand.handId)?.public_memory_domain;
          if (publicMemoryDomainIsValid(domain)) hand.publicMemoryDomain = domain;
        }
        for (const hand of window.hands) {
          const row = byId.get(hand.handId);
          if (
            !row ||
            row.game_variant !== hand.variant ||
            (row.community_cards2 !== null && !Array.isArray(row.community_cards2)) ||
            (row.community_cards3 !== null && !Array.isArray(row.community_cards3)) ||
            (row.rit_boards !== null && !Array.isArray(row.rit_boards))
          )
            continue;
          hand.riverCalls = shownRiverCallSamples(hand.actions, row.showdown, {
            variant: hand.variant,
            boardCount: Math.max(
              row.rit_boards?.length ?? 0,
              row.community_cards3?.length ? 3 : row.community_cards2?.length ? 2 : 1
            ),
          });
        }
      } catch {
        categoryEnrichmentOk = false;
        // Preserve known public actions/results; absent categories remain
        // explicitly unknown. No retry, guessed category or pooled fallback.
        reportThrottled(
          'HorseOwnPublicHistory.river_calls',
          'Public river-call evidence unavailable'
        );
      }
      if (
        baseContext.format === 'cash' &&
        baseContext.dealtCount >= 3 &&
        ['nlh', 'plo4', 'plo5', 'plo6'].includes(baseContext.variant)
      ) {
        try {
          const { data: sidecar, error: nodeError } = await supabase
            .rpc('fn_horse_multiway_river_nodes_v1', {
              p_observer: baseContext.observerId,
              p_variant: baseContext.variant,
              p_dealt_count: baseContext.dealtCount,
              p_before: before,
              p_hands: riverNodeBindings(window),
            })
            .abortSignal(deadline);
          const enriched = nodeError ? null : attachRiverNodeSidecar(window, sidecar, Date.now());
          if (enriched?.status === 'captured') window = enriched.window;
          else noteFire('horse_river_nodes_unavailable');
        } catch {
          noteFire('horse_river_nodes_unavailable');
        }
      }
      if (categoryEnrichmentOk) {
        storeRawReadEntry(baseKey, window, fetchedAtMs);
      }
      return { status: 'ok', window, fetchedAtMs };
    } catch {
      noteFire('horse_observer_history_unavailable');
      noteFire('horse_observer_history_thrown');
      return {
        status: 'failed',
        reason: deadline?.aborted ? 'provider_deadline' : 'provider_thrown',
      };
    }
  });
}

/** A read of already accepted public hands only. Caller stamps availability
 * after resolution; this SQL cutoff alone never proves earlier visibility. */
export async function readHorseOwnPublicHistory(
  context: HorseObserverReadContext,
  report?: HorseHistoryLoadReporter
): Promise<unknown> {
  return readHorseOwnPublicHistoryAtRoot(context, report);
}

// 2026-11-24 (incident 1e532243): run this read-only public history load at
// process root (service actor) so tournament horse decision cache misses never
// take FOR KEY SHARE on engine_tournament_leases or consume EventDbBulkhead.
const readHorseOwnPublicHistoryAtRoot = bindToProcessRoot(
  async (
    context: HorseObserverReadContext,
    report?: HorseHistoryLoadReporter
  ): Promise<unknown> => {
    if (!horseObserverReadContextIsValid(context)) return null;
    // A diagnostic callback cannot change the read result or introduce an error.
    const failed: HorseHistoryLoadReporter = (reason) => {
      try {
        report?.(reason);
      } catch {
        /* diagnostic only */
      }
    };
    const cutoffMs = Date.now();
    const baseKey = rawReadBaseKey(context);
    const cached = lookupRawReadEntry(baseKey, cutoffMs);
    if (cached) {
      return projectWindowForContext(cached, context);
    }

    const existing = inFlightRawReads.get(baseKey);
    let flight: InFlightRawRead;
    if (existing && existing.startedAtMs <= cutoffMs) {
      flight = existing;
    } else {
      const baseContext: RawBaseReadContext = {
        version: 1,
        observerId: context.observerId,
        variant: context.variant,
        format: context.format,
        dealtCount: context.dealtCount,
      };
      const promise = fetchRawHorseOwnPublicHistory(baseKey, baseContext);
      flight = { startedAtMs: cutoffMs, promise };
      inFlightRawReads.set(baseKey, flight);
      void promise.finally(() => {
        if (inFlightRawReads.get(baseKey) === flight) {
          inFlightRawReads.delete(baseKey);
        }
      });
    }

    const outcome = await flight.promise;
    if (outcome.status === 'failed') {
      failed(outcome.reason);
      return null;
    }
    return projectWindowForContext(structuredClone(outcome.window), context);
  }
);
