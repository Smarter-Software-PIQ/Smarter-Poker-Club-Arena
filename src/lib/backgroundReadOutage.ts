import { reportError } from '../utils/errorReporter';
import { isTransportFailure } from './leavingDocument';

/**
 * A BACKGROUND READ THAT CANNOT REACH THE SERVER IS ONE OUTAGE, NOT ONE ERROR
 * PER POLL (2026-12-10).
 *
 * The tournament ticker, the satellite destination on lobby cards and the
 * tournament details page all re-read on a timer. When the player's own device
 * loses its network (a phone switching radios, a weak signal, a laptop lid),
 * every one of those reads runs into its 12 s request deadline, and each poll
 * filed its own RequestDeadlineError. Production, December 6 to 10: about 400
 * TournamentStartingTicker.fetchFeed / loadManagedSettings rows, 58 for one
 * lobby's satellite cards and 40 for the details page. Every one of them came
 * from a player whose Realtime socket, engine heartbeat and profile reads were
 * timing out at the same second, while pg_stat_statements put the queries
 * themselves at 0.07 to 3 ms mean (fn_get_game_ticker_settings 1.2 ms). The
 * server was never the slow party, and the polls kept firing a fresh 12 s
 * request into a dead network every 30 s (3 s on the details page).
 *
 * The rule, in one place:
 *   - a stall (request deadline, browser timeout, code-less transport failure)
 *     is reported once per outage per surface, and not at all while the page
 *     is hidden or the browser says it is offline (realtimeTransportLoss.ts
 *     applies the same rule to the socket);
 *   - the first stall keeps the next ordinary poll; from the second stall in
 *     a row the surface backs off: base, 2x, 4x ... up to its cap, so a dead
 *     network is not hammered, and `wake()` (tab visible again, `online`
 *     event) lifts the gate at once;
 *   - a successful read ends the backoff at once, but a surface files at
 *     most one stall per ceiling: a flapping network (stall, answer, stall)
 *     is one report, not one per flap (2026-12-10, measured 4:15-4:40 AM);
 *   - an outage that outlives the ceiling is reported again, so a client
 *     that never recovers stays visible;
 *   - anything the server answered with a code (RLS, 5xx, PostgREST) is not
 *     a stall and is reported every time, exactly as before.
 *
 * The surfaces keep their last confirmed data through an outage; this module
 * only decides how often to ask again and what to file.
 */

export const BACKGROUND_READ_REPORT_CEILING_MS = 10 * 60_000;

/** True when the read failed because nothing came back, not because the server refused. */
export function isNetworkStall(error: unknown): boolean {
  try {
    if (!error || typeof error !== 'object') return false;
    const name = (error as { name?: unknown }).name;
    if (name === 'RequestDeadlineError' || name === 'TimeoutError') return true;
    return isTransportFailure(error);
  } catch {
    return false;
  }
}

function pageCannotReport(): boolean {
  try {
    return (
      (typeof document !== 'undefined' && document.visibilityState === 'hidden') ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)
    );
  } catch {
    return false;
  }
}

export interface BackgroundReadOutageOptions {
  /** The surface's normal cadence; the first retry after a stall waits this long. */
  baseMs: number;
  /** The longest a stalled surface waits between attempts. */
  capMs: number;
}

export interface BackgroundReadOutage {
  /** False while a stalled surface is still inside its backoff. */
  ready(now?: number): boolean;
  /** Handle a failed read: a stall is filed once per outage, anything else every time. */
  fail(error: unknown, extra?: Record<string, unknown>, now?: number): void;
  /** A read answered: the outage, if any, is over. */
  succeed(): void;
  /** Something says the network may be back: allow the next attempt now. */
  wake(): void;
  /** Delay before the next attempt (0 when not stalled). */
  delayMs(): number;
  /** Consecutive stalls in the current outage. */
  stalls(): number;
}

const registry = new Map<string, BackgroundReadOutage>();

/** One tracker per surface (the report context), shared by every mount of it. */
export function backgroundReadOutage(
  context: string,
  options: BackgroundReadOutageOptions
): BackgroundReadOutage {
  const existing = registry.get(context);
  if (existing) return existing;
  const baseMs = Math.max(1, options.baseMs);
  const capMs = Math.max(baseMs, options.capMs);
  let streak = 0;
  let nextAttemptAt = 0;
  let reportedAt: number | null = null;
  // The first stall does not move the next ordinary poll: one lost request on
  // a live network is retried on schedule. From the second stall in a row the
  // surface waits base, 2x, 4x ... up to its cap.
  const delay = () => (streak <= 1 ? 0 : Math.min(capMs, baseMs * 2 ** (streak - 2)));
  const tracker: BackgroundReadOutage = {
    ready(now = Date.now()) {
      return now >= nextAttemptAt;
    },
    fail(error, extra, now = Date.now()) {
      if (!isNetworkStall(error)) {
        if (extra === undefined) reportError(error, context);
        else reportError(error, context, extra);
        return;
      }
      streak += 1;
      nextAttemptAt = now + delay();
      if (reportedAt !== null && now - reportedAt < BACKGROUND_READ_REPORT_CEILING_MS) return;
      reportedAt = now;
      if (pageCannotReport()) return;
      reportError(error, context, { ...(extra ?? {}), stalls: streak });
    },
    succeed() {
      // A read answered: the backoff ends at once. The report clock does NOT
      // reset (2026-12-10): on a flapping network (stall, answer, stall ...)
      // every stall used to open a "new" outage, so one player on a weak signal
      // filed a row every 2 to 3 minutes per surface. A surface now files at
      // most one stall per BACKGROUND_READ_REPORT_CEILING_MS, however often
      // reads in between succeed.
      streak = 0;
      nextAttemptAt = 0;
    },
    wake() {
      nextAttemptAt = 0;
    },
    delayMs: delay,
    stalls: () => streak,
  };
  (tracker as BackgroundReadOutage & { reset(): void }).reset = () => {
    streak = 0;
    nextAttemptAt = 0;
    reportedAt = null;
  };
  registry.set(context, tracker);
  return tracker;
}

/** Test-only: forget every surface's outage. */
export function __resetBackgroundReadOutagesForTests(): void {
  // Surfaces hold their tracker from module load, so reset each one in place.
  registry.forEach((tracker) => (tracker as BackgroundReadOutage & { reset(): void }).reset());
}
