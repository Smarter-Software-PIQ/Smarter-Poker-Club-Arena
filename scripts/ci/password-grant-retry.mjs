/**
 * Shared ESM password-grant retry helper for CI certification & qualification scripts.
 *
 * Mirrors `tests/e2e/support/passwordGrantSession.ts` for pure Node `.mjs` harnesses:
 *   - Retries transient upstream HTML gateway pages (including HTTP 200 HTML),
 *     5xx statuses, 408/429 rate-limit/timeout blips, and network transport errors.
 *   - Never retries deterministic 4xx credential/permission refusals (400, 401, 403, 422).
 *   - Compatible with both real `Response` objects (`.text()`) and lightweight unit-test
 *     mock responses that only expose `{ ok, status, json() }`.
 */

export const DEFAULT_CI_PASSWORD_GRANT_DELAYS_MS = Object.freeze([2_000, 5_000, 10_000]);

const HTML_RE = /^\s*<(?:!doctype|html)\b/i;

function summarizeHtmlOrText(rawText) {
  const trimmed = String(rawText ?? '').trim();
  if (HTML_RE.test(trimmed)) {
    const m = /<title[^>]*>([^<]+)<\/title>/i.exec(trimmed);
    const title = m?.[1]?.replace(/\s+/g, ' ').trim();
    return title ? `upstream HTML error page: ${title.slice(0, 120)}` : 'upstream HTML error page';
  }
  return trimmed ? `non-JSON response: ${trimmed.replace(/\s+/g, ' ').slice(0, 120)}` : 'empty response';
}

export async function fetchPasswordGrantWithRetry({
  url,
  apikey,
  email,
  password,
  fetchImpl = globalThis.fetch,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  delaysMs = DEFAULT_CI_PASSWORD_GRANT_DELAYS_MS,
  initOverrides = {},
}) {
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          apikey,
          'Content-Type': 'application/json',
          ...(initOverrides.headers || {}),
        },
        body: JSON.stringify({ email, password }),
        ...(initOverrides.signal ? { signal: initOverrides.signal } : {}),
      });
    } catch (networkErr) {
      if (attempt < delaysMs.length) {
        await wait(delaysMs[attempt]);
        continue;
      }
      throw networkErr;
    }

    const ok = Boolean(response?.ok);
    const status = typeof response?.status === 'number' ? response.status : ok ? 200 : 503;
    let parsed = null;
    let jsonValid = false;
    let rawText = '';

    if (typeof response?.text === 'function') {
      rawText = await response.text();
      if (rawText.trim()) {
        try {
          parsed = JSON.parse(rawText);
          jsonValid = !HTML_RE.test(rawText);
        } catch {
          jsonValid = false;
        }
      } else {
        jsonValid = true;
      }
    } else if (typeof response?.json === 'function') {
      try {
        parsed = await response.json();
        jsonValid = true;
      } catch (parseErr) {
        rawText = String(parseErr?.message || '');
        jsonValid = false;
      }
    }

    if (ok && jsonValid && parsed && typeof parsed.access_token === 'string' && parsed.access_token) {
      return { response, status, ok: true, session: parsed };
    }

    const retryable = status >= 500 || status === 429 || status === 408 || (ok && !jsonValid) || !jsonValid && status >= 400;
    const isDeterministicJson4xx = jsonValid && status >= 400 && status < 500 && status !== 429 && status !== 408;
    if (!isDeterministicJson4xx && retryable && attempt < delaysMs.length) {
      await wait(delaysMs[attempt]);
      continue;
    }

    const reportedStatus = ok && !jsonValid ? 502 : status;
    return {
      response,
      status: reportedStatus,
      ok: false,
      session: parsed,
      detail: jsonValid ? undefined : summarizeHtmlOrText(rawText),
    };
  }
}

/** True only for the password sign-in itself, never a token refresh or any other request. */
export function isPasswordGrantRequest(input) {
  try {
    const url = new URL(typeof input === 'string' ? input : (input?.href ?? input?.url ?? ''));
    return url.pathname.endsWith('/auth/v1/token') && url.searchParams.get('grant_type') === 'password';
  } catch {
    return false;
  }
}

/**
 * A Supabase client sends every request through this function. Only the password sign-in is
 * retried or rewritten: a write that was answered late or with a 5xx may have happened, so
 * sending it again is not safe (alert 371597, 2027-01-01).
 */
export function createPasswordGrantFetchMjs({
  fetchImpl = globalThis.fetch,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  delaysMs = DEFAULT_CI_PASSWORD_GRANT_DELAYS_MS,
  requestTimeoutMs = 20_000,
} = {}) {
  return async (input, init) => {
    if (!isPasswordGrantRequest(input)) return fetchImpl(input, init);
    for (let attempt = 0; ; attempt += 1) {
      let res;
      try {
        res = await fetchImpl(input, {
          ...init,
          signal: init?.signal ?? AbortSignal.timeout(requestTimeoutMs),
        });
      } catch (networkErr) {
        if (attempt < delaysMs.length) {
          await wait(delaysMs[attempt]);
          continue;
        }
        const detail = networkErr instanceof Error ? networkErr.message : String(networkErr ?? 'network failure');
        return new Response(JSON.stringify({ message: detail, msg: detail }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }

      const rawText = await res.text();
      const trimmed = rawText.trim();
      let jsonValid = trimmed.length === 0;
      if (!jsonValid && !HTML_RE.test(trimmed)) {
        try {
          JSON.parse(trimmed);
          jsonValid = true;
        } catch {
          jsonValid = false;
        }
      }

      const retryable = res.status >= 500 || res.status === 429 || res.status === 408 || (res.ok && !jsonValid);
      if (retryable && attempt < delaysMs.length) {
        await wait(delaysMs[attempt]);
        continue;
      }

      if (!jsonValid) {
        const status = res.ok ? 502 : res.status >= 400 ? res.status : 503;
        const detail = summarizeHtmlOrText(rawText);
        return new Response(JSON.stringify({ message: detail, msg: detail }), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response([204, 205, 304].includes(res.status) ? null : rawText, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    }
  };
}
