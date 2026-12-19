/**
 * 100% First-Party Table Action `INP > 200 ms` & WebSocket Reconnect Duration
 * Threshold Telemetry.
 *
 * - Routes strictly through the first-party `reportClientWarning` ->
 *   `clientErrorSink` (`public.fn_report_client_errors`) pipeline. NEVER loads
 *   any external error/telemetry SDK.
 * - Strictly capped at `MAX_PERF_REPORTS_PER_SESSION` (3 reports total per page
 *   session) so slow devices never generate database write spam.
 * - Loaded lazily via `import('../utils/firstPartyPerfTelemetry')` inside
 *   `TablePage.tsx` so the initial entry chunk adds 0 modules.
 */

import { reportClientWarning } from './errorReporter';

export const INP_DURATION_THRESHOLD_MS = 200;
export const DEFAULT_RECONNECT_WARN_THRESHOLD_MS = 500;
export const MAX_PERF_REPORTS_PER_SESSION = 3;

export const SLOW_TABLE_INP_MESSAGE = 'Slow table action interaction detected';
export const SLOW_WS_RECONNECT_MESSAGE = 'Slow table WebSocket reconnect detected';

const TRACKED_INTERACTION_EVENTS = new Set([
  'click',
  'pointerup',
  'pointerdown',
  'keydown',
  'touchend',
]);

let sessionReportCount = 0;

export interface ObserveTableActionInpOptions {
  tableId?: string;
  /** Must return true only while the hero is actively seated at the table. */
  isSeated: () => boolean;
  /** Optional override for INP duration threshold in ms (default: 200). */
  durationThresholdMs?: number;
  /** Optional override for per-session report cap (default: 3). */
  maxReports?: number;
  /** If true, observes all seated interactions, not just action-control targets. */
  includeAllSeatedTargets?: boolean;
}

interface EventTimingEntryLike {
  entryType?: string;
  name?: string;
  duration?: number;
  interactionId?: number;
  target?: unknown;
}

function classifyActionTarget(target: unknown): string | null {
  if (!target || typeof target !== 'object') return null;
  const el = target as {
    closest?: (selector: string) => Element | null;
    getAttribute?: (name: string) => string | null;
    tagName?: string;
    className?: unknown;
  };
  try {
    if (typeof el.closest === 'function') {
      const actionControl = el.closest(
        '.action-panel, .pre-action-bar, .footer-action-bar, [data-action], [data-testid*="action"], button'
      );
      if (!actionControl) return null;
      const explicitAction =
        actionControl.getAttribute('data-action') || actionControl.getAttribute('data-testid');
      if (explicitAction) return String(explicitAction).slice(0, 48);
      if (actionControl.classList?.contains('action-panel') || el.closest('.action-panel')) {
        return 'action-panel';
      }
      if (actionControl.classList?.contains('pre-action-bar') || el.closest('.pre-action-bar')) {
        return 'pre-action-bar';
      }
      return (actionControl.tagName || 'button').toLowerCase();
    }
    const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
    if (tag === 'button') return 'button';
  } catch {
    return null;
  }
  return null;
}

export function observeTableActionInp(options: ObserveTableActionInpOptions): () => void {
  const thresholdMs = Math.max(
    16,
    Math.trunc(options.durationThresholdMs ?? INP_DURATION_THRESHOLD_MS)
  );
  const cap = Math.max(1, Math.trunc(options.maxReports ?? MAX_PERF_REPORTS_PER_SESSION));

  if (sessionReportCount >= cap || typeof PerformanceObserver !== 'function') {
    return () => {};
  }

  const supported = (PerformanceObserver as { supportedEntryTypes?: readonly string[] })
    .supportedEntryTypes;
  if (Array.isArray(supported) && !supported.includes('event')) {
    return () => {};
  }

  let disconnected = false;
  let observer: PerformanceObserver | null = null;

  const disconnect = () => {
    if (disconnected) return;
    disconnected = true;
    try {
      observer?.disconnect();
    } catch {
      /* ignore observer teardown errors */
    }
    observer = null;
  };

  try {
    observer = new PerformanceObserver((list) => {
      if (disconnected) return;
      if (sessionReportCount >= cap) {
        disconnect();
        return;
      }
      let seated = false;
      try {
        seated = options.isSeated();
      } catch {
        seated = false;
      }
      if (!seated) return;

      const entries = (list.getEntries?.() ?? []) as unknown as EventTimingEntryLike[];
      for (const entry of entries) {
        if (sessionReportCount >= cap) {
          disconnect();
          return;
        }
        const eventName = typeof entry.name === 'string' ? entry.name.toLowerCase() : '';
        if (!TRACKED_INTERACTION_EVENTS.has(eventName)) continue;

        const durationMs = typeof entry.duration === 'number' ? Math.round(entry.duration) : 0;
        if (!Number.isFinite(durationMs) || durationMs <= thresholdMs) continue;

        const targetKind =
          classifyActionTarget(entry.target) ??
          (options.includeAllSeatedTargets ? 'seated-interaction' : null);
        if (!targetKind) continue;

        sessionReportCount += 1;
        reportClientWarning(SLOW_TABLE_INP_MESSAGE, 'TablePage.inp_threshold_exceeded', {
          code: 'TABLE_INP_SLOW',
          durationMs,
          thresholdMs,
          eventName,
          actionTarget: targetKind,
          ...(options.tableId ? { tableId: options.tableId } : {}),
        });

        if (sessionReportCount >= cap) {
          disconnect();
          return;
        }
      }
    });

    observer.observe({
      type: 'event',
      durationThreshold: thresholdMs,
      buffered: false,
    } as PerformanceObserverInit);
  } catch {
    disconnect();
    return () => {};
  }

  return disconnect;
}

export function recordTableReconnectDuration(
  durationMs: number,
  meta?: { tableId?: string; trigger?: string },
  thresholdMs = DEFAULT_RECONNECT_WARN_THRESHOLD_MS,
  maxReports = MAX_PERF_REPORTS_PER_SESSION
): boolean {
  const roundedMs = Math.round(durationMs);
  if (!Number.isFinite(roundedMs) || roundedMs < thresholdMs) return false;
  if (sessionReportCount >= Math.max(1, Math.trunc(maxReports))) return false;

  sessionReportCount += 1;
  reportClientWarning(SLOW_WS_RECONNECT_MESSAGE, 'TablePage.ws_reconnect_slow', {
    code: 'TABLE_WS_RECONNECT_SLOW',
    durationMs: roundedMs,
    thresholdMs,
    ...(meta?.tableId ? { tableId: meta.tableId } : {}),
    ...(meta?.trigger ? { trigger: meta.trigger } : {}),
  });
  return true;
}

export function getPerfTelemetrySessionCount(): number {
  return sessionReportCount;
}

export function __resetFirstPartyPerfTelemetryForTests(): void {
  sessionReportCount = 0;
}
