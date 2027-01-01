/**
 * RESILIENT SUPABASE PASSWORD-GRANT HELPER FOR E2E CERTIFICATION (2026-12-31).
 *
 * Root cause of alert 466620 (`LiveSignInCheckFailing`, run 52982714675/1):
 *   1. `tests/e2e/production-first-run-iphone.spec.ts` called `fetch(.../auth/v1/token)`
 *      once and immediately ran `await res.json()` before checking HTTP status or
 *      content-type. When Cloudflare in front of Supabase Auth returned a transient
 *      HTML gateway page (`<!doctype html>`) during an 18-second blip (15:01:22Z to
 *      15:01:40Z), `res.json()` threw `SyntaxError: Unexpected token '<', "<!doctype "...`
 *      with no retry and no `[HTTP 5xx]` status marker. Because `planRecheck` cannot
 *      re-run `sign-in` (a successful run spends the first-run account, whereas this
 *      pre-browser token mint had not touched the account yet), the transient HTML
 *      blip falsely tripped `LiveSignInCheckFailing` and held client publishing.
 *   2. Sibling `createDirectSession` in `tests/e2e/global-setup.ts` used single-shot
 *      `client.auth.signInWithPassword`, where `@supabase/auth-js` also wraps non-JSON
 *      HTML gateway responses into `AuthUnknownError` with `error.status = undefined`,
 *      losing the `[HTTP 5xx]` classification expected by `classify-live-entry-checks.mjs`.
 *
 * Contract:
 *   - Reads raw text first so an HTML gateway error never throws `SyntaxError`.
 *   - Retries only transient upstream gateway / rate-limit / transport failures
 *     (`status >= 500`, `status === 429`, `200` with non-JSON HTML body, or network
 *     transport error) across bounded delays (default 32 s total, bridging short edge
 *     blips before any browser state or account mutation occurs).
 *   - Never retries deterministic `4xx` credential/permission refusals (`400`, `401`,
 *     `403`, `422`), throwing immediately with `direct Supabase login failed [HTTP <status>]`.
 */

export const DEFAULT_PASSWORD_GRANT_RETRY_DELAYS_MS: readonly number[] = Object.freeze([
  2_000, 5_000, 10_000, 15_000,
]);

export const DEFAULT_PASSWORD_GRANT_TIMEOUT_MS = 20_000;

export interface PasswordGrantSessionPayload {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
  token_type?: string;
  user: {
    id: string;
    email?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface RequestPasswordGrantOptions {
  supabaseUrl: string;
  publishableKey: string;
  email: string;
  password: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: readonly number[];
  requestTimeoutMs?: number;
}

function summarizeNonJsonBody(rawText: string, contentType: string | null): string {
  const trimmed = rawText.trim();
  if (/^<!doctype\s+html|^<html/i.test(trimmed) || /text\/html/i.test(contentType ?? '')) {
    const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(trimmed);
    const title = titleMatch?.[1]?.replace(/\s+/g, ' ').trim();
    return title ? `upstream HTML error page: ${title.slice(0, 120)}` : 'upstream HTML error page';
  }
  if (!trimmed) return 'empty response body';
  return `non-JSON response: ${trimmed.replace(/\s+/g, ' ').slice(0, 120)}`;
}

function extractJsonErrorDetail(parsed: unknown, status: number): string {
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    for (const key of ['msg', 'error_description', 'message', 'error']) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
  }
  return `HTTP ${status}`;
}

export async function requestPasswordGrantSession({
  supabaseUrl,
  publishableKey,
  email,
  password,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  retryDelaysMs = DEFAULT_PASSWORD_GRANT_RETRY_DELAYS_MS,
  requestTimeoutMs = DEFAULT_PASSWORD_GRANT_TIMEOUT_MS,
}: RequestPasswordGrantOptions): Promise<PasswordGrantSessionPayload> {
  const endpoint = `${supabaseUrl.replace(/\/+$/, '')}/auth/v1/token?grant_type=password`;

  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          apikey: publishableKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email, password }),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch (networkErr) {
      const detail =
        networkErr instanceof Error ? networkErr.message : String(networkErr ?? 'network failure');
      if (attempt < retryDelaysMs.length) {
        await sleep(retryDelaysMs[attempt]);
        continue;
      }
      throw new Error(`direct Supabase login failed [HTTP 503] (${detail})`);
    }

    const status = res.status;
    const contentType = res.headers?.get?.('content-type') ?? null;
    const rawText = await res.text();
    let parsed: unknown = null;
    let jsonValid = false;
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
        jsonValid = true;
      } catch {
        jsonValid = false;
      }
    }

    if (
      res.ok &&
      jsonValid &&
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as PasswordGrantSessionPayload).access_token === 'string' &&
      (parsed as PasswordGrantSessionPayload).access_token.length > 0 &&
      typeof (parsed as PasswordGrantSessionPayload).user?.id === 'string'
    ) {
      const session = parsed as PasswordGrantSessionPayload;
      return {
        ...session,
        expires_at:
          typeof session.expires_at === 'number' && Number.isFinite(session.expires_at)
            ? session.expires_at
            : Math.floor(Date.now() / 1000) + Number(session.expires_in || 3600),
      };
    }

    const retryable = status >= 500 || status === 429 || (res.ok && !jsonValid);
    if (retryable && attempt < retryDelaysMs.length) {
      await sleep(retryDelaysMs[attempt]);
      continue;
    }

    const reportedStatus = res.ok && !jsonValid ? 502 : status || 503;
    const detail = jsonValid
      ? extractJsonErrorDetail(parsed, reportedStatus)
      : summarizeNonJsonBody(rawText, contentType);
    throw new Error(`direct Supabase login failed [HTTP ${reportedStatus}] (${detail})`);
  }
}

