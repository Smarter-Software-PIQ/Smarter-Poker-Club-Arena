/**
 * Shared HTTP response helpers for the Hetzner game server.
 *
 * Extracted from `server/src/index.ts` in Phase U3.1 (2026-04-23) as the first
 * step of the index-monolith split. Every handler under `server/src/handlers/`
 * and the router in `server/src/index.ts` uses `sendJSON` / `corsHeaders` from
 * here.
 *
 * CORS IS AN ALLOWLIST, NOT `*` (2026-12-10, OWASP ZAP medium "Cross-Domain
 * Misconfiguration"). Every engine response used to carry
 * `Access-Control-Allow-Origin: *`, so any page on the internet a player had
 * open could read engine answers with a token it got hold of, and nothing
 * said which pages were ours. The engine now names the requesting origin only
 * when it is one of ours (`allowedOrigins.ts`) and adds `Vary: Origin` so a
 * shared cache never hands one origin's answer to another. A request with no
 * Origin (server-to-server, curl, the probes) is answered exactly as before,
 * minus the wildcard; same-origin and non-browser callers never needed it.
 */

import type { IncomingMessage, ServerResponse } from 'http';
import { isAllowedEngineOrigin } from './allowedOrigins.js';

const CORS_STATIC_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
  'Access-Control-Expose-Headers': 'X-Refusal-Code, X-Refusal-Reason',
};

/**
 * The CORS headers for THIS request. The origin is echoed only when it is on
 * the allowlist; otherwise the browser is told nothing and refuses to hand a
 * cross-origin page the response.
 */
export function corsHeaders(req?: IncomingMessage | null): Record<string, string> {
  const headers: Record<string, string> = { ...CORS_STATIC_HEADERS, Vary: 'Origin' };
  const origin = req?.headers?.origin;
  if (typeof origin === 'string' && isAllowedEngineOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

/**
 * A REFUSAL ARRIVES WITH ITS STATUS (2027-01-02). On a failing phone connection
 * the status line of a 400 arrives and the body behind it does not: 30 refused
 * actions in 60 hours, every one on Android and most beside a lost socket. The
 * player was told "Your Action Was Not Accepted" though the engine had said why.
 * The code and the sentence now travel in the headers as well. The body is
 * unchanged, and the sentence is encoded because a header is plain ASCII.
 */
const MAX_REFUSAL_REASON_CHARS = 200;
function refusalHeaders(statusCode: number, data: unknown): Record<string, string> {
  if (statusCode !== 400 || !data || typeof data !== 'object') return {};
  const { code, error } = data as { code?: unknown; error?: unknown };
  const headers: Record<string, string> = {};
  if (typeof code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(code))
    headers['X-Refusal-Code'] = code;
  if (typeof error === 'string' && error) {
    try {
      headers['X-Refusal-Reason'] = encodeURIComponent(error.slice(0, MAX_REFUSAL_REASON_CHARS));
    } catch {
      /* a broken character pair has no encoding; the body still carries it */
    }
  }
  return headers;
}

export function sendJSON(res: ServerResponse, statusCode: number, data: unknown): void {
  // `res.req` is the request this response answers (Node >= 15.7). A test
  // double without one gets no Allow-Origin, which is the safe default.
  const req = (res as ServerResponse & { req?: IncomingMessage }).req;
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    ...corsHeaders(req),
    ...refusalHeaders(statusCode, data),
  });
  res.end(JSON.stringify(data));
}
