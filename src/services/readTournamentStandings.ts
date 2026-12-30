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
  getStandingsCacheGeneration,
  hasWarmTournamentStandingsCache,
  invalidateTournamentStandingsCache,
  isStandingsCacheGenerationCurrent,
  parseStandingsProjectionColumns,
  pickBreakEntryStandingsJitterMs,
  projectStandingsRowsForCaller,
  readReusableStandingsTtlCache,
  registerStandingsInFlightInvalidator,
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
  /** Only request PostgREST's extra head COUNT(*) query on multi-page fields
   * when explicitly needed; single-page (< pageSize) reads already yield the
   * exact single-snapshot row count in `rows.length`. */
  includeExactCount?: boolean;
  /** Optional override for transient statement-timeout retry backoff (tests). */
  retryDelayMs?: number;
  /**
   * Optional bounded TTL cache window in ms for passive mount/refresh callers
   * (e.g. TournamentHUD + TournamentBreakScreen sharing a fresh read). Default
   * `0` preserves uncached reads for event-driven reloads and unit fixtures.
   */
  maxAgeMs?: number;
  /** Optional per-page row limit (1..1000, default 1000). */
  pageSize?: number;
  /** Optional upper bound on fetched pages; when hit at full pageSize, resolves
   * total count via lightweight `head: true` count and sets `truncated`. */
  maxPages?: number;
}

type StandingsReadResult = {
  data: Record<string, unknown>[] | null;
  error: unknown;
  count: number | null;
  truncated?: boolean;
};

interface InFlightStandingsEntry {
  tournamentId: string;
  activeOnly: boolean;
  includeExactCount: boolean;
  pageSize: number;
  maxPages: number;
  columns: ReadonlySet<string>;
  promise: Promise<StandingsReadResult>;
  controller: AbortController;
  refCount: number;
  createdAt: number;
}

/** Max age of an in-flight read that concurrent callers may coalesce onto. */
const IN_FLIGHT_DEDUP_TTL_MS = 10_000;
const inFlightStandings = new Map<string, InFlightStandingsEntry>();

function unlinkInFlightStandings(tournamentId?: string): void {
  if (!tournamentId) {
    inFlightStandings.clear();
    return;
  }
  for (const [key, entry] of inFlightStandings.entries()) {
    if (entry.tournamentId === tournamentId) {
      inFlightStandings.delete(key);
    }
  }
}

if (typeof registerStandingsInFlightInvalidator === 'function') {
  registerStandingsInFlightInvalidator(unlinkInFlightStandings);
}

