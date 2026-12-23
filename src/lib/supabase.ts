/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CLUB ENGINE — Supabase Client Configuration
 * ═══════════════════════════════════════════════════════════════════════════════
 * Connects to PokerIQ-Production (kuklfnapbkmacvwxktbh)
 *
 * Phase 2 (2026-05-18): Removed subscribeToTable(). Game state rides the
 * Hetzner engine WebSocket. 2026-08-22: Supabase Realtime is STILL used for
 * table presence, chat, reactions and throwables (TableWebSocket/RoomService)
 * — eventsPerSecond must stay a real limit (see below), not 0.
 */

import { createClient } from '@supabase/supabase-js';
import { readLocalSession as readLocalSessionShared, AUTH_STORAGE_KEY } from './authUtils';
import { reportError } from '../utils/errorReporter';
import { IS_NATIVE_BUILD } from './appBase';
import { realtimeAdmission, REALTIME_REFUSAL_COOLDOWN_MS } from './realtimeAdmission';
import type { RealtimeLivenessClient } from './realtimeLiveness';
import { fetchAuthWithDeadline } from './authFetchDeadline';

// Environment validation - follows VITE_ prefix law (trimmed so trailing
// env-var newlines never poison `new WebSocket(...)` with an invalid URL).
const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();

// SECURITY: No hardcoded fallback credentials — env vars are required
if (!supabaseUrl || !supabaseAnonKey) {
  reportError(
    new Error(
      '[Supabase] VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set in environment variables. ' +
        'Check your .env file.'
    ),
    'supabase.Supabase_VITE_SUPABASE_URL_and_VITE_SUPA'
  );
}

/**
 * The transport every non-auth request goes out on: one send, then the
 * PostgREST pre-execution 503 retry (2026-08-31, see below). Named so the
 * Diamond Spins deadline can wrap the WHOLE exchange — retries included —
 * rather than one attempt inside it.
 *
 * 2026-08-31: retry 503s PostgREST emits BEFORE executing the request
 * (PGRST001/002/003 — connection/schema-cache/pool). During a schema-cache
 * reload these otherwise fail live seating and dealing. Safe for POSTs: the
 * statement was never run. The retry loop lives in src/lib/pgrstRetryFetch.ts
 * and is dynamically imported on the FIRST retryable 503, so the entry bundle
 * only pays for this shim (Track Bundle Size sits within ~1kB of its 320kB
 * budget).
 */
export const WAKE_GET_RETRY_WINDOW_MS = 5_000;
export const WAKE_GET_RETRY_DELAY_MS = 300;
export const REALTIME_DEGRADED_COOLDOWN_MS = REALTIME_REFUSAL_COOLDOWN_MS;

let lastForegroundWakeAt = 0;

/**
 * Record a foreground wake or connectivity restore instant so idempotent
 * GET/HEAD reads returning from iOS Safari / mobile background sleep get one
 * bounded 300ms retry when a stale keep-alive socket throws `TypeError: Load failed`.
 * Non-idempotent writes (POST/PATCH/PUT/DELETE and `/rest/v1/rpc/`) are NEVER retried.
 */
export function noteSupabaseForegroundWake(now = Date.now()): void {
  lastForegroundWakeAt = now;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', () => noteSupabaseForegroundWake());
  window.addEventListener('pageshow', () => noteSupabaseForegroundWake());
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') noteSupabaseForegroundWake();
  });
}

