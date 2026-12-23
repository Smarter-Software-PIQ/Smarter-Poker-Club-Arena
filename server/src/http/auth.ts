/**
 * Supabase JWT authentication helper for HTTP requests.
 *
 * Extracted from `server/src/index.ts` in Phase U3.2 (2026-04-23) so all route
 * handlers under `server/src/handlers/*` can import it directly.
 * Behavior-preserving extraction — same cache semantics, same fallback order,
 * same background-refresh pattern.
 *
 * Auth performance fix (2026-04-14) — `supabase.auth.getUser(token)` is a network
 * round-trip to GoTrue that costs 2-4 seconds on every request. Heartbeats,
 * /action, /preaction etc. were ALL serialised behind that. The strategy is:
 *
 *   1. Fast path: in-memory cache with 60s TTL keyed on the exact token, so a
 *      token is verified against GoTrue at most once per 60s.
 *   2. Cache miss: full GoTrue verify (validates the signature) before we
 *      trust any claim. A short single-flight map coalesces concurrent
 *      requests carrying the same token so a burst (heartbeat + action + state)
 *      only triggers one verify.
 *
 * SECURITY FIX (2026-07-19) — the previous "local-decode fallback" trusted the
 * JWT's own `sub`/`exp` claims WITHOUT verifying the signature. A forged token
 * (`header.{"sub":"<victim>","exp":9999999999}.x`) was accepted on every
 * request (it never entered the cache, so it always took the unverified path),
 * allowing full account impersonation: reading opponents' hole cards via
 * GET /state, folding a victim's hand, cashing them out, or minting chips via
 * /addchips. The unsigned path is removed — a token is now only trusted after
 * GoTrue verifies its signature. The 60s cache keeps the common (repeat-token)
 * case a single network round-trip per minute; the single-flight map keeps a
 * concurrent burst to one round-trip.
 */

import type { IncomingMessage } from 'http';
import { supabase } from '../services/supabase.js';
import { bindToProcessRoot } from '../services/supabase/dataActorContext.js';
import * as PlayerSessionAccess from '../services/PlayerSessionAccess.js';

const callPlayerSessionVerdict = (userId: string, token: string) =>
  PlayerSessionAccess.playerSessionVerdict(userId, token);
function evictSessionVerdictCache(userId: string): void {
  if ('invalidatePlayerSessionVerdictCache' in PlayerSessionAccess) {
    PlayerSessionAccess.invalidatePlayerSessionVerdictCache(userId);
  }
}
import { noteRefusedCredential, requestAddress } from '../security/decoyCredentials.js';
import { failedTokenGuard } from './failedTokenGuard.js';
import { computeJwtBoundedCacheExpiry } from '../transport/wsHelpers.js';

const AUTH_CACHE_TTL_MS = 60_000; // 60s — tradeoff: faster response vs less-fresh revocation
export const AUTH_CACHE_MAX_ENTRIES = 10_000;
/**
 * How long a token this engine verified stays KNOWN after its cache entry ran out (2026-12-21). Known is not
 * trusted: the token is verified again exactly as before. It only means the failed-token guard
 * (failedTokenGuard.ts) never holds it back, so a seated player is not refused because somebody at the same
 * address is sending made-up tokens.
 */
const KNOWN_TOKEN_TTL_MS = 10 * 60_000;
interface HttpAuthCacheEntry {
  userId: string;
  normalizedUserId: string;
  expiresAt: number;
  knownUntil: number;
}
const authCache = new Map<string, HttpAuthCacheEntry>();
const tokensByUserId = new Map<string, Set<string>>();
// Coalesce concurrent verifications of the same token (single-flight).
const inFlight = new Map<string, Promise<TokenCheck>>();

function normalizeHttpAuthUserId(userId: string): string {
  return userId.trim().toLowerCase();
}

function deleteHttpAuthToken(token: string): void {
  const existing = authCache.get(token);
  if (!existing) return;
  authCache.delete(token);
  const set = tokensByUserId.get(existing.normalizedUserId);
  if (set) {
    set.delete(token);
    if (set.size === 0) tokensByUserId.delete(existing.normalizedUserId);
  }
}

function setHttpAuthToken(token: string, entry: HttpAuthCacheEntry): void {
  deleteHttpAuthToken(token);
  authCache.set(token, entry);
  if (entry.normalizedUserId.length > 0) {
    let set = tokensByUserId.get(entry.normalizedUserId);
    if (!set) {
      set = new Set<string>();
      tokensByUserId.set(entry.normalizedUserId, set);
    }
    set.add(token);
  }
}

