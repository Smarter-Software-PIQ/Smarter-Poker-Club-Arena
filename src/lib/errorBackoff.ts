// How long a fast poll waits before asking again AFTER AN ERROR.
//
// 2026-12-21. Three reads ask faster than every two seconds on purpose: the
// Crash round's clock read (320 ms), the queued cash-out watcher (1 s) and
// the Mystery chest offer (700 ms). Each asked again at that same pace when
// the answer was an error, so a database that was refusing or timing out was
// asked three times a second by every open round, for as long as it stayed
// down, and each failure also sent an error report.
//
// The pace of a successful read is the game's own clock and is not changed.
// Only the wait after an error grows: double per consecutive error, up to a
// ceiling, and back to the normal pace on the first answer.

export const ERROR_BACKOFF_MAX_MS = 5_000;

/**
 * The wait before the next ask. `consecutiveErrors` is how many asks in a row
 * have failed (0 after any answer). Never shorter than `baseMs`.
 */
export function errorRetryDelayMs(
  baseMs: number,
  consecutiveErrors: number,
  maxMs: number = ERROR_BACKOFF_MAX_MS
): number {
  if (!(consecutiveErrors > 0)) return baseMs;
  const grown = baseMs * 2 ** Math.min(Math.floor(consecutiveErrors), 16);
  return Math.max(baseMs, Math.min(maxMs, grown));
}