export interface PasswordGrantFetchOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retryDelaysMs?: readonly number[];
  requestTimeoutMs?: number;
}

/** True only for the password sign-in itself, never a token refresh or any other request. */
export function isPasswordGrantRequest(input: RequestInfo | URL): boolean {
  const href =
    typeof input === 'string' ? input : input instanceof URL ? input.href : (input?.url ?? '');
  try {
    const url = new URL(href);
    return (
      url.pathname.endsWith('/auth/v1/token') && url.searchParams.get('grant_type') === 'password'
    );
  } catch {
    return false;
  }
}

/**
 * Resilient `fetch` wrapper for `@supabase/supabase-js` `createClient(..., { global: { fetch } })`.
 *
 * ONLY THE PASSWORD SIGN-IN IS RETRIED OR REWRITTEN (alert 371597, 2027-01-01). A Supabase
 * client sends every request through this function. #15575 gave it to clients that also write,
 * and it read the empty body of a successful write (HTTP 201 or 204) as a gateway fault: it sent
 * the write up to five times, then answered 502. A sign-out was replayed into its own ended
 * session. Every other request now goes out once and its answer comes back untouched.
 *
 * For the sign-in it retries transient 5xx / 429 / HTML-200 gateway blips and
 * transport errors, and converts terminal non-JSON HTML error pages into structured JSON
 * HTTP 502/503 responses so `client.auth.signInWithPassword` always populates numeric
 * `error.status` instead of `AuthUnknownError` with `status = undefined`.
 */
export function createPasswordGrantFetch({
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  retryDelaysMs = DEFAULT_PASSWORD_GRANT_RETRY_DELAYS_MS,
  requestTimeoutMs,
}: PasswordGrantFetchOptions = {}): typeof fetch {
  const grantTimeoutMs = requestTimeoutMs ?? DEFAULT_PASSWORD_GRANT_TIMEOUT_MS;
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (!isPasswordGrantRequest(input)) {
      // A caller that names a time limit wants it on every request it makes.
      if (requestTimeoutMs === undefined) return fetchImpl(input, init);
      const limit = AbortSignal.timeout(requestTimeoutMs);
      return fetchImpl(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, limit]) : limit,
      });
    }
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetchImpl(input, {
          ...init,
          signal: init?.signal ?? AbortSignal.timeout(grantTimeoutMs),
        });
      } catch (networkErr) {
        if (attempt < retryDelaysMs.length) {
          await sleep(retryDelaysMs[attempt]);
          continue;
        }
        const detail =
          networkErr instanceof Error
            ? networkErr.message
            : String(networkErr ?? 'network failure');
        return Response.json({ error_description: detail, msg: detail }, { status: 503 });
      }

      const status = res.status;
      const contentType = res.headers?.get?.('content-type') ?? null;
      const rawText = await res.text();
      let jsonValid = false;
      if (rawText.trim()) {
        try {
          JSON.parse(rawText);
          jsonValid = true;
        } catch {
          jsonValid = false;
        }
      }

      const retryable = status >= 500 || status === 429 || (res.ok && !jsonValid);
      if (retryable && attempt < retryDelaysMs.length) {
        await sleep(retryDelaysMs[attempt]);
        continue;
      }

      if (!jsonValid) {
        const reportedStatus = res.ok ? 502 : status || 503;
        const detail = summarizeNonJsonBody(rawText, contentType);
        return Response.json(
          { error_description: detail, msg: detail },
          { status: reportedStatus }
        );
      }

      return new Response(rawText, {
        status,
        statusText: res.statusText,
        headers: res.headers,
      });
    }
  }) as typeof fetch;
}
