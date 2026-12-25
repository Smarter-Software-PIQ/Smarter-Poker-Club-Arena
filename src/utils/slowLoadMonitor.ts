/**
 * Lightweight client slow-load telemetry helper.
 * Emits a single structured client warning (forwarded to `client_error_events`)
 * only when a critical foreground initial page load exceeds `thresholdMs`
 * (default 4,000 ms), keeping fast loads, background quiet polls, and hidden-tab
 * throttled fetches 100% silent. Uses a fixed `message` string so
 * `clientErrorSink` deduplicates cleanly by `(code, source, message)`.
 */
import { reportClientWarning } from './errorReporter';

export const DEFAULT_SLOW_LOAD_THRESHOLD_MS = 4_000;
export const SLOW_LOAD_WARNING_MESSAGE = 'Slow page load detected';
export const SLOW_LOAD_COOLDOWN_MS = 60_000;

const lastSlowLoadByKey = new Map<string, number>();

export function resetSlowLoadMonitorForTests(): void {
  lastSlowLoadByKey.clear();
}

export function reportSlowLoadIfNeeded(
  surface: string,
  startedAtMs: number,
  thresholdMs = DEFAULT_SLOW_LOAD_THRESHOLD_MS,
  extra?: Record<string, unknown>
): boolean {
  const now = Date.now();
  const elapsedMs = Math.round(now - startedAtMs);
  if (!Number.isFinite(elapsedMs) || elapsedMs < thresholdMs) return false;
  if (extra?.quiet === true || extra?.background === true) return false;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;

  const scopeId = String(
    extra?.clubId ?? extra?.tournamentId ?? extra?.memberId ?? extra?.tableId ?? ''
  );
  const cooldownKey = `${surface}:${scopeId}`;
  const previousAt = lastSlowLoadByKey.get(cooldownKey);
  if (previousAt !== undefined && now - previousAt < SLOW_LOAD_COOLDOWN_MS) {
    return false;
  }
  lastSlowLoadByKey.set(cooldownKey, now);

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
