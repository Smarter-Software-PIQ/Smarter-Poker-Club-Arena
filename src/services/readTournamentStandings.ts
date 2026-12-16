import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { runWithRequestDeadline } from '../utils/requestDeadline';
import {
  computeRosterRetryDelay,
  isServerTerminatedRosterTimeout,
} from '../utils/rosterReadReliability';

export interface ReadTournamentStandingsOptions {
  /** Only request PostgREST's extra COUNT(*) query when explicitly needed; full
   * keyset pagination already yields the exact row count in `rows.length`. */
  includeExactCount?: boolean;
  /** Optional override for transient statement-timeout retry backoff (tests). */
  retryDelayMs?: number;
}

type StandingsReadResult = {
  data: Record<string, unknown>[] | null;
  error: unknown;
  count: number | null;
};

interface InFlightStandingsEntry {
  promise: Promise<StandingsReadResult>;
  controller: AbortController;
  refCount: number;
  createdAt: number;
}

/** Max age of an in-flight read that concurrent callers may coalesce onto. */
const IN_FLIGHT_DEDUP_TTL_MS = 10_000;
const inFlightStandings = new Map<string, InFlightStandingsEntry>();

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
  const dedupKey = `${tournamentId}\0${activeOnly ? '1' : '0'}\0${includeExactCount ? '1' : '0'}\0${projection}`;
  const now = Date.now();
  let entry = inFlightStandings.get(dedupKey);
  if (
    !entry ||
    entry.controller.signal.aborted ||
    now - entry.createdAt >= IN_FLIGHT_DEDUP_TTL_MS
  ) {
    const controller = new AbortController();
    const created: InFlightStandingsEntry = {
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
  }
  const activeEntry = entry;
  activeEntry.refCount += 1;

  if (!signal) {
    try {
      const result = await activeEntry.promise;
      return { ...result, data: result.data ? [...result.data] : null };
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
        if (inFlightStandings.get(dedupKey) === activeEntry) {
          inFlightStandings.delete(dedupKey);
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
        resolve({ ...result, data: result.data ? [...result.data] : null });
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
