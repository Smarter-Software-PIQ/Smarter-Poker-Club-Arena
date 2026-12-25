// LAW (2026-12-21): an address that keeps sending tokens GoTrue refuses stops costing the engine a GoTrue
// round trip each, a seated player at that address is never refused for it, and an auth outage is never
// counted as a refusal. See failedTokenGuard.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomingMessage } from 'http';

const getUser = vi.fn();
const sessionVerdict = vi.fn();
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: (...args: unknown[]) => sessionVerdict(...args),
}));
vi.mock('../services/supabase.js', () => ({
  supabase: { auth: { getUser: (t: string) => getUser(t) } },
}));
const noteRefusedCredential = vi.fn();
vi.mock('../security/decoyCredentials.js', async () => {
  const { extractClientIp } = await import('../transport/trustedProxyPeer.js');
  return {
    noteRefusedCredential: (...args: unknown[]) => noteRefusedCredential(...args),
    // The real rule: the proxy's last hop when the peer is the trusted proxy, else the peer.
    requestAddress: (req: IncomingMessage) => extractClientIp(req),
  };
});

import { ATTEMPTS_PER_ADDRESS_PER_MINUTE } from '../transport/connectionFloodGuard.js';
import { authenticateRequest } from './auth.js';
import {
  FAILED_TOKEN_CHECKS_PER_ADDRESS_PER_MINUTE,
  FAILED_TOKEN_MAX_TRACKED_ADDRESSES,
  FAILED_TOKEN_WINDOW_MS,
  FailedTokenGuard,
  failedTokenGuard,
} from './failedTokenGuard.js';

