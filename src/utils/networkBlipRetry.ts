/**
 * Bounded, `online`-aware transient network-blip retry helper.
 *
 * - Retries transient fetch transport failures (`TypeError: Load failed`,
 *   `Failed to fetch`, `NetworkError`, `The network connection was lost`) up to
 *   `retries` times (default 2) with bounded exponential backoff (`baseDelayMs`
 *   default 250 ms).
 * - Never retries explicit caller `AbortError`s or server/database responses
 *   carrying an application, HTTP, or Postgres error `code`.
 * - While `navigator.onLine === false`, pauses retry attempts instead of
 *   burning retries into a dead radio and wakes IMMEDIATELY on `window`
 *   `'online'` (respecting `AbortSignal` and `maxOfflineWaitMs`).
 */

export interface NetworkBlipRetryOptions {
  /** Maximum retry attempts after the initial attempt (default: 2). */
  retries?: number;
  /** Initial backoff delay in milliseconds when online (default: 250). */
  baseDelayMs?: number;
  /** Upper bound for online exponential backoff delay in milliseconds (default: 2000). */
  maxDelayMs?: number;
  /** Maximum time to pause waiting for an offline radio to emit `online` (default: 15000). */
  maxOfflineWaitMs?: number;
  /** Optional cancellation signal; aborts pending waits and prevents further attempts. */
  signal?: AbortSignal;
  /** Optional custom predicate overriding `isNetworkBlipError`. */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
}

function readProp(source: unknown, key: string): unknown {
  try {
    return (source as Record<string, unknown> | null | undefined)?.[key];
  } catch {
    return undefined;
  }
}

function isAbortLikeError(error: unknown): boolean {
  if (!error) return false;
  const name = readProp(error, 'name');
  if (name === 'AbortError') return true;
  const code = readProp(error, 'code');
  if (code === 20 || code === '20' || code === 'ABORT_ERR') return true;
  return false;
}

export function isNetworkBlipError(error: unknown): boolean {
  if (!error || isAbortLikeError(error)) return false;

  const code = readProp(error, 'code');
  if (code !== undefined && code !== null && String(code).trim() !== '') {
    return false;
  }

  const status = readProp(error, 'status');
  if (typeof status === 'number' && status >= 400) {
    return false;
  }

  const rawMessage =
    typeof error === 'string'
      ? error
      : String(readProp(error, 'message') ?? readProp(error, 'details') ?? '');

  return /load failed|failed to fetch|networkerror|network request failed|network connection was lost|internet connection appears to be offline|fetch failed|econnreset|etimedout|socket hang up/i.test(
    rawMessage
  );
}

function abortErrorFromSignal(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  if (typeof DOMException === 'function') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const fallback = new Error('The operation was aborted.');
  fallback.name = 'AbortError';
  return fallback;
}

function isBrowserOffline(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator !== null && navigator.onLine === false;
  } catch {
    return false;
  }
}

function waitBeforeRetry(
  delayMs: number,
  maxOfflineWaitMs: number,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(abortErrorFromSignal(signal));
  }

  const offline =
    isBrowserOffline() &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function';

  const effectiveTimeoutMs = offline ? Math.max(delayMs, maxOfflineWaitMs) : Math.max(0, delayMs);

  return new Promise<void>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (offline && typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
      signal?.removeEventListener('abort', onAbort);
    };

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const finishReject = (reason: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(reason);
    };

    const onOnline = () => {
      finishResolve();
    };

    const onAbort = () => {
      finishReject(signal ? abortErrorFromSignal(signal) : new Error('Aborted'));
    };

    const timer = setTimeout(finishResolve, effectiveTimeoutMs);

    if (offline && typeof window !== 'undefined') {
      window.addEventListener('online', onOnline, { once: true });
    }
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
      }
    }
  });
}

export async function withNetworkBlipRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options?: NetworkBlipRetryOptions
): Promise<T> {
  const retries = Math.max(0, Math.trunc(options?.retries ?? 2));
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 2_000);
  const maxOfflineWaitMs = Math.max(baseDelayMs, options?.maxOfflineWaitMs ?? 15_000);
  const signal = options?.signal;
  const shouldRetry = options?.shouldRetry ?? ((err: unknown) => isNetworkBlipError(err));

  let attempt = 0;
  for (;;) {
    if (signal?.aborted) {
      throw abortErrorFromSignal(signal);
    }
    try {
      return await fn(attempt);
    } catch (error) {
      if (signal?.aborted) {
        throw abortErrorFromSignal(signal);
      }
      if (attempt >= retries || !shouldRetry(error, attempt)) {
        throw error;
      }
      const backoffMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
      await waitBeforeRetry(backoffMs, maxOfflineWaitMs, signal);
      attempt += 1;
    }
  }
}
