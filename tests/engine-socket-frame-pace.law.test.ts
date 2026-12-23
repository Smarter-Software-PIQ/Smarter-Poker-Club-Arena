// LAW (2026-12-21): what the page sends on an engine socket BY ITSELF never passes what the engine accepts.
//
// What a player saw: every open table going to "Reconnecting" together after one missed update or a return
// to the page; and, for a player in many clubs and events, club, lobby, tournament and wallet updates that
// kept dropping out.
//
// The cause, both times: the page answered an EVENT with frames at the event's rate.
//   - Table socket. A missed state frame makes every following update out of order, and each one sent a
//     RESYNC. A returning page drains its queue in one task, so that was dozens of RESYNCs at once per
//     table, on a socket the engine closed past 30 frames a second, and the multiplexed socket carries up
//     to four tables.
//   - Channel socket. On connect, on a return and every three minutes the client re-sent every
//     subscription in one burst (plus up to 100 queued requests on connect) into the same limit, while the
//     engine allows 64 clubs and 64 tournaments.
//
// The engine's half is pinned by server/src/transport/aBurstNeverDarkensEveryTable.law.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../src/services/clientConnectionBeacon', () => ({ reportConnectionEvent: vi.fn() }));
vi.mock('../src/lib/sessionRevoked', () => ({
  handleEngineAuthRejection: vi.fn(async () => 'unknown'),
}));

