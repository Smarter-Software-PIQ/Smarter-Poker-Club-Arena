/**
 * Pure helper functions for the engine WebSocket transport.
 * Kept in their own module so they can be unit-tested without pulling in
 * the full EngineWebSocketServer class (which at import-time initializes
 * Supabase and refuses to load without a service role key).
 */
import { bindToProcessRoot } from '../services/supabase/dataActorContext.js';

/**
 * Parse `/ws/table/:tableId` and reject anything else. Returns the tableId
 * lowercased, or null if the path is malformed / doesn't match the route.
 */
export function parseTableIdFromPath(pathname: string | undefined): string | null {
  if (!pathname) return null;
  const m =
    /^\/ws\/table\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i.exec(
      pathname
    );
  return m ? m[1].toLowerCase() : null;
}

/**
 * Extract the Bearer JWT from a Sec-WebSocket-Protocol header. Accepts
 * either a raw comma-separated string or the array-form some proxies pass.
 * Returns the token if it matches the three-segment JWT shape; null otherwise.
 */
export function extractBearerToken(
  rawProtocolHeader: string | string[] | undefined
): string | null {
  if (!rawProtocolHeader) return null;
  const joined = Array.isArray(rawProtocolHeader) ? rawProtocolHeader.join(',') : rawProtocolHeader;
  const parts = joined
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const bearerIdx = parts.findIndex((p) => p.toLowerCase() === 'bearer');
  if (bearerIdx === -1) return null;
  const next = parts[bearerIdx + 1];
  if (!next) return null;
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(next)) return null;
  return next;
}

// ─── Token verdicts: "no" is not one thing (2026-09-04) ──────────────────────
//
// THE OUTAGE. From 2026-09-03 20:45 UTC a World Hub cron signed in as Dan and
// then called a global signOut() every fifteen minutes, revoking every session
// he had. The engine's auth.getUser() got `session_not_found`, both upgrade
// handlers wrote a bare `HTTP/1.1 401` BEFORE the WebSocket handshake, and a
// browser reports a pre-handshake refusal as close code 1006 - the same code
// it uses for a dropped Wi-Fi link. EngineStateClient did the only thing 1006
// can mean and reconnected with the same dead token on its backoff ladder,
// forever. Twenty-two hours of "Reconnecting To The Table" while the lobby
// worked, because PostgREST checks signatures, not sessions.
//
// Two changes, both here so the table and channel servers cannot drift:
//
//   1. A verdict says WHY. A token GoTrue definitively rejects (revoked
//      session, bad signature, deleted user) is `denied: 'invalid'`; GoTrue
//      being unreachable or answering 5xx is `denied: 'unavailable'`. They
//      used to collapse into the same null and the same 401.
//   2. An invalid token is refused AFTER the handshake, with close code 4401
//      and a reason the browser can read. That is the code EngineStateClient
//      has handled as CLOSE_AUTH_FAILED since day one - the server simply
//      never sent it. 'unavailable' stays a pre-handshake 503: the client
//      sees 1006 and keeps retrying, which is exactly right for an auth
//      outage that is not the player's fault.

export type TokenDenial = { userId?: undefined; denied: 'invalid' | 'unavailable'; code: string };
export type TokenVerdict = { userId: string; denied?: undefined } | TokenDenial;

/**
 * The denial in a verdict, or null when the token is good. `null` from an
 * injected verifier (the pre-2026-09-04 contract) is an invalid token.
 */
export function tokenDenial(verdict: TokenVerdict | null | undefined): TokenDenial | null {
  if (!verdict) return { denied: 'invalid', code: 'invalid' };
  if (typeof verdict.userId === 'string' && verdict.userId) return null;
  const d = verdict as TokenDenial;
  return {
    denied: d.denied === 'unavailable' ? 'unavailable' : 'invalid',
    code: d.code || 'invalid',
  };
}

/**
 * GoTrue statuses that mean "this token will never work again": the session
 * row is gone (global sign-out, admin sign-out, password change), the
 * signature is wrong or the signing key was retired, or the user is deleted.
 * Anything else (0 = fetch failed, 429, 5xx) is a temporary inability to
 * check, and a temporary inability to check must never become a refusal.
 */