function isIdempotentRestRead(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  requestUrl: string
): boolean {
  const rawMethod =
    init?.method ??
    (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
  const method = String(rawMethod || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  // Never treat an RPC route as an idempotent GET retry candidate.
  if (/\/rest\/v1\/rpc\//.test(requestUrl)) return false;
  return true;
}

function isWakeNetworkTypeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if ((err as { name?: string }).name === 'AbortError') return false;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message : '';
  return /Load failed|Failed to fetch|NetworkError when attempting to fetch resource/i.test(msg);
}

export async function sendRest(
  input: RequestInfo | URL,
  init?: RequestInit,
  stepUp = true
): Promise<Response> {
  const requestUrl =
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let resp: Response;
  try {
    resp = await globalThis.fetch(input, init);
  } catch (err) {
    const now = Date.now();
    const withinWakeWindow =
      lastForegroundWakeAt > 0 &&
      now >= lastForegroundWakeAt &&
      now - lastForegroundWakeAt <= WAKE_GET_RETRY_WINDOW_MS;
    if (
      withinWakeWindow &&
      !init?.signal?.aborted &&
      isIdempotentRestRead(input, init, requestUrl) &&
      isWakeNetworkTypeError(err)
    ) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, WAKE_GET_RETRY_DELAY_MS);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
      if (init?.signal?.aborted) throw err;
      resp = await globalThis.fetch(input, init);
    } else {
      throw err;
    }
  }
  // A door that refused a signed-out session (SQLSTATE 28000, answered 403)
  // hands the page to lib/sessionRevoked; the caller still gets this response.
  if (resp.status === 403 || resp.status === 401) {
    void import('./deadSessionRefusal')
      .then((m) => m.watchForDeadSessionRefusal(resp))
      .catch(() => {});
  }
  // A staff door that asks for the second factor (SQLSTATE P0428, migration
  // 20261211030036) opens the code prompt and, once the session is aal2,
  // sends the same request again exactly once (stepUp=false on that send).
  // Lazy: nothing of it is in the entry bundle. lib/secondFactor/stepUpFetch.ts.
  if (stepUp && resp.status >= 400 && resp.status < 500 && /\/rest\/v1\/rpc\//.test(requestUrl)) {
    const { stepUpWhenAsked } = await import('./secondFactor/stepUpFetch');
    return stepUpWhenAsked(input, init, resp, (i, n) => sendRest(i, n, false));
  }
  if (resp.status !== 503) return resp;
  let code: unknown;
  try {
    code = (await resp.clone().json())?.code;
  } catch {
    return resp; // non-JSON 503 (gateway/maintenance) — not ours to retry
  }
  if (code !== 'PGRST001' && code !== 'PGRST002' && code !== 'PGRST003') return resp;
  const { retryPgrst503 } = await import('./pgrstRetryFetch');
  return retryPgrst503(input, init, resp);
}

/**
 * Diamond Spins' own RPC families: the wheel, the four bonus games and the
 * diamond readouts those pages draw. A page there waits on one of these calls
 * for the thing the player just did, so a request that never answers freezes
 * the round it belongs to — src/lib/diamondSpinsRpcDeadline.ts gives those
 * calls a budget and that file carries the reasoning. Everything else keeps
 * the unbounded transport, deliberately: see its SCOPE note.
 */
const DIAMOND_SPINS_RPC = /\/rest\/v1\/rpc\/fn_(?:wheel|diamond|crash|plinko|choice|shared_bonus)_/;

