/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  ERROR REPORTER — Centralized Error Capture Utility
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Writes normalized errors to the console AND, in production, to the
 * first-party sink (clientErrorSink.ts -> public.fn_report_client_errors).
 * Use this in service-level and page-level catch blocks for production
 * visibility into errors that would otherwise be silently swallowed.
 *
 * Pass the player-facing error code as `extra.code` when there is one
 * (ACTION_CONTEXT_REQUIRED, SEAT_OCCUPANCY_REQUIRED, BUY_IN_NOT_CONFIRMED...):
 * it is what the error summary groups by. Without one the error's own `code`
 * (a Supabase/Postgres code) or its `name` is used.
 *
 * There is no third-party error service here and there never will be again:
 * Sentry is retired by the owner's standing rule
 * (tests/sentry-never-comes-back.law.test.ts).
 *
 * Usage:
 *   import { reportError } from '../utils/errorReporter';
 *   try { ... } catch (err) { reportError(err, 'WalletService.lockForBuyIn'); }
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THIS FUNCTION IS ONLY EVER CALLED FROM A CATCH BLOCK, SO IT MAY NOT THROW.
 *
 * That is not a style preference, it is the whole contract. A reporter that
 * throws does not add a second error to the pile - it REPLACES the first one.
 * The caller's `catch` was handling a known failure; instead it gets an
 * unrelated TypeError from the machinery that was supposed to be writing the
 * failure down, and the thing that actually went wrong is never recorded.
 *
 * Each of the obvious spellings below has already failed in production:
 *
 *   - `err.message = x` throws on a DOMException, whose `message` is an
 *     accessor with no setter (the 2026-09-09 chapter below, and the
 *     2026-09-12 one after it);
 *   - `String(x)` throws on a Symbol, and on any object with a hostile or
 *     inherited-from-null `toString`;
 *   - `JSON.stringify(x)` throws on a circular object and on a BigInt;
 *   - reading `x.message` at all throws if `x` is a Proxy, or an object whose
 *     `message` getter itself raises.
 *
 * So every read is guarded, every conversion is guarded, and the whole body is
 * wrapped a second time as a backstop. Nothing here mutates the caller's
 * error: the caller still owns it, still shows it, still rethrows it.
 */

import { isPlatformFrozenError } from './platformFrozen';
import { wasCancelledByLeavingPage } from '../lib/leavingDocument';

/** `String(value)` that cannot throw — Symbols and hostile `toString`s included. */
function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return '[unstringifiable value]';
  }
}

/** `JSON.stringify(value)` that cannot throw, and never returns `undefined`. */
function safeJson(value: unknown): string | null {
  try {
    const json = JSON.stringify(value);
    return typeof json === 'string' ? json : null;
  } catch {
    return null;
  }
}

/**
 * Read one property off something that may not want to be read.
 *
 * A getter can throw, and a Proxy can throw on the get trap alone, so even
 * `error.message` is a guarded operation when `error` came from outside.
 */
function safeRead(source: unknown, key: string): unknown {
  try {
    return (source as Record<string, unknown> | null | undefined)?.[key];
  } catch {
    return undefined;
  }
}

