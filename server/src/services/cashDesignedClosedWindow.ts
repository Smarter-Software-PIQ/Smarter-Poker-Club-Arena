/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  THE DESIGNED CASH CLOSED WINDOW (owner order 2026-12-10)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan's standing rule: every game is closed 04:00-05:59 America/Chicago, the
 * daily maintenance window. Cash did not honour it: on 2026-12-09, 334
 * horse-only cash hands were dealt 04:00-05:59, because the hourly cap in
 * `public.fn_cash_hourly_table_range` never fell below 2 and the engine's floor
 * alarms were tied to that 2.
 *
 * THE DATABASE IS THE ONE SOURCE OF TRUTH. When `fn_cash_hourly_table_range`
 * answers `table_cap = 0` (and `target_min = 0`) for the present moment, that
 * is a designed closed window for horse-only cash. Nothing in the engine keeps
 * its own clock for it: the DB closes the horse-only tables (its admissions
 * admit no horse-only table at cap 0, and fn_cash_hourly_table_close drains
 * them), and the engine only has to stop calling the designed silence an
 * outage. Tables with a human, or inside their 30-60 minute departure dwell,
 * never count against the cap and are never closed by it.
 *
 * FAIL SAFE (CLAUDE.md 10.86). Only a successful, well-formed read with
 * `table_cap = 0` and `target_min = 0` is a closed window. An RPC error, a
 * throw, a missing row, a non-integer or a contradictory row (cap 0 with a
 * minimum above 0) is `unknown`, and every caller keeps today's fail-closed
 * floor of 2 for it. Unknown never silences an alarm.
 *
 * THE REOPENING. At 06:00 the cap rises to 2 and the horse-only tables open
 * gradually (a new table assembles one Horse at a time). For
 * CASH_CLOSED_WINDOW_REOPEN_GRACE_MS after the window the floor alarm does not
 * count a floor that is still filling as lost. The engine decides that from
 * the database as well (`fn_cash_hourly_table_range(now - grace)`), so a
 * process started at 06:05 knows it too. Prometheus does the same with
 * `max_over_time(poker_cash_designed_closed_window[30m])`.
 *
 * `poker_cash_designed_closed_window` is 1 only while the last good read, no
 * older than CASH_CLOSED_WINDOW_READ_FRESH_MS, said closed. A stale read, a
 * failed read or a process that stopped reading publishes 0, which silences
 * nothing.
 *
 * Pinned by tests/a-designed-cash-closed-window-is-not-an-outage.law.test.ts.
 */

/** How long after the window a still-filling floor is not a lost floor. */
export const CASH_CLOSED_WINDOW_REOPEN_GRACE_MS = 30 * 60_000;
/** How old the last good read may be before it no longer says anything. */
export const CASH_CLOSED_WINDOW_READ_FRESH_MS = 3 * 60_000;

export type DesignedCashRange =
  | { status: 'closed' }
  | { status: 'open'; targetMin: number; tableCap: number }
  | { status: 'unknown' };

const UNKNOWN: DesignedCashRange = { status: 'unknown' };

/**
 * PURE. What one answer of fn_cash_hourly_table_range says. Closed only for a
 * successful, well-formed row with table_cap 0 and target_min 0.
 */
export function classifyDesignedCashRange(data: unknown, error: unknown): DesignedCashRange {
  if (error) return UNKNOWN;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return UNKNOWN;
  const rawCap = (row as { table_cap?: unknown }).table_cap;
  const rawMin = (row as { target_min?: unknown }).target_min;
  if (rawCap === null || rawCap === undefined || rawMin === null || rawMin === undefined)
    return UNKNOWN;
  const tableCap = Number(rawCap);
  const targetMin = Number(rawMin);
  if (!Number.isInteger(tableCap) || tableCap < 0) return UNKNOWN;
  if (!Number.isInteger(targetMin) || targetMin < 0) return UNKNOWN;
  if (tableCap === 0) return targetMin === 0 ? { status: 'closed' } : UNKNOWN;
  return { status: 'open', targetMin, tableCap };
}

let lastRead: { status: DesignedCashRange['status']; atMs: number } | null = null;

/** Record what the latest read of the present moment said. */
export function noteDesignedCashRange(range: DesignedCashRange, atMs = Date.now()): void {
  lastRead = { status: range.status, atMs };
}

/** True only while a fresh, good read says the designed window is closed. */
export function designedCashClosedNow(nowMs = Date.now()): boolean {
  return (
    lastRead !== null &&
    lastRead.status === 'closed' &&
    nowMs - lastRead.atMs <= CASH_CLOSED_WINDOW_READ_FRESH_MS
  );
}

/** The value of `poker_cash_designed_closed_window`: 1 closed, 0 otherwise. */
export function designedCashClosedWindowGauge(nowMs = Date.now()): 0 | 1 {
  return designedCashClosedNow(nowMs) ? 1 : 0;
}

/** For tests. */
export function resetDesignedCashClosedWindow(): void {
  lastRead = null;
}
