// scripts/ops/read-only-query-lib.mjs
// A READ THAT TIMES OUT HAS NO ANSWER (2026-12-17, harden21). Shared by the Horse option shadow watch
// (horse-option-shadow-watch.mjs) and the shadow-read report (shadow-read-report.mjs).
//
// WHAT BROKE. Under evening load the watch's flush-receipt reads over a multi-day window ran past the fixed 60 s
// limit of `supabase db query` and failed with "spawnSync supabase ETIMEDOUT" (lead-21 Dec 16-17: three of three
// full-window reads of holdemFacingBetIsPlannedOnOwnEvidence, and the omahaReraisedPotCallIsPriced watch). The
// watch then printed "VERDICT=DIRTY reasons=watch_failed": the word that means the option misbehaved, for a read
// that never returned. The shadow-read report died with "Fatal error" and no verdict at all (45 s limit).
//
// THE RULES. (1) A long read is paged by day (dayPages) so no single statement scans the whole window. (2) A
// read-only statement may wait longer than a write path's 60 s, but never without a bound: READ_TIMEOUT_LONG_MS,
// clamped to [READ_TIMEOUT_MIN_MS, READ_TIMEOUT_MAX_MS] (HORSE_READ_TIMEOUT_MS may set it inside that range).
// (3) A read that fails or times out is VERDICT=UNKNOWN with its reason, exit 3: never DIRTY (DIRTY means the
// option misbehaved), never CLEAN. Pinned by tests/unit/aReadThatTimesOutIsUnknown.test.ts.

export const READ_TIMEOUT_MIN_MS = 1_000;
export const READ_TIMEOUT_LONG_MS = 180_000;
export const READ_TIMEOUT_MAX_MS = 300_000;
export const EXIT_UNKNOWN = 3;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** The timeout for one read-only statement: the requested (or HORSE_READ_TIMEOUT_MS) value, always inside the bound. */
export function boundedReadTimeoutMs(ms = undefined, env = process.env) {
  const fromEnv = Number(env?.HORSE_READ_TIMEOUT_MS);
  const want =
    Number.isFinite(Number(ms)) && ms !== undefined && ms !== null ? Number(ms) : fromEnv;
  const v = Number.isFinite(want) && want > 0 ? want : READ_TIMEOUT_LONG_MS;
  return Math.min(READ_TIMEOUT_MAX_MS, Math.max(READ_TIMEOUT_MIN_MS, Math.round(v)));
}

/** Did this read fail by running out of time (the child's timeout, or the database's statement timeout)? */
export function isReadTimeout(err) {
  if (!err) return false;
  if (err.code === 'ETIMEDOUT') return true;
  const text = `${err.message ?? ''} ${err.stderr ?? ''}`;
  return /ETIMEDOUT|timed out|canceling statement due to statement timeout|statement timeout/i.test(
    text
  );
}

/** What a failed read means for a verdict: never DIRTY, never CLEAN. */
export function readFailure(err) {
  const detail = String(err?.message ?? err ?? 'unknown error')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  return {
    verdict: 'UNKNOWN',
    reason: isReadTimeout(err) ? 'read_timeout' : 'read_failed',
    detail,
  };
}

/** The one line a reader greps: VERDICT=UNKNOWN reasons=<read_timeout|read_failed> detail=<...>. */
export function unknownVerdictLine(failure) {
  return `VERDICT=UNKNOWN reasons=${failure.reason} detail=${failure.detail}`;
}

/** [since, until) cut into whole-day pages (the last may be shorter), as ISO-8601 UTC strings ending in Z. */
export function dayPages(sinceIso, untilMs) {
  const start = Date.parse(sinceIso);
  if (!Number.isFinite(start) || !Number.isFinite(untilMs) || untilMs <= start) return [];
  const pages = [];
  for (let t = start; t < untilMs; t += DAY_MS) {
    const end = Math.min(untilMs, t + DAY_MS);
    pages.push({ since: new Date(t).toISOString(), until: new Date(end).toISOString() });
  }
  return pages;
}