// Create the Supabase client.
// CRITICAL: storageKey MUST match Hub's 'smarter-poker-auth' for same-origin SSO.
// eventsPerSecond — the CLIENT->SERVER message rate limit the Realtime server
// enforces from the connection URL. See the note on the value below.
export const supabase = createClient(supabaseUrl || '', supabaseAnonKey || '', {
  auth: {
    // ════════════════════════════════════════════════════════════════════════
    // autoRefreshToken IS THE ONE AND ONLY REFRESHER IN THIS APP.
    // ════════════════════════════════════════════════════════════════════════
    // Do not add a setInterval refresher, a visibilitychange refresher, or a
    // hand-rolled POST to /auth/v1/token beside it. Supabase refresh tokens
    // ROTATE: the old token dies the moment a refresh succeeds, so a second
    // refresher holding the previous value gets
    //   "Invalid Refresh Token: Refresh Token Not Found"
    // and the SDK treats that as a dead session. See the block removed from
    // the bottom of this file on 2026-09-01.
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
    storageKey: 'smarter-poker-auth', // MUST match Hub for SSO
    flowType: 'implicit', // Avoids PKCE lock contention
    // ════════════════════════════════════════════════════════════════════════
    // NO `lock` OVERRIDE HERE — THE DEFAULT navigator.locks IMPLEMENTATION IS
    // LOad-BEARING. (2026-09-01)
    // ════════════════════════════════════════════════════════════════════════
    // This slot used to hold
    //     lock: (async (_name, _acquireTimeout, fn) => fn()) as any,
    // i.e. "run the critical section immediately, acquire nothing", added to
    // dodge a suspected getSession() deadlock.
    //
    // That override is what let the Hub and Club Arena clobber each other's
    // rotating refresh token. Both deployments are served from the same origin
    // and share the storageKey above, so the SDK's Web Lock is the ONLY thing
    // serialising their refreshes. With the lock stubbed out, two clients could
    // read the same refresh_token and POST it concurrently: whichever landed
    // second presented an already-rotated token and got
    //   "Invalid Refresh Token: Refresh Token Not Found",
    // and a half-written session in the shared key produced
    //   "crypto: refresh token length is not valid".
    // The resulting signOut() removed the shared key, whose `storage` event
    // then bounced every other open tab to /auth/login?redirect= .
    //
    // If a lock-related hang is ever observed again, fix it with a timeout on
    // the acquisition — never by disabling cross-tab serialisation while two
    // apps share one storage key.
  },
  global: {
    fetch: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith(`${supabaseUrl?.replace(/\/+$/, '')}/auth/v1/`)) {
        // A timed-out socket waiter does not release auth-js's lock. Bound
        // the actual auth network/body operation, preserving the SDK as the
        // only refresher and its retryable-error session retention.
        // Load the deadline with this client, before any session lock is held.
        // A lazy helper download here would itself be an unbounded lock wait.
        return fetchAuthWithDeadline(input, init);
      }
      // A Diamond Spins page has no second wait to fall back on: the send it
      // is holding IS the round. Give those calls a deadline, so a socket
      // that never answers becomes the lost answer every one of those pages
      // already recovers from.
      if (DIAMOND_SPINS_RPC.test(url)) {
        const { fetchDiamondSpinsRpc } = await import('./diamondSpinsRpcDeadline');
        return fetchDiamondSpinsRpc(input, init, sendRest);
      }
      return sendRest(input, init);
    },
  },
  realtime: {
    transport: realtimeAdmission.transport,
    // A DEAD SOCKET IS FOUND IN SECONDS (2026-11-05, see realtimeLiveness.ts):
    // the heartbeat runs in a Web Worker the browser does not throttle with
    // the page's timers, at half the SDK default interval.
    // Equal to REALTIME_HEARTBEAT_MS (kept literal so the liveness module stays
    // out of the entry chunk; tests/unit/realtimeLiveness.test.ts holds them equal).
    heartbeatIntervalMs: 12_000,
    worker: typeof Worker !== 'undefined',
    params: {
      // 2026-08-22: was 0 ("Realtime is no longer used") — but that was never
      // true: TablePage still mounts a Supabase channel per table for
      // presence, chat, reactions and throwables, and eventsPerSecond is the
      // CLIENT->SERVER rate limit the Realtime server enforces from the
      // connection URL. At 0, every channel.track() and channel.send() was
      // refused server-side — presence/chat/reactions silently did nothing
      // and refused sends drove CHANNEL_ERROR reconnect loops. 10/s is ample
      // for presence + chat and still bounds abuse.
      eventsPerSecond: 10,
    },
  },
});

