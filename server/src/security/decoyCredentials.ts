/**
 * DECOY CREDENTIALS, ENGINE SIDE (2026-12-11, security swarm item 1).
 *
 * The four Smarter.Poker repositories are public. Decoy values in this
 * platform's own key formats are planted where a real leak would plausibly
 * sit; WHICH values are decoys is recorded only in the database
 * (smarter_private.security_decoy_credentials, service role only; migration
 * 20261211234233), never in a repository.
 *
 * A decoy is not a credential anywhere, so the engine's refusal of it is the
 * refusal it always gave. What this adds is the alert: a credential that has
 * ALREADY FAILED real authentication is fingerprinted (sha256) and, when the
 * fingerprint is a registered decoy, the use is recorded through
 * public.fn_security_decoy_record_use, which raises exactly one Production
 * Alert per source per clock hour. Nothing here ever lets a request through:
 * every caller calls this only on its refusal path and refuses regardless.
 *
 * Cost: the active fingerprints are cached for five minutes (one RPC per
 * process per five minutes, and only when a refused credential arrives), and a
 * JWT-shaped token (a player's session) is never fingerprinted: decoys are not
 * JWTs. The same (fingerprint, source) is reported at most once per ten
 * seconds; the database still counts every report it receives.
 */
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { extractClientIp, isTrustedProxyPeer } from '../transport/trustedProxyPeer.js';

export const FINGERPRINT_TTL_MS = 5 * 60_000;
export const REPORT_THROTTLE_MS = 10_000;

type RpcResult = { data: unknown; error: { message?: string } | null };
export interface DecoyDeps {
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<RpcResult>;
  now: () => number;
}

export interface DecoyContext {
  route: string;
  address: string | null | undefined;
  userAgent?: string | string[] | null;
}

let cache: { at: number; set: Set<string> } | null = null;
let loading: Promise<Set<string>> | null = null;
const recentReports = new Map<string, number>();

export function __resetDecoyCacheForTests(): void {
  cache = null;
  loading = null;
  recentReports.clear();
}

export function credentialFingerprint(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** A player's session token. Decoys are never JWT-shaped. */
export function looksLikeJwt(value: string): boolean {
  return /^ey[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(value);
}

/** Worth fingerprinting at all: a single printable token of a credential's length. */
export function plausibleCredential(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 16 &&
    value.length <= 256 &&
    /^[\x21-\x7e]+$/.test(value) &&
    !looksLikeJwt(value)
  );
}

async function defaultDeps(): Promise<DecoyDeps> {
  const { supabase } = await import('../services/supabase/client.js');
  return { rpc: (fn, args) => supabase.rpc(fn, args), now: () => Date.now() };
}

async function fingerprints(deps: DecoyDeps): Promise<Set<string>> {
  if (cache && deps.now() - cache.at < FINGERPRINT_TTL_MS) return cache.set;
  if (loading) return loading;
  loading = (async () => {
    try {
      const { data, error } = await deps.rpc('fn_security_decoy_fingerprints');
      if (error || !Array.isArray(data)) return cache?.set ?? new Set<string>();
      const set = new Set(
        data.filter((v): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v))
      );
      cache = { at: deps.now(), set };
      return set;
    } catch {
      return cache?.set ?? new Set<string>();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/**
 * True when `value` is a registered decoy; the use is then recorded (and
 * alerted once per source per hour by the database). Never throws. Callers
 * call this only for a credential they are already refusing.
 */
export async function isDecoyCredential(
  value: unknown,
  ctx: DecoyContext,
  deps?: DecoyDeps
): Promise<boolean> {
  if (!plausibleCredential(value)) return false;
  try {
    const d = deps ?? (await defaultDeps());
    const fp = credentialFingerprint(value);
    if (!(await fingerprints(d)).has(fp)) return false;
    const address = (ctx.address || 'unknown').slice(0, 100);
    const key = `${fp}|${address}`;
    const last = recentReports.get(key);
    if (last === undefined || d.now() - last >= REPORT_THROTTLE_MS) {
      recentReports.set(key, d.now());
      if (recentReports.size > 5_000) {
        const oldest = recentReports.keys().next().value;
        if (oldest !== undefined) recentReports.delete(oldest);
      }
      const ua = Array.isArray(ctx.userAgent) ? ctx.userAgent[0] : ctx.userAgent;
      await d.rpc('fn_security_decoy_record_use', {
        p_fingerprint: fp,
        p_component: 'engine',
        p_route: String(ctx.route || 'unknown')
          .split('?')[0]
          .slice(0, 200),
        p_address: address,
        p_user_agent: ua ? String(ua).slice(0, 300) : null,
      });
    }
    return true;
  } catch {
    return false;
  }
}

/** Fire-and-forget form for refusal paths that must not wait. */
export function noteRefusedCredential(value: unknown, ctx: DecoyContext, deps?: DecoyDeps): void {
  if (!plausibleCredential(value)) return;
  void isDecoyCredential(value, ctx, deps).catch(() => undefined);
}

/**
 * The caller's real address behind Caddy / Docker gateway (delegates to
 * extractClientIp so spoofed leftmost X-Forwarded-For hops from untrusted peers
 * and bare proxy addresses like ::ffff:172.17.0.1 are never recorded).
 */
export function requestAddress(
  req: IncomingMessage,
  isTrustedPeer: (peer: string) => boolean = isTrustedProxyPeer
): string | null {
  return extractClientIp(req, isTrustedPeer);
}
