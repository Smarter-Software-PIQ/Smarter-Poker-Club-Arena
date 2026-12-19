import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/clientConnectionBeacon', () => ({
  reportConnectionEvent: vi.fn(),
}));

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

  constructor(
    public readonly url: string,
    public readonly protocols?: string | string[]
  ) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ''): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  openNow(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  dropFromServer(code = 1006, reason = 'network_blip'): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

const TABLE_ID = '11111111-2222-4333-8444-555555555555';

describe('Phase 2 Wave B — EngineStateClient & EngineSocketMux <15s lastSeenSeq delta resume and prewarm helpers', () => {
  const origWs = globalThis.WebSocket;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    FakeWebSocket.instances = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    try {
      localStorage.removeItem('ca_ws_mux');
    } catch {
      /* ignore */
    }
  });

  afterEach(() => {
    try {
      localStorage.removeItem('ca_ws_mux');
    } catch {
      /* ignore */
    }
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('tracks contiguous lastSeenSeq and resumes seamlessly from DELTA replay on <15s mux reconnects without full-snapshot snap', async () => {
    const { EngineStateClient, DELTA_RESUME_MAX_AGE_MS, getSharedEngineSocketMux } =
      await import('../../src/services/EngineStateClient');

    expect(DELTA_RESUME_MAX_AGE_MS).toBe(15_000);

    const snapshots: Array<{ seq: number; pot: unknown; ref: Record<string, unknown> }> = [];
    const client = new EngineStateClient({
      baseUrl: 'https://engine.smarter.poker',
      tableId: TABLE_ID,
      getToken: () => 'jwt.token.value',
      initialDelay: 200,
      onSnapshot: (snap, seq) => {
        snapshots.push({ seq, pot: snap.pot, ref: snap });
      },
    });

    await client.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws1 = FakeWebSocket.instances[0]!;
    ws1.openNow();

    // Initial connect has no prior state -> SUBSCRIBE omits lastSeenSeq
    const sub1 = ws1.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'SUBSCRIBE');
    expect(sub1).toEqual({ type: 'SUBSCRIBE', tableId: TABLE_ID });

    ws1.receive({ type: 'SUBSCRIBED', tableId: TABLE_ID });
    ws1.receive({
      type: 'SNAPSHOT',
      tableId: TABLE_ID,
      seq: 10,
      state: { stage: 'flop', pot: 20, community_cards: ['Ah', 'Kd', '2c'] },
    });
    ws1.receive({
      type: 'DELTA',
      tableId: TABLE_ID,
      prev: 10,
      seq: 11,
      patch: [{ op: 'replace', path: '/pot', value: 45 }],
    });

    expect(client.getSeq()).toBe(11);
    expect(client.getLastSeenSeq()).toBe(11);
    expect(client.getResumeLastSeenSeq()).toBe(11);
    expect(getSharedEngineSocketMux().getLastSeenSeq(TABLE_ID)).toBe(11);

    // Simulate a 2.5s mobile LTE/Wi-Fi blip
    vi.advanceTimersByTime(1_500);
    ws1.dropFromServer(1006, 'lte_handoff');
    await vi.advanceTimersByTimeAsync(1_200);

    expect(FakeWebSocket.instances).toHaveLength(2);
    const ws2 = FakeWebSocket.instances[1]!;
    ws2.openNow();

    // Reconnect within <15s sends backward-compatible lastSeenSeq: 11 on SUBSCRIBE
    const sub2 = ws2.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'SUBSCRIBE');
    expect(sub2).toEqual({ type: 'SUBSCRIBE', tableId: TABLE_ID, lastSeenSeq: 11 });

    ws2.receive({ type: 'SUBSCRIBED', tableId: TABLE_ID });
    const resync2 = ws2.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'RESYNC');
    expect(resync2).toEqual({ type: 'RESYNC', tableId: TABLE_ID });

    // Server replays contiguous DELTAs 11->12 and 12->13 from its 32-entry ring buffer (no SNAPSHOT!)
    ws2.receive({
      type: 'DELTA',
      tableId: TABLE_ID,
      prev: 11,
      seq: 12,
      patch: [
        { op: 'replace', path: '/stage', value: 'turn' },
        { op: 'replace', path: '/pot', value: 90 },
      ],
    });
    ws2.receive({
      type: 'DELTA',
      tableId: TABLE_ID,
      prev: 12,
      seq: 13,
      patch: [{ op: 'replace', path: '/pot', value: 120 }],
    });

    expect(client.getSeq()).toBe(13);
    expect(client.getLastSeenSeq()).toBe(13);
    expect(client.getSnapshot()).toEqual({
      stage: 'turn',
      pot: 120,
      community_cards: ['Ah', 'Kd', '2c'],
    });
    // Zero extra gap-triggered RESYNCs sent after applying replayed DELTAs
    const allResyncs = ws2.sent.map((s) => JSON.parse(s)).filter((m) => m.type === 'RESYNC');
    expect(allResyncs).toHaveLength(1);

    // Quiet blip (<15s, 0 new events): 0-op DELTA(prev: 13, seq: 13, patch: []) preserves exact snapshot reference
    const snapBeforeQuietBlip = client.getSnapshot()!;
    vi.advanceTimersByTime(800);
    ws2.dropFromServer(1006, 'wifi_roam');
    await vi.advanceTimersByTimeAsync(1_200);

    const ws3 = FakeWebSocket.instances[2]!;
    ws3.openNow();
    ws3.receive({ type: 'SUBSCRIBED', tableId: TABLE_ID });
    ws3.receive({
      type: 'DELTA',
      tableId: TABLE_ID,
      prev: 13,
      seq: 13,
      patch: [],
    });
    expect(client.getSeq()).toBe(13);
    expect(Object.is(client.getSnapshot(), snapBeforeQuietBlip)).toBe(true);

    client.disconnect();
    expect(client.getLastSeenSeq()).toBe(0);
    expect(client.getResumeLastSeenSeq()).toBeUndefined();
  });

  it('omits lastSeenSeq past >=15s or after engine_restarting, supports raw /ws/table/:id query fallback, and accepts restarted-engine SNAPSHOT(seq: 1)', async () => {
    localStorage.setItem('ca_ws_mux', '0');
    const { EngineStateClient, DELTA_RESUME_MAX_AGE_MS } =
      await import('../../src/services/EngineStateClient');

    const client = new EngineStateClient({
      baseUrl: 'https://engine.smarter.poker',
      tableId: TABLE_ID,
      getToken: () => 'jwt.token.raw',
      initialDelay: 200,
      onSnapshot: () => undefined,
    });

    await client.connect();
    const raw1 = FakeWebSocket.instances[0]!;
    expect(raw1.url).toBe(`wss://engine.smarter.poker/ws/table/${TABLE_ID}?v=1`);
    raw1.openNow();
    raw1.receive({
      type: 'SNAPSHOT',
      tableId: TABLE_ID,
      seq: 25,
      state: { stage: 'preflop', pot: 10 },
    });
    expect(client.getResumeLastSeenSeq()).toBe(25);

    // 1. Short <15s reconnect on raw per-table socket appends &lastSeenSeq=25 AND handles restarted-engine SNAPSHOT(seq: 1)
    vi.advanceTimersByTime(2_000);
    raw1.dropFromServer(1006);
    await vi.advanceTimersByTimeAsync(1_200);

    const raw2 = FakeWebSocket.instances[1]!;
    expect(raw2.url).toBe(`wss://engine.smarter.poker/ws/table/${TABLE_ID}?v=1&lastSeenSeq=25`);
    raw2.openNow();
    // Engine restarted and sends SNAPSHOT(seq: 1) instead of delta replay -> accepted cleanly!
    raw2.receive({
      type: 'SNAPSHOT',
      tableId: TABLE_ID,
      seq: 1,
      state: { stage: 'waiting', pot: 0 },
    });
    expect(client.getSeq()).toBe(1);
    expect(client.getSnapshot()).toEqual({ stage: 'waiting', pot: 0 });

    // 2. Outage >= 15s expires delta-resume window -> URL omits lastSeenSeq and RESYNC omits lastSeenSeq
    raw2.receive({
      type: 'SNAPSHOT',
      tableId: TABLE_ID,
      seq: 8,
      state: { stage: 'river', pot: 60 },
    });
    vi.advanceTimersByTime(DELTA_RESUME_MAX_AGE_MS + 500);
    expect(client.getResumeLastSeenSeq()).toBeUndefined();

    raw2.dropFromServer(1006);
    await vi.advanceTimersByTimeAsync(1_200);
    const raw3 = FakeWebSocket.instances[2]!;
    expect(raw3.url).toBe(`wss://engine.smarter.poker/ws/table/${TABLE_ID}?v=1`);
    raw3.openNow();
    expect(JSON.parse(raw3.sent[0]!)).toEqual({ type: 'RESYNC' });

    // 3. engine_restarting notice immediately clears lastSeenSeq
    raw3.receive({
      type: 'SNAPSHOT',
      tableId: TABLE_ID,
      seq: 9,
      state: { stage: 'river', pot: 60 },
    });
    expect(client.getLastSeenSeq()).toBe(9);
    raw3.receive({
      type: 'EVENT',
      tableId: TABLE_ID,
      payload: { type: 'engine_restarting' },
    });
    expect(client.getLastSeenSeq()).toBe(0);
    expect(client.getResumeLastSeenSeq()).toBeUndefined();

    client.disconnect();
  });

  it('exports idempotent, non-throwing prewarmEngineSocketMux() and getSharedEngineSocketMux() helpers', async () => {
    const { prewarmEngineSocketMux, getSharedEngineSocketMux, engineSocketMux } =
      await import('../../src/services/EngineSocketMux');

    expect(getSharedEngineSocketMux()).toBe(engineSocketMux);

    // Safe & non-throwing when unauthenticated (null / empty / rejecting token provider)
    await expect(prewarmEngineSocketMux({ token: null })).resolves.toBe(false);
    await expect(prewarmEngineSocketMux({ token: '   ' })).resolves.toBe(false);
    await expect(prewarmEngineSocketMux({ getToken: async () => null })).resolves.toBe(false);
    await expect(
      prewarmEngineSocketMux({
        getToken: async () => {
          throw new Error('unauthenticated');
        },
      })
    ).resolves.toBe(false);
    expect(FakeWebSocket.instances).toHaveLength(0);

    // Idempotent when authenticated: repeated calls open only ONE shared /ws/multi socket
    await expect(
      prewarmEngineSocketMux({
        baseUrl: 'https://engine.smarter.poker',
        token: 'jwt.valid.token',
      })
    ).resolves.toBe(true);
    await expect(
      prewarmEngineSocketMux({
        baseUrl: 'https://engine.smarter.poker',
        token: 'jwt.valid.token',
      })
    ).resolves.toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0]!.url).toBe('wss://engine.smarter.poker/ws/multi?v=1');
  });
});
