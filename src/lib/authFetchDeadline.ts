/** Bound the network operation that holds auth-js's shared session lock. */
export const AUTH_FETCH_DEADLINE_MS = 10_000;

/**
 * The login service refuses in JSON. A refusal that is not JSON (a web page
 * from the network in front of it) was never its answer, so it says nothing
 * about the session. auth-js reads a 403 or 429 page as a refused refresh token
 * and deletes the saved session, which signs the player out; a 503 is what it
 * reads as "could not ask", and it keeps the session.
 */
function statusOfAnswer(response: Response, body: ArrayBuffer): number {
  if (response.ok || response.status < 400) return response.status;
  try {
    JSON.parse(new TextDecoder().decode(body));
    return response.status;
  } catch {
    return 503;
  }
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
      return new Response([204, 205, 304].includes(response.status) ? null : body, {
        status: statusOfAnswer(response, body),
        statusText: response.statusText,
        headers: response.headers,
      });
    })();
    return await Promise.race([operation, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) upstream?.removeEventListener('abort', onAbort);
  }
}
