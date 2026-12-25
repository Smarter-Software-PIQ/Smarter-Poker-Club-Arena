/**
 * The browser origins the engine answers (2026-12-10).
 *
 * The one list both the HTTP CORS answer (`respond.ts`) and the WebSocket
 * upgrade Origin check (`transport/upgradeOrigin.ts`) read, so the two can
 * never disagree about who is ours.
 *
 *   https://smarter.poker, https://www.smarter.poker
 *       the web app. Club Arena is served on smarter.poker through the World
 *       Hub rewrite, so the browser's origin is smarter.poker, never
 *       ca-static.smarter.poker.
 *   capacitor://localhost, https://localhost
 *       the Club Arena native app webviews (iOS, Android), the same pair the
 *       World Hub's middleware.ts NATIVE_APP_ORIGINS admits.
 *   ENGINE_CORS_EXTRA_ORIGINS
 *       exact origins, comma separated, for an operator who needs one more
 *       (never a pattern).
 *   http://localhost:<port>, http://127.0.0.1:<port>
 *       only when NODE_ENV is not production: the Vite dev server talking to a
 *       local engine (GameServerAPI.ts uses http://localhost:8080 in dev).
 *
 * A request with NO Origin header is not a browser page and is not judged
 * here: server-to-server calls (World Hub crons and admin routes, the table
 * socket probe) carry none, and an Origin check cannot authenticate anything
 * anyway. Authentication stays the bearer token.
 */

const FIXED_ORIGINS = [
  'https://smarter.poker',
  'https://www.smarter.poker',
  'capacitor://localhost',
  'https://localhost',
];

const DEV_LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

function extraOrigins(): string[] {
  return String(process.env.ENGINE_CORS_EXTRA_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[a-z][a-z0-9+.-]*:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(s));
}

export function isAllowedEngineOrigin(origin: string | null | undefined): boolean {
  if (!origin || typeof origin !== 'string') return false;
  if (FIXED_ORIGINS.includes(origin)) return true;
  if (extraOrigins().includes(origin)) return true;
  if (process.env.NODE_ENV !== 'production' && DEV_LOOPBACK.test(origin)) return true;
  return false;
}

/**
 * The WebSocket rule: no Origin (not a browser) passes to authentication; an
 * Origin must be one of ours. Browsers always send Origin on an upgrade and a
 * page cannot forge it, so this is what stops another site opening a socket
 * with a player's token (cross-site WebSocket hijacking).
 */
export function upgradeOriginAllowed(origin: string | string[] | undefined): boolean {
  if (origin === undefined) return true;
  if (Array.isArray(origin)) return false;
  return isAllowedEngineOrigin(origin);
}