/** The same read, narrowed to a usable string. */
function safeReadString(source: unknown, key: string): string | null {
  const value = safeRead(source, key);
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Build the Error that gets reported. Always a NEW object; the caller's error
 * is only ever read.
 */
function buildReport(error: unknown, context: string): Error {
  let baseMessage: string;
  const extras: Record<string, unknown> = {};

  if (error instanceof Error) {
    baseMessage = safeReadString(error, 'message') ?? safeString(error);
  } else if (error && typeof error === 'object') {
    // Supabase errors: { message, code, details, hint }
    const obj = error as Record<string, unknown>;
    let picked: unknown;
    for (const key of ['message', 'details', 'error_description', 'error']) {
      const value = safeRead(obj, key);
      if (value) {
        picked = value;
        break;
      }
    }
    if (picked === undefined) {
      baseMessage = safeJson(obj) ?? safeString(obj);
    } else if (typeof picked === 'object') {
      baseMessage = safeJson(picked) ?? 'Circular or Un-stringifyable Object';
    } else {
      baseMessage = safeString(picked);
    }
    // Preserve extra fields as properties on the reported Error object
    for (const key of ['code', 'details', 'hint']) {
      const value = safeRead(obj, key);
      if (value !== undefined && value !== null) extras[key] = value;
    }
  } else {
    baseMessage = safeString(error);
  }

  /**
   * Guard against errors that ALREADY had an "[object Object]" message.
   *
   * THIS USED TO ASSIGN, AND ITS `catch` REPEATED THE ASSIGNMENT (2026-04-22
   * to 2026-09-12):
   *
   *     try { err.message = JSON.stringify(error); }
   *     catch (e) { err.message = 'Unknown Object Error'; }
   *
   * Both lines write the same read-only property, so on any error that
   * refuses the write the catch re-raised the identical TypeError with
   * nothing left to catch it - a recovery path that could only ever repeat
   * the failure it was recovering from. Computing a string never has that
   * problem, so the guard now computes one.
   */
  if (baseMessage === '[object Object]') {
    baseMessage = safeJson(error) ?? 'Unknown Object Error';
  }

  /**
   * PREFIXING USED TO BE AN ASSIGNMENT, AND SOME ERRORS REFUSE ONE.
   *
   * `DOMException.message` is an accessor with no setter, and a DOMException
   * IS an `instanceof Error`, so it reached this line as `err` and
   * `err.message = ...` threw `TypeError: Cannot set property message of
   * which has only a getter`. The throw happens INSIDE the reporter, which is
   * only ever called from a catch block - so a handler that was being careful
   * about a failure got a second, different failure thrown back out of it,
   * and the original error was never reported at all.
   *
   * Every DOMException on the platform is in that class: `atob` on a
   * truncated share link, a storage quota, an aborted fetch, clipboard,
   * IndexedDB, Web Crypto. Found 2026-09-05 by decoding a corrupt share
   * payload, which is exactly the case the decoder has a catch for.
   *
   * Copy rather than mutate. The reported error carries the context in its
   * message either way; the caller's error object is left alone, which it
   * should have been from the start.
   *
   * IT WAS NOT LEFT ALONE UNTIL 2026-09-09. The paragraph above was written
   * beside `try { err.message = prefixed } catch { copy }`, which mutates
   * every error that CAN be mutated and copies only the DOMException that
   * cannot. So a caller that reported and then showed `err.message` - the
   * cash create flow does exactly that, on purpose, so a host reads the
   * server's own sentence - toasted "[CashGameCreateFlow.create_failed]
   * Failed to fetch" with the context in square brackets. Found by
   * tests/cash-games-are-created-from-a-template.law.test.tsx (must-move
   * audit, lane I). Now the copy is unconditional: the log gets the prefixed
   * copy with the original name and stack, the caller's object never changes.
   *
   * WHAT THE COPY DID NOT FIX, found 2026-09-12 in horse_bug_reports: the
   * `[object Object]` guard thirty lines above was still assigning, and the
   * DOMException that reaches this reporter most often is not the share
   * decoder at all. `OfflineQueueService.getCount()` let IndexedDB's
   * `InvalidStateError` out as an unhandled rejection once every two seconds,
   * main.tsx handed each one here, and the assignment threw back out of the
   * `unhandledrejection` listener - so the browser re-raised it through
   * `window.onerror` and HorseBugReporter filed it as a SECOND critical bug.
   * 2,686 rows in one 98-minute session on 2026-04-02, another 158 on
   * 2026-08-29, exactly one per rejection, and not one of the underlying
   * IndexedDB failures ever reached the error log because the throw happened on the
   * line before the report write.
   */
  const reported = new Error(`[${context}] ${baseMessage}`);
  const originalName = safeReadString(error, 'name');
  if (originalName) reported.name = originalName;
  const originalStack = safeReadString(error, 'stack');
  if (originalStack) reported.stack = originalStack;
  // Safe: `reported` is a fresh Error, and none of these keys is `message`.
  for (const [key, value] of Object.entries(extras)) {
    (reported as unknown as Record<string, unknown>)[key] = value;
  }
  return reported;
}

/**
 * Report an error to the local console.
 * @param error - The error object or message string
 * @param context - A short string identifying where the error occurred (e.g. 'WalletService.lockForBuyIn')
 * @param extra - Optional additional data to attach to the log entry
 */
export function reportError(error: unknown, context: string, extra?: Record<string, any>): void {
  try {
    /**
     * THE PAGE'S OWN CANCELLED READ IS NOT AN ERROR (2026-11-28). A reload or
     * navigation away cancels every fetch still in flight and each loader's
     * catch block receives "Failed to fetch" / "Load failed" / AbortError.
     * MemberAssignAgent was taught this one loader at a time (#12264); every
     * other loader on the player record, and everywhere else, still logged it
     * on reload. Deciding it here covers every caller at once. Only a
     * code-less transport failure that arrives while this document is leaving
     * is dropped (src/lib/leavingDocument.ts); a network loss on a page that
     * is staying, and every error carrying a server code, still report.
     */
    if (wasCancelledByLeavingPage(error)) return;
    if (isTransientBackgroundTransportError(error)) {
      console.warn(`[${context}] (suppressed offline/background transport failure)`, error);
      return;
    }
    // Always log to console for dev visibility
    const reported = buildReport(error, context);
    recordDiagnosticBreadcrumb('error', context, reported.message);
    if (extra === undefined) console.error(`[${context}]`, reported);
    else console.error(`[${context}]`, reported, extra);
    forwardToSink(reported, error, context, extra);
  } catch (reporterFailure) {
    /**
     * THE BACKSTOP. Nothing above is expected to throw any more, and if
     * something does it is a defect in this file - but the caller's catch
     * block is not the place to find that out. `console.warn` and not
     * `console.error`: HorseBugReporter intercepts console.error and files
     * production bug rows from it, and a reporter that files a bug about
     * itself failing to file a bug is the loop this whole file exists to end.
     */
    try {
      console.warn(
        `[errorReporter] reporting failed for ${context}:`,
        safeString(safeRead(reporterFailure, 'message') ?? reporterFailure)
      );
    } catch {
      /* there is nothing left to try */
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  FIRST-PARTY SINK (2026-10-03)
// ═══════════════════════════════════════════════════════════════════════════════
//
// The sink module is imported lazily on the first error, so the entry chunk
// carries only this forwarding code. It is enabled in production builds only:
// unit tests, dev servers and preview builds without a Supabase URL send
// nothing. Everything here is best-effort and may not throw (see the contract
// at the top of this file); the sink module itself batches, samples repeats,
// rate-limits and scrubs before anything leaves the browser.

type SinkModule = typeof import('./clientErrorSink');
type Capture = import('./clientErrorSink').ClientErrorCapture;

let sinkLoad: Promise<SinkModule['clientErrorSink'] | null> | null = null;

/** True when this build sends errors to the first-party sink. */
export function isClientErrorSinkEnabled(): boolean {
  try {
    return (
      import.meta.env.PROD === true &&
      !!import.meta.env.VITE_SUPABASE_URL &&
      typeof window !== 'undefined'
    );
  } catch {
    return false;
  }
}

/**
 * The grouping code: the caller's `extra.code`, else the error's `code`, else a specific `name`.
 *
 * A FREEZE REFUSAL IS FILED BY NAME (Dan 2026-11-07). The maintenance freeze
 * raises from plpgsql, so its PostgREST code is P0001 - the code every RAISE
 * shares - or the guard's 55006. Eleven refused Lightning joins were filed as
 * P0001 under "buyin_context_failed" and no gauge could count them. They are
 * now filed as PLATFORM_FROZEN, which fn_client_error_health counts on its own
 * gauges (migration 20261107210000).
 */
export function pickCode(error: unknown, extra: unknown): string {
  if (isPlatformFrozenError(error)) return 'PLATFORM_FROZEN';
  for (const value of [safeRead(extra, 'code'), safeRead(error, 'code')]) {
    if ((typeof value === 'string' && value !== '') || typeof value === 'number')
      return String(value);
  }
  const name = safeReadString(error, 'name');
  return name && name !== 'Error' ? name : 'ERROR';
}

function currentRoute(): string {
  try {
    return window.location.pathname;
  } catch {
    return '';
  }
}

/** True only when the browser itself says it has no network at all. */
function browserIsOffline(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch {
    return false;
  }
}

function deliver(capture: Capture): void {
  if (!sinkLoad) {
    // NEVER FETCH THE SINK WHILE OFFLINE (2026-10-03). The first error of a
    // network loss (the table's own failed reads) used to start this import
    // with no network. Vite hands a failed dynamic import to the stale-chunk
    // recovery in lazyWithRetry.ts, which treats it as an old deploy: it
    // drops the service worker and caches and tries to replace the table the
    // player is sitting at, mid-outage. An offline capture could not be
    // sent anyway, so it is dropped (the sink's own contract) and the chunk
    // is fetched by the first error after the network is back.
    if (browserIsOffline()) return;
    // One attempt per page. A chunk that will not load (a publish mid-session)
    // must not turn every later error into another failing import.
    //
    // `m?.` and the `?? null` are load-bearing: when that recovery claims the
    // failure it cancels Vite's event, and the import then RESOLVES with
    // undefined instead of rejecting. `m.clientErrorSink` threw on it, the
    // cached promise rejected for the rest of the page, and every later error
    // became an unhandled rejection that main.tsx reported straight back in
    // here - a self-feeding loop of ~4,000 rejections a second that starved
    // the table's renderer, so the "Reconnecting" banner never painted.
    sinkLoad = import('./clientErrorSink').then(
      (m) => m?.clientErrorSink ?? null,
      () => null
    );
  }
  void sinkLoad.then(
    (sink) => {
      try {
        sink?.enqueue(capture);
      } catch {
        /* best effort */
      }
    },
    () => {
      /* telemetry never reports itself: a rejection here would reach the
         unhandledrejection reporter and come straight back */
    }
  );
}

function forwardToSink(
  reported: Error,
  original: unknown,
  context: string,
  extra: Record<string, any> | undefined
): void {
  try {
    if (!isClientErrorSinkEnabled()) return;
    const prefix = `[${context}] `;
    const message = reported.message.startsWith(prefix)
      ? reported.message.slice(prefix.length)
      : reported.message;
    deliver({
      at: Date.now(),
      route: currentRoute(),
      code: pickCode(original, extra),
      name: safeReadString(reported, 'name'),
      message,
      stack: safeReadString(reported, 'stack'),
      source: context,
      extra,
    });
  } catch {
    /* telemetry may never replace the caller's error */
  }
}

/**
 * Send an error to the first-party sink WITHOUT writing console.error.
 *
 * For the places where the console line would be a duplicate or a hazard:
 * `window.onerror` (the browser has already printed the uncaught error, and
 * HorseBugReporter already files it from its own listener), engine refusals
 * that the caller handles, and player-facing toasts. Same contract as
 * reportError: never throws.
 */
export function captureClientError(
  error: unknown,
  context: string,
  extra?: Record<string, any>
): void {
  try {
    const built = buildReport(error, context);
    recordDiagnosticBreadcrumb('error', context, built.message);
    if (!isClientErrorSinkEnabled()) return;
    forwardToSink(built, error, context, extra);
  } catch {
    /* telemetry may never replace the caller's error */
  }
}

/**
 * A WARNING that still reaches the first-party sink (2026-10-31).
 *
 * For a condition the client has already repaired but which is worth counting
 * in production - e.g. TablePage.pot_win_no_award_groups, where the pot
 * animation is synthesised. Unlike reportError it writes console.warn, not
 * console.error (so HorseBugReporter does not file it as a bug), and its row
 * carries `context.level = 'warn'`. `message` must be a FIXED sentence: put
 * the variable facts in `extra`, so every occurrence shares one dedupe key
 * (clientErrorSink.dedupeKey hashes code, source and message). Never throws.
 */
export function reportClientWarning(
  message: string,
  context: string,
  extra?: Record<string, any> & { code?: string }
): void {
  try {
    recordDiagnosticBreadcrumb('warning', context, message);
    if (extra === undefined) console.warn(`[${context}] ${message}`);
    else console.warn(`[${context}] ${message}`, extra);
  } catch {
    /* logging must not replace the caller's control flow */
  }
  try {
    if (!isClientErrorSinkEnabled()) return;
    const warning = new Error(message);
    warning.name = 'Warning';
    deliver({
      at: Date.now(),
      route: currentRoute(),
      code: pickCode(warning, extra),
      name: 'Warning',
      message,
      stack: null,
      source: context,
      extra: { ...(extra ?? {}), level: 'warn' },
    });
  } catch {
    /* telemetry may never replace the caller's flow */
  }
}

/**
 * Report a warning-level issue (non-fatal but noteworthy).
 * Appears in local logs for debugging context.
 */
export function reportWarning(message: string, context: string, data?: Record<string, any>): void {
  try {
    if (data === undefined) console.warn(`[${context}] ${message}`);
    else console.warn(`[${context}] ${message}`, data);
  } catch {
    // Reporting must not replace the caller's control flow.
  }
}

/**
 * Benign browser ResizeObserver notifications are spec-mandated layout hints,
 * not application crashes. Filtering them consistently in both `main.tsx` and
 * `HorseBugReporter.ts` keeps live error telemetry free of browser layout noise.
 */
export function isBenignResizeObserverMessage(message: unknown): boolean {
  const text = typeof message === 'string' ? message : String(message ?? '');
  return (
    text.includes('ResizeObserver loop completed with undelivered notifications') ||
    text.includes('ResizeObserver loop limit exceeded')
  );
}

/**
 * True for a code-less browser transport failure (`Failed to fetch`,
 * `Load failed`, `NetworkError`, `AbortError`) that fired while the browser
 * was offline (`navigator.onLine === false`) or the tab was backgrounded
 * (`document.visibilityState === 'hidden'`). Server errors with an explicit
 * Postgres/HTTP `code` are never suppressed.
 */
export function isTransientBackgroundTransportError(error: unknown): boolean {
  const isOffline =
    typeof navigator !== 'undefined' && navigator !== null && navigator.onLine === false;
  const isHidden =
    typeof document !== 'undefined' && document !== null && document.visibilityState === 'hidden';
  if (!isOffline && !isHidden) return false;

  const code = safeRead(error, 'code');
  if (code !== undefined && code !== null && code !== '' && String(code) !== '20') {
    return false;
  }
  const name = safeString(safeRead(error, 'name') ?? '');
  const msg =
    typeof error === 'string' ? error : safeString(safeRead(error, 'message') ?? error ?? '');
  if (name === 'AbortError' || name === 'TimeoutError') return true;
  return /failed to fetch|load failed|networkerror when attempting|network connection was lost|fetch is aborted|signal is aborted|the user aborted a request/i.test(
    msg
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//  SANITIZED DIAGNOSTIC BREADCRUMB RING BUFFER
// ═══════════════════════════════════════════════════════════════════════════════
//
// Keeps a bounded in-memory ring of recent error, route, and socket events for
// player-initiated FeedbackForm bug submissions. Every entry is scrubbed of
// emails, JWTs, bearer/query tokens, opaque secrets, and poker hole cards.

const MAX_DIAGNOSTIC_BREADCRUMBS = 12;
const diagnosticBreadcrumbRing: string[] = [];

export function sanitizeDiagnosticBreadcrumbText(input: unknown): string {
  const raw = typeof input === 'string' ? input : safeString(input ?? '');
  if (!raw) return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(
      /((?:hole_?cards|my_?cards|pocket_?cards|hand_?cards|dealt_?cards)\s*[:=]\s*)(?:\[[^\]]*\]|"[^"]*"|'[^']*'|\S+)/gi,
      '$1[redacted]'
    )
    .replace(/(?:10|[2-9TJQKA])[♠♣♥♦]/g, '[card]')
    .replace(/\b(?:10|[2-9TJQKA])[cdhs](?:[\s,/|-]+(?:10|[2-9TJQKA])[cdhs])+\b/g, '[cards]')
    .replace(/\b(?:(?:10|[2-9TJQKA])[cdhs]){2,6}\b/g, '[cards]')
    .replace(/(?:[["'])(?:10|[2-9TJQKA])[cdhs](?:[\]"'])/g, '[card]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, '[jwt]')
    .replace(/(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [token]')
    .replace(
      /((?:access_token|refresh_token|id_token|token|apikey|api_key|password|passwd|secret|authorization|key)=)[^&\s"'\\]+/gi,
      '$1[redacted]'
    )
    .replace(/(?=[A-Za-z_+/=]*[0-9])[A-Za-z0-9_+/=]{32,}/g, '[token]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function recordDiagnosticBreadcrumb(
  kind: 'error' | 'warning' | 'route' | 'socket',
  source: string,
  detail = ''
): void {
  try {
    const cleanSource = sanitizeDiagnosticBreadcrumbText(source).slice(0, 48);
    let cleanDetail = detail;
    if (cleanDetail.startsWith(`[${source}] `)) {
      cleanDetail = cleanDetail.slice(source.length + 3);
    }
    const scrubbedDetail = sanitizeDiagnosticBreadcrumbText(cleanDetail).slice(0, 96);
    const route = sanitizeDiagnosticBreadcrumbText(currentRoute().split(/[?#]/)[0]).slice(0, 48);
    const stamp = new Date().toISOString().slice(11, 19);
    const formatted = [
      `${stamp} ${kind.toUpperCase()}`,
      cleanSource || null,
      route ? `@${route}` : null,
      scrubbedDetail || null,
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 160);
    if (!formatted) return;
    if (diagnosticBreadcrumbRing[diagnosticBreadcrumbRing.length - 1] === formatted) return;
    diagnosticBreadcrumbRing.push(formatted);
    if (diagnosticBreadcrumbRing.length > MAX_DIAGNOSTIC_BREADCRUMBS) {
      diagnosticBreadcrumbRing.splice(
        0,
        diagnosticBreadcrumbRing.length - MAX_DIAGNOSTIC_BREADCRUMBS
      );
    }
  } catch {
    /* breadcrumb capture must never throw */
  }
}

export function getRecentErrorBreadcrumbs(limit = 3): string[] {
  const count = Math.max(1, Math.min(MAX_DIAGNOSTIC_BREADCRUMBS, Math.floor(limit) || 3));
  return diagnosticBreadcrumbRing.slice(-count);
}

export function clearDiagnosticBreadcrumbs(): void {
  diagnosticBreadcrumbRing.length = 0;
}
