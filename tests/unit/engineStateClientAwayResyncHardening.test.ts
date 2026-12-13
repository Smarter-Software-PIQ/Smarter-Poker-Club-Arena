import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/clientConnectionBeacon', () => ({ reportConnectionEvent: vi.fn() }));

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  url: string;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: { code?: number; reason?: string }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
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
}

const TABLE = 'aaaaaaaa-2222-4222-8222-222222222222';
const flush = () => new Promise((r) => setTimeout(r, 0));

let EngineStateClient: typeof import('../../src/services/EngineStateClient').EngineStateClient;
let announceNativePause: typeof import('../../src/lib/nativeResume').announceNativePause;
let announceNativeResume: typeof import('../../src/lib/nativeResume').announceNativeResume;
let nextRoomVisibilitySeq: typeof import('../../src/lib/nativeResume').nextRoomVisibilitySeq;
let resetRoomVisibilitySeqForTests: typeof import('../../src/lib/nativeResume').resetRoomVisibilitySeqForTests;
let sendAwayBeacon: typeof import('../../src/services/GameServerAPI').sendAwayBeacon;

beforeEach(async () => {
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket as unknown as typeof WebSocket);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  vi.resetModules();
  const nativeMod = await import('../../src/lib/nativeResume');
  announceNativePause = nativeMod.announceNativePause;
  announceNativeResume = nativeMod.announceNativeResume;
  nextRoomVisibilitySeq = nativeMod.nextRoomVisibilitySeq;
  resetRoomVisibilitySeqForTests = nativeMod.resetRoomVisibilitySeqForTests;
  resetRoomVisibilitySeqForTests();
  EngineStateClient = (await import('../../src/services/EngineStateClient')).EngineStateClient;
  sendAwayBeacon = (await import('../../src/services/GameServerAPI')).sendAwayBeacon;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function parsedResyncs(
  ws: FakeWebSocket
): Array<{ type: string; tableId?: string; visibilitySeq?: number }> {
  return ws.sent
    .map((raw) => JSON.parse(raw) as { type: string; tableId?: string; visibilitySeq?: number })
    .filter((frame) => frame.type === 'RESYNC');
}

describe('EngineStateClient rapid tab-flicker and native resume visibilitySeq correlation (H1)', () => {
  it.each([
    { mode: 'mux-on', muxValue: null },
    { mode: 'mux-off', muxValue: '0' },
  ])(
    'clears in-flight foreground probe on hide and dispatches RESYNC #2 with strictly increasing visibilitySeq ($mode)',
    async ({ muxValue }) => {
      if (muxValue !== null) localStorage.setItem('ca_ws_mux', muxValue);
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const fetchMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('fetch', fetchMock);

      const client = new EngineStateClient({
        baseUrl: 'https://engine.example',
        tableId: TABLE,
        getToken: async () => 'jwt-token',
        onSnapshot: vi.fn(),
      });
      try {
        void client.connect();
        await flush();
        const ws = FakeWebSocket.instances.at(-1)!;
        ws._open();
        if (muxValue === null) ws._frame({ type: 'SUBSCRIBED', tableId: TABLE });
        ws._frame({ type: 'SNAPSHOT', tableId: TABLE, seq: 1, state: { pot: 10 } });
        await flush();

        // Hide #1 -> POST /away carries seq 1
        visibility.mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        const awaySeq1 = nextRoomVisibilitySeq(TABLE);
        sendAwayBeacon(TABLE, 'jwt-token', { visibilitySeq: awaySeq1 });

        // Visible #1 -> dispatches RESYNC #1 with seq 2 (leave in-flight, no SNAPSHOT yet)
        visibility.mockReturnValue('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        const afterFirstReturn = parsedResyncs(ws);
        expect(afterFirstReturn).toHaveLength(1);
        expect(afterFirstReturn[0].visibilitySeq).toBe(2);
        if (muxValue === null) expect(afterFirstReturn[0].tableId).toBe(TABLE);

        // Rapid Hide #2 while RESYNC #1 probe is still in-flight -> must clear probe timer!
        visibility.mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        const awaySeq2 = nextRoomVisibilitySeq(TABLE);
        sendAwayBeacon(TABLE, 'jwt-token', { visibilitySeq: awaySeq2 });
        expect(awaySeq2).toBe(3);

        // Rapid Visible #2 -> must NOT be suppressed by pre-hide foregroundProbeTimer!
        visibility.mockReturnValue('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        const afterSecondReturn = parsedResyncs(ws);
        expect(afterSecondReturn).toHaveLength(2);
        expect(afterSecondReturn[1].visibilitySeq).toBe(4);
        expect(afterSecondReturn[1].visibilitySeq!).toBeGreaterThan(awaySeq2);
        expect(awaySeq2).toBeGreaterThan(afterFirstReturn[0].visibilitySeq!);
        expect(afterFirstReturn[0].visibilitySeq!).toBeGreaterThan(awaySeq1);

        // Verify POST /away payloads carried matching visibilitySeq values.
        const awayBodies = fetchMock.mock.calls.map(
          (call) =>
            JSON.parse((call[1] as { body: string }).body) as {
              tableId: string;
              visibilitySeq?: number;
            }
        );
        expect(awayBodies).toEqual([
          { tableId: TABLE, visibilitySeq: 1 },
          { tableId: TABLE, visibilitySeq: 3 },
        ]);
      } finally {
        client.disconnect();
      }
    }
  );

  it('dispatches RESYNC on NATIVE_PAUSE -> NATIVE_RESUME even while document.visibilityState is still hidden', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    const client = new EngineStateClient({
      baseUrl: 'https://engine.example',
      tableId: TABLE,
      getToken: async () => 'jwt-token',
      onSnapshot: vi.fn(),
    });
    try {
      void client.connect();
      await flush();
      const ws = FakeWebSocket.instances.at(-1)!;
      ws._open();
      ws._frame({ type: 'SUBSCRIBED', tableId: TABLE });
      ws._frame({ type: 'SNAPSHOT', tableId: TABLE, seq: 1, state: { pot: 20 } });
      await flush();

      // First foreground probe left in-flight.
      document.dispatchEvent(new Event('visibilitychange'));
      expect(parsedResyncs(ws)).toHaveLength(1);
      const firstSeq = parsedResyncs(ws)[0].visibilitySeq!;

      // Native pause clears the pre-pause probe even before WebView flips visibilityState.
      announceNativePause();
      visibility.mockReturnValue('hidden');

      // Native resume fires while WebView still reports visibilityState === 'hidden'.
      announceNativeResume();
      const resyncs = parsedResyncs(ws);
      expect(resyncs).toHaveLength(2);
      expect(resyncs[1].visibilitySeq).toBeGreaterThan(firstSeq);
    } finally {
      client.disconnect();
    }
  });

  it('TablePage stamps nextRoomVisibilitySeq into sendAwayBeacon', () => {
    const tablePage = readFileSync(resolve(__dirname, '../../src/pages/TablePage.tsx'), 'utf8');
    expect(tablePage).toContain('const visibilitySeq = nextRoomVisibilitySeq(tableId);');
    expect(tablePage).toContain('sendAwayBeacon(tableId, accessToken, { visibilitySeq });');
  });
});
