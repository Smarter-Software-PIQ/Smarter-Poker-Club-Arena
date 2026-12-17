/**
 * THE ENGINE STARTS WARM, AND A DATABASE THAT NEVER ANSWERS CANNOT HOLD ITS START (2026-12-17).
 *
 * Registry: docs/laws.d/the-engine-starts-warm-and-never-waits-on-a-cold-database.md
 * History:  docs/changelog/2026-12-17-the-engine-starts-warm.md
 *
 * Over-budget cash hands on December 17 were read as "the engine starts cold after each restart". The
 * measurement says otherwise (the write-up has the numbers): in the fifteen minutes after each of the
 * day's boots 2.11 percent of graded cash hands ran over budget against 2.68 percent for the rest of the
 * day, and the database time of the hand-path calls in the first two minutes after the 19:00 UTC boot was
 * at or below steady state. What keeps it that way is pinned here, on the real transport (Node's own fetch
 * and undici pool against a real local HTTP server), not on a stand-in:
 *
 *   1. The boot warm-up opens keep-alive sockets on the same pool the engine's calls use, and the first
 *      calls after boot ride those sockets: no new connection, no handshake on the first hand.
 *   2. A database that accepts the connection and never answers holds the warm-up for its own deadline and
 *      no longer, so the engine still starts.
 *   3. A count read (supabase-js `head: true`, an HTTP HEAD) keeps its socket on the engine's pool. undici
 *      closes the connection after every HEAD it sends, which threw away a warm socket about once a second
 *      all day and made the boot warm-up (four HEAD probes) warm nothing. Callers read the same answers.
 *   4. Every way the engine starts (leader, standby, handoff successor, successor takeover) passes through
 *      the warm-up, and it is awaited before the leadership claim, so nothing that decides a cutover's
 *      readiness can pass before it.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  createSupabaseKeepAliveDispatcher,
  getSupabaseKeepAliveStats,
  SUPABASE_KEEP_ALIVE_WARM_PATH,
  SUPABASE_KEEP_ALIVE_WARM_TIMEOUT_MS,
  warmSupabaseKeepAlivePool,
} from './client.js';

interface FakeDatabase {
  url: string;
  connections: () => number;
  requests: () => number;
  seen: string[];
  close: () => Promise<void>;
}

const open: FakeDatabase[] = [];
const agents: Array<{ close?: () => Promise<void> }> = [];

afterEach(async () => {
  for (const agent of agents.splice(0)) await agent.close?.().catch(() => undefined);
  for (const db of open.splice(0)) await db.close();
});

/** A real HTTP server on loopback. `answerAfterMs` null never answers at all. */
async function fakeDatabase(answerAfterMs: number | null): Promise<FakeDatabase> {
  let connections = 0;
  let requests = 0;
  const seen: string[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    requests += 1;
    seen.push(`${req.method} ${req.url}`);
    req.resume();
    if (answerAfterMs === null) return; // the database that never answers
    setTimeout(() => {
      // As PostgREST answers: a sized body (also on HEAD) and the connection kept open.
      // A count read's answer carries the count in Content-Range, as PostgREST's does.
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': '2',
        'content-range': '*/42',
      });
      res.end(req.method === 'HEAD' ? undefined : '[]');
    }, answerAfterMs);
  });
  server.keepAliveTimeout = 60_000;
  server.on('connection', (socket: Socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const db: FakeDatabase = {
    url: `http://127.0.0.1:${port}`,
    connections: () => connections,
    requests: () => requests,
    seen,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  open.push(db);
  return db;
}

/** The engine's own keep-alive pool, built exactly as production builds it. */
function engineDispatcher(): unknown {
  const dispatcher = createSupabaseKeepAliveDispatcher();
  expect(
    dispatcher,
    'the shared keep-alive pool must be buildable from the global dispatcher'
  ).toBeDefined();
  agents.push(dispatcher as { close?: () => Promise<void> });
  return dispatcher;
}

/**
 * Let the pool take back the sockets the last answers released (it does so a turn or two after the body is
 * read). Waits on the pool's own statistics, not on the clock: done when nothing is running or queued on it.
 */
async function settle(...dispatchers: unknown[]): Promise<void> {
  for (let turn = 0; turn < 10_000; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const busy = dispatchers.some((d) => {
      const totals = getSupabaseKeepAliveStats(d)?.totals;
      return totals !== undefined && totals.running + totals.pending + totals.queued > 0;
    });
    if (!busy && turn >= 2) return;
  }
  throw new Error('the pool never took its sockets back');
}

/** A supabase-js count read: `.select('id', { count: 'exact', head: true })` is a HEAD. */
async function countRead(db: FakeDatabase, dispatcher: unknown): Promise<string> {
  const res = await fetch(`${db.url}/rest/v1/tournament_players?select=id`, {
    method: 'HEAD',
    headers: { prefer: 'count=exact' },
    dispatcher,
  } as RequestInit);
  const body = await res.text();
  return `head:${res.status}:${res.headers.get('content-range')}:${body}`;
}

async function postAnswer(db: FakeDatabase, dispatcher: unknown): Promise<string> {
  const res = await fetch(`${db.url}/rest/v1/rpc/fn_hand_path_probe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    dispatcher,
  } as RequestInit);
  return res.text();
}

/** One between-hands call on the engine's pool, as the PostgREST client sends it. */
async function handCall(db: FakeDatabase, dispatcher: unknown): Promise<void> {
  const res = await fetch(`${db.url}/rest/v1/rpc/fn_hand_path_probe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    dispatcher,
  } as RequestInit);
  await res.text();
}

describe('the engine starts warm (2026-12-17)', () => {
  it('the first calls after boot ride the sockets the warm-up opened: no new connection on the first hand', async () => {
    const db = await fakeDatabase(25);
    let dispatcher: unknown;
    await warmSupabaseKeepAlivePool(4, {
      url: db.url,
      skipVitestGuard: true,
      timeoutMs: SUPABASE_KEEP_ALIVE_WARM_TIMEOUT_MS,
      resolveDispatcher: () => (dispatcher = engineDispatcher()),
    });
    expect(dispatcher).toBeDefined();
    await settle(dispatcher);
    // One probe on Node's own global pool (it builds the global dispatcher), three on the engine's pool.
    expect(db.requests()).toBe(4);
    const warmConnections = db.connections();
    expect(warmConnections).toBe(4);
    // Never HEAD: undici closes a connection after every HEAD request (client-h1.js, kReset), which is how the
    // warm-up of 2026-12-16 warmed nothing. The probe is a GET that never reaches Postgres.
    expect(db.seen.slice(0, 4)).toEqual(Array(4).fill(`GET ${SUPABASE_KEEP_ALIVE_WARM_PATH}`));

    // The first hand: three concurrent between-hands calls, then a second round, all on warm sockets.
    await Promise.all([
      handCall(db, dispatcher),
      handCall(db, dispatcher),
      handCall(db, dispatcher),
    ]);
    await settle(dispatcher);
    await Promise.all([
      handCall(db, dispatcher),
      handCall(db, dispatcher),
      handCall(db, dispatcher),
    ]);
    expect(db.requests()).toBe(10);
    expect(db.connections(), 'a first-hand call opened a fresh connection').toBe(warmConnections);
    // /health still reads the pool it reports on.
    expect(getSupabaseKeepAliveStats(dispatcher)?.totals.connected).toBe(3);
  });

  it('a count read (HEAD) keeps its socket on the engine pool, where a plain undici pool throws it away', async () => {
    const db = await fakeDatabase(5);
    await fetch(`${db.url}/rest/v1/`, { method: 'HEAD' }); // builds the global dispatcher
    const Plain = (
      globalThis as unknown as Record<PropertyKey, { constructor: new (o: object) => unknown }>
    )[Symbol.for('undici.globalDispatcher.1')].constructor;
    const plain = new Plain({
      keepAliveTimeout: 30_000,
      keepAliveMaxTimeout: 60_000,
      connections: 128,
    });
    agents.push(plain as { close?: () => Promise<void> });
    const engine = engineDispatcher();

    const mixedCalls = async (dispatcher: unknown): Promise<string[]> => {
      const before = db.connections();
      const answers: string[] = [];
      for (let i = 0; i < 6; i++) {
        answers.push(
          i % 2 === 0 ? await countRead(db, dispatcher) : `post:${await postAnswer(db, dispatcher)}`
        );
        await settle(dispatcher);
      }
      answers.push(`connections:${db.connections() - before}`);
      return answers;
    };

    const viaPlain = await mixedCalls(plain);
    const viaEngine = await mixedCalls(engine);
    // The defect: undici closes after every HEAD, so each count read costs the call after it a new connection
    // (six calls, four handshakes).
    expect(viaPlain.at(-1)).toBe('connections:4');
    // The engine pool: one connection for all six calls.
    expect(viaEngine.at(-1)).toBe('connections:1');
    // And nothing the caller reads changes: same statuses, same count headers, same bodies.
    expect(viaEngine.slice(0, -1)).toEqual(viaPlain.slice(0, -1));
    expect(viaEngine.slice(0, -1)).toEqual([
      'head:200:*/42:',
      'post:[]',
      'head:200:*/42:',
      'post:[]',
      'head:200:*/42:',
      'post:[]',
    ]);
  });

  it('without the warm-up the first hand is what opens the connections (the cost the warm-up removes)', async () => {
    const db = await fakeDatabase(25);
    // Make sure the global dispatcher exists, then build a pool no warm-up has touched.
    await fetch(`${db.url}/rest/v1/`, { method: 'HEAD' });
    const before = db.connections();
    const dispatcher = engineDispatcher();
    await Promise.all([
      handCall(db, dispatcher),
      handCall(db, dispatcher),
      handCall(db, dispatcher),
    ]);
    expect(db.connections() - before).toBe(3);
  });

  it('a database that accepts and never answers holds the warm-up only for its deadline, so the engine still starts', async () => {
    const db = await fakeDatabase(null);
    const deadlineMs = 300;
    const startedAt = performance.now();
    await expect(
      warmSupabaseKeepAlivePool(4, {
        url: db.url,
        skipVitestGuard: true,
        timeoutMs: deadlineMs,
        resolveDispatcher: () => engineDispatcher(),
      })
    ).resolves.toBeUndefined();
    const elapsedMs = performance.now() - startedAt;
    // The probe did reach the database, and the warm-up still returned: a ceiling, not a measurement.
    expect(db.requests()).toBeGreaterThanOrEqual(1);
    expect(elapsedMs).toBeLessThan(2_000);
  });

  it('the production deadline is the two-second bound the boot was promised, and the probe is never HEAD', () => {
    expect(SUPABASE_KEEP_ALIVE_WARM_TIMEOUT_MS).toBe(2_000);
    expect(SUPABASE_KEEP_ALIVE_WARM_PATH).toBe('/auth/v1/health');
    const client = readFileSync(join(__dirname, 'client.ts'), 'utf8');
    const fn = client.slice(client.indexOf('export async function warmSupabaseKeepAlivePool('));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    expect(body).not.toMatch(/method:\s*'HEAD'/);
    expect(body).toMatch(/method:\s*'GET'/);
    // The body is read to the end; a cancelled body can cost the socket.
    expect(body).toContain('arrayBuffer');
    expect(body).not.toMatch(/body\??\.cancel/);
  });

  it('every way the engine starts passes through the warm-up before the leadership claim', () => {
    const source = readFileSync(join(__dirname, '..', '..', 'GameServer.ts'), 'utf8');
    const start = source.indexOf('private async performStart(');
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf('\n  }\n', start));

    const warm = body.indexOf('await warmSupabaseKeepAlivePool(');
    expect(warm, 'performStart must await the boot warm-up').toBeGreaterThan(-1);
    // Awaited, not fired and forgotten: a start that skips the wait would claim before it is warm.
    expect(body).not.toMatch(/void\s+warmSupabaseKeepAlivePool\(/);

    // Before the leadership claim, the standby stand-down and the first table is adopted.
    expect(body.indexOf('renewLeadership(')).toBeGreaterThan(warm);
    expect(body.indexOf("if (role === 'standby')")).toBeGreaterThan(warm);
    expect(body.indexOf('markBootedAsStandby()')).toBeGreaterThan(warm);

    // The only return before it is the inert successor in maintenance or test mode, which deals nothing.
    const beforeWarm = body.slice(0, warm);
    const earlyReturns = beforeWarm.match(/\breturn\b/g) ?? [];
    expect(earlyReturns).toHaveLength(1);
    expect(beforeWarm).toContain('if (handoffSuccessorBoot && (maintenanceMode || testTableId))');

    // The successor takeover runs this same performStart again, so it warms too.
    expect(source).toMatch(/await this\.performStart\(generation\);/);
  });
});