/**
 * A REQUEST'S BEARER TOKEN DOES NOT WAIT ON THE CROSS-TAB SIGN-IN LOCK
 * (2026-11-24, GRANDmasterFLUSH "This Surface Could Not Load").
 *
 * supabase-js asks `auth.getSession()` for the token of EVERY REST, RPC,
 * storage, function and Realtime call, and getSession() takes the exclusive
 * Web Lock `lock:smarter-poker-auth`. Every smarter.poker tab shares that
 * lock (the Hub and Club Arena use one storage key). When another tab holds
 * it past the SDK's 10 s acquire budget, the lock request aborts with
 * "AbortError: signal is aborted without reason" and the read fails BEFORE it
 * is sent. A player with a valid 7-day token then lost every read in the tab
 * at once, and the club route turned the failed membership read into "Club
 * Access Could Not Be Verified" while the network was fine.
 *
 * Reading a token that is still valid needs no lock: the lock serialises the
 * ROTATING REFRESH TOKEN, and the access token in storage is a signed JWT the
 * server checks on its own. So a stored token with real validity left goes
 * straight on the request. Only a missing or nearly expired token goes
 * through getSession(), which refreshes under the lock exactly as before.
 * autoRefreshToken stays the one refresher (see above); nothing here writes
 * the session or calls /auth/v1/token.
 *
 * supabase-js consults `accessToken` before getSession() (SupabaseClient
 * #_getAccessToken). Assigned after construction, it leaves `supabase.auth`
 * fully intact. tests/unit/supabaseRequestToken.test.ts holds this contract.
 */
export const REQUEST_TOKEN_MARGIN_MS = 90_000;

let explicitlySignedOut = false;
let signedOutAccessToken: string | null = null;

/**
 * Immediately strip any authenticated JWT from the Realtime WebSocket and tear
 * down active user channels. Used both on SIGNED_OUT auth transitions and on
 * forced local clearUser() when a network signOut() fails.
 */
export function markRealtimeSignedOut(): void {
  signedOutAccessToken = readLocalSessionShared()?.accessToken ?? null;
  explicitlySignedOut = true;
  try {
    if (typeof supabase.realtime?.setAuth === 'function') {
      void Promise.resolve(supabase.realtime.setAuth(null)).catch(() => {});
    }
  } catch {
    /* best-effort realtime token clear */
  }
  try {
    if (typeof supabase.removeAllChannels === 'function') {
      void Promise.resolve(supabase.removeAllChannels()).catch(() => {});
    }
  } catch {
    /* best-effort channel teardown */
  }
}

export async function requestAccessToken(): Promise<string> {
  const stored = readLocalSessionShared();
  if (explicitlySignedOut) {
    // Refuse the signed-out account's lingering JWT (e.g., after a network-failed
    // signOut() where localStorage still holds the prior 7-day token). Only a
    // genuinely different valid token or an explicit SIGNED_IN / TOKEN_REFRESHED
    // transition may leave signed-out mode.
    const isFreshNewToken =
      Boolean(stored?.accessToken) &&
      stored!.accessToken !== signedOutAccessToken &&
      Boolean(stored!.expiresAt) &&
      stored!.expiresAt! - Date.now() > REQUEST_TOKEN_MARGIN_MS;
    if (!isFreshNewToken) {
      return supabaseAnonKey ?? '';
    }
    explicitlySignedOut = false;
    signedOutAccessToken = null;
    return stored!.accessToken;
  }
  if (stored?.expiresAt && stored.expiresAt - Date.now() > REQUEST_TOKEN_MARGIN_MS) {
    return stored.accessToken;
  }
  const { data, error } = await supabase.auth.getSession();
  // Same fallback as supabase-js's own token getter: no session means the
  // anon key. A failed read is reported so it is never mistaken for signed out.
  if (error) reportError(error, 'supabase.requestAccessToken_session_read_failed');
  return data.session?.access_token ?? supabaseAnonKey ?? '';
}

