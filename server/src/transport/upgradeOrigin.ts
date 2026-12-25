/**
 * Cross-site WebSocket hijacking guard for the engine's table, multi and
 * channel sockets (2026-12-10).
 *
 * Before this, an upgrade was judged on its bearer token alone, so any page on
 * any site could open a socket to engine.smarter.poker with a token it held.
 * Browsers always send `Origin` on a WebSocket upgrade and a page cannot set
 * it, so the engine now refuses a browser upgrade from an origin that is not
 * ours (`http/allowedOrigins.ts`, the same list the HTTP CORS answer reads).
 * An upgrade with no Origin is not a browser page (the World Hub's table
 * socket probe, server tooling) and goes on to authentication exactly as
 * before. The private record gateway already carried its own exact-origin
 * check.
 *
 * Refused with a pre-handshake 403. That reaches a browser as close 1006, which
 * this repo otherwise avoids because the client retries 1006; here the only
 * client that can be refused is a foreign page, whose retries are its own.
 */

import type { IncomingMessage } from 'http';
import { upgradeOriginAllowed } from '../http/allowedOrigins.js';
import { refuseUpgradeWithStatus, type UpgradeSocket } from './upgradeSocketGuard.js';

/** True when the upgrade was refused (the caller returns). */
export function refuseForeignOrigin(req: IncomingMessage, socket: UpgradeSocket): boolean {
  if (upgradeOriginAllowed(req.headers.origin)) return false;
  refuseUpgradeWithStatus(
    socket,
    'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
  );
  return true;
}
