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

import { EngineWebSocketServer } from './EngineWebSocketServer.js';
import {
  ConnectionFloodGuard,
  ATTEMPTS_PER_ADDRESS_PER_MINUTE,
  HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE,
  SOCKETS_PER_ADDRESS,
  ATTEMPTS_PER_ACCOUNT_PER_MINUTE,
  ALERT_REFUSALS_IN_WINDOW,
  ALERT_QUIET_MS,
  FLOOD_ALERT_NAME,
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

function clockedGuard(sink: FloodAlertSink | null = null) {
  let t = 1_800_000_000_000;
  const guard = new ConnectionFloodGuard(() => t, sink);
  return { guard, advance: (ms: number) => (t += ms) };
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
  const guard = new ConnectionFloodGuard();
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
});