import {
  CHANNEL_REPLAY_FRAMES_PER_TICK,
  CHANNEL_REPLAY_TICK_MS,
  createFramePacer,
} from '../src/services/channelReplayPacing';
import {
  INBOUND_FRAMES_PER_WINDOW,
  INBOUND_WINDOW_MS,
} from '../server/src/transport/inboundFrameRate';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  url: string;
  readyState = 0;
  sent: Array<{ at: number; frame: Record<string, unknown> }> = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: { code?: number; reason?: string }) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push({ at: Date.now(), frame: JSON.parse(data) as Record<string, unknown> });
  }
  close(code?: number, reason?: string) {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  _open() {
    this.readyState = 1;
    this.onopen?.();
  }
  _frame(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
  ofType(type: string) {
    return this.sent.filter((entry) => entry.frame.type === type);
  }
  /** The most frames sent inside any span of `windowMs`. */
  worstWindow(windowMs: number): number {
    let worst = 0;
    for (let i = 0; i < this.sent.length; i++) {
      let n = 0;
      for (let j = i; j < this.sent.length && this.sent[j].at - this.sent[i].at < windowMs; j++)
        n++;
      worst = Math.max(worst, n);
    }
    return worst;
  }
}

const TABLE = 'aaaaaaaa-2222-4222-8222-222222222222';
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

let mod: typeof import('../src/services/EngineStateClient');

beforeEach(async () => {
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'));
  localStorage.clear();
  // One socket per table: the pacing under test is per table and the mux only relabels the frame.
  localStorage.setItem('ca_ws_mux', '0');
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
  vi.resetModules();
  mod = await import('../src/services/EngineStateClient');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function table(tableId = TABLE) {
  const onSnapshot = vi.fn();
  const client = new mod.EngineStateClient({
    baseUrl: 'https://engine.example',
    tableId,
    getToken: async () => 'jwt-token',
    onSnapshot,
  });
  void client.connect();
  await tick();
  const ws = FakeWebSocket.instances.at(-1)!;
  ws._open();
  ws._frame({ type: 'SNAPSHOT', seq: 10, state: { pot: 10 } });
  await tick();
  expect(onSnapshot).toHaveBeenCalledTimes(1);
  return { client, ws, onSnapshot };
}

describe('a table asks for one snapshot at a time', () => {
  it('a burst of out-of-order updates is one RESYNC, not one each', async () => {
    const { client, ws } = await table();
    try {
      // One state frame was missed: seq 11 never arrived, and sixty later updates do, in one task.
      for (let seq = 12; seq < 72; seq++)
        ws._frame({ type: 'DELTA', prev: seq - 1, seq, patch: [] });
      await tick();
      expect(ws.ofType('RESYNC')).toHaveLength(1);
      // Before the fix this was sixty, sent in the same instant.
      expect(ws.worstWindow(INBOUND_WINDOW_MS)).toBeLessThan(INBOUND_FRAMES_PER_WINDOW);
    } finally {
      client.disconnect();
    }
  });

  it('the snapshot answers it, the held request gets one follow-up, and then nothing more is asked', async () => {
    const { client, ws, onSnapshot } = await table();
    try {
      for (let seq = 12; seq < 40; seq++)
        ws._frame({ type: 'DELTA', prev: seq - 1, seq, patch: [] });
      await tick();
      expect(ws.ofType('RESYNC')).toHaveLength(1);
      ws._frame({ type: 'SNAPSHOT', seq: 39, state: { pot: 39 } });
      await tick();
      // Updates held back behind the first RESYNC may be newer than its snapshot: one follow-up.
      expect(ws.ofType('RESYNC')).toHaveLength(2);
      ws._frame({ type: 'SNAPSHOT', seq: 39, state: { pot: 39 } });
      await tick();
      expect(onSnapshot).toHaveBeenLastCalledWith({ pot: 39 }, 39);
      // In order again: applied, nothing asked.
      ws._frame({
        type: 'DELTA',
        prev: 39,
        seq: 40,
        patch: [{ op: 'replace', path: '/pot', value: 40 }],
      });
      await tick(5_000);
      expect(onSnapshot).toHaveBeenLastCalledWith({ pot: 40 }, 40);
      expect(ws.ofType('RESYNC')).toHaveLength(2);
    } finally {
      client.disconnect();
    }
  });

  it('a snapshot that never comes is asked for again once, after the wait, without any new update', async () => {
    const { client, ws } = await table();
    try {
      for (let seq = 12; seq < 20; seq++)
        ws._frame({ type: 'DELTA', prev: seq - 1, seq, patch: [] });
      await tick();
      expect(ws.ofType('RESYNC')).toHaveLength(1);
      await tick(mod.EngineStateClient.RESYNC_OUTSTANDING_MS - 1);
      expect(ws.ofType('RESYNC')).toHaveLength(1);
      await tick(1);
      expect(ws.ofType('RESYNC')).toHaveLength(2);
      // And it does not turn into a timer that asks for ever.
      await tick(mod.EngineStateClient.RESYNC_OUTSTANDING_MS * 2);
      expect(ws.ofType('RESYNC')).toHaveLength(2);
    } finally {
      client.disconnect();
    }
  });

  it('a lone gap is still asked about at once, and a new gap after the answer is asked about at once', async () => {
    const { client, ws } = await table();
    try {
      ws._frame({ type: 'DELTA', prev: 11, seq: 12, patch: [] });
      await tick();
      expect(ws.ofType('RESYNC')).toHaveLength(1);
      ws._frame({ type: 'SNAPSHOT', seq: 12, state: { pot: 12 } });
      await tick();
      ws._frame({ type: 'DELTA', prev: 14, seq: 15, patch: [] });
      await tick();
      expect(ws.ofType('RESYNC')).toHaveLength(2);
    } finally {
      client.disconnect();
    }
  });

  it('a deliberate question is never held: a purchase refresh goes out behind an outstanding RESYNC', async () => {
    const { client, ws } = await table();
    try {
      ws._frame({ type: 'DELTA', prev: 11, seq: 12, patch: [] });
      await tick();
      expect(ws.ofType('RESYNC')).toHaveLength(1);
      client.requestSnapshot();
      expect(ws.ofType('RESYNC')).toHaveLength(2);
    } finally {
      client.disconnect();
    }
  });

  it('four tables returning together stay far under the engine rate on one socket', async () => {
    // The multiplexed socket carries four tables; count what four tables send in the same second.
    const tables: Array<Awaited<ReturnType<typeof table>>> = [];
    for (const n of [3, 4, 5, 6]) tables.push(await table(TABLE.replace(/2/g, String(n))));
    try {
      for (const { ws } of tables)
        for (let seq = 12; seq < 112; seq++)
          ws._frame({ type: 'DELTA', prev: seq - 1, seq, patch: [] });
      await tick();
      for (const { ws } of tables) ws._frame({ type: 'SNAPSHOT', seq: 111, state: { pot: 1 } });
      await tick(INBOUND_WINDOW_MS);
      const sent = tables.reduce((n, { ws }) => n + ws.ofType('RESYNC').length, 0);
      // Two per table at most: the question and its one follow-up.
      expect(sent).toBeLessThanOrEqual(8);
      expect(sent).toBeLessThan(INBOUND_FRAMES_PER_WINDOW / 2);
    } finally {
      for (const { client } of tables) client.disconnect();
    }
  });
});

describe('the channel socket replays its subscriptions under the engine rate', () => {
  const club = (i: number) => `cccccccc-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
  const tournament = (i: number) => `dddddddd-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;

  async function channel(clubs: number, tournaments: number) {
    const client = new mod.EngineChannelClient({
      baseUrl: 'https://engine.example',
      getToken: async () => 'token',
    });
    for (let i = 0; i < clubs; i++) {
      client.send({ type: 'JOIN_CLUB', clubId: club(i) });
      client.send({ type: 'UPDATE_PRESENCE', clubId: club(i), status: 'online' });
    }
    for (let i = 0; i < tournaments; i++)
      client.send({ type: 'JOIN_TOURNAMENT', tournamentId: tournament(i) });
    client.send({ type: 'JOIN_LOBBY' });
    await tick();
    const ws = FakeWebSocket.instances.at(-1)!;
    return { client, ws };
  }

  it('the pace is computed from the engine number, and the engine number is the one the engine enforces', () => {
    expect(CHANNEL_REPLAY_TICK_MS).toBe(INBOUND_WINDOW_MS / 2);
    expect(CHANNEL_REPLAY_FRAMES_PER_TICK).toBe(Math.floor(INBOUND_FRAMES_PER_WINDOW / 3));
    // Two thirds of the engine rate at most: a third is left for what the page says by itself.
    expect(
      (CHANNEL_REPLAY_FRAMES_PER_TICK * INBOUND_WINDOW_MS) / CHANNEL_REPLAY_TICK_MS
    ).toBeLessThanOrEqual((INBOUND_FRAMES_PER_WINDOW * 2) / 3);
    const pacing = read('src/services/channelReplayPacing.ts');
    expect(pacing).toMatch(/from '\.\.\/\.\.\/server\/src\/transport\/inboundFrameRate'/);
    expect(pacing).not.toMatch(/export const CHANNEL_REPLAY_(TICK_MS|FRAMES_PER_TICK) = \d/);
    // Both socket servers take their rate from that one file and from nowhere else.
    for (const file of ['ChannelWebSocketServer.ts', 'EngineWebSocketServer.ts']) {
      const server = read(`server/src/transport/${file}`);
      expect(server, file).toMatch(/from '\.\/inboundFrameRate\.js'/);
      expect(server, file).not.toMatch(/INBOUND_RATE_LIMIT/);
    }
    expect(read('server/src/transport/inboundFrameRate.ts')).toMatch(
      /export const INBOUND_FRAMES_PER_WINDOW = 30;/
    );
    // The replay goes through the pacer, never straight onto the socket.
    const client = read('src/services/EngineStateClient.ts');
    const replay = client.slice(
      client.indexOf('private replayDesiredState('),
      client.indexOf('// 2026-08-22: staleness watchdog + online-event recovery')
    );
    expect(replay).toContain('this.outboundPacer.push(');
    expect(replay).not.toMatch(/ws\.send\(/);
  });

  it('everything the engine permits, replayed on connect, never passes the engine rate in any second', async () => {
    const { client, ws } = await channel(64, 64);
    try {
      ws._open();
      // A small first step leaves at once, as before.
      expect(ws.sent).toHaveLength(CHANNEL_REPLAY_FRAMES_PER_TICK);
      await tick(30_000);
      // All of it arrived, each frame once, in the order it was built.
      expect(ws.ofType('JOIN_CLUB')).toHaveLength(64);
      expect(ws.ofType('UPDATE_PRESENCE')).toHaveLength(64);
      expect(ws.ofType('JOIN_TOURNAMENT')).toHaveLength(64);
      expect(ws.ofType('JOIN_LOBBY')).toHaveLength(1);
      expect(ws.sent).toHaveLength(193);
      // Before the fix: 193 frames in one instant against a limit of 30 a second.
      expect(ws.worstWindow(INBOUND_WINDOW_MS)).toBeLessThanOrEqual(
        (INBOUND_FRAMES_PER_WINDOW * 2) / 3
      );
      expect(ws.sent.at(-1)!.at - ws.sent[0].at).toBeLessThan(12_000);
    } finally {
      client.disconnect();
    }
  });

  it('an ordinary player (a few clubs, one event) replays in the same task, as before', async () => {
    const { client, ws } = await channel(3, 1);
    try {
      ws._open();
      expect(ws.sent.map((entry) => entry.frame.type)).toEqual([
        'JOIN_CLUB',
        'JOIN_CLUB',
        'JOIN_CLUB',
        'UPDATE_PRESENCE',
        'UPDATE_PRESENCE',
        'UPDATE_PRESENCE',
        'JOIN_TOURNAMENT',
        'JOIN_LOBBY',
      ]);
    } finally {
      client.disconnect();
    }
  });

  it('a subscription left while its replay frame was waiting is not joined again', async () => {
    const { client, ws } = await channel(40, 0);
    try {
      ws._open();
      const leaving = club(39);
      expect(ws.ofType('JOIN_CLUB').some((entry) => entry.frame.clubId === leaving)).toBe(false);
      client.send({ type: 'LEAVE_CLUB', clubId: leaving });
      await tick(30_000);
      expect(ws.ofType('LEAVE_CLUB')).toHaveLength(1);
      expect(ws.ofType('JOIN_CLUB').some((entry) => entry.frame.clubId === leaving)).toBe(false);
      expect(ws.ofType('UPDATE_PRESENCE').some((entry) => entry.frame.clubId === leaving)).toBe(
        false
      );
      expect(ws.ofType('JOIN_CLUB')).toHaveLength(39);
    } finally {
      client.disconnect();
    }
  });

  it('a click is never held behind the replay', async () => {
    const { client, ws } = await channel(64, 64);
    try {
      ws._open();
      const before = ws.sent.length;
      client.send({ type: 'REQUEST_HAND_REPLAY', handId: 'hand-1' });
      expect(ws.sent).toHaveLength(before + 1);
      expect(ws.sent.at(-1)!.frame.type).toBe('REQUEST_HAND_REPLAY');
    } finally {
      client.disconnect();
    }
  });

  it('a hundred requests queued while offline follow the replay at the same pace', async () => {
    const client = new mod.EngineChannelClient({
      baseUrl: 'https://engine.example',
      getToken: async () => 'token',
    });
    try {
      client.send({ type: 'JOIN_LOBBY' });
      for (let i = 0; i < 100; i++)
        client.send({ type: 'REQUEST_HAND_REPLAY', handId: `hand-${i}` });
      await tick();
      const ws = FakeWebSocket.instances.at(-1)!;
      ws._open();
      await tick(30_000);
      expect(ws.sent[0].frame.type).toBe('JOIN_LOBBY');
      expect(ws.ofType('REQUEST_HAND_REPLAY').map((entry) => entry.frame.handId)).toEqual(
        Array.from({ length: 100 }, (_, i) => `hand-${i}`)
      );
      expect(ws.worstWindow(INBOUND_WINDOW_MS)).toBeLessThanOrEqual(
        (INBOUND_FRAMES_PER_WINDOW * 2) / 3
      );
    } finally {
      client.disconnect();
    }
  });

  it('a socket that closes mid-replay takes its queue with it; the next socket replays everything', async () => {
    const { client, ws } = await channel(64, 0);
    try {
      ws._open();
      await tick(CHANNEL_REPLAY_TICK_MS);
      const sentOnFirst = ws.sent.length;
      expect(sentOnFirst).toBeLessThan(129);
      ws.close(1006, 'network lost');
      await tick(3_000);
      expect(ws.sent).toHaveLength(sentOnFirst);
      const next = FakeWebSocket.instances.at(-1)!;
      expect(next).not.toBe(ws);
      next._open();
      await tick(30_000);
      expect(next.ofType('JOIN_CLUB')).toHaveLength(64);
      expect(next.ofType('JOIN_LOBBY')).toHaveLength(1);
    } finally {
      client.disconnect();
    }
  });
});

describe('the frame pacer', () => {
  it('sends the first tick at once, the rest one tick at a time, and a skipped frame costs no slot', () => {
    let at = 0;
    const timers: Array<{ due: number; fn: () => void }> = [];
    const out: number[] = [];
    const pacer = createFramePacer<number>({
      send: (n) => {
        if (n % 2) return false;
        out.push(n);
        return true;
      },
      open: () => true,
      perTick: 3,
      tickMs: 100,
      now: () => at,
      setTimer: (fn, ms) => timers.push({ due: at + ms, fn }),
      clearTimer: () => undefined,
    });
    pacer.push(Array.from({ length: 20 }, (_, i) => i));
    expect(out).toEqual([0, 2, 4]);
    const run = () => {
      const next = timers.shift()!;
      at = next.due;
      next.fn();
    };
    run();
    expect(out).toEqual([0, 2, 4, 6, 8, 10]);
    while (timers.length) run();
    expect(out).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18]);
    expect(pacer.waiting()).toBe(0);
  });

  it('lets its queue go when the socket is gone', () => {
    let open = true;
    const out: number[] = [];
    const timers: Array<() => void> = [];
    const pacer = createFramePacer<number>({
      send: (n) => (out.push(n), true),
      open: () => open,
      perTick: 2,
      tickMs: 100,
      now: () => 0,
      setTimer: (fn) => timers.push(fn),
      clearTimer: () => undefined,
    });
    pacer.push([1, 2, 3, 4, 5]);
    open = false;
    timers.shift()!();
    expect(out).toEqual([1, 2]);
    expect(pacer.waiting()).toBe(0);
  });
});
