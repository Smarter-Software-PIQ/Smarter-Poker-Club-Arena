import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import {
  computeRosterRetryDelay,
  isServerTerminatedRosterTimeout,
} from '../utils/rosterReadReliability';
import {
  STANDINGS_TTL_CACHE_MS,
  __resetTournamentStandingsCacheForTests,
  __setBreakEntryJitterForTests,
  hasWarmTournamentStandingsCache,
  invalidateTournamentStandingsCache,
  parseStandingsProjectionColumns,
  pickBreakEntryStandingsJitterMs,
  projectStandingsRowsForCaller,
  readReusableStandingsTtlCache,
  standingsColumnsSatisfy,
  writeStandingsTtlCacheEntry,
} from './tournamentStandingsCache';

export {
  STANDINGS_TTL_CACHE_MS,
  __resetTournamentStandingsCacheForTests,
  __setBreakEntryJitterForTests,
  hasWarmTournamentStandingsCache,
  invalidateTournamentStandingsCache,
  pickBreakEntryStandingsJitterMs,
};

export interface ReadTournamentStandingsOptions {
  /** Only request PostgREST's extra COUNT(*) query when explicitly needed; full
   * keyset pagination already yields the exact row count in `rows.length`. */
  includeExactCount?: boolean;
  /** Optional override for transient statement-timeout retry backoff (tests). */
  retryDelayMs?: number;
  /**
   * Optional bounded TTL cache window in ms for passive mount/refresh callers
   * (e.g. TournamentHUD + TournamentBreakScreen sharing a fresh read). Default
   * `0` preserves uncached reads for event-driven reloads and unit fixtures.
   */
  maxAgeMs?: number;
}

type StandingsReadResult = {
  data: Record<string, unknown>[] | null;
  error: unknown;
  count: number | null;
};

interface InFlightStandingsEntry {
  tournamentId: string;
  activeOnly: boolean;
  includeExactCount: boolean;
  columns: ReadonlySet<string>;
  promise: Promise<StandingsReadResult>;
  controller: AbortController;
  refCount: number;
  createdAt: number;
}

/** Max age of an in-flight read that concurrent callers may coalesce onto. */
const IN_FLIGHT_DEDUP_TTL_MS = 10_000;
const inFlightStandings = new Map<string, InFlightStandingsEntry>();

function findReusableInFlight(
  tournamentId: string,
  requestedCols: ReadonlySet<string>,
  activeOnly: boolean,
  includeExactCount: boolean,
  now: number
): InFlightStandingsEntry | null {
  for (const entry of inFlightStandings.values()) {
    if (entry.tournamentId !== tournamentId) continue;
    if (entry.controller.signal.aborted) continue;
    if (now - entry.createdAt >= IN_FLIGHT_DEDUP_TTL_MS) continue;
    if (includeExactCount && !entry.includeExactCount) continue;
    // A full-field (activeOnly=false) read can serve an activeOnly=true caller
    // when it includes `status` so we can filter active rows locally.
    if (entry.activeOnly !== activeOnly) {
      if (!(activeOnly && !entry.activeOnly && entry.columns.has('status'))) continue;
    }
    if (!standingsColumnsSatisfy(entry.columns, requestedCols)) continue;
    return entry;
  }
  return null;
}

let standingsBusWired = false;
function ensureTournamentStandingsBusInvalidators(): void {
  if (standingsBusWired) return;
  if (typeof masterBus?.subscribe !== 'function') return;
  standingsBusWired = true;
  masterBus.subscribe('AUTH_STATE_CHANGED', () => {
    for (const entry of inFlightStandings.values()) {
      entry.controller.abort();
    }
    inFlightStandings.clear();
    invalidateTournamentStandingsCache();
  });
}
queueMicrotask(ensureTournamentStandingsBusInvalidators);

export function waitForTransientReadRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('The request was aborted.', 'AbortError'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('The request was aborted.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchTournamentStandingsPages(
  tournamentId: string,
  projection: string,
  activeOnly: boolean,
  includeExactCount: boolean,
  signal: AbortSignal,
  options?: ReadTournamentStandingsOptions
): Promise<StandingsReadResult> {
  const rows: Record<string, unknown>[] = [];
  const pageSize = 1000;
  let count: number | null = null;
  let cursor: string | null = null;
  const buildPageQuery = () => {
    // The public view, not the table: it answers a closed person's username
    // with the scrubbed profile's label, and the table hides those rows from
    // ordinary readers, so standings read here keep every placement.
    let query = supabase
      .from('tournament_players_public')
      .select(projection, cursor === null && includeExactCount ? { count: 'exact' } : undefined)
      .eq('tournament_id', tournamentId)
      .order('id', { ascending: true })
      .limit(pageSize);
    if (cursor !== null) query = query.gt('id', cursor);
    if (activeOnly) query = query.in('status', ['playing', 'registered']);
    return query;
  };
  for (;;) {
    let result;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const query = buildPageQuery();
        result = await runWithRequestDeadline((requestSignal) => query.abortSignal(requestSignal), {
          signal,
        });
      } catch (error) {
        return {
          data: null,
          error: error instanceof Error ? error : new Error(String(error)),
          count: null,
        };
      }
      if (result.error && attempt === 0 && isServerTerminatedRosterTimeout(result.error)) {
        const delayMs =
          typeof options?.retryDelayMs === 'number'
            ? options.retryDelayMs
            : computeRosterRetryDelay(0, 350, 1_500);
        try {
          await waitForTransientReadRetry(delayMs, signal);
        } catch (abortErr) {
          return {
            data: null,
            error: abortErr instanceof Error ? abortErr : new Error(String(abortErr)),
            count: null,
          };
        }
        continue;
      }
      break;
    }
    if (!result || result.error) {
      return {
        data: null,
        error: result?.error ?? new Error('Tournament standings unavailable'),
        count: null,
      };
    }
    if (!Array.isArray(result.data))
      return { data: null, error: new Error('Tournament standings unavailable'), count: null };
    // A cursor-filtered count is only the remaining suffix, not field size.
    if (cursor === null) count = result.count;
    const page = result.data as unknown as Record<string, unknown>[];
    rows.push(...page);
    if (page.length < pageSize) {
      return { data: rows, error: null, count: count ?? rows.length };
    }
    const lastId = page[page.length - 1]?.id;
    if (typeof lastId !== 'string' || !lastId || (cursor !== null && lastId <= cursor)) {
      return {
        data: null,
        error: new Error('Tournament standings cursor unavailable'),
        count: null,
      };
    }
    cursor = lastId;
  }
}

