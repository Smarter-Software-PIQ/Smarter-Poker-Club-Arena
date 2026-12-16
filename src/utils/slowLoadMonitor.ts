/**
 * Lightweight client slow-load telemetry helper.
 * Emits a single structured warning only when a critical page load exceeds
 * `thresholdMs` (default 4,000 ms), keeping fast loads 100% silent.
 */
import { reportWarning } from './errorReporter';

export const DEFAULT_SLOW_LOAD_THRESHOLD_MS = 4_000;

export function reportSlowLoadIfNeeded(
  surface: string,
  startedAtMs: number,
  thresholdMs = DEFAULT_SLOW_LOAD_THRESHOLD_MS,
  extra?: Record<string, unknown>
): boolean {
  const elapsedMs = Math.round(Date.now() - startedAtMs);
  if (!Number.isFinite(elapsedMs) || elapsedMs < thresholdMs) return false;
  reportWarning(`Slow page load (${elapsedMs}ms >= ${thresholdMs}ms)`, `${surface}.slow_load`, {
    elapsedMs,
    thresholdMs,
    ...extra,
  });
  return true;
}