// Defense-in-depth (2026-11-27; hardened 2026-11-28 to full parity with World
// Hub #3146): a refused or missing WebSocket constructor inside realtime-js
// must never throw synchronously out of a React effect, must never spin in an
// infinite reconnect loop, must wrap each channel idempotently, and must never
// throw or reject unhandled during unsubscribe()/removeChannel()/removeAllChannels().
{
  const HARDENED_CHANNEL = Symbol.for('clubArena.supabaseChannelHardened');
  type TimerOwner = { reset?: () => void };
  type HardenedRealtime = {
    connect?: (...a: unknown[]) => unknown;
    reconnectTimer?: TimerOwner;
    socketAdapter?: { socket?: { reconnectTimer?: TimerOwner } };
    channels?: Array<{ rejoinTimer?: TimerOwner; channel?: { rejoinTimer?: TimerOwner } }>;
  };

  const rt = supabase.realtime as unknown as HardenedRealtime | undefined;
  let degradedError: Error | null = null;
  let degradedAt = 0;

  const clearDegraded = () => {
    if (!degradedError && !realtimeAdmission.getRefusedError()) return;
    degradedError = null;
    degradedAt = 0;
    realtimeAdmission.clearRefusal();
  };

  const getActiveDegradedError = (): Error | null => {
    if (!degradedError) return null;
    if (degradedAt > 0 && Date.now() - degradedAt >= REALTIME_DEGRADED_COOLDOWN_MS) {
      clearDegraded();
      return null;
    }
    return degradedError;
  };

  const stopReconnectTimers = () => {
    if (!rt || typeof rt !== 'object') return;
    try {
      rt.reconnectTimer?.reset?.();
    } catch {
      /* best-effort timer reset */
    }
    try {
      rt.socketAdapter?.socket?.reconnectTimer?.reset?.();
    } catch {
      /* best-effort nested PhoenixSocket timer reset */
    }
    try {
      if (Array.isArray(rt.channels)) {
        for (const ch of rt.channels) {
          ch?.rejoinTimer?.reset?.();
          ch?.channel?.rejoinTimer?.reset?.();
        }
      }
    } catch {
      /* best-effort channel rejoin timer reset */
    }
  };

  const markDegraded = (err: unknown) => {
    degradedError = err instanceof Error ? err : new Error(String(err));
    degradedAt = Date.now();
    stopReconnectTimers();
    // Run again after RefusedWebSocket's microtask onclose fires so PhoenixSocket
    // cannot arm reconnectTimer on the closed facade.
    queueMicrotask(() => {
      queueMicrotask(() => {
        stopReconnectTimers();
      });
    });
  };

  realtimeAdmission.onRefusal(markDegraded);
  realtimeAdmission.onRecovery(() => {
    degradedError = null;
    degradedAt = 0;
  });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', clearDegraded);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') clearDegraded();
    });
  }

  if (rt && typeof rt.connect === 'function') {
    const origConnect = rt.connect.bind(rt);
    rt.connect = (...args: unknown[]) => {
      if (getActiveDegradedError()) {
        stopReconnectTimers();
        return undefined;
      }
      try {
        return origConnect(...args);
      } catch (err) {
        console.warn(
          '[Realtime] connect() refused; degrading live updates cleanly:',
          err instanceof Error ? err.message : String(err)
        );
        markDegraded(err);
        return undefined;
      }
    };
  }

  const origChannel = supabase.channel.bind(supabase);
  (supabase as unknown as { channel: typeof supabase.channel }).channel = ((
    ...args: Parameters<typeof supabase.channel>
  ) => {
    const ch = origChannel(...args);
    const tagged = ch as unknown as Record<symbol, unknown>;
    if (!ch || typeof ch !== 'object' || tagged[HARDENED_CHANNEL]) return ch;

    const origSubscribe = ch.subscribe.bind(ch);
    ch.subscribe = ((callback?: Parameters<typeof ch.subscribe>[0], timeout?: number) => {
      const activeDegraded = getActiveDegradedError();
      if (activeDegraded) {
        const err = activeDegraded;
        if (typeof callback === 'function') {
          queueMicrotask(() => {
            try {
              callback('CHANNEL_ERROR' as never, err);
            } catch {
              /* ignore degraded callback error */
            }
          });
        }
        return ch;
      }
      try {
        return origSubscribe(callback, timeout);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        markDegraded(error);
        if (typeof callback === 'function') {
          queueMicrotask(() => {
            try {
              callback('CHANNEL_ERROR' as never, error);
            } catch {
              /* ignore degraded callback error */
            }
          });
        }
        return ch;
      }
    }) as typeof ch.subscribe;

    if (typeof ch.unsubscribe === 'function') {
      const origUnsubscribe = ch.unsubscribe.bind(ch);
      ch.unsubscribe = ((...unsubArgs: Parameters<typeof ch.unsubscribe>) => {
        try {
          const res = origUnsubscribe(...unsubArgs);
          if (res && typeof (res as Promise<unknown>).catch === 'function') {
            return (res as Promise<'ok' | 'timed out' | 'error'>).catch(() => 'ok' as const);
          }
          return res;
        } catch {
          return Promise.resolve('ok' as const);
        }
      }) as typeof ch.unsubscribe;
    }

    Object.defineProperty(ch, HARDENED_CHANNEL, { value: true, enumerable: false });
    return ch;
  }) as typeof supabase.channel;

  if (typeof supabase.removeChannel === 'function') {
    const origRemoveChannel = supabase.removeChannel.bind(supabase);
    (supabase as unknown as { removeChannel: typeof supabase.removeChannel }).removeChannel = ((
      channel: Parameters<typeof supabase.removeChannel>[0]
    ) => {
      if (!channel) return Promise.resolve('ok' as const);
      try {
        const res = origRemoveChannel(channel);
        if (res && typeof res.catch === 'function') {
          return res.catch(() => 'ok' as const);
        }
        return res;
      } catch {
        return Promise.resolve('ok' as const);
      }
    }) as typeof supabase.removeChannel;
  }

  if (typeof supabase.removeAllChannels === 'function') {
    const origRemoveAllChannels = supabase.removeAllChannels.bind(supabase);
    (
      supabase as unknown as { removeAllChannels: typeof supabase.removeAllChannels }
    ).removeAllChannels = (() => {
      try {
        const res = origRemoveAllChannels();
        if (res && typeof res.catch === 'function') {
          return res.catch(() => []);
        }
        return res;
      } catch {
        return Promise.resolve([]);
      }
    }) as typeof supabase.removeAllChannels;
  }
}