export function classifyGetUserError(
  err:
    | {
        status?: number;
        code?: string;
        message?: string;
      }
    | null
    | undefined
): { denied: 'invalid' | 'unavailable'; code: string } {
  const status = typeof err?.status === 'number' ? err.status : 0;
  const code = String(err?.code || '').trim() || (status ? `http_${status}` : 'unreachable');
  if (status === 400 || status === 401 || status === 403 || status === 404) {
    return { denied: 'invalid', code };
  }
  return { denied: 'unavailable', code };
}

/**
 * Close-frame reason for a refused upgrade. RFC 6455 caps the reason at 123
 * bytes and the client keys on the `auth:` prefix, so it is short and
 * mechanical: `auth:session_not_found`, `auth:bad_jwt`, `auth:user_not_found`.
 */
export function authRejectionReason(code: string): string {
  const safe = String(code || 'invalid')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .slice(0, 60);
  return `auth:${safe}`;
}

const JWT_SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/;

function decodeBase64UrlJsonObject(segment: string): Record<string, unknown> | null {
  if (!segment || !JWT_SEGMENT_PATTERN.test(segment)) return null;
  try {
    const decoded = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(decoded);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Compute a cache expiry timestamp (`expiresAt`) bounded by the JWT's numeric `exp`
 * claim (when `token` is a 3-segment base64url JSON JWT carrying a numeric `exp`).
 *
 * - Non-JWT opaque test tokens (without 3 base64url JSON segments) or JWTs without
 *   a numeric `exp` claim keep `nowMs + ttlMs`.
 * - If a numeric `exp` claim exists (`expMs = exp * 1000`), caps `expiresAt` at
 *   `Math.min(nowMs + ttlMs, expMs)` and returns `null` when `expMs <= nowMs` so
 *   already-expired JWTs are never cached.
 */
export function computeJwtBoundedCacheExpiry(
  token: string,
  nowMs: number,
  ttlMs: number
): number | null {
  const firstDot = token.indexOf('.');
  if (firstDot <= 0) return nowMs + ttlMs;
  const secondDot = token.indexOf('.', firstDot + 1);
  if (secondDot <= firstDot + 1 || secondDot >= token.length - 1) return nowMs + ttlMs;
  if (token.indexOf('.', secondDot + 1) !== -1) return nowMs + ttlMs;

  const headerSeg = token.slice(0, firstDot);
  const payloadSeg = token.slice(firstDot + 1, secondDot);
  const sigSeg = token.slice(secondDot + 1);
  if (!JWT_SEGMENT_PATTERN.test(sigSeg)) return nowMs + ttlMs;

  const headerObj = decodeBase64UrlJsonObject(headerSeg);
  if (!headerObj) return nowMs + ttlMs;
  const payloadObj = decodeBase64UrlJsonObject(payloadSeg);
  if (!payloadObj) return nowMs + ttlMs;

  const rawExp = payloadObj.exp;
  if (typeof rawExp === 'number' && Number.isFinite(rawExp)) {
    const expMs = rawExp * 1_000;
    if (expMs <= nowMs) return null;
    return Math.min(nowMs + ttlMs, expMs);
  }
  return nowMs + ttlMs;
}

export const WS_TOKEN_CACHE_TTL_MS = 30_000;
export const WS_TOKEN_CACHE_MAX_ENTRIES = 20_000;

interface WsCachedTokenEntry {
  readonly userId: string;
  readonly normalizedUserId: string;
  readonly expiresAt: number;
}

interface WsTokenCacheBucket {
  epoch: number;
  getUserRef: unknown;
  lastObservedSpyCalls: number;
  lastSeenNowMs: number;
  readonly cache: Map<string, WsCachedTokenEntry>;
  readonly tokensByUserId: Map<string, Set<string>>;
  readonly inFlight: Map<string, Promise<TokenVerdict>>;
}

const wsCacheByAuth = new WeakMap<object, WsTokenCacheBucket>();
const activeWsBuckets = new Set<WeakRef<WsTokenCacheBucket>>();
let globalWsCacheEpoch = 0;

function normalizeWsUserId(userId: string): string {
  return userId.trim().toLowerCase();
}

function getWsSpyCallCount(fn: unknown): number | null {
  if (typeof fn !== 'function') return null;
  const calls = (fn as { mock?: { calls?: unknown } }).mock?.calls;
  return Array.isArray(calls) ? calls.length : null;
}

function deleteBucketToken(bucket: WsTokenCacheBucket, token: string): void {
  const existing = bucket.cache.get(token);
  if (!existing) return;
  bucket.cache.delete(token);
  const set = bucket.tokensByUserId.get(existing.normalizedUserId);
  if (set) {
    set.delete(token);
    if (set.size === 0) bucket.tokensByUserId.delete(existing.normalizedUserId);
  }
}

function clearBucket(bucket: WsTokenCacheBucket, getUserRef: unknown): void {
  bucket.epoch = globalWsCacheEpoch;
  bucket.getUserRef = getUserRef;
  bucket.lastObservedSpyCalls = 0;
  bucket.cache.clear();
  bucket.tokensByUserId.clear();
  bucket.inFlight.clear();
}

function getWsBucketForAuth(auth: { getUser: unknown }, nowMs: number): WsTokenCacheBucket {
  const getUserRef = auth.getUser;
  const spyCalls = getWsSpyCallCount(getUserRef);
  let bucket = wsCacheByAuth.get(auth);
  if (!bucket) {
    bucket = {
      epoch: globalWsCacheEpoch,
      getUserRef,
      lastObservedSpyCalls: 0,
      lastSeenNowMs: nowMs,
      cache: new Map(),
      tokensByUserId: new Map(),
      inFlight: new Map(),
    };
    wsCacheByAuth.set(auth, bucket);
    activeWsBuckets.add(new WeakRef(bucket));
  } else if (
    bucket.epoch !== globalWsCacheEpoch ||
    bucket.getUserRef !== getUserRef ||
    (bucket.lastSeenNowMs > 0 && nowMs < bucket.lastSeenNowMs) ||
    (spyCalls !== null && bucket.lastObservedSpyCalls > 0 && spyCalls < bucket.lastObservedSpyCalls)
  ) {
    clearBucket(bucket, getUserRef);
  }
  bucket.lastSeenNowMs = nowMs;
  return bucket;
}

function storeBucketToken(
  bucket: WsTokenCacheBucket,
  token: string,
  userId: string,
  expiresAt: number,
  nowMs: number,
  maxEntries: number = WS_TOKEN_CACHE_MAX_ENTRIES
): void {
  deleteBucketToken(bucket, token);
  if (bucket.cache.size >= maxEntries) {
    for (const [k, entry] of bucket.cache) {
      if (entry.expiresAt <= nowMs) deleteBucketToken(bucket, k);
      if (bucket.cache.size < maxEntries) break;
    }
  }
  while (bucket.cache.size >= maxEntries) {
    const oldest = bucket.cache.keys().next().value;
    if (oldest === undefined) break;
    deleteBucketToken(bucket, oldest);
  }
  const normalizedUserId = normalizeWsUserId(userId);
  bucket.cache.set(token, { userId, normalizedUserId, expiresAt });
  if (normalizedUserId.length > 0) {
    let set = bucket.tokensByUserId.get(normalizedUserId);
    if (!set) {
      set = new Set<string>();
      bucket.tokensByUserId.set(normalizedUserId, set);
    }
    set.add(token);
  }
}

export function invalidateTokenCacheForUser(userId: string): void {
  if (typeof userId !== 'string') return;
  const normalized = normalizeWsUserId(userId);
  if (normalized.length === 0) return;
  for (const ref of Array.from(activeWsBuckets)) {
    const bucket = ref.deref();
    if (!bucket) {
      activeWsBuckets.delete(ref);
      continue;
    }
    const tokens = bucket.tokensByUserId.get(normalized);
    if (!tokens) continue;
    for (const tok of Array.from(tokens)) {
      bucket.cache.delete(tok);
    }
    bucket.tokensByUserId.delete(normalized);
  }
}

export function invalidateCachedSupabaseToken(auth: unknown, token: string): void {
  if (!token || typeof auth !== 'object' || auth === null) return;
  const bucket = wsCacheByAuth.get(auth);
  if (!bucket) return;
  deleteBucketToken(bucket, token);
}

export function clearTokenCache(): void {
  globalWsCacheEpoch += 1;
  for (const ref of Array.from(activeWsBuckets)) {
    const bucket = ref.deref();
    if (!bucket) {
      activeWsBuckets.delete(ref);
      continue;
    }
    clearBucket(bucket, bucket.getUserRef);
  }
}

export interface VerifySupabaseTokenOptions {
  readonly bypassCache?: boolean;
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly onCacheLookup?: (hit: boolean) => void;
  readonly onInvalidatedPreviousUser?: (previousUserId: string) => void;
}

/**
 * Verify a bearer JWT with Supabase and say why when it fails. `getUser` is a
 * network call to GoTrue that checks the SESSION, not just the signature -
 * which is the whole point: it is the one check that knows a revoked session
 * from a live one.
 *
 * Shares a process-root-bound 30s L1 cache (`MAX_ENTRIES = 20,000`, capped by
 * JWT `exp`, O(1) per-user revocation index) and single-flight coalescer scoped
 * by `(auth, auth.getUser)` so concurrent `/ws/multi` + `/ws/channel` upgrades
 * coalesce into a single GoTrue RPC while isolated test mocks never leak.
 */
export async function verifySupabaseToken(
  auth: {
    getUser: (jwt: string) => Promise<{
      data: { user: { id: string } | null } | null;
      error: { status?: number; code?: string; message?: string } | null;
    }>;
  },
  token: string,
  options?: VerifySupabaseTokenOptions
): Promise<TokenVerdict> {
  if (!token) return { denied: 'invalid', code: 'missing' };
  const nowMs = Date.now();
  const bucket = getWsBucketForAuth(auth, nowMs);
  const bypassCache = options?.bypassCache === true;

  const existingHit = bucket.cache.get(token);
  const previousUserId = existingHit?.userId;

  if (!bypassCache && existingHit) {
    if (existingHit.expiresAt > nowMs) {
      bucket.cache.delete(token);
      bucket.cache.set(token, existingHit);
      options?.onCacheLookup?.(true);
      return { userId: existingHit.userId };
    }
    deleteBucketToken(bucket, token);
  }

  options?.onCacheLookup?.(false);

  if (!bypassCache) {
    const existingFlight = bucket.inFlight.get(token);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const requestEpoch = bucket.epoch;
  const requestGetUserRef = bucket.getUserRef;

  const flightPromise: Promise<TokenVerdict> = (async (): Promise<TokenVerdict> => {
    try {
      const invokeAtRoot = bindToProcessRoot(() => auth.getUser(token));
      const pending = invokeAtRoot();
      const spyCallsAfterInvoke = getWsSpyCallCount(requestGetUserRef);
      if (spyCallsAfterInvoke !== null && spyCallsAfterInvoke > bucket.lastObservedSpyCalls) {
        bucket.lastObservedSpyCalls = spyCallsAfterInvoke;
      }
      const { data, error } = await pending;
      const latestSpyCalls = getWsSpyCallCount(requestGetUserRef);
      if (latestSpyCalls !== null && latestSpyCalls > bucket.lastObservedSpyCalls) {
        bucket.lastObservedSpyCalls = latestSpyCalls;
      }
      if (error) {
        const classified = classifyGetUserError(error);
        if (classified.denied === 'invalid') {
          deleteBucketToken(bucket, token);
        }
        return classified;
      }
      if (!data?.user?.id) {
        deleteBucketToken(bucket, token);
        return { denied: 'invalid', code: 'no_user' };
      }
      const completedAt = Date.now();
      const effectiveTtlMs = options?.ttlMs ?? WS_TOKEN_CACHE_TTL_MS;
      const effectiveMaxEntries = options?.maxEntries ?? WS_TOKEN_CACHE_MAX_ENTRIES;
      const expiresAt = computeJwtBoundedCacheExpiry(token, completedAt, effectiveTtlMs);
      if (
        expiresAt !== null &&
        expiresAt > completedAt &&
        bucket.epoch === requestEpoch &&
        globalWsCacheEpoch === requestEpoch &&
        bucket.getUserRef === requestGetUserRef
      ) {
        storeBucketToken(bucket, token, data.user.id, expiresAt, completedAt, effectiveMaxEntries);
      } else {
        deleteBucketToken(bucket, token);
      }
      return { userId: data.user.id };
    } catch (err) {
      return classifyGetUserError(err as { status?: number; code?: string });
    }
  })().finally(() => {
    if (bucket.inFlight.get(token) === flightPromise) {
      bucket.inFlight.delete(token);
    }
  });

  if (!bypassCache) {
    bucket.inFlight.set(token, flightPromise);
  }
  const verdict = await flightPromise;
  if (!verdict.userId && previousUserId && tokenDenial(verdict)?.denied === 'invalid') {
    options?.onInvalidatedPreviousUser?.(previousUserId);
  }
  return verdict;
}

// ─── The refusal counter: 22 hours of 401s and nothing paged ────────────────
//
// Every socket Dan opened was refused, four times an hour for a day, and no
// alert fired, because a refused upgrade was not a number anywhere. This
// counter is rendered by GameServer.getPrometheusMetrics() (the always-on
// exposition, not the ENGINE_METRICS-gated registry) and watched by
// EngineRefusingSessions in infra/monitoring/alert-rules.yml.
//
// Labels: path (table | multi | channel), denied (invalid | unavailable). The
// GoTrue code is deliberately NOT a label - it is bounded but it is noise for
// an alert; the close reason carries it to the one client that needs it.

const wsAuthRefusals = new Map<string, number>();

export function recordWsAuthRefusal(
  path: 'table' | 'multi' | 'channel',
  denied: 'invalid' | 'unavailable'
): void {
  const key = `${path}|${denied}`;
  wsAuthRefusals.set(key, (wsAuthRefusals.get(key) ?? 0) + 1);
}

/** Prometheus exposition lines for the refusal counter (always present, even at zero). */
export function wsAuthRefusalPrometheusLines(): string[] {
  const lines = [
    '# HELP poker_ws_auth_refused_total WebSocket upgrades refused for auth (label: path, denied). invalid = GoTrue rejected the session; unavailable = GoTrue could not be asked',
    '# TYPE poker_ws_auth_refused_total counter',
  ];
  for (const path of ['table', 'multi', 'channel'] as const) {
    for (const denied of ['invalid', 'unavailable'] as const) {
      lines.push(
        `poker_ws_auth_refused_total{path="${path}",denied="${denied}"} ${wsAuthRefusals.get(`${path}|${denied}`) ?? 0}`
      );
    }
  }
  return lines;
}

/** Test seam. */
export function _resetWsAuthRefusalsForTests(): void {
  wsAuthRefusals.clear();
  wsProtocolRefusals.clear();
  wsReauthCloses = 0;
  wsSocketCapRefusals = 0;
}

// ─── The protocol counter (Phase 4 audit, 2026-09-05) ───────────────────────
//
// The auth counter above exists because 22 hours of refusals were not a number
// anywhere. The protocol gate shipped with exactly that defect: it refuses a
// socket and records nothing, so the day `MIN_CLIENT_PROTOCOL` is raised, the
// wave of stale tabs being turned away would be invisible - and that wave is
// the ONE thing you want to watch on that day, because it tells you whether it
// is draining (tabs reloading, as designed) or flat (tabs reloading into the
// same refusal, which would be a loop).
//
// It should read zero forever until a floor is raised, and then spike and
// drain. One label, the socket it happened on.

const wsProtocolRefusals = new Map<string, number>();

export function recordWsProtocolRefusal(path: 'table' | 'multi' | 'channel'): void {
  wsProtocolRefusals.set(path, (wsProtocolRefusals.get(path) ?? 0) + 1);
}

// ─── Trust and limits (Phase 5, 2026-09-06) ────────────────────────────────
//
// Two more refusals that would otherwise happen in silence, counted for the
// same reason as the two above: a refusal nobody can see is how twenty-two
// hours went by.
//
//   reauth  - a live socket whose session GoTrue has since rejected. Should be
//             a trickle (a player signing out with a tab open); a step change
//             is a revocation loop, and a revocation loop is what 2026-09-03
//             was.
//   cap     - a socket refused for taking one account past MAX_SOCKETS_PER_USER.
//             Flat zero in normal play - a tab is ONE socket however many
//             tables it carries - so anything here is either abuse or a client
//             stuck in a connect loop, and both are worth seeing.

let wsReauthCloses = 0;
let wsSocketCapRefusals = 0;

export function recordWsReauthClose(): void {
  wsReauthCloses++;
}

export function recordWsSocketCapRefusal(): void {
  wsSocketCapRefusals++;
}

// ─── Renewing trust, for every socket (Phase 5 audit, 2026-09-06) ──────────
//
// Phase 5 gave the TABLE sockets a periodic re-check and a per-user cap, and
// gave the channel socket neither - the same "two of the three sockets"
// mistake Phase 4 wrote a paragraph warning about, made one phase later. The
// channel socket carries club presence, the lobby, hand replay and
// FINANCIAL_UPDATE: a revoked session went on receiving a player's wallet
// balance and ledger entries indefinitely.
//
// So the mechanism lives here, where both servers already share their auth
// vocabulary, and each one hands it its own connection map. One implementation,
// one set of rules, no chance of the two drifting.

/** The shape either server's connection state must expose to be re-checkable. */
export interface ReauthableConnection {
  /** The bearer this socket opened with. Empty means "cannot re-check". */
  token: string;
  /** Epoch ms of the next due re-check; staggered at connect. */
  nextReauthAt: number;
}

export interface ReauthSweepOptions<W, C extends ReauthableConnection> {
  now: number;
  connections: Map<W, C>;
  /** Which socket this is, for the refusal counter. */
  path: (conn: C) => 'table' | 'multi' | 'channel';
  verify: (token: string) => Promise<TokenVerdict | null>;
  /** Close a socket that GoTrue definitively rejected. */
  close: (ws: W, code: number, reason: string) => void;
  intervalMs: number;
  maxPerSweep: number;
  closeCode: number;
  /**
   * Review F4.8/F4.9 (2026-12-08): the session is still good, so re-ask what
   * that session may still watch. Same slot, same stagger, same cap: no second
   * timer. The callee follows the same rule as above: only a definitive "no"
   * ends a subscription, never "could not ask".
   */
  stillValid?: (ws: W, conn: C) => void;
}

/**
 * Re-ask GoTrue about live sockets, a few at a time.
 *
 * THE RULES, all three of which are the point rather than the detail:
 *
 *   - ONLY a definitive rejection closes. `unavailable` - GoTrue down, a 5xx,
 *     a timeout - is never a refusal, or a bad minute for auth signs every
 *     player out at once.
 *   - The next slot is claimed BEFORE the await, so a slow GoTrue cannot make
 *     one socket re-checked on every sweep until it answers.
 *   - A socket that vanished while we were asking is left alone.
 */
export function runReauthSweep<W, C extends ReauthableConnection>(
  opts: ReauthSweepOptions<W, C>
): void {
  let checked = 0;
  for (const [ws, conn] of opts.connections) {
    if (checked >= opts.maxPerSweep) break;
    if (opts.now < conn.nextReauthAt) continue;
    if (!conn.token) continue; // nothing to re-check (test fixtures)
    checked++;
    conn.nextReauthAt = opts.now + opts.intervalMs;
    void opts
      .verify(conn.token)
      .then((verdict) => {
        if (!opts.connections.has(ws)) return; // gone while we asked
        const denial = tokenDenial(verdict);
        if (!denial) {
          // Still signed in: renew what this socket is allowed to watch.
          try {
            opts.stillValid?.(ws, conn);
          } catch {
            /* an access re-check that throws is "could not ask", not a refusal */
          }
          return;
        }
        if (denial.denied !== 'invalid') return; // could not ask: not a refusal
        recordWsAuthRefusal(opts.path(conn), 'invalid');
        recordWsReauthClose();
        opts.close(ws, opts.closeCode, authRejectionReason(denial.code));
      })
      .catch(() => {
        /* an unreachable auth service is never a refusal */
      });
  }
}

/**
 * Bounded permessage-deflate options shared by EngineWebSocketServer and
 * ChannelWebSocketServer: skips small frames (<1024 B such as PING/PONG,
 * SUBSCRIBED, and typical single-action DELTAs) to avoid synchronous zlib
 * deflate CPU overhead per subscriber while compressing multi-KB SNAPSHOTs, and
 * disables context takeover so zlib windows are not retained per socket (~0
 * per-connection native heap growth).
 */
export const WS_PER_MESSAGE_DEFLATE = {
  threshold: 1024,
  serverNoContextTakeover: true,
  clientNoContextTakeover: true,
} as const;

/**
 * Scale the per-sweep re-auth budget proportionally with live socket count so
 * a large fleet still completes its re-auth cycle within `intervalMs` without
 * creating a thundering herd or letting revoked sessions lag for tens of
 * minutes behind a fixed 20-per-sweep cap.
 */
export function scaledReauthMaxPerSweep(
  connectionCount: number,
  intervalMs: number,
  heartbeatIntervalMs: number,
  baseMaxPerSweep: number
): number {
  const sweepsPerInterval = Math.max(1, Math.floor(intervalMs / Math.max(1, heartbeatIntervalMs)));
  return Math.max(baseMaxPerSweep, Math.ceil(Math.max(0, connectionCount) / sweepsPerInterval));
}

/**
 * `Map<W, C>` subclass with an O(1) secondary `Map<userId, Set<W>>` index so
 * `socketsHeldBy(this.connections, userId)` and per-user disconnect checks
 * never linearly scan all live sockets. Automatically stays consistent even if
 * callers mutate `set`/`delete`/`clear` directly.
 */
export class UserSocketMap<W, C extends { userId: string }> extends Map<W, C> {
  private readonly byUser = new Map<string, Set<W>>();

  private untrack(userId: string, ws: W): void {
    const held = this.byUser.get(userId);
    if (!held) return;
    held.delete(ws);
    if (held.size === 0) this.byUser.delete(userId);
  }

  override set(ws: W, conn: C): this {
    const prev = super.get(ws);
    if (prev && prev.userId !== conn.userId) {
      this.untrack(prev.userId, ws);
    }
    super.set(ws, conn);
    let held = this.byUser.get(conn.userId);
    if (!held) {
      held = new Set<W>();
      this.byUser.set(conn.userId, held);
    }
    held.add(ws);
    return this;
  }

  override delete(ws: W): boolean {
    const prev = super.get(ws);
    if (!prev) return false;
    this.untrack(prev.userId, ws);
    return super.delete(ws);
  }

  override clear(): void {
    this.byUser.clear();
    super.clear();
  }

  countForUser(userId: string): number {
    return this.byUser.get(userId)?.size ?? 0;
  }

  socketsForUser(userId: string): ReadonlySet<W> | undefined {
    return this.byUser.get(userId);
  }
}

/**
 * How many sockets one account already holds in this map.
 *
 * The caller refuses the ARRIVING socket when this reaches the cap - never
 * evicts an existing one, which may be carrying a hand, and which would hand a
 * client stuck in a connect loop a way to knock its own player off the felt.
 */
export function socketsHeldBy<W, C extends { userId: string }>(
  connections: Map<W, C>,
  userId: string
): number {
  if (connections instanceof UserSocketMap) {
    return connections.countForUser(userId);
  }
  let held = 0;
  for (const c of connections.values()) {
    if (c.userId === userId) held++;
  }
  return held;
}

/**
 * A re-auth deadline spread across the period rather than all on the hour.
 *
 * Sockets that connect in the same second would otherwise come due in the same
 * second one period later, forever - a self-organising thundering herd against
 * GoTrue, built by the mechanism meant to protect the platform.
 */
export function staggeredReauthAt(intervalMs: number): number {
  return Date.now() + Math.floor(Math.random() * intervalMs);
}

export function wsTrustLimitPrometheusLines(): string[] {
  return [
    '# HELP poker_ws_reauth_closed_total Live sockets closed because a periodic re-check found the session no longer valid. A trickle is normal (someone signed out with a tab open); a step change is a revocation loop',
    '# TYPE poker_ws_reauth_closed_total counter',
    `poker_ws_reauth_closed_total ${wsReauthCloses}`,
    '# HELP poker_ws_socket_cap_refused_total Sockets refused for taking one account past the per-user cap. Zero in normal play: one tab is one socket however many tables it carries',
    '# TYPE poker_ws_socket_cap_refused_total counter',
    `poker_ws_socket_cap_refused_total ${wsSocketCapRefusals}`,
  ];
}

/** Prometheus lines for the protocol counter (always present, even at zero). */
export function wsProtocolRefusalPrometheusLines(): string[] {
  const lines = [
    '# HELP poker_ws_protocol_refused_total WebSocket upgrades refused for speaking a protocol older than the engine serves (label: path). Zero until MIN_CLIENT_PROTOCOL is raised; then it should spike and drain as stale tabs fetch a new bundle',
    '# TYPE poker_ws_protocol_refused_total counter',
  ];
  for (const path of ['table', 'multi', 'channel'] as const) {
    lines.push(
      `poker_ws_protocol_refused_total{path="${path}"} ${wsProtocolRefusals.get(path) ?? 0}`
    );
  }
  return lines;
}

// ─── A refreshed token renews a live socket (2026-12-10) ────────────────────
//
// A socket keeps the bearer it opened with, and runReauthSweep re-asks GoTrue
// about THAT token every few minutes. GoTrue refuses an expired JWT as
// definitively as a revoked one, so once the access token outlives its `exp`
// the sweep closes the socket with 4401 and the client reconnects with the
// token it has since refreshed. With the seven-day tokens this project issues
// today that is a weekly blip on a long-lived tab; with the one-hour tokens a
// revoked session should get (a dashboard setting, not code), every player's
// table and channel socket would be dropped and rebuilt every hour, mid-hand.
//
// So the client sends `{ type: 'AUTH_RENEW', token }` whenever Supabase
// refreshes its session, and the socket adopts the new token for its
// re-checks. Rules:
//   - the token must verify with GoTrue NOW and name the SAME user: a live
//     socket never changes whose socket it is;
//   - anything else (a refusal, "could not ask", another user, garbage) is
//     ignored; the socket keeps its current token, so the sweep still closes
//     a dead session exactly as before. Renewal can only keep a live session
//     open, never open a door the sweep would close;
//   - one verification in flight per socket and at most one per
//     RENEW_MIN_INTERVAL_MS, so a client cannot turn this into a GoTrue flood.
// Older engines ignore unknown message types, so the client may send it first.

export const RENEW_MIN_INTERVAL_MS = 30_000;
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export interface RenewableConnection {
  userId: string;
  token: string;
  /** Epoch ms of the last accepted renewal attempt (0 = never). */
  lastRenewAt?: number;
  /** True while a renewal is being verified. */
  renewing?: boolean;
}

export type RenewOutcome = 'renewed' | 'ignored' | 'throttled';

export async function renewConnectionToken(
  conn: RenewableConnection,
  token: unknown,
  verify: (token: string) => Promise<TokenVerdict | null>,
  now: number = Date.now()
): Promise<RenewOutcome> {
  if (typeof token !== 'string' || token.length > 8192 || !JWT_SHAPE.test(token)) return 'ignored';
  if (token === conn.token) return 'ignored';
  if (conn.renewing || now - (conn.lastRenewAt ?? 0) < RENEW_MIN_INTERVAL_MS) return 'throttled';
  conn.renewing = true;
  conn.lastRenewAt = now;
  try {
    const verdict = await verify(token);
    if (tokenDenial(verdict)) return 'ignored';
    if (!verdict || !('userId' in verdict) || verdict.userId !== conn.userId) return 'ignored';
    conn.token = token;
    return 'renewed';
  } catch {
    return 'ignored';
  } finally {
    conn.renewing = false;
  }
}