const CAP = FAILED_TOKEN_CHECKS_PER_ADDRESS_PER_MINUTE;
let serial = 0;
/** A request arriving through the host's own proxy (loopback peer), for the player at `address`. */
function req(token: string, address: string | null, spoofed?: string): IncomingMessage {
  return {
    url: '/heartbeat',
    headers: {
      authorization: `Bearer ${token}`,
      ...(address ? { 'x-forwarded-for': spoofed ? `${spoofed}, ${address}` : address } : {}),
    },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
}
const refusedByGoTrue = { data: { user: null }, error: { status: 401, message: 'invalid JWT' } };
const good = (userId: string) => ({ data: { user: { id: userId } }, error: null });
/** A fresh documentation address per test: the guard is process-wide. */
const address = () => `203.0.113.${++serial}`;

beforeEach(() => {
  getUser.mockReset();
  sessionVerdict.mockReset().mockResolvedValue('alive');
  noteRefusedCredential.mockReset();
});

describe('a stream of refused tokens from one address', () => {
  it('the number is derived from the socket guard and far above a real client', () => {
    expect(CAP).toBe(ATTEMPTS_PER_ADDRESS_PER_MINUTE * 2);
    // A page whose session died, four tables: 48 heartbeats and at most 40 automatic HUD reads a minute.
    expect(CAP).toBeGreaterThanOrEqual(2 * (48 + 40));
  });

  it('costs a round trip up to the cap and none after it; the answer is the same refusal', async () => {
    const flood = address();
    getUser.mockResolvedValue(refusedByGoTrue);
    for (let i = 0; i < CAP; i++)
      expect(await authenticateRequest(req(`made-up-${flood}-${i}`, flood))).toBeNull();
    expect(getUser).toHaveBeenCalledTimes(CAP);
    for (let i = 0; i < 500; i++)
      expect(await authenticateRequest(req(`made-up-${flood}-more-${i}`, flood))).toBeNull();
    expect(getUser).toHaveBeenCalledTimes(CAP);
    // A held-back token is still looked up as a planted decoy.
    expect(noteRefusedCredential).toHaveBeenCalledTimes(CAP + 500);
  });

  it('another address is not affected, and a leftmost forwarded hop a caller typed is not the address', async () => {
    const flood = address();
    const neighbour = address();
    getUser.mockResolvedValue(refusedByGoTrue);
    for (let i = 0; i < CAP; i++) await authenticateRequest(req(`x-${flood}-${i}`, flood));
    getUser.mockClear();
    // The flood pretends to be the neighbour in the part of the header it controls: still held back.
    expect(await authenticateRequest(req(`x-${flood}-spoof`, flood, neighbour))).toBeNull();
    expect(getUser).not.toHaveBeenCalled();
    // The neighbour's own new token is checked as ever.
    getUser.mockResolvedValue(good('neighbour'));
    expect(await authenticateRequest(req(`token-of-${neighbour}`, neighbour))).toEqual({
      userId: 'neighbour',
    });
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it('a seated player at the flooding address keeps being verified and served', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'));
      const shared = address();
      const player = `seated-player-token-${shared}`;
      getUser.mockResolvedValue(good('seated-player'));
      expect(await authenticateRequest(req(player, shared))).toEqual({ userId: 'seated-player' });

      // Two minutes later (his cache entry long expired) the same address floods past the cap.
      vi.advanceTimersByTime(120_000);
      getUser.mockResolvedValue(refusedByGoTrue);
      for (let i = 0; i < CAP + 50; i++)
        await authenticateRequest(req(`junk-${shared}-${i}`, shared));
      getUser.mockClear();
      expect(await authenticateRequest(req(`junk-${shared}-held`, shared))).toBeNull();
      expect(getUser).not.toHaveBeenCalled();

      // His heartbeat is verified again, with the round trip, and served.
      getUser.mockResolvedValue(good('seated-player'));
      expect(await authenticateRequest(req(player, shared))).toEqual({ userId: 'seated-player' });
      expect(getUser).toHaveBeenCalledTimes(1);
      expect(getUser).toHaveBeenCalledWith(player);

      // A known token is still not a trusted one: when GoTrue refuses it, it is refused.
      vi.advanceTimersByTime(61_000);
      getUser.mockResolvedValue(refusedByGoTrue);
      expect(await authenticateRequest(req(player, shared))).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the hold ends with the minute', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-21T13:00:00.000Z'));
      const flood = address();
      getUser.mockResolvedValue(refusedByGoTrue);
      for (let i = 0; i < CAP; i++) await authenticateRequest(req(`y-${flood}-${i}`, flood));
      getUser.mockClear();
      await authenticateRequest(req(`y-${flood}-held`, flood));
      expect(getUser).not.toHaveBeenCalled();
      vi.advanceTimersByTime(FAILED_TOKEN_WINDOW_MS);
      getUser.mockResolvedValue(good('late'));
      expect(await authenticateRequest(req(`y-${flood}-new-sign-in`, flood))).toEqual({
        userId: 'late',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('an auth outage is never counted: every check is still made, and a good token is served after it', async () => {
    const venue = address();
    for (const outage of [
      { data: { user: null }, error: { status: 503, message: 'upstream' } },
      { data: { user: null }, error: { status: 429, message: 'slow down' } },
      { data: { user: null }, error: { status: 0, message: 'fetch failed' } },
      { data: { user: null }, error: { message: 'no status at all' } },
    ]) {
      getUser.mockResolvedValue(outage);
      for (let i = 0; i < CAP; i++)
        expect(await authenticateRequest(req(`outage-${venue}-${i}`, venue))).toBeNull();
    }
    getUser.mockRejectedValue(new Error('network down'));
    for (let i = 0; i < CAP; i++) await authenticateRequest(req(`thrown-${venue}-${i}`, venue));
    expect(getUser).toHaveBeenCalledTimes(CAP * 5);
    getUser.mockClear();
    getUser.mockResolvedValue(good('after-outage'));
    expect(await authenticateRequest(req(`after-outage-${venue}`, venue))).toEqual({
      userId: 'after-outage',
    });
    expect(getUser).toHaveBeenCalledTimes(1);
  });

  it('an address the engine could not learn is never held back', async () => {
    getUser.mockResolvedValue(refusedByGoTrue);
    for (let i = 0; i < CAP + 20; i++) await authenticateRequest(req(`unknown-origin-${i}`, null));
    expect(getUser).toHaveBeenCalledTimes(CAP + 20);
    expect(failedTokenGuard.holdsBack(null)).toBe(false);
    expect(failedTokenGuard.holdsBack('127.0.0.1')).toBe(false);
  });

  it('the bookkeeping is bounded and the refusal is a number on /metrics', () => {
    let at = 0;
    const guard = new FailedTokenGuard(() => at);
    for (let i = 0; i < FAILED_TOKEN_MAX_TRACKED_ADDRESSES + 500; i++) {
      guard.noteRefusal(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`);
    }
    expect(guard.trackedAddresses()).toBe(FAILED_TOKEN_MAX_TRACKED_ADDRESSES);
    for (let i = 0; i < CAP; i++) guard.noteRefusal('198.51.100.7');
    expect(guard.holdsBack('198.51.100.7')).toBe(true);
    expect(guard.holdsBack('::ffff:198.51.100.7')).toBe(true);
    expect(guard.prometheusLines()).toContain('poker_http_failed_token_held_back_total 2');
    at += FAILED_TOKEN_WINDOW_MS;
    expect(guard.holdsBack('198.51.100.7')).toBe(false);
  });
});