(supabase as unknown as { accessToken?: () => Promise<string> }).accessToken = requestAccessToken;
(supabase as unknown as { __markRealtimeSignedOut?: () => void }).__markRealtimeSignedOut =
  markRealtimeSignedOut;

// Bridge auth lifecycle to Realtime in callback mode (no-arg setAuth()) so:
//  1. Cold-boot returning SSO sessions authenticate Realtime on INITIAL_SESSION
//     before raw .subscribe() channels join (preventing silent anon RLS drops).
//  2. _manuallySetToken stays false after SIGNED_IN / TOKEN_REFRESHED so
//     heartbeats and reconnects keep reading rotated cross-tab tokens via
//     requestAccessToken().
//  3. SIGNED_OUT immediately clears the Realtime JWT without contending on
//     lock:smarter-poker-auth.
if (typeof window !== 'undefined' && typeof supabase.auth?.onAuthStateChange === 'function') {
  try {
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        markRealtimeSignedOut();
        return;
      }
      if (
        (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') &&
        session?.access_token
      ) {
        if (
          explicitlySignedOut &&
          signedOutAccessToken &&
          session.access_token === signedOutAccessToken
        ) {
          return;
        }
        explicitlySignedOut = false;
        signedOutAccessToken = null;
        if (typeof supabase.realtime?.setAuth === 'function') {
          void Promise.resolve(supabase.realtime.setAuth()).catch(() => {});
        }
      }
    });
    const initialStored = readLocalSessionShared();
    if (
      initialStored?.accessToken &&
      initialStored.expiresAt &&
      initialStored.expiresAt - Date.now() > REQUEST_TOKEN_MARGIN_MS &&
      typeof supabase.realtime?.setAuth === 'function'
    ) {
      void Promise.resolve(supabase.realtime.setAuth()).catch(() => {});
    }
  } catch {
    /* ignore in restricted environments */
  }
}

