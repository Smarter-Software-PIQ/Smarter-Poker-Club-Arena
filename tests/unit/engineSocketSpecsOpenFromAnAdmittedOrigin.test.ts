import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { upgradeOriginAllowed } from '../../server/src/http/allowedOrigins';
import { CHANNEL_TRANSPORT_PAGE } from '../e2e/support/engineSocketTransportPage';

/**
 * A PRODUCTION SPEC OPENS ENGINE SOCKETS FROM AN ORIGIN THE ENGINE ADMITS
 * (2026-12-17).
 *
 * Post-Deploy E2E runs 49950091614, 50027390144 and 50059581701 failed
 * production-club-channel-lifecycle.spec.ts with "Channel open failed at
 * state.socket.onerror". The spec opened wss://engine.smarter.poker/ws/channel
 * from about:blank, whose opaque origin sends `Origin: null`; since #13139
 * (2026-12-11, server/src/transport/upgradeOrigin.ts) the engine answers that
 * with a pre-handshake 403, measured live the same day (Origin null: 403,
 * Origin https://smarter.poker: past the origin check). The engine was right
 * and the spec was wrong. This runs before merge so the class cannot reach a
 * production check again: every e2e file that constructs a raw engine socket
 * must open it from the shared admitted page, never from about:blank.
 */

const ROOT = join(__dirname, '..', '..');
const E2E = join(ROOT, 'tests', 'e2e');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|mjs|js)$/.test(name) ? [path] : [];
  });
}

const ENGINE_SOCKET = /new WebSocket\(\s*['"`]wss:\/\/engine\.smarter\.poker/;

describe('engine sockets in production specs', () => {
  it('the shared transport page is on an origin the engine admits', () => {
    expect(upgradeOriginAllowed(new URL(CHANNEL_TRANSPORT_PAGE).origin)).toBe(true);
    // The origin about:blank sends, refused by the engine since #13139.
    expect(upgradeOriginAllowed('null')).toBe(false);
  });

  it('every file that opens a raw engine socket opens it from the admitted page', () => {
    const openers = files(E2E).filter((path) => ENGINE_SOCKET.test(readFileSync(path, 'utf8')));
    expect(
      openers.length,
      'the channel lifecycle proof still opens engine sockets'
    ).toBeGreaterThan(0);
    for (const path of openers) {
      const source = readFileSync(path, 'utf8');
      const name = relative(ROOT, path);
      expect(source, `${name} must not open engine sockets from about:blank`).not.toMatch(
        /goto\(\s*['"`]about:blank/
      );
      expect(source, `${name} must navigate to CHANNEL_TRANSPORT_PAGE first`).toContain(
        'goto(CHANNEL_TRANSPORT_PAGE)'
      );
    }
  });
});
