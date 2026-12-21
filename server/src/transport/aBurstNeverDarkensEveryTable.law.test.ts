// LAW (2026-12-21): a burst of frames never closes a socket that carries several tables, a flood still
// does, and the channel socket can always take the largest subscription replay this server permits.
//
// What a player saw: all four tables go to "Reconnecting" at once after returning to the page or after
// one missed update; and, for a player in many clubs and events, club, lobby, tournament and wallet
// updates that stopped and came back on a loop.
//
// The cause: both socket servers closed a socket on the 31st frame of one second. The table client sent
// one RESYNC per out-of-order update, and the channel client re-sent every subscription in one burst
// while this server allows 64 clubs and 64 tournaments. See inboundFrameRate.ts.
//
// Synthetic transport identities explicitly retain a live durable session.
vi.mock('../services/PlayerSessionAccess.js', () => ({
  playerSessionVerdict: vi.fn(async () => 'alive'),
}));

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readMember = vi.hoisted(() => vi.fn());
const auditInsert = vi.hoisted(() => vi.fn(async () => ({ error: null })));
vi.mock('../services/supabase.js', () => ({
  supabase: {
    rpc: vi.fn(),
    auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: null })) },
    from: vi.fn(() => ({
      insert: auditInsert,
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: readMember }) }) }),
    })),
  },
  default: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/supabase/handFacts.js', () => ({
  captureAllInEquity: vi.fn(),
  captureRitEvent: vi.fn(),
}));

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHANNEL_INBOUND_BURST,
  CHANNEL_PERMITTED_REPLAY_FRAMES,
  ChannelWebSocketServer,
  MAX_CLUB_SUBSCRIPTIONS_PER_USER,
  MAX_TOURNAMENT_SUBSCRIPTIONS_PER_USER,
} from './ChannelWebSocketServer.js';
import { CLOSE_RATE_LIMITED, EngineWebSocketServer } from './EngineWebSocketServer.js';
import { PRIVATE_RECORD_MAX_TOPICS_PER_CONNECTION } from './PrivateRecordSubscriptions.js';
import { TableStateHub } from './TableStateHub.js';
import {
  INBOUND_FRAMES_PER_WINDOW,
  INBOUND_WINDOW_MS,
  TABLE_FLOOD_FRAMES_PER_WINDOW,
  TABLE_FLOOD_GRACE_MS,
  admitChannelFrame,
  admitTableFrame,
  channelInboundBurst,
  newChannelFrameRateState,
  type TableFrameRateState,
} from './inboundFrameRate.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (name: string) => readFileSync(join(HERE, name), 'utf8');

