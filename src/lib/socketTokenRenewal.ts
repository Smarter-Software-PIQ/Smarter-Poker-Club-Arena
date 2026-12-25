/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  A REFRESHED TOKEN RENEWS EVERY OPEN ENGINE SOCKET (2026-12-10)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The engine re-checks each socket's bearer with GoTrue every few minutes and
 * GoTrue refuses an EXPIRED token as firmly as a revoked one. A socket that
 * kept the token it opened with was therefore closed (4401) once that token
 * expired, and rebuilt. With today's seven-day tokens that is a weekly blip on
 * a long-lived tab; with one-hour tokens (what a signed-out session should
 * get, so the database stops honouring it within the hour) it would drop
 * every table and channel socket every hour, mid-hand.
 *
 * And the multi-table socket compared the RAW token string when a table
 * joined: after any refresh, opening one more table tore down the shared
 * socket under every other table.
 *
 * So:
 *   - when Supabase refreshes the session, each open engine socket sends
 *     `{ type: 'AUTH_RENEW', token }` and the engine adopts it for its
 *     re-checks (same user only; server/src/transport/wsHelpers.ts);
 *   - the multi-table socket decides "same caller" by the token's user and
 *     session (`sub`, `session_id`), not its bytes.
 * Older engines ignore unknown message types, so this can ship first.
 */

type Renew = (token: string) => void;
const renewers = new Set<Renew>();
let listening = false;

/** The frame every engine socket sends with a refreshed token. */
export function authRenewFrame(token: string): string {
  return JSON.stringify({ type: 'AUTH_RENEW', token });
}

/**
 * Who a JWT speaks for: `sub` + `session_id` from its payload, or null when it
 * cannot be read. Not a verification (the engine verifies); only "is this the
 * same signed-in session as before, with a newer token".
 */
export function tokenIdentity(token: string): string | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as {
      sub?: unknown;
      session_id?: unknown;
    };
    if (typeof json.sub !== 'string' || !json.sub) return null;
    return `${json.sub}:${typeof json.session_id === 'string' ? json.session_id : ''}`;
  } catch {
    return null;
  }
}

/** True when `next` is a newer token for the same signed-in session as `prev`. */
export function isSameSessionToken(prev: string, next: string): boolean {
  if (!prev || !next) return false;
  if (prev === next) return true;
  const a = tokenIdentity(prev);
  return a !== null && a === tokenIdentity(next);
}

/** Every open socket owner registers how it renews; returns the unregister. */
export function onSessionTokenRefreshed(renew: Renew): () => void {
  renewers.add(renew);
  ensureListening();
  return () => {
    renewers.delete(renew);
  };
}

/** Hand a refreshed access token to every registered socket. */
export function renewSocketTokens(token: string): void {
  if (!token) return;
  for (const renew of [...renewers]) {
    try {
      renew(token);
    } catch {
      /* one socket that cannot send never stops the others */
    }
  }
}

function ensureListening(): void {
  if (listening) return;
  listening = true;
  void import('./supabase')
    .then(({ supabase }) => {
      supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'TOKEN_REFRESHED' && session?.access_token) {
          renewSocketTokens(session.access_token);
        }
      });
    })
    .catch(() => {
      listening = false; // a later registration tries again
    });
}

/** Test seam. */
export function _resetSocketTokenRenewalForTests(): void {
  renewers.clear();
  listening = false;
}
