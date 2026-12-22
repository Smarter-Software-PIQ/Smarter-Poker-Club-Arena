/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  REALTIME AUTH FRESHNESS — Proactive Post-Sleep JWT Refresh Before phx_join
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * When a mobile phone or background tab wakes after >55 minutes asleep, the
 * WebSocket reconnects immediately while `supabase.realtime` can still carry an
 * expired (or about-to-expire) JWT for 1–3 seconds until GoTrue's background
 * ticker fires `TOKEN_REFRESHED`. Private channels (`club-roster-wallet:*`,
 * `member-record:*`, `profile-account:*`) then fail their first `phx_join` and
 * suffer a second reconnect cycle.
 *
 * `ensureFreshRealtimeJwt` inspects the current Realtime JWT `exp` claim; ONLY
 * when an actual JWT is present and expiring within `REALTIME_JWT_EXPIRY_MARGIN_MS`
 * (30s) does it single-flight `auth.refreshSession()` (bounded by a 4s deadline)
 * and push the fresh token into `realtime.setAuth(token)` before `phx_join`.
 * When the token is still fresh (or absent/anon), it returns `false` with zero
 * network calls and zero extra microtasks.
 */

export const REALTIME_JWT_EXPIRY_MARGIN_MS = 30_000;
export const REALTIME_JWT_REFRESH_TIMEOUT_MS = 4_000;

export interface MinimalAuthSessionClient {
  getSession?: () => Promise<{
    data?: { session?: { access_token?: string | null; expires_at?: number | null } | null };
    error?: unknown;
  }>;
  refreshSession?: () => Promise<{
    data?: { session?: { access_token?: string | null; expires_at?: number | null } | null };
    error?: unknown;
  }>;
}

export interface MinimalRealtimeAuthTarget {
  accessTokenValue?: string | null;
  accessToken?: string | null | (() => Promise<string | null>);
  setAuth?: (token?: string | null) => Promise<void> | void;
}

let inflightRefresh: Promise<string | null> | null = null;

/** Decode a JWT's `exp` claim (in milliseconds) without logging or throwing. */
export function decodeJwtExpMs(token: string | null | undefined): number | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const json = typeof globalThis.atob === 'function' ? globalThis.atob(padded) : null;
    if (!json) return null;
    const payload = JSON.parse(json) as { exp?: unknown };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp) && payload.exp > 0) {
      return payload.exp * 1_000;
    }
    return null;
  } catch {
    return null;
  }
}

/** True when `token` is a real JWT whose `exp` is already past or within `marginMs`. */
export function isJwtExpiringSoon(
  token: string | null | undefined,
  nowMs: number = Date.now(),
  marginMs: number = REALTIME_JWT_EXPIRY_MARGIN_MS
): boolean {
  const expMs = decodeJwtExpMs(token);
  if (expMs === null) return false;
  return expMs - nowMs < marginMs;
}

function readCurrentRealtimeTokenSync(
  realtime: MinimalRealtimeAuthTarget | null | undefined
): string | null {
  if (!realtime || typeof realtime !== 'object') return null;
  if (typeof realtime.accessTokenValue === 'string' && realtime.accessTokenValue) {
    return realtime.accessTokenValue;
  }
  if (typeof realtime.accessToken === 'string' && realtime.accessToken) {
    return realtime.accessToken;
  }
  return null;
}

async function runSingleFlightRefresh(auth: MinimalAuthSessionClient): Promise<string | null> {
  if (inflightRefresh) return inflightRefresh;
  if (typeof auth.refreshSession !== 'function') return null;

  inflightRefresh = (async () => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), REALTIME_JWT_REFRESH_TIMEOUT_MS);
      });
      const refreshed = await Promise.race([auth.refreshSession!(), timeout]);
      const nextToken = refreshed?.data?.session?.access_token ?? null;
      return typeof nextToken === 'string' && nextToken ? nextToken : null;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

/**
 * Synchronously checks whether `realtime` currently holds an expiring JWT; only
 * when true does it return a Promise that refreshes and applies the new token.
 * Returning `null` when no synchronous refresh is needed keeps normal joins free
 * of extra microtask ticks.
 */
export function refreshExpiringRealtimeJwtIfNeeded(
  auth: MinimalAuthSessionClient | null | undefined,
  realtime: MinimalRealtimeAuthTarget | null | undefined,
  signal?: AbortSignal,
  nowMs: number = Date.now()
): Promise<boolean> | null {
  if (!auth || !realtime || typeof auth.refreshSession !== 'function') return null;
  if (signal?.aborted) return null;
  const currentToken = readCurrentRealtimeTokenSync(realtime);
  if (!isJwtExpiringSoon(currentToken, nowMs)) return null;

  return (async () => {
    const freshToken = await runSingleFlightRefresh(auth);
    if (!freshToken || signal?.aborted) return false;
    if (typeof realtime.setAuth === 'function') {
      await realtime.setAuth(freshToken);
    }
    return true;
  })();
}

/**
 * Async post-wake check (used on resume events where inspecting `auth.getSession()`
 * is also desirable when `realtime.accessTokenValue` was not yet populated).
 */
export async function ensureFreshRealtimeJwtOnWake(
  auth: MinimalAuthSessionClient | null | undefined,
  realtime: MinimalRealtimeAuthTarget | null | undefined,
  nowMs: number = Date.now()
): Promise<boolean> {
  if (!auth || !realtime || typeof auth.refreshSession !== 'function') return false;
  let token = readCurrentRealtimeTokenSync(realtime);
  if (!token && typeof auth.getSession === 'function') {
    try {
      const { data } = await auth.getSession();
      token = data?.session?.access_token ?? null;
    } catch {
      token = null;
    }
  }
  if (!isJwtExpiringSoon(token, nowMs)) return false;
  const freshToken = await runSingleFlightRefresh(auth);
  if (!freshToken) return false;
  if (typeof realtime.setAuth === 'function') {
    await realtime.setAuth(freshToken);
  }
  return true;
}

export function __resetRealtimeAuthFreshnessForTests(): void {
  inflightRefresh = null;
}