// The page coming back (shown, online, restored, focused) probes the socket at
// once instead of waiting up to two heartbeats to notice it died while frozen.
// Loaded lazily: nothing here is needed before first paint.
if (typeof window !== 'undefined') {
  void import('./realtimeLiveness')
    .then(({ installRealtimeLiveness }) =>
      installRealtimeLiveness(supabase.realtime as unknown as RealtimeLivenessClient)
    )
    .catch((err) => reportError(err, 'Supabase.realtime_liveness_load_failed'));
}

/**
 * Fast auth resolver — tries local session FIRST (instant), then getUser() as background refresh.
 * Same-origin auth — shared Supabase session via localStorage.
 *
 * Previous approach called getUser() first (network call to Supabase Auth),
 * which timed out after 10s every time, making page loads 10+ seconds.
 * Now: getSession() is instant (reads localStorage), so we use that immediately.
 */
/**
 * 2026-09-01: the background `supabase.auth.getUser()` "nudge" that used to run
 * on the fast path below is GONE.
 *
 * It had already been throttled to one call a minute (it was firing 13 times
 * on a single tournament page load, up to 492ms each, every result discarded).
 * The throttle made it cheap; it did not make it correct. `getUser()` validates
 * the access token against GoTrue and, when that token is near expiry, drives
 * the SDK toward a refresh — a refresh the client performs anyway on its own
 * timer, because `autoRefreshToken: true` is set above.
 *
 * With the Web Lock restored, a nudge is not dangerous the way it was. It is
 * simply another caller poking a rotating refresh token for no benefit, on a
 * key shared with the Hub. `getSession()` on the line below already returns the
 * session from storage, and the SDK refreshes it on schedule. Nothing here
 * needs a network round-trip.
 */
export async function getAuthUser(timeoutMs = 5000) {
  // FAST PATH: getSession() reads from localStorage — instant, no network call
  try {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();
    if (session?.user) {
      // No background nudge here — autoRefreshToken is the single refresher.
      return { data: { user: session.user }, error: null };
    }
    if (sessionError) {
      console.warn('[getAuthUser] getSession() error:', sessionError.message);
    }
  } catch (err) {
    console.warn('[getAuthUser] getSession() threw:', err);
  }

  // SLOW PATH: No local session — try getUser() with timeout as last resort
  try {
    const userPromise = supabase.auth.getUser();
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`getUser timeout (${timeoutMs}ms)`)), timeoutMs)
    );
    return await Promise.race([userPromise, timeoutPromise]);
  } catch (err) {
    console.warn('[getAuthUser] getUser() also failed:', err);
    /**
     * `failed: true` distinguishes "THE READ BROKE" from "there is no user"
     * (Dan 2026-08-28 round 2).
     *
     * Both outcomes previously arrived as `{ data: { user: null } }`, and
     * callers cannot tell a signed-out visitor from a five-second timeout by
     * looking at a null. ClubHomePage acted on that null by navigating to
     * `/invite/:clubId` — so a slow network, on a client that had a perfectly
     * good session, threw a SEATED PLAYER off /table/* with no gesture at all,
     * taking the action bar and every running table's container with it.
     *
     * A missing user is a fact. A failed read is not evidence of anything, and
     * nothing destructive should be built on it. Existing callers reading only
     * `data` / `error` are unaffected.
     */
    return { data: { user: null }, error: err, failed: true as const };
  }
}

// Export type-safe database interface
export type SupabaseClient = typeof supabase;

