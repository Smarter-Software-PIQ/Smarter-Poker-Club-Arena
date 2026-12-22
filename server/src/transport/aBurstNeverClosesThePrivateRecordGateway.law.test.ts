// LAW (2026-12-21): the private-record gateway takes every subscription its own caps permit in one burst,
// and a flood is still closed 4429.
//
// What a player saw: on the stats page with all clubs selected, or when the engine socket dropped and every
// private record failed over to the gateway at once, a player in more than about thirty clubs had every
// record go to "unavailable" together, on the one socket that exists for the moment the engine is away.
//
// The cause: PrivateRecordGateway closed a socket on the 31st frame of one second. Its client is the channel
// client (src/services/PrivateRecordTransport.ts), which sends one JOIN_PRIVATE_RECORD per topic, all at once
// when a page mounts one record per club or when the records fail over together, while this gateway lets a
// socket hold 64 topics. The engine's two sockets were fixed in #13866 (aBurstNeverDarkensEveryTable); this
// socket was left out of that change and kept its own fixed close.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PRIVATE_RECORD_INBOUND_BURST, PrivateRecordGateway } from './PrivateRecordGateway.js';
import { PRIVATE_RECORD_MAX_TOPICS_PER_CONNECTION } from './PrivateRecordSubscriptions.js';
import {
  INBOUND_FRAMES_PER_WINDOW,
  INBOUND_WINDOW_MS,
  channelInboundBurst,
} from './inboundFrameRate.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(join(HERE, path), 'utf8');

class FakeWs {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  handlers = new Map<string, (...args: unknown[]) => void>();
  close = vi.fn((_code?: number, _reason?: string) => {
    this.readyState = 3;
    this.handlers.get('close')?.();
  });
  terminate = vi.fn(() => {
    this.readyState = 3;
    this.handlers.get('close')?.();
  });
  ping = vi.fn();
  on(event: string, handler: (...args: unknown[]) => void) {
    this.handlers.set(event, handler);
  }
  send(data: string, complete?: (error?: Error) => void) {
    this.sent.push(data);
    complete?.();
  }
  receive(frame: unknown) {
    this.handlers.get('message')?.(Buffer.from(JSON.stringify(frame)), false);
  }
  statuses(): Set<string> {
    const topics = new Set<string>();
    for (const raw of this.sent) {
      const frame = JSON.parse(raw) as { type?: string; topic?: string };
      if (frame.type === 'PRIVATE_RECORD_STATUS' && frame.topic) topics.add(frame.topic);
    }
    return topics;
  }
}

const topic = (i: number) =>
  `member-record:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:${i.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;

describe('the private-record gateway takes the largest burst its own caps permit', () => {
  let gateway: PrivateRecordGateway;
  let sockets: FakeWs[];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:00:00.000Z'));
    sockets = [];
    gateway = new PrivateRecordGateway({
      origins: new Set(['https://smarter.poker']),
      authenticate: async () => ({ userId: 'viewer' }),
      authorize: async () => true,
      source: () => ({
        ready: true,
        phase: 'connecting',
        start() {},
        probe() {},
        async stop() {},
      }),
    });
  });
  afterEach(async () => {
    for (const ws of sockets) ws.terminate();
    await gateway.close().catch(() => undefined);
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  const open = () => {
    const ws = new FakeWs();
    sockets.push(ws);
    (gateway as unknown as { accept(ws: unknown, token: string, userId: string): void }).accept(
      ws,
      'test.payload.signature',
      'viewer'
    );
    return ws;
  };
  const peers = () => (gateway as unknown as { peers: Map<unknown, unknown> }).peers.size;

  it('the allowance is computed from the topic cap and the shared rate, not typed', () => {
    expect(PRIVATE_RECORD_INBOUND_BURST).toBe(
      channelInboundBurst(PRIVATE_RECORD_MAX_TOPICS_PER_CONNECTION)
    );
    expect(PRIVATE_RECORD_INBOUND_BURST).toBeGreaterThan(PRIVATE_RECORD_MAX_TOPICS_PER_CONNECTION);
    const source = read('PrivateRecordGateway.ts');
    expect(source).toMatch(/from '\.\/inboundFrameRate\.js'/);
    expect(source).toMatch(/admitChannelFrame\(peer, PRIVATE_RECORD_INBOUND_BURST, now\)/);
    expect(source).not.toMatch(/PRIVATE_RECORD_RATE_LIMIT/);
    expect(source).not.toMatch(/peer\.frames/);
    // Its client is the channel client, whose replay is paced by src/services/channelReplayPacing.ts and
    // pinned by tests/engine-socket-frame-pace.law.test.ts.
  });

  it('every topic a socket may hold, joined in one instant, keeps the socket and is answered', async () => {
    const ws = open();
    // Written with the numbers a player meets: 64 clubs on the stats page, plus what else the page says.
    for (let i = 0; i < 64; i++) ws.receive({ type: 'JOIN_PRIVATE_RECORD', topic: topic(i) });
    for (let i = 0; i < 10; i++) ws.receive({ type: 'CHANNEL_PONG' });
    await vi.advanceTimersByTimeAsync(0);
    expect(ws.close).not.toHaveBeenCalled();
    expect(peers()).toBe(1);
    // Nothing was dropped: every join was served.
    expect(ws.statuses().size).toBe(64);
  });

  it('the same burst again after the allowance refills never closes it', async () => {
    const ws = open();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < PRIVATE_RECORD_MAX_TOPICS_PER_CONNECTION; i++)
        ws.receive({ type: 'CHANNEL_PONG' });
      expect(ws.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(peers()).toBe(1);
  });

  it('a steady sender at the shared rate is served for ever', async () => {
    const ws = open();
    for (let second = 0; second < 120; second++) {
      for (let i = 0; i < INBOUND_FRAMES_PER_WINDOW; i++) ws.receive({ type: 'CHANNEL_PONG' });
      await vi.advanceTimersByTimeAsync(INBOUND_WINDOW_MS);
    }
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('a real flood is still closed 4429 at once', () => {
    const ws = open();
    for (let i = 0; i < PRIVATE_RECORD_INBOUND_BURST; i++) ws.receive({ type: 'CHANNEL_PONG' });
    expect(ws.close).not.toHaveBeenCalled();
    ws.receive({ type: 'CHANNEL_PONG' });
    expect(ws.close).toHaveBeenCalledWith(4429, 'record frame limit');
    expect(peers()).toBe(0);
  });

  it('a sender that stays past the rate is closed 4429 once its allowance is spent', async () => {
    const ws = open();
    let closedAfter = -1;
    for (let second = 0; second < 60 && closedAfter < 0; second++) {
      for (let i = 0; i < INBOUND_FRAMES_PER_WINDOW + 10; i++) ws.receive({ type: 'CHANNEL_PONG' });
      if (ws.close.mock.calls.length > 0) closedAfter = second;
      await vi.advanceTimersByTimeAsync(INBOUND_WINDOW_MS);
    }
    expect(ws.close).toHaveBeenCalledWith(4429, 'record frame limit');
    // 10 frames a second past the rate spends an allowance of PRIVATE_RECORD_INBOUND_BURST in that many tenths.
    expect(closedAfter).toBeGreaterThanOrEqual(1);
    expect(closedAfter).toBeLessThanOrEqual(Math.ceil(PRIVATE_RECORD_INBOUND_BURST / 10) + 1);
    expect(peers()).toBe(0);
  });
});
