/**
 * LAW: ONLY OUR OWN ORIGINS REACH THE ENGINE FROM A BROWSER
 *
 * 2026-12-10, OWASP ZAP medium "Cross-Domain Misconfiguration". Every engine
 * HTTP answer carried `Access-Control-Allow-Origin: *`, and a WebSocket
 * upgrade was judged on its token alone, so any page on any site could read
 * engine answers or open a table socket with a token it held.
 *
 * THE PINS
 *   1. HTTP: the origin is echoed only for smarter.poker, www and the two
 *      native app webviews; never `*`; `Vary: Origin` always. No Origin
 *      (server-to-server) gets no Allow-Origin and still gets its answer.
 *      The preflight's allowed request headers stay exactly
 *      `Content-Type, Authorization` (theSameActionAppliesOnce.law.test.ts).
 *   2. WebSocket: a foreign Origin is refused 403 on the table, multi and
 *      channel paths; our origin and a missing Origin go on to the handshake.
 *   3. No engine source and no engine Caddyfile writes a wildcard Allow-Origin.
 *
 * IF THIS FILE GOES RED, YOUR CHANGE IS THE BUG.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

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
import { ChannelWebSocketServer } from './ChannelWebSocketServer.js';
import { corsHeaders, sendJSON } from '../http/respond.js';
import { isAllowedEngineOrigin, upgradeOriginAllowed } from '../http/allowedOrigins.js';

const TABLE = '11111111-1111-4111-8111-111111111111';
const JWT = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1MSJ9.c2ln';
const OURS = ['https://smarter.poker', 'https://www.smarter.poker', 'capacitor://localhost', 'https://localhost'];
const FOREIGN = ['https://evil.example', 'https://smarter.poker.evil.example', 'null', 'https://ca-static.smarter.poker.evil'];

const reqWith = (origin?: string) => ({ headers: origin === undefined ? {} : { origin } }) as never;

describe('LAW 1 - HTTP answers name the origin only when it is ours', () => {
  const env = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = env;
  });

  it.each(OURS)('%s is echoed, with Vary: Origin', (origin) => {
    const h = corsHeaders(reqWith(origin));
    expect(h['Access-Control-Allow-Origin']).toBe(origin);
    expect(h.Vary).toBe('Origin');
  });

  it.each(FOREIGN)('%s is told nothing', (origin) => {
    const h = corsHeaders(reqWith(origin));
    expect(h['Access-Control-Allow-Origin']).toBeUndefined();
    expect(h.Vary).toBe('Origin');
  });

  it('no Origin gets no Allow-Origin and never a wildcard', () => {
    expect(corsHeaders(reqWith())['Access-Control-Allow-Origin']).toBeUndefined();
    expect(corsHeaders(null)['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('the preflight still allows exactly Content-Type and Authorization', () => {
    expect(corsHeaders(reqWith(OURS[0]))['Access-Control-Allow-Headers']).toBe('Content-Type, Authorization');
  });

  it('loopback dev origins are ours only outside production', () => {
    process.env.NODE_ENV = 'production';
    expect(isAllowedEngineOrigin('http://localhost:5173')).toBe(false);
    process.env.NODE_ENV = 'development';
    expect(isAllowedEngineOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedEngineOrigin('http://localhost.evil.example')).toBe(false);
  });

  it('sendJSON answers with the CORS of the request it is answering', () => {
    const written: { code?: number; headers?: Record<string, string> } = {};
    const res = {
      req: reqWith('https://smarter.poker'),
      writeHead(code: number, headers: Record<string, string>) {
        written.code = code;
        written.headers = headers;
      },
      end: vi.fn(),
    } as unknown as ServerResponse;
    sendJSON(res, 200, { ok: true });
    expect(written.headers?.['Access-Control-Allow-Origin']).toBe('https://smarter.poker');
    const foreign = { ...res, req: reqWith('https://evil.example') } as unknown as ServerResponse;
    sendJSON(foreign, 200, { ok: true });
    expect(written.headers?.['Access-Control-Allow-Origin']).toBeUndefined();
  });
});

describe('LAW 2 - a browser upgrade from a foreign origin is refused', () => {
  let http: Server;
  let port: number;

  beforeAll(async () => {
    const engineWs = new EngineWebSocketServer({
      hub: { subscribe: vi.fn(), unsubscribe: vi.fn(), resync: vi.fn() } as never,
      tableExists: (id: string) => id === TABLE,
      verifyToken: async () => ({ ok: true, userId: 'u1' }),
      authorizeConnection: async () => ({
        allowed: true,
        reason: 'club_member',
        clubId: 'c1',
        banned: false,
        ipRestricted: false,
      }),
    } as never);
    (engineWs as unknown as { logConnectionAudit: unknown }).logConnectionAudit = vi.fn();
    const channelWs = new ChannelWebSocketServer();
    http = createServer((_req, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    engineWs.attach(http);
    channelWs.attach(http);
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    port = (http.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });

  /** A raw upgrade; resolves with the first status line answered. */
  function upgrade(target: string, origin?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1');
      let answered = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`no answer for ${target} from ${origin}`));
      }, 4_000);
      socket.on('connect', () => {
        socket.write(
          `GET ${target} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${port}\r\n` +
            (origin ? `Origin: ${origin}\r\n` : '') +
            'Connection: Upgrade\r\n' +
            'Upgrade: websocket\r\n' +
            'Sec-WebSocket-Version: 13\r\n' +
            `Sec-WebSocket-Protocol: bearer, ${JWT}\r\n` +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'
        );
      });
      socket.on('data', (chunk) => {
        answered += chunk.toString('latin1');
        if (answered.includes('\r\n')) {
          clearTimeout(timer);
          socket.destroy();
          resolve(answered.split('\r\n')[0]);
        }
      });
      socket.on('close', () => {
        clearTimeout(timer);
        resolve(answered.split('\r\n')[0]);
      });
      socket.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  const PATHS = [`/ws/table/${TABLE}`, '/ws/multi', '/ws/channel'];

  it.each(PATHS)('%s from a foreign page is 403', async (path) => {
    expect(await upgrade(path, 'https://evil.example')).toBe('HTTP/1.1 403 Forbidden');
  });

  it('the table socket still opens for our origin and for a caller with no Origin', async () => {
    expect(await upgrade(`/ws/table/${TABLE}`, 'https://smarter.poker')).toBe('HTTP/1.1 101 Switching Protocols');
    expect(await upgrade(`/ws/table/${TABLE}`)).toBe('HTTP/1.1 101 Switching Protocols');
  });

  it('the rule itself: absent passes, ours passes, foreign and repeated fail', () => {
    expect(upgradeOriginAllowed(undefined)).toBe(true);
    expect(upgradeOriginAllowed('capacitor://localhost')).toBe(true);
    expect(upgradeOriginAllowed('https://evil.example')).toBe(false);
    expect(upgradeOriginAllowed(['https://smarter.poker', 'https://evil.example'])).toBe(false);
  });
});

describe('LAW 3 - no engine source or engine Caddyfile writes a wildcard Allow-Origin', () => {
  const SRC = join(__dirname, '..');
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(full);
    }
    return out;
  }

  it('engine source', () => {
    const offenders = walk(SRC).filter((f) =>
      /['"]Access-Control-Allow-Origin['"]\s*[:,]\s*['"]\*['"]/i.test(readFileSync(f, 'utf8'))
    );
    expect(offenders).toEqual([]);
  });

  it('server/Caddyfile', () => {
    const caddy = readFileSync(join(SRC, '..', 'Caddyfile'), 'utf8').replace(/#.*$/gm, '');
    expect(caddy).not.toMatch(/Access-Control-Allow-Origin\s+\*/i);
  });
});