function boundAuthCacheBeforeInsert(now: number): void {
  if (authCache.size < AUTH_CACHE_MAX_ENTRIES) return;
  for (const [key, entry] of authCache) {
    if (entry.knownUntil <= now) deleteHttpAuthToken(key);
    if (authCache.size < AUTH_CACHE_MAX_ENTRIES) return;
  }
  while (authCache.size >= AUTH_CACHE_MAX_ENTRIES) {
    const oldest = authCache.keys().next().value;
    if (oldest === undefined) break;
    deleteHttpAuthToken(oldest);
  }
}

export function invalidateHttpAuthCacheForUser(userId: string): void {
  if (typeof userId !== 'string') return;
  const normalized = normalizeHttpAuthUserId(userId);
  if (normalized.length === 0) return;
  const tokens = tokensByUserId.get(normalized);
  if (!tokens) return;
  for (const token of Array.from(tokens)) {
    authCache.delete(token);
  }
  tokensByUserId.delete(normalized);
}

export function clearHttpAuthCacheForTests(): void {
  authCache.clear();
  tokensByUserId.clear();
  inFlight.clear();
}

export function getHttpAuthCacheSizeForTests(): number {
  return authCache.size;
}

/** `refused`: GoTrue answered and said no. `unknown`: the check could not be made. */
type TokenCheck = { userId: string } | 'refused' | 'unknown';

async function verifyWithGoTrue(token: string): Promise<TokenCheck> {
  try {
    const { data, error } = await bindToProcessRoot(() => supabase.auth.getUser(token))();
    if (error) {
      // A 5xx, a 429 or an error with no status is an outage, not a verdict on the token.
      const status = (error as { status?: unknown }).status;
      const definite =
        typeof status === 'number' ? status >= 400 && status < 500 && status !== 429 : false;
      return definite ? 'refused' : 'unknown';
    }
    if (!data?.user?.id) return 'refused';
    const at = Date.now();
    deleteHttpAuthToken(token);
    const expiresAt = computeJwtBoundedCacheExpiry(token, at, AUTH_CACHE_TTL_MS);
    if (expiresAt !== null && expiresAt > at) {
      boundAuthCacheBeforeInsert(at);
      setHttpAuthToken(token, {
        userId: data.user.id,
        normalizedUserId: normalizeHttpAuthUserId(data.user.id),
        expiresAt,
        knownUntil: Math.max(expiresAt, at + KNOWN_TOKEN_TTL_MS),
      });
    }
    return { userId: data.user.id };
  } catch {
    return 'unknown';
  }
}

export async function authenticateRequest(
  req: IncomingMessage
): Promise<{ userId: string } | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;

  const token = authHeader.slice(7);
  if (!token) return null;

  // Fast path: cached, signature-verified result still fresh.
  const cached = authCache.get(token);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    const verdict = await callPlayerSessionVerdict(cached.userId, token);
    return verdict === 'alive' ? { userId: cached.userId } : null;
  }

  // Cache miss — always verify the signature via GoTrue before trusting any
  // claim. Single-flight so a concurrent burst only verifies once.
  const existing = inFlight.get(token);
  if (existing) {
    const identity = await existing;
    if (typeof identity === 'string') return null;
    return (await callPlayerSessionVerdict(identity.userId, token)) === 'alive' ? identity : null;
  }

  // An address past its cap of refused tokens for this minute gets the refusal without the round trip,
  // unless this engine verified this very token recently (failedTokenGuard.ts).
  const address = requestAddress(req);
  if (!(cached && cached.knownUntil > now) && failedTokenGuard.holdsBack(address)) {
    // Still looked up as a planted decoy: that is a local fingerprint, not a round trip.
    noteRefusedCredential(token, {
      route: req.url || 'unknown',
      address,
      userAgent: req.headers['user-agent'],
    });
    return null;
  }

  const p = verifyWithGoTrue(token).finally(() => {
    inFlight.delete(token);
  });
  inFlight.set(token, p);
  const check = await p;
  if (check === 'refused') {
    failedTokenGuard.noteRefusal(address);
    if (cached?.userId) {
      deleteHttpAuthToken(token);
      evictSessionVerdictCache(cached.userId);
    }
  }
  const identity = typeof check === 'string' ? null : check;
  if (!identity) {
    // A refused bearer may be a planted decoy (security/decoyCredentials.ts):
    // record it; the answer is the same refusal.
    noteRefusedCredential(token, {
      route: req.url || 'unknown',
      address,
      userAgent: req.headers['user-agent'],
    });
    return null;
  }
  return (await callPlayerSessionVerdict(identity.userId, token)) === 'alive' ? identity : null;
}

// Periodic cleanup of the auth cache — keeps memory bounded under churn.
// Runs once per import — module-scoped side effect matching the original
// behavior in index.ts. `.unref()` prevents it from keeping the process alive.
setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of authCache) {
    // Kept past its trust (expiresAt) only as a known token; never served from here once expired.
    if (entry.knownUntil <= now) deleteHttpAuthToken(token);
  }
}, 30_000).unref();