/** PostgREST caps a single response. Rank requires the complete event, including
 * tables whose players happen to sort beyond the first response page.
 * The projection must include id for stable paging while the field changes.
 * Concurrent callers with the same key coalesce onto a single in-flight read
 * while preserving independent per-caller AbortSignal cancellation. */
export async function readTournamentStandings(
  tournamentId: string,
  projection: string,
  activeOnly = false,
  signal?: AbortSignal,
  options?: ReadTournamentStandingsOptions
): Promise<StandingsReadResult> {
  if (signal?.aborted) {
    return {
      data: null,
      error: new DOMException('The request was aborted.', 'AbortError'),
      count: null,
    };
  }
  const includeExactCount = options?.includeExactCount === true;
  const maxAgeMs =
    typeof options?.maxAgeMs === 'number' && Number.isFinite(options.maxAgeMs)
      ? Math.max(0, options.maxAgeMs)
      : 0;
  const requestedCols = parseStandingsProjectionColumns(projection);
  const dedupKey = `${tournamentId}\0${activeOnly ? '1' : '0'}\0${includeExactCount ? '1' : '0'}\0${projection}`;
  const now = Date.now();
  const cached = readReusableStandingsTtlCache(
    tournamentId,
    requestedCols,
    activeOnly,
    includeExactCount,
    maxAgeMs,
    now
  );
  if (cached) return cached;

  let entry = inFlightStandings.get(dedupKey);
  if (
    !entry ||
    entry.controller.signal.aborted ||
    now - entry.createdAt >= IN_FLIGHT_DEDUP_TTL_MS
  ) {
    entry =
      findReusableInFlight(tournamentId, requestedCols, activeOnly, includeExactCount, now) ??
      undefined;
  }
  let entryKey = dedupKey;
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightStandingsEntry = {
      tournamentId,
      activeOnly,
      includeExactCount,
      columns: requestedCols,
      controller,
      refCount: 0,
      createdAt: now,
      promise: fetchTournamentStandingsPages(
        tournamentId,
        projection,
        activeOnly,
        includeExactCount,
        controller.signal,
        options
      )
        .then((res) => {
          writeStandingsTtlCacheEntry(
            dedupKey,
            tournamentId,
            activeOnly,
            includeExactCount,
            requestedCols,
            res
          );
          return res;
        })
        .catch((error) => ({
          data: null,
          error: error instanceof Error ? error : new Error(String(error)),
          count: null,
        }))
        .finally(() => {
          if (inFlightStandings.get(dedupKey) === created) {
            inFlightStandings.delete(dedupKey);
          }
        }),
    };
    inFlightStandings.set(dedupKey, created);
    entry = created;
  } else {
    for (const [k, v] of inFlightStandings.entries()) {
      if (v === entry) {
        entryKey = k;
        break;
      }
    }
  }
  const activeEntry = entry;
  activeEntry.refCount += 1;

  const adaptResult = (result: StandingsReadResult): StandingsReadResult => {
    if (!result.data) return { ...result, data: null };
    const projected = projectStandingsRowsForCaller(
      result.data,
      activeEntry.activeOnly,
      activeOnly
    );
    return {
      ...result,
      data: projected,
      count: activeEntry.activeOnly === activeOnly ? result.count : projected.length,
    };
  };

  if (!signal) {
    try {
      const result = await activeEntry.promise;
      return adaptResult(result);
    } catch (error) {
      return {
        data: null,
        error: error instanceof Error ? error : new Error(String(error)),
        count: null,
      };
    }
  }

  return new Promise<StandingsReadResult>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      activeEntry.refCount = Math.max(0, activeEntry.refCount - 1);
      if (activeEntry.refCount === 0) {
        if (inFlightStandings.get(entryKey) === activeEntry) {
          inFlightStandings.delete(entryKey);
        }
        activeEntry.controller.abort();
      }
      resolve({
        data: null,
        error: new DOMException('The request was aborted.', 'AbortError'),
        count: null,
      });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void activeEntry.promise.then(
      (result) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(adaptResult(result));
      },
      (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve({
          data: null,
          error: error instanceof Error ? error : new Error(String(error)),
          count: null,
        });
      }
    );
  });
}
