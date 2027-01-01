/** Bound the network operation that holds auth-js's shared session lock. */
export const AUTH_FETCH_DEADLINE_MS = 10_000;

const HTML_BODY_RE = /^\s*<(?:!doctype|html)\b/i;

function requestUrlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return typeof input?.url === 'string' ? input.url : '';
}

function isRefreshTokenGrantUrl(url: string): boolean {
  return /\/token\b/i.test(url) && /[?&]grant_type=refresh_token\b/i.test(url);
}

/**
 * The login service refuses in JSON. A refusal that is not JSON (a web page
 * from the network in front of it, including a 200 HTML interstitial) was never
 * its answer, so it says nothing about the session. Likewise, a 408 or 429 on
 * `grant_type=refresh_token` is a transient transport/rate-limit condition, not
 * a revoked refresh token. auth-js reads a 403 or 429 response as a refused
 * refresh token and deletes the saved session, which signs the player out; a
 * 503 is what it reads as "could not ask", and it keeps the session.
 */
function normalizeAnswer(
  input: RequestInfo | URL,
  response: Response,
  body: ArrayBuffer
): { status: number; body: BodyInit | null; headers: Headers } {
  const headers = new Headers(response.headers);
  if ([204, 205, 304].includes(response.status)) {
    return { status: response.status, body: null, headers };
  }
  const text = new TextDecoder().decode(body);
  if (HTML_BODY_RE.test(text)) {
    headers.set('content-type', 'application/json');
    return {
      status: 503,
      body: JSON.stringify({ message: 'Authentication gateway returned an HTML page' }),
      headers,
    };
  }
  if (response.ok || response.status < 400) {
    return { status: response.status, body, headers };
  }
  try {
    JSON.parse(text);
  } catch {
    return { status: 503, body, headers };
  }
  if (
    (response.status === 429 || response.status === 408) &&
    isRefreshTokenGrantUrl(requestUrlOf(input))
  ) {
    return { status: 503, body, headers };
  }
  return { status: response.status, body, headers };
}

export async function fetchAuthWithDeadline(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const controller = new AbortController();
  const upstream = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const deadline = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        controller.abort();
        reject(new DOMException('Authentication request aborted', 'AbortError'));
      };
      upstream?.addEventListener('abort', onAbort, { once: true });
      if (upstream?.aborted) {
        onAbort();
        return;
      }
      timer = setTimeout(onAbort, AUTH_FETCH_DEADLINE_MS);
    });
    const operation = (async () => {
      if (controller.signal.aborted)
        throw new DOMException('Authentication request aborted', 'AbortError');
      const response = await fetch(input, { ...init, signal: controller.signal });
      // Headers alone are not completion. A stalled token body otherwise
      // retains the SDK lock after fetch has already resolved.
      const body = await response.arrayBuffer();
      const normalized = normalizeAnswer(input, response, body);
      return new Response(normalized.body, {
        status: normalized.status,
        statusText: response.statusText,
        headers: normalized.headers,
      });
    })();
    return await Promise.race([operation, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) upstream?.removeEventListener('abort', onAbort);
  }
}
