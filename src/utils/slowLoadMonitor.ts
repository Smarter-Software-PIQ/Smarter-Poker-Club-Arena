/**
 * Lightweight client slow-load telemetry helper.
 * Emits a single structured client warning (forwarded to `client_error_events`)
 * only when a critical page load exceeds `thresholdMs` (default 4,000 ms),
 * keeping fast loads 100% silent. Uses a fixed `message` string so
 * `clientErrorSink` deduplicates cleanly by `(code, source, message)`.
 */
import { reportClientWarning } from './errorReporter';

export const DEFAULT_SLOW_LOAD_THRESHOLD_MS = 4_000;
export const SLOW_LOAD_WARNING_MESSAGE = 'Slow page load detected';

export function reportSlowLoadIfNeeded(
  surface: string,
  startedAtMs: number,
  thresholdMs = DEFAULT_SLOW_LOAD_THRESHOLD_MS,
  extra?: Record<string, unknown>
): boolean {
  const elapsedMs = Math.round(Date.now() - startedAtMs);
  if (!Number.isFinite(elapsedMs) || elapsedMs < thresholdMs) return false;
  try {
    if (typeof reportClientWarning === 'function') {
      reportClientWarning(SLOW_LOAD_WARNING_MESSAGE, `${surface}.slow_load`, {
        code: 'SLOW_LOAD',
        elapsedMs,
        thresholdMs,
        ...extra,
      });
    }
  } catch {
    /* telemetry must never disrupt caller control flow */
  }
  return true;
}