// ══════════════════════════════════════════════════════════════════════════════
// SAME-ORIGIN SSO — Club Arena shares auth with Hub via localStorage
// ══════════════════════════════════════════════════════════════════════════════
// Since Club Arena is now served at smarter.poker/hub/club-arena (same origin),
// it automatically shares the 'smarter-poker-auth' localStorage key with the Hub.
// No postMessage or iframe handshake needed - just use the same storageKey above.
// NATIVE: skipped. No player ever signed in to the app under the old default
// key, and the reload below would restart the app for nothing.
if (typeof window !== 'undefined' && !IS_NATIVE_BUILD) {
  // ══════════════════════════════════════════════════════════════════════════
  // SESSION MIGRATION — Move sessions from old default key to shared key
  // ══════════════════════════════════════════════════════════════════════════
  // Users who logged in before the SSO update may have their session stored
  // under the default Supabase key. This migrates them to the shared key.
  const OLD_DEFAULT_KEY = 'sb-kuklfnapbkmacvwxktbh-auth-token';
  const NEW_SHARED_KEY = AUTH_STORAGE_KEY;
  const MIGRATION_FLAG = 'smarter_poker_auth_migration';

  try {
    const hasMigrated = localStorage.getItem(MIGRATION_FLAG);
    const hasNewSession = localStorage.getItem(NEW_SHARED_KEY);
    const hasOldSession = localStorage.getItem(OLD_DEFAULT_KEY);

    if (!hasMigrated && !hasNewSession && hasOldSession) {
      localStorage.setItem(NEW_SHARED_KEY, hasOldSession);
      localStorage.setItem(MIGRATION_FLAG, new Date().toISOString());
      // Reload to pick up the migrated session
      window.location.reload();
    } else if (!hasMigrated) {
      // Mark as checked even if no migration needed
      localStorage.setItem(MIGRATION_FLAG, new Date().toISOString());
    }
  } catch (e) {
    reportError(e, 'supabase.Migration_error');
  }

  // Session status logged by AntiGravityBoot — no duplicate getSession() here
  // (duplicate calls cause navigator.locks deadlock)

  // ══════════════════════════════════════════════════════════════════════════
  // REMOVED 2026-09-01 — "PROACTIVE TOKEN REFRESH" (setInterval + visibilitychange)
  // ══════════════════════════════════════════════════════════════════════════
  // A module-level `setInterval(..., 60_000)` used to live here. Every minute it
  // read the shared 'smarter-poker-auth' key, decoded the JWT expiry, and called
  // `supabase.auth.refreshSession()` when the token was within 5 minutes of
  // expiring (or already expired). A `visibilitychange` listener did the same on
  // tab focus, with a 10-minute window. On `invalid_grant` / `Invalid Refresh
  // Token` the expired branch then called `supabase.auth.signOut()` to "prevent
  // a zombie session".
  //
  // Every part of that was actively harmful:
  //
  //   * It duplicated `autoRefreshToken: true`, which is set on this very
  //     client. Refresh tokens ROTATE — the old value is invalidated the instant
  //     a refresh succeeds — so two refreshers sharing one token is not
  //     redundancy, it is a race. The loser presents a rotated token and gets
  //     "Invalid Refresh Token: Refresh Token Not Found".
  //
  //   * It ran at MODULE SCOPE, so it fired once per tab, in a page that shares
  //     its storageKey with the Hub — every open tab racing the same token.
  //
  //   * Its own error handler escalated the race into a logout: signOut()
  //     removes the shared key, and the resulting cross-tab `storage` event
  //     bounced EVERY open tab to /auth/login?redirect= . One transient refresh
  //     failure logged the user out everywhere.
  //
  // The stated justification — "autoRefreshToken can miss if the tab is
  // backgrounded" — is not a reason to add a second refresher. The SDK reconciles
  // on visibility change itself, and a token that did expire while backgrounded
  // is refreshed on the next call through the (locked, serialised) SDK path.
  //
  // DO NOT REINSTATE. If session expiry is ever suspected again, instrument the
  // SDK's own TOKEN_REFRESHED / SIGNED_OUT events via onAuthStateChange first —
  // do not add a competing refresher.
}