const TABLES = [1, 2, 3, 4].map((n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`);
const allowed = {
  allowed: true,
  reason: 'club_member' as const,
  clubId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  banned: false,
  ipRestricted: false,
};

class FakeWs {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  handlers = new Map<string, (...args: unknown[]) => void>();
  close = vi.fn((_code?: number, _reason?: string) => {
    this.readyState = 2;
  });
  terminate = vi.fn(() => {
    this.readyState = 3;
    this.handlers.get('close')?.();
  });
  on(event: string, handler: (...args: unknown[]) => void) {
    this.handlers.set(event, handler);
  }
  send(data: string, complete?: (error?: Error) => void) {
    this.sent.push(data);
    complete?.();
  }
  receive(frame: unknown) {
    this.handlers.get('message')?.(Buffer.from(JSON.stringify(frame)));
  }
  snapshots(tableId: string): number {
    return this.sent.filter((raw) => {
      const frame = JSON.parse(raw) as { type?: string; tableId?: string };
      return frame.type === 'SNAPSHOT' && frame.tableId === tableId;
    }).length;
  }
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe('the table frame rate: a burst is dropped, a flood is closed', () => {
  const fresh = (): TableFrameRateState => ({ inboundCount: 0, inboundWindowStart: 0 });

  it('serves the steady rate, drops the excess of one burst, and is clean again the next second', () => {
    const state = fresh();
    const verdicts = Array.from({ length: 200 }, () => admitTableFrame(state, 1_000));
    expect(verdicts.filter((v) => v === 'serve')).toHaveLength(INBOUND_FRAMES_PER_WINDOW);
    expect(verdicts.filter((v) => v === 'drop')).toHaveLength(200 - INBOUND_FRAMES_PER_WINDOW);
    expect(verdicts).not.toContain('close');
    // The next second is served in full: the burst left nothing behind.
    for (let i = 0; i < INBOUND_FRAMES_PER_WINDOW; i++)
      expect(admitTableFrame(state, 1_000 + INBOUND_WINDOW_MS)).toBe('serve');
  });

  it('a burst every few seconds for ten minutes never closes: the run ends with every clean second', () => {
    const state = fresh();
    for (let second = 0; second < 600; second += 3) {
      for (let i = 0; i < 120; i++)
        expect(admitTableFrame(state, second * 1_000)).not.toBe('close');
      // One ordinary second in between.
      for (let i = 0; i < 5; i++)
        expect(admitTableFrame(state, second * 1_000 + INBOUND_WINDOW_MS)).toBe('serve');
    }
  });

  it('a sender that stays past the rate is closed once the grace is over, and not before', () => {
    const state = fresh();
    let closedAt = -1;
    // 40 frames every second, without one clean second.
    for (let ms = 0; ms < 20_000 && closedAt < 0; ms += 25) {
      if (admitTableFrame(state, ms) === 'close') closedAt = ms;
    }
    expect(closedAt).toBeGreaterThanOrEqual(TABLE_FLOOD_GRACE_MS);
    expect(closedAt).toBeLessThan(TABLE_FLOOD_GRACE_MS + 2 * INBOUND_WINDOW_MS);
  });

  it('one second past the ceiling is closed at once', () => {
    const state = fresh();
    const verdicts = Array.from({ length: TABLE_FLOOD_FRAMES_PER_WINDOW + 1 }, () =>
      admitTableFrame(state, 5_000)
    );
    expect(verdicts.indexOf('close')).toBe(TABLE_FLOOD_FRAMES_PER_WINDOW);
  });

  it('the grace is bounded and the ceiling is far above any burst a table client can make', () => {
    expect(TABLE_FLOOD_GRACE_MS).toBeGreaterThanOrEqual(2 * INBOUND_WINDOW_MS);
    expect(TABLE_FLOOD_GRACE_MS).toBeLessThanOrEqual(10 * INBOUND_WINDOW_MS);
    expect(TABLE_FLOOD_FRAMES_PER_WINDOW).toBeGreaterThanOrEqual(10 * INBOUND_FRAMES_PER_WINDOW);
  });
});

describe('the multiplexed table socket', () => {
  let sockets: FakeWs[];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'));
    sockets = [];
  });
  afterEach(() => {
    for (const ws of sockets) ws.terminate();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function fourTables() {
    const hub = new TableStateHub();
    const onDisconnect = vi.fn();
    const server = new EngineWebSocketServer({
      hub,
      tableExists: () => true,
      authorizeConnection: vi.fn(async () => allowed),
      onConnect: vi.fn(),
      onDisconnect,
      onResync: vi.fn(),
      onAlive: vi.fn(),
    });
    for (const table of TABLES) hub.publish(table, { pot: 10 });
    const ws = new FakeWs();
    sockets.push(ws);
    (
      server as unknown as { onUpgradedMux(ws: unknown, userId: string, ip: string | null): void }
    ).onUpgradedMux(ws, 'hero', '198.51.100.1');
    for (const table of TABLES) ws.receive({ type: 'SUBSCRIBE', tableId: table });
    await flush();
    for (const table of TABLES) expect(hub.subscriberCount(table)).toBe(1);
    // A new second, so the subscribes above are not part of what is measured.
    await vi.advanceTimersByTimeAsync(INBOUND_WINDOW_MS);
    return { hub, server, ws, onDisconnect };
  }

  it('a RESYNC burst from four tables in one instant keeps all four tables and is answered', async () => {
    const f = await fourTables();
    const before = TABLES.map((table) => f.ws.snapshots(table));
    // What the old client sent: one RESYNC per out-of-order update, for every table, in one task.
    for (let i = 0; i < 40; i++)
      for (const table of TABLES) f.ws.receive({ type: 'RESYNC', tableId: table });
    await flush();
    expect(f.ws.close).not.toHaveBeenCalled();
    expect(f.server.connectionCount()).toBe(1);
    for (const table of TABLES) expect(f.hub.subscriberCount(table)).toBe(1);
    expect(f.onDisconnect).not.toHaveBeenCalled();
    // Every table was answered with at least one fresh snapshot before the excess was dropped.
    TABLES.forEach((table, i) => expect(f.ws.snapshots(table)).toBeGreaterThan(before[i]!));
    expect(f.server.inboundRateStats()).toEqual({
      inboundFramesDropped: 160 - INBOUND_FRAMES_PER_WINDOW,
      inboundFloodCloses: 0,
    });

    // And the socket is whole afterwards: the next second's RESYNC is served.
    await vi.advanceTimersByTimeAsync(INBOUND_WINDOW_MS);
    const after = f.ws.snapshots(TABLES[3]!);
    f.ws.receive({ type: 'RESYNC', tableId: TABLES[3] });
    await flush();
    expect(f.ws.snapshots(TABLES[3]!)).toBe(after + 1);
  });

  it('a flood that does not stop is still closed, and every table is released', async () => {
    const f = await fourTables();
    // 50 frames every second for as long as it takes.
    for (let second = 0; second < 12 && f.ws.close.mock.calls.length === 0; second++) {
      for (let i = 0; i < 50; i++) f.ws.receive({ type: 'PONG', ts: i });
      await vi.advanceTimersByTimeAsync(INBOUND_WINDOW_MS);
    }
    expect(f.ws.close).toHaveBeenCalledWith(CLOSE_RATE_LIMITED, 'rate-limited');
    expect(f.server.connectionCount()).toBe(0);
    for (const table of TABLES) expect(f.hub.subscriberCount(table)).toBe(0);
    expect(f.server.inboundRateStats().inboundFloodCloses).toBe(1);
  });

  it('an outsized burst in one second is closed at once', async () => {
    const f = await fourTables();
    for (let i = 0; i <= TABLE_FLOOD_FRAMES_PER_WINDOW; i++) f.ws.receive({ type: 'PONG', ts: i });
    expect(f.ws.close).toHaveBeenCalledWith(CLOSE_RATE_LIMITED, 'rate-limited');
  });

  it('the socket server no longer closes on a typed per-second count', () => {
    const engine = source('EngineWebSocketServer.ts');
    expect(engine).toMatch(/admitTableFrame\(conn, Date\.now\(\)\)/);
    expect(engine).not.toMatch(/INBOUND_RATE_LIMIT/);
  });
});

describe('the channel socket takes the largest replay its own caps permit', () => {
  let server: ChannelWebSocketServer;
  let sockets: FakeWs[];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'));
    readMember.mockReset().mockResolvedValue({ data: null, error: null });
    server = new ChannelWebSocketServer();
    sockets = [];
  });
  afterEach(() => {
    for (const ws of sockets) ws.terminate();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const open = (userId: string) => {
    const ws = new FakeWs();
    sockets.push(ws);
    (server as unknown as { onUpgraded(ws: unknown, userId: string): void }).onUpgraded(ws, userId);
    return ws;
  };
  const id = (prefix: string, i: number) =>
    `${prefix.repeat(8)}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;

  it('the allowance is computed from the caps, not typed', () => {
    expect(CHANNEL_PERMITTED_REPLAY_FRAMES).toBe(
      MAX_CLUB_SUBSCRIPTIONS_PER_USER * 2 +
        MAX_TOURNAMENT_SUBSCRIPTIONS_PER_USER +
        PRIVATE_RECORD_MAX_TOPICS_PER_CONNECTION +
        1
    );
    expect(CHANNEL_INBOUND_BURST).toBe(channelInboundBurst(CHANNEL_PERMITTED_REPLAY_FRAMES));
    expect(CHANNEL_INBOUND_BURST).toBeGreaterThan(CHANNEL_PERMITTED_REPLAY_FRAMES);
    const channel = source('ChannelWebSocketServer.ts');
    expect(channel).toMatch(/admitChannelFrame\(conn, CHANNEL_INBOUND_BURST, Date\.now\(\)\)/);
    expect(channel).not.toMatch(/INBOUND_RATE_LIMIT/);
    // The topic cap the allowance counts is the one the subscriptions enforce.
    expect(source('PrivateRecordSubscriptions.ts')).toMatch(
      /this\.topics\.size >= PRIVATE_RECORD_MAX_TOPICS_PER_CONNECTION/
    );
  });

  it('64 clubs with presence, 64 tournaments and the lobby, 193 frames at once, keep the socket', async () => {
    // Written with the numbers a player meets, not the constants, so it reads the same on any source.
    const ws = open('many-clubs');
    for (let i = 0; i < 64; i++) {
      ws.receive({ type: 'JOIN_CLUB', clubId: id('c', i) });
      ws.receive({ type: 'UPDATE_PRESENCE', clubId: id('c', i), status: 'online' });
    }
    for (let i = 0; i < 64; i++) ws.receive({ type: 'JOIN_TOURNAMENT', tournamentId: id('d', i) });
    ws.receive({ type: 'JOIN_LOBBY' });
    await flush();
    expect(ws.close).not.toHaveBeenCalled();
    expect(server.connectionCount()).toBe(1);
  });

  it('the whole permitted replay in one instant, right after connect, does not close the socket', async () => {
    const ws = open('replay-everything');
    for (let i = 0; i < MAX_CLUB_SUBSCRIPTIONS_PER_USER; i++) {
      ws.receive({ type: 'JOIN_CLUB', clubId: id('c', i) });
      ws.receive({ type: 'UPDATE_PRESENCE', clubId: id('c', i), status: 'online' });
    }
    for (let i = 0; i < MAX_TOURNAMENT_SUBSCRIPTIONS_PER_USER; i++)
      ws.receive({ type: 'JOIN_TOURNAMENT', tournamentId: id('d', i) });
    // The private-record joins are counted as frames only: a real join starts a database listener.
    for (let i = 0; i < PRIVATE_RECORD_MAX_TOPICS_PER_CONNECTION; i++)
      ws.receive({ type: 'CHANNEL_PONG' });
    ws.receive({ type: 'JOIN_LOBBY' });
    // And what else a page says in the same second.
    for (let i = 0; i < 10; i++) ws.receive({ type: 'CHANNEL_PONG' });
    await flush();
    expect(ws.close).not.toHaveBeenCalled();
    expect(server.connectionCount()).toBe(1);
  });

  it('the replay again three minutes later, and again, never closes it', async () => {
    const ws = open('reassert');
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < CHANNEL_PERMITTED_REPLAY_FRAMES; i++)
        ws.receive({ type: 'CHANNEL_PONG' });
      expect(ws.close).not.toHaveBeenCalled();
      // The client re-asserts every 180 s; the allowance refills in about ten.
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(server.connectionCount()).toBe(1);
  });

  it('a real flood is still closed 4429', () => {
    const ws = open('flood');
    for (let i = 0; i < CHANNEL_INBOUND_BURST; i++) ws.receive({ type: 'CHANNEL_PONG' });
    expect(ws.close).not.toHaveBeenCalled();
    ws.receive({ type: 'CHANNEL_PONG' });
    expect(ws.close).toHaveBeenCalledWith(4429, 'rate-limited');
    expect(server.connectionCount()).toBe(0);
  });

  it('the allowance refills at the steady rate and never past the burst', () => {
    const state = newChannelFrameRateState(100, 0);
    for (let i = 0; i < 100; i++) expect(admitChannelFrame(state, 100, 0)).toBe(true);
    expect(admitChannelFrame(state, 100, 0)).toBe(false);
    // One window later: exactly one window's worth.
    let served = 0;
    while (admitChannelFrame(state, 100, INBOUND_WINDOW_MS)) served++;
    expect(served).toBe(INBOUND_FRAMES_PER_WINDOW);
    // A day later: the burst, no more.
    served = 0;
    while (admitChannelFrame(state, 100, 86_400_000)) served++;
    expect(served).toBe(100);
    // A sender held at the steady rate is served for ever.
    for (let ms = 86_400_000 + 1_000; ms < 86_400_000 + 600_000; ms += 1_000)
      for (let i = 0; i < INBOUND_FRAMES_PER_WINDOW; i++)
        expect(admitChannelFrame(state, 100, ms)).toBe(true);
  });
});
