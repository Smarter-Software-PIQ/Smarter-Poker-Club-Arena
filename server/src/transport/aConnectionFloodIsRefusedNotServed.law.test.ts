/**
 * LAW: A CONNECTION FLOOD IS REFUSED, NOT SERVED (2026-12-11)
 *
 * engine.smarter.poker answers on its own Caddy with nothing in front of it.
 * Before connectionFloodGuard.ts nothing bounded how often one address could
 * ASK for a socket, and every ask cost a GoTrue call (and a table access read
 * once the token was real).
 *
 * THE PINS
 *   1. An address past ATTEMPTS_PER_ADDRESS_PER_MINUTE is refused BEFORE its
 *      token is verified, with the handshake and close 4429 flood:<limit>
 *      (the code the client backs off on), and far past it with a bare 429.
 *   2. An address holding SOCKETS_PER_ADDRESS sockets gets no more; a socket
 *      that closes gives its place back.
 *   3. An account past ATTEMPTS_PER_ACCOUNT_PER_MINUTE is refused before any
 *      table access read.
 *   4. An address we could not learn (loopback, unknown) is never limited.
 *   5. Windows reset after a minute; bookkeeping is bounded.
 *   6. A refusal wave raises ONE operational alert and resolves it when quiet.
 *   7. The limits stay an order of magnitude above the measured real peaks.
 *   8. Other addresses and accounts are untouched while one is refused.
 *
 * IF THIS FILE GOES RED, YOUR CHANGE IS THE BUG.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import { WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';

vi.mock('../services/supabase.js', () => ({
  supabase: {
    auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })) },
    from: vi.fn(() => ({ insert: vi.fn(async () => ({ error: null })) })),
  },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../hub/ChannelHub.js', () => ({
  channelHub: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    unsubscribeAll: vi.fn(),
    join: vi.fn(),
    leave: vi.fn(),
    leaveAll: vi.fn(),
    handleMessage: vi.fn(),
    removeConnection: vi.fn(),
  },
}));

import { EngineWebSocketServer, extractClientIp } from './EngineWebSocketServer.js';
import {
  ConnectionFloodGuard,
  ATTEMPTS_PER_ADDRESS_PER_MINUTE,
  HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE,
  SOCKETS_PER_ADDRESS,
  ATTEMPTS_PER_ACCOUNT_PER_MINUTE,
  BOOT_GRACE_WINDOW_MS,
  BOOT_GRACE_ATTEMPT_MULTIPLIER,
  ALERT_REFUSALS_IN_WINDOW,
  ALERT_QUIET_MS,
  FLOOD_ALERT_NAME,
  normalizeAddress,
  isLoopbackAddress,
  type ConnectionFloodGuardOptions,
  type FloodAlertSink,
} from './connectionFloodGuard.js';

const TABLE = '11111111-1111-4111-8111-111111111111';
const JWT = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1MSJ9.c2ln';

class FakeSocket extends EventEmitter {
  destroyed = false;
  close(): void {
    this.destroyed = true;
    this.emit('close');
  }
}
const sock = () => new FakeSocket() as never;

function clockedGuard(
  sink: FloodAlertSink | null = null,
  options: ConnectionFloodGuardOptions = { bootGraceUntil: 0 }
) {
  let t = 1_800_000_000_000;
  const guard = new ConnectionFloodGuard(() => t, sink, options);
  return { guard, advance: (ms: number) => (t += ms), now: () => t };
}

describe('LAW 1 - attempts per address', () => {
  it('admits up to the limit, then refuses with the handshake, then hard-drops', () => {
    const { guard } = clockedGuard();
    for (let i = 0; i < ATTEMPTS_PER_ADDRESS_PER_MINUTE; i++) {
      const s = new FakeSocket();
      expect(guard.admitAddress('203.0.113.7', s as never, 'table').admitted).toBe(true);
      s.close();
    }
    const refused = guard.admitAddress('203.0.113.7', sock(), 'table');
    expect(refused).toEqual({ admitted: false, limit: 'address_attempts', hardDrop: false });
    for (
      let i = ATTEMPTS_PER_ADDRESS_PER_MINUTE + 1;
      i < HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE;
      i++
    ) {
      guard.admitAddress('203.0.113.7', sock(), 'table');
    }
    expect(guard.admitAddress('203.0.113.7', sock(), 'table')).toEqual({
      admitted: false,
      limit: 'address_attempts',
      hardDrop: true,
    });
  });
});

describe('LAW 2 - sockets held per address', () => {
  it('refuses the arriving socket at the cap and frees a place when one closes', () => {
    const { guard, advance } = clockedGuard();
    const held: FakeSocket[] = [];
    for (let i = 0; i < SOCKETS_PER_ADDRESS; i++) {
      // Spread over minutes so the attempt limit is not what trips.
      if (i > 0 && i % 100 === 0) advance(60_000);
      const s = new FakeSocket();
      expect(guard.admitAddress('198.51.100.4', s as never, 'multi').admitted).toBe(true);
      held.push(s);
    }
    advance(60_000);
    expect(guard.socketsHeldByAddress('198.51.100.4')).toBe(SOCKETS_PER_ADDRESS);
    expect(guard.admitAddress('198.51.100.4', sock(), 'multi')).toEqual({
      admitted: false,
      limit: 'address_sockets',
      hardDrop: false,
    });
    held[0].close();
    held[0].close(); // a second close event never releases twice
    expect(guard.socketsHeldByAddress('198.51.100.4')).toBe(SOCKETS_PER_ADDRESS - 1);
    expect(guard.admitAddress('198.51.100.4', sock(), 'multi').admitted).toBe(true);
  });

  it('a socket already destroyed is not counted and leaves no close listener', () => {
    const { guard } = clockedGuard();
    const s = new FakeSocket();
    s.destroyed = true;
    guard.admitAddress('198.51.100.9', s as never, 'channel');
    expect(guard.socketsHeldByAddress('198.51.100.9')).toBe(0);
    expect(s.listenerCount('close')).toBe(0);
  });

  it('canonicalises IPv4-mapped IPv6, whitespace, and IPv6 casing into one bucket', () => {
    const { guard } = clockedGuard();
    const held: FakeSocket[] = [];
    for (let i = 0; i < ATTEMPTS_PER_ADDRESS_PER_MINUTE; i++) {
      const s = new FakeSocket();
      const variant =
        i % 3 === 0 ? '203.0.113.42' : i % 3 === 1 ? '::ffff:203.0.113.42' : ' 203.0.113.42 ';
      expect(guard.admitAddress(variant, s as never, 'table').admitted).toBe(true);
      s.close();
    }
    expect(guard.admitAddress('::FFFF:203.0.113.42', sock(), 'table')).toEqual({
      admitted: false,
      limit: 'address_attempts',
      hardDrop: false,
    });
    const s1 = new FakeSocket();
    const s2 = new FakeSocket();
    held.push(s1, s2);
    expect(guard.admitAddress('2001:DB8::1', s1 as never, 'multi').admitted).toBe(true);
    expect(guard.admitAddress('2001:db8::1', s2 as never, 'multi').admitted).toBe(true);
    expect(guard.socketsHeldByAddress('2001:db8::1')).toBe(2);
    expect(guard.socketsHeldByAddress('2001:DB8::1')).toBe(2);
    s1.close();
    s2.close();
    expect(guard.socketsHeldByAddress('2001:db8::1')).toBe(0);
  });
});

describe('LAW 3 - attempts per account', () => {
  it('refuses the account past its limit and leaves other accounts alone', () => {
    const { guard } = clockedGuard();
    for (let i = 0; i < ATTEMPTS_PER_ACCOUNT_PER_MINUTE; i++) {
      expect(guard.admitAccount('u-noisy', 'channel').admitted).toBe(true);
    }
    expect(guard.admitAccount('u-noisy', 'channel')).toEqual({
      admitted: false,
      limit: 'account_attempts',
      hardDrop: false,
    });
    expect(guard.admitAccount('u-quiet', 'channel').admitted).toBe(true);
  });
});

describe('LAW 4 - an address we could not learn is never limited', () => {
  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'unknown', '', null, undefined])('%p', (ip) => {
    const { guard } = clockedGuard();
    for (let i = 0; i < HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE + 5; i++) {
      expect(guard.admitAddress(ip as string | null, sock(), 'table').admitted).toBe(true);
    }
  });
});

describe('LAW 5 - windows reset and bookkeeping is bounded', () => {
  it('a new minute admits again', () => {
    const { guard, advance } = clockedGuard();
    for (let i = 0; i <= ATTEMPTS_PER_ADDRESS_PER_MINUTE; i++) {
      const s = new FakeSocket();
      guard.admitAddress('203.0.113.50', s as never, 'table');
      s.close();
    }
    expect(guard.admitAddress('203.0.113.50', sock(), 'table').admitted).toBe(false);
    advance(60_000);
    expect(guard.admitAddress('203.0.113.50', sock(), 'table').admitted).toBe(true);
    for (let i = 0; i <= ATTEMPTS_PER_ACCOUNT_PER_MINUTE; i++) guard.admitAccount('u1', 'multi');
    advance(60_000);
    expect(guard.admitAccount('u1', 'multi').admitted).toBe(true);
  });

  it('prune drops expired windows', () => {
    const { guard, advance } = clockedGuard();
    guard.admitAccount('u1', 'multi');
    advance(61_000);
    guard.prune();
    const internals = guard as unknown as { accountAttempts: Map<string, unknown> };
    expect(internals.accountAttempts.size).toBe(0);
  });

  it('refreshing an expired window moves the key to the back so eviction drops older entries first', () => {
    const { guard, advance } = clockedGuard();
    guard.admitAccount('u-first', 'multi');
    advance(30_000);
    guard.admitAccount('u-second', 'multi');
    advance(35_000); // u-first's window expired (>60s), u-second's has not (35s)
    guard.admitAccount('u-first', 'multi');
    const internals = guard as unknown as { accountAttempts: Map<string, unknown> };
    expect([...internals.accountAttempts.keys()]).toEqual(['u-second', 'u-first']);
  });
});

describe('LAW 6 - a refusal wave is one operational alert, resolved when quiet', () => {
  it('raises once at the threshold and resolves after ten quiet minutes', () => {
    const sink = { raise: vi.fn(), resolve: vi.fn() };
    const { guard, advance } = clockedGuard(sink);
    for (let i = 0; i <= ATTEMPTS_PER_ACCOUNT_PER_MINUTE; i++)
      guard.admitAccount('u-loop', 'multi');
    expect(sink.raise).not.toHaveBeenCalled();
    for (let i = 0; i < ALERT_REFUSALS_IN_WINDOW + 50; i++) guard.admitAccount('u-loop', 'multi');
    expect(sink.raise).toHaveBeenCalledTimes(1);
    expect(sink.raise.mock.calls[0][0]).toMatchObject({
      alertname: FLOOD_ALERT_NAME,
      severity: 'warning',
    });
    expect(guard.alertIsFiring()).toBe(true);
    advance(ALERT_QUIET_MS - 1000);
    guard.evaluateAlert();
    expect(sink.resolve).not.toHaveBeenCalled();
    advance(2000);
    guard.evaluateAlert();
    expect(sink.resolve).toHaveBeenCalledTimes(1);
    expect(guard.alertIsFiring()).toBe(false);
  });

  it('ten distinct refused sources also count as a wave', () => {
    const sink = { raise: vi.fn(), resolve: vi.fn() };
    const { guard } = clockedGuard(sink);
    for (let u = 0; u < 10; u++) {
      for (let i = 0; i <= ATTEMPTS_PER_ACCOUNT_PER_MINUTE; i++)
        guard.admitAccount(`u${u}`, 'table');
    }
    expect(sink.raise).toHaveBeenCalledTimes(1);
  });

  it('exports its counters on /metrics', () => {
    const { guard } = clockedGuard();
    for (let i = 0; i <= ATTEMPTS_PER_ACCOUNT_PER_MINUTE; i++) guard.admitAccount('u1', 'channel');
    const text = guard.prometheusLines().join('\n');
    expect(text).toContain(
      'poker_ws_flood_refused_total{limit="account_attempts",path="channel"} 1'
    );
    expect(text).toContain('poker_ws_flood_alert_firing 0');
  });
});

describe('LAW 7 - limits stay far above the measured real peaks (2026-12-11)', () => {
  // Engine Prometheus (7 d) and Caddy journal (48 h): 11 upgrades from one
  // address in one minute, 35 engine-wide in one minute, 8 humans seated.
  it('every limit is at least ten times the peak it bounds', () => {
    expect(ATTEMPTS_PER_ADDRESS_PER_MINUTE).toBeGreaterThanOrEqual(11 * 10);
    expect(SOCKETS_PER_ADDRESS).toBeGreaterThanOrEqual(8 * 10);
    expect(ATTEMPTS_PER_ACCOUNT_PER_MINUTE).toBeGreaterThanOrEqual(11 * 5);
    expect(HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE).toBeGreaterThan(
      ATTEMPTS_PER_ADDRESS_PER_MINUTE
    );
  });
});

// ─── Pins 1, 3 and 8 over a real socket ─────────────────────────────────────

describe('LAW 8 - the engine refuses over a real socket and serves everyone else', () => {
  let http: Server;
  let port: number;
  const guard = new ConnectionFloodGuard(undefined, null, { bootGraceUntil: 0 });
  const verifyToken = vi.fn(async () => ({ userId: 'u1' }));
  const authorizeConnection = vi.fn(async () => ({
    allowed: true,
    reason: 'club_member',
    clubId: 'c1',
    banned: false,
    ipRestricted: false,
  }));

  beforeAll(async () => {
    http = createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    const server = new EngineWebSocketServer({
      hub: { subscribe: vi.fn(), unsubscribe: vi.fn(), resync: vi.fn() } as never,
      tableExists: (id: string) => id === TABLE,
      verifyToken,
      authorizeConnection,
      floodGuard: guard,
    } as never);
    (server as unknown as { logConnectionAudit: unknown }).logConnectionAudit = vi.fn();
    server.attach(http);
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    port = (http.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((r) => http.close(() => r()));
  });

  beforeEach(() => {
    verifyToken.mockClear();
    authorizeConnection.mockClear();
  });

  type Outcome =
    | { kind: 'close'; code: number; reason: string }
    | { kind: 'http'; status: number }
    | { kind: 'open' };

  function connect(path: string, ip: string): Promise<Outcome> {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, ['bearer', JWT], {
        headers: { 'x-forwarded-for': ip },
      });
      const done = (o: Outcome) => {
        resolve(o);
        ws.terminate();
      };
      // A socket the server keeps is reported open after a short settle.
      ws.on('open', () => setTimeout(() => done({ kind: 'open' }), 150));
      ws.on('unexpected-response', (_req, res) =>
        done({ kind: 'http', status: res.statusCode ?? 0 })
      );
      ws.on('close', (code, reason) => done({ kind: 'close', code, reason: reason.toString() }));
      ws.on('error', () => {
        /* followed by close or unexpected-response */
      });
    });
  }

  it('an address past its attempt limit is closed 4429 flood:address_attempts before any token check', async () => {
    for (let i = 0; i < ATTEMPTS_PER_ADDRESS_PER_MINUTE; i++) {
      const s = new FakeSocket();
      guard.admitAddress('203.0.113.99', s as never, 'multi');
      s.close();
    }
    for (const path of ['/ws/multi', `/ws/table/${TABLE}`]) {
      const outcome = await connect(path, '203.0.113.99');
      expect(outcome).toEqual({ kind: 'close', code: 4429, reason: 'flood:address_attempts' });
    }
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it('far past the limit the address gets a bare 429 and no handshake', async () => {
    for (let i = 0; i < HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE; i++) {
      guard.admitAddress('203.0.113.98', sock(), 'multi');
    }
    expect(await connect('/ws/multi', '203.0.113.98')).toEqual({ kind: 'http', status: 429 });
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it('an account past its attempt limit spends no table access read', async () => {
    for (let i = 0; i < ATTEMPTS_PER_ACCOUNT_PER_MINUTE; i++) guard.admitAccount('u1', 'table');
    const outcome = await connect(`/ws/table/${TABLE}`, '198.51.100.20');
    expect(outcome).toEqual({ kind: 'close', code: 4429, reason: 'flood:account_attempts' });
    expect(verifyToken).toHaveBeenCalledTimes(1);
    expect(authorizeConnection).not.toHaveBeenCalled();
  });

  it('a different account from a different address is served normally', async () => {
    verifyToken.mockImplementationOnce(async () => ({ userId: 'u2' }));
    expect(await connect('/ws/multi', '198.51.100.21')).toEqual({ kind: 'open' });
  });

  it('spoofed leftmost X-Forwarded-For (127.0.0.1, attacker) buckets the rightmost proxy hop and cannot bypass flood protection', async () => {
    const attackerIp = '203.0.113.155';
    for (let i = 0; i < ATTEMPTS_PER_ADDRESS_PER_MINUTE; i++) {
      const s = new FakeSocket();
      guard.admitAddress(attackerIp, s as never, 'multi');
      s.close();
    }
    const outcome = await connect('/ws/multi', `127.0.0.1, ${attackerIp}`);
    expect(outcome).toEqual({ kind: 'close', code: 4429, reason: 'flood:address_attempts' });
    expect(verifyToken).not.toHaveBeenCalled();
  });
});

// ─── Pin 9: Cutover reconnect storm & booting-table 404 account refund ──────

describe('LAW 9 - cutover reconnect storms survive post-boot grace while abuse floods are still refused', () => {
  it('admits multi-tabling players behind one venue/CGNAT IP during boot grace, still refuses floods above cap, and restores steady limits after grace', () => {
    let t = 1_800_000_000_000;
    const guard = new ConnectionFloodGuard(() => t, null);
    expect(guard.isInBootGrace()).toBe(true);
    expect(SOCKETS_PER_ADDRESS).toBeGreaterThanOrEqual(250);

    // Simulate 25 4-tabling players behind one venue/CGNAT IPv4:
    // each holds 5 sockets (4 tables + 1 channel = 125 sockets) and retries
    // once during the cutover window (250 attempts inside 60s).
    const venueIp = '198.51.100.77';
    const openSockets: FakeSocket[] = [];
    for (let p = 0; p < 25; p++) {
      for (let sIdx = 0; sIdx < 5; sIdx++) {
        // First retry while tournament table is booting (closes immediately)
        const retrySock = new FakeSocket();
        expect(
          guard.admitAddress(venueIp, retrySock as never, sIdx === 0 ? 'channel' : 'table').admitted
        ).toBe(true);
        retrySock.close();
        // Second attempt succeeds and stays open
        const liveSock = new FakeSocket();
        expect(
          guard.admitAddress(venueIp, liveSock as never, sIdx === 0 ? 'channel' : 'table').admitted
        ).toBe(true);
        openSockets.push(liveSock);
      }
    }
    expect(guard.socketsHeldByAddress(venueIp)).toBe(125);

    // An abuse flood ABOVE the boot-grace cap (3x steady state) is STILL refused.
    const floodIp = '203.0.113.200';
    const graceCap = ATTEMPTS_PER_ADDRESS_PER_MINUTE * BOOT_GRACE_ATTEMPT_MULTIPLIER;
    const graceHardDrop = HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE * BOOT_GRACE_ATTEMPT_MULTIPLIER;
    for (let i = 0; i < graceCap; i++) {
      const s = new FakeSocket();
      expect(guard.admitAddress(floodIp, s as never, 'table').admitted).toBe(true);
      s.close();
    }
    expect(guard.admitAddress(floodIp, sock(), 'table')).toEqual({
      admitted: false,
      limit: 'address_attempts',
      hardDrop: false,
    });
    for (let i = graceCap + 1; i < graceHardDrop; i++) {
      guard.admitAddress(floodIp, sock(), 'table');
    }
    expect(guard.admitAddress(floodIp, sock(), 'table')).toEqual({
      admitted: false,
      limit: 'address_attempts',
      hardDrop: true,
    });

    // Once BOOT_GRACE_WINDOW_MS (90s) elapses and the minute window rolls,
    // steady-state limits apply again.
    t += BOOT_GRACE_WINDOW_MS + 60_000;
    expect(guard.isInBootGrace()).toBe(false);
    const postGraceIp = '203.0.113.201';
    for (let i = 0; i < ATTEMPTS_PER_ADDRESS_PER_MINUTE; i++) {
      const s = new FakeSocket();
      expect(guard.admitAddress(postGraceIp, s as never, 'table').admitted).toBe(true);
      s.close();
    }
    expect(guard.admitAddress(postGraceIp, sock(), 'table')).toEqual({
      admitted: false,
      limit: 'address_attempts',
      hardDrop: false,
    });
    for (const s of openSockets) s.close();
  });

  it('refunds account_attempts when an authorized player hits HTTP 404 on a booting/unloaded tournament table, but NOT when unauthorized', async () => {
    const bootGuard = new ConnectionFloodGuard(undefined, null, { bootGraceUntil: 0 });
    let loaded = false;
    let allowed = true;
    const verifyToken = vi.fn(async () => ({ userId: 'u-tourney' }));
    const authorizeConnection = vi.fn(async () => ({
      allowed,
      reason: allowed ? 'club_member' : 'table_not_found',
      clubId: 'c1',
      banned: false,
      ipRestricted: false,
    }));

    const http = createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    let onSubscribed: (() => void) | null = null;
    const server = new EngineWebSocketServer({
      hub: {
        subscribe: vi.fn(() => {
          onSubscribed?.();
        }),
        unsubscribe: vi.fn(),
        resync: vi.fn(),
      } as never,
      tableExists: (id: string) => id === TABLE && loaded,
      verifyToken,
      authorizeConnection,
      floodGuard: bootGuard,
    } as never);
    (server as unknown as { logConnectionAudit: unknown }).logConnectionAudit = vi.fn();
    server.attach(http);
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    const port = (http.address() as AddressInfo).port;

    const connectBoot = (ip: string) =>
      new Promise<
        | { kind: 'close'; code: number; reason: string }
        | { kind: 'http'; status: number }
        | { kind: 'open' }
      >((resolve) => {
        let settled = false;
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/table/${TABLE}`, ['bearer', JWT], {
          headers: { 'x-forwarded-for': ip },
        });
        const done = (o: any) => {
          if (settled) return;
          settled = true;
          onSubscribed = null;
          resolve(o);
          ws.terminate();
        };
        onSubscribed = () => done({ kind: 'open' });
        ws.on('unexpected-response', (_req, res) =>
          done({ kind: 'http', status: res.statusCode ?? 0 })
        );
        ws.on('close', (code, reason) => done({ kind: 'close', code, reason: reason.toString() }));
        ws.on('error', () => {});
      });

    try {
      // Pre-fill account to just 1 below limit so any unrefunded attempt trips 4429 immediately.
      for (let i = 0; i < ATTEMPTS_PER_ACCOUNT_PER_MINUTE - 1; i++) {
        bootGuard.admitAccount('u-tourney', 'table');
      }

      // 5 consecutive 404s while the tournament table is still resuming: each
      // attempt is refunded, so none of them trip 4429 flood:account_attempts!
      for (let i = 0; i < 5; i++) {
        expect(await connectBoot('198.51.100.81')).toEqual({ kind: 'http', status: 404 });
      }

      // The table finishes resuming -> the player connects cleanly.
      loaded = true;
      expect(await connectBoot('198.51.100.81')).toEqual({ kind: 'open' });

      // Unauthorized 404s (authorizeConnection returns allowed=false) are NOT refunded:
      // the next attempt past ATTEMPTS_PER_ACCOUNT_PER_MINUTE trips 4429.
      loaded = false;
      allowed = false;
      expect(await connectBoot('198.51.100.82')).toEqual({
        kind: 'close',
        code: 4429,
        reason: 'flood:account_attempts',
      });
    } finally {
      await new Promise<void>((r) => http.close(() => r()));
    }
  });
});

// ─── Pin 10: XFF spoofing resistance & structural IPv6 /64 canonicalization ─

describe('LAW 10 - XFF spoofing resistance and structural IPv6 /64 canonicalization', () => {
  it('extractClientIp trusts rightmost XFF hop ONLY from loopback proxies and ignores XFF from non-loopback peers', () => {
    const fakeReq = (remoteAddress: string | undefined, xff?: string | string[]) =>
      ({
        socket: { remoteAddress },
        headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
      }) as never;

    // Loopback proxies (IPv4, IPv6, dotted & hex IPv4-mapped) -> rightmost hop
    expect(extractClientIp(fakeReq('127.0.0.1', '127.0.0.1, 198.51.100.7'))).toBe('198.51.100.7');
    expect(extractClientIp(fakeReq('::1', '127.0.0.1, 203.0.113.9, 198.51.100.8'))).toBe(
      '198.51.100.8'
    );
    expect(extractClientIp(fakeReq('::ffff:127.0.0.1', '127.0.0.1, 198.51.100.9'))).toBe(
      '198.51.100.9'
    );
    expect(extractClientIp(fakeReq('::ffff:7f00:1', '127.0.0.1, 198.51.100.10'))).toBe(
      '198.51.100.10'
    );
    expect(extractClientIp(fakeReq('127.0.0.1', ['127.0.0.1', '203.0.113.1, 198.51.100.11']))).toBe(
      '198.51.100.11'
    );

    // Direct non-loopback peer -> XFF is completely ignored!
    expect(extractClientIp(fakeReq('203.0.113.50', '127.0.0.1'))).toBe('203.0.113.50');
    expect(extractClientIp(fakeReq('203.0.113.50', '198.51.100.7'))).toBe('203.0.113.50');
    expect(extractClientIp(fakeReq('2001:db8::5', '127.0.0.1, 198.51.100.7'))).toBe('2001:db8::5');
    // Missing remoteAddress -> never trusts XFF
    expect(extractClientIp(fakeReq(undefined, '198.51.100.7'))).toBeNull();
  });

  it('normalizes expanded/compressed IPv6, hex IPv4-mapped, bracketed host:port, zone IDs, and buckets global IPv6 to /64', () => {
    // IPv6 /64 bucketing
    expect(normalizeAddress('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(normalizeAddress('2001:db8:1:2::2')).toBe('2001:db8:1:2::/64');
    expect(normalizeAddress('2001:db8:1:2:dead:beef:cafe:1234')).toBe('2001:db8:1:2::/64');
    expect(normalizeAddress('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');

    // Expanded vs compressed + bracketed with port
    expect(normalizeAddress('2001:0db8::1')).toBe('2001:db8::/64');
    expect(normalizeAddress('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8::/64');
    expect(normalizeAddress('2001:db8::1')).toBe('2001:db8::/64');
    expect(normalizeAddress('[2001:db8::1]:443')).toBe('2001:db8::/64');

    // Hex & dotted IPv4-mapped IPv6
    expect(normalizeAddress('::ffff:7f00:1')).toBeNull();
    expect(normalizeAddress('::ffff:127.0.0.1')).toBeNull();
    expect(normalizeAddress('0:0:0:0:0:ffff:7f00:0001')).toBeNull();
    expect(normalizeAddress('::ffff:cb00:7107')).toBe('203.0.113.7');
    expect(normalizeAddress('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(normalizeAddress('[::ffff:cb00:7107]:8443')).toBe('203.0.113.7');
    expect(normalizeAddress('203.0.113.7:54321')).toBe('203.0.113.7');

    // Loopback post-parse detection
    expect(isLoopbackAddress('::ffff:7f00:1')).toBe(true);
    expect(isLoopbackAddress('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isLoopbackAddress('[::1]:8080')).toBe(true);
    expect(isLoopbackAddress('127.0.0.2')).toBe(true);
    expect(normalizeAddress('0:0:0:0:0:0:0:1')).toBeNull();
    expect(normalizeAddress('127.0.0.2')).toBeNull();

    // Zone IDs stripped on link-local IPv6
    expect(normalizeAddress('fe80::1%eth0')).toBe('fe80::1');
    expect(normalizeAddress('fe80:0000:0000:0000:0000:0000:0000:0001%en0')).toBe('fe80::1');
    expect(normalizeAddress('[fe80::1%eth0]:443')).toBe('fe80::1');
  });

  it('IPv6 /64 rotation shares ONE flood bucket and refuses attempts past the limit', () => {
    const { guard } = clockedGuard();
    for (let i = 0; i < ATTEMPTS_PER_ADDRESS_PER_MINUTE; i++) {
      const s = new FakeSocket();
      // Every attempt rotates the /128 host suffix inside the same /64 prefix.
      const rotated = `2001:db8:1:2::${(i + 1).toString(16)}`;
      expect(guard.admitAddress(rotated, s as never, 'table').admitted).toBe(true);
      s.close();
    }
    // The very next host address in the same /64 is refused!
    expect(guard.admitAddress('2001:db8:1:2::ffff', sock(), 'table')).toEqual({
      admitted: false,
      limit: 'address_attempts',
      hardDrop: false,
    });
    // A different /64 is completely unaffected.
    expect(guard.admitAddress('2001:db8:1:3::1', sock(), 'table').admitted).toBe(true);
  });
});