function findReusableInFlight(
  tournamentId: string,
  requestedCols: ReadonlySet<string>,
  activeOnly: boolean,
  includeExactCount: boolean,
  pageSize: number,
  maxPages: number,
  now: number
): InFlightStandingsEntry | null {
  if (Number.isFinite(maxPages) || pageSize !== 1000) return null;
  for (const entry of inFlightStandings.values()) {
    if (entry.tournamentId !== tournamentId) continue;
    if (entry.controller.signal.aborted) continue;
    if (now - entry.createdAt >= IN_FLIGHT_DEDUP_TTL_MS) continue;
    if (Number.isFinite(entry.maxPages) || entry.pageSize !== 1000) continue;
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
function hasActiveMasterBusListeners(eventName: string): boolean {
  const busAny = masterBus as unknown as {
    subscribers?: Map<string, Set<unknown>>;
    listeners?: Map<string, Set<unknown>>;
  };
  const internal = busAny?.subscribers ?? busAny?.listeners;
  if (!(internal instanceof Map)) return standingsBusWired;
  return (internal.get(eventName)?.size ?? 0) > 0;
}

function ensureTournamentStandingsBusInvalidators(): void {
  if (
    standingsBusWired &&
    hasActiveMasterBusListeners('AUTH_STATE_CHANGED') &&
    hasActiveMasterBusListeners('TOURNAMENT_REGISTERED')
  ) {
    return;
  }
  if (typeof masterBus?.subscribe !== 'function') return;
  standingsBusWired = true;
  masterBus.subscribe('AUTH_STATE_CHANGED', () => {
    for (const entry of inFlightStandings.values()) {
      entry.controller.abort();
    }
    inFlightStandings.clear();
    invalidateTournamentStandingsCache();
  });
  const onTournamentMutation = (event: { payload?: { tournamentId?: unknown } }) => {
    const tid =
      typeof event?.payload?.tournamentId === 'string' && event.payload.tournamentId.length > 0
        ? event.payload.tournamentId
        : undefined;
    invalidateTournamentStandingsCache(tid);
  };
  masterBus.subscribe('TOURNAMENT_REGISTERED', onTournamentMutation);
  masterBus.subscribe('TOURNAMENT_UNREGISTERED', onTournamentMutation);
  masterBus.subscribe('TOURNAMENT_UPDATED', onTournamentMutation);
  masterBus.subscribe('PLAYER_ELIMINATED', onTournamentMutation);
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
  pageSize: number,
  maxPages: number,
  signal: AbortSignal,
  options?: ReadTournamentStandingsOptions
): Promise<{ result: StandingsReadResult; singlePageSnapshot: boolean }> {
  const rows: Record<string, unknown>[] = [];
  let count: number | null = null;
  let cursor: string | null = null;
  let pagesFetched = 0;
  // Never attach `{ count: 'exact' }` to row-fetching `.select(projection)`
  // queries on `tournament_players_public`: PostgREST (`Prefer: count=exact`)
  // executes the view twice even when page 0 returns `< pageSize` rows (>99.5%
  // of tournaments), where `rows.length` is already the exact atomic count.
  // A results-only read can filter at the server. Seating, prize ladders and
  // the HUD need the full field. Mark those rows in the same snapshot and
  // strip unlisted names before the result can be cached or rendered.
  const namedField =
    parseStandingsProjectionColumns(projection).has('username') &&
    !projection.includes('listed:ca_listed_profiles!');
  const buildPageQuery = () => {
    // Result screens request an inner join to the live directory. The HUD
    // still needs the entire field for its arithmetic.
    let query = supabase
      .from('tournament_players_public')
      .select(namedField ? `${projection}, listed:ca_listed_profiles!user_id(id)` : projection)
      .eq('tournament_id', tournamentId)
      .order('id', { ascending: true })
      .limit(pageSize);
    if (cursor !== null) query = query.gt('id', cursor);
    if (activeOnly) query = query.in('status', ['playing', 'registered']);
    return query;
  };
  const fetchHeadExactCount = async (): Promise<{ count: number | null; error: unknown }> => {
    let headResult;
    for (let retryIdx = 0; retryIdx < 2; retryIdx += 1) {
      try {
        let countQuery = supabase
          .from('tournament_players_public')
          .select(
            projection.includes('listed:ca_listed_profiles!user_id!inner()')
              ? 'id, listed:ca_listed_profiles!user_id!inner()'
              : 'id',
            { count: 'exact', head: true }
          )
          .eq('tournament_id', tournamentId);
        if (activeOnly) countQuery = countQuery.in('status', ['playing', 'registered']);
        headResult = await runWithRequestDeadline(
          (requestSignal) => countQuery.abortSignal(requestSignal),
          { signal }
        );
      } catch (error) {
        return {
          count: null,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
      if (headResult.error && retryIdx === 0 && isServerTerminatedRosterTimeout(headResult.error)) {
        const delayMs =
          typeof options?.retryDelayMs === 'number'
            ? options.retryDelayMs
            : computeRosterRetryDelay(0, 350, 1_500);
        try {
          await waitForTransientReadRetry(delayMs, signal);
        } catch (abortErr) {
          return {
            count: null,
            error: abortErr instanceof Error ? abortErr : new Error(String(abortErr)),
          };
        }
        continue;
      }
      break;
    }
    if (!headResult || headResult.error || typeof headResult.count !== 'number') {
      return {
        count: null,
        error: headResult?.error ?? new Error('Tournament standings count unavailable'),
      };
    }
    return { count: headResult.count, error: null };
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
          result: {
            data: null,
            error: error instanceof Error ? error : new Error(String(error)),
            count: null,
          },
          singlePageSnapshot: false,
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
            result: {
              data: null,
              error: abortErr instanceof Error ? abortErr : new Error(String(abortErr)),
              count: null,
            },
            singlePageSnapshot: false,
          };
        }
        continue;
      }
      break;
    }
    if (!result || result.error) {
      return {
        result: {
          data: null,
          error: result?.error ?? new Error('Tournament standings unavailable'),
          count: null,
        },
        singlePageSnapshot: false,
      };
    }
    if (!Array.isArray(result.data)) {
      return {
        result: { data: null, error: new Error('Tournament standings unavailable'), count: null },
        singlePageSnapshot: false,
      };
    }
    pagesFetched += 1;
    const page = result.data as unknown as Record<string, unknown>[];
    if (namedField) {
      for (const row of page) {
        const listed = row.listed as { id?: string } | null | undefined;
        if (!listed || listed.id !== row.user_id) {
          rows.push({ ...row, username: '', profile: null, unlisted: true });
        } else {
          rows.push(row);
        }
      }
    } else {
      rows.push(...page);
    }
    if (page.length < pageSize) {
      return {
        result: {
          data: rows,
          error: null,
          count: count ?? rows.length,
          truncated: false,
        },
        singlePageSnapshot: pagesFetched === 1,
      };
    }
    if (pagesFetched >= maxPages) {
      const headRes = await fetchHeadExactCount();
      if (headRes.error || headRes.count === null) {
        return {
          result: { data: null, error: headRes.error, count: null },
          singlePageSnapshot: false,
        };
      }
      return {
        result: {
          data: rows,
          error: null,
          count: headRes.count,
          truncated: headRes.count > rows.length,
        },
        singlePageSnapshot: false,
      };
    }
    const lastId = page[page.length - 1]?.id;
    if (typeof lastId !== 'string' || !lastId || (cursor !== null && lastId <= cursor)) {
      return {
        result: {
          data: null,
          error: new Error('Tournament standings cursor unavailable'),
          count: null,
        },
        singlePageSnapshot: false,
      };
    }
    if (includeExactCount && count === null) {
      const headRes = await fetchHeadExactCount();
      if (headRes.error || headRes.count === null) {
        return {
          result: { data: null, error: headRes.error, count: null },
          singlePageSnapshot: false,
        };
      }
      count = headRes.count;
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
  ensureTournamentStandingsBusInvalidators();
  if (signal?.aborted) {
    return {
      data: null,
      error: new DOMException('The request was aborted.', 'AbortError'),
      count: null,
    };
  }
  const includeExactCount = options?.includeExactCount === true;
  const effectivePageSize =
    typeof options?.pageSize === 'number' && Number.isFinite(options.pageSize)
      ? Math.max(1, Math.min(1000, Math.trunc(options.pageSize)))
      : 1000;
  const effectiveMaxPages =
    typeof options?.maxPages === 'number' &&
    Number.isFinite(options.maxPages) &&
    options.maxPages > 0
      ? Math.max(1, Math.trunc(options.maxPages))
      : Number.POSITIVE_INFINITY;
  const isUnboundedDefaultPage = effectivePageSize === 1000 && !Number.isFinite(effectiveMaxPages);
  const maxAgeMs =
    isUnboundedDefaultPage &&
    typeof options?.maxAgeMs === 'number' &&
    Number.isFinite(options.maxAgeMs)
      ? Math.max(0, options.maxAgeMs)
      : 0;
  const requestedCols = parseStandingsProjectionColumns(projection);
  const dedupKey = `${tournamentId}\0${activeOnly ? '1' : '0'}\0${includeExactCount ? '1' : '0'}\0${effectivePageSize}\0${Number.isFinite(effectiveMaxPages) ? effectiveMaxPages : 'all'}\0${projection}`;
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
      findReusableInFlight(
        tournamentId,
        requestedCols,
        activeOnly,
        includeExactCount,
        effectivePageSize,
        effectiveMaxPages,
        now
      ) ?? undefined;
  }
  let entryKey = dedupKey;
  if (!entry) {
    const controller = new AbortController();
    const generationAtStart = getStandingsCacheGeneration(tournamentId);
    const created: InFlightStandingsEntry = {
      tournamentId,
      activeOnly,
      includeExactCount,
      pageSize: effectivePageSize,
      maxPages: effectiveMaxPages,
      columns: requestedCols,
      controller,
      refCount: 0,
      createdAt: now,
      promise: fetchTournamentStandingsPages(
        tournamentId,
        projection,
        activeOnly,
        includeExactCount,
        effectivePageSize,
        effectiveMaxPages,
        controller.signal,
        options
      )
        .then(({ result: res, singlePageSnapshot }) => {
          if (
            isUnboundedDefaultPage &&
            isStandingsCacheGenerationCurrent(tournamentId, generationAtStart)
          ) {
            writeStandingsTtlCacheEntry(
              dedupKey,
              tournamentId,
              activeOnly,
              includeExactCount,
              requestedCols,
              res,
              includeExactCount || singlePageSnapshot
            );
          }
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
