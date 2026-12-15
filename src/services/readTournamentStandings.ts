import { supabase } from '../lib/supabase';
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

/** PostgREST caps a single response. Rank requires the complete event, including
 * tables whose players happen to sort beyond the first response page.
 * The projection must include id for stable paging while the field changes. */
export async function readTournamentStandings(
  tournamentId: string,
  projection: string,
  activeOnly = false,
  signal?: AbortSignal,
  options?: ReadTournamentStandingsOptions
) {
  const includeExactCount = options?.includeExactCount === true;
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
      const query = buildPageQuery();
      try {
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
