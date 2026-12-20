import { isReadOnlySpectatorSocketType } from '../e2e/support/spectatorSocketRead';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
}

describe('EngineSocketMux foreground/background SET_TABLE_FOCUS synchronization', () => {
  const origWs = globalThis.WebSocket;

  beforeEach(() => {
    vi.resetModules();
    FakeWebSocket.instances = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
  });

  afterEach(() => {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
    vi.restoreAllMocks();
  });

  it('sends SET_TABLE_FOCUS transitions only for live non-warm facades and restores focus state across tab switches and tile mode', async () => {
    const { engineSocketMux } = await import('../../src/services/EngineSocketMux');
    const t1 = '11111111-1111-4111-8111-111111111111';
    const t2 = '22222222-2222-4222-8222-222222222222';
    const tWarm = '33333333-3333-4333-8333-333333333333';

    const f1 = engineSocketMux.acquire('https://engine.smarter.poker', t1, 'tok.a.b');
    const f2 = engineSocketMux.acquire('https://engine.smarter.poker', t2, 'tok.a.b');
    const fWarm = engineSocketMux.acquireWarm('https://engine.smarter.poker', tWarm, 'tok.a.b');

    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0]!;
    ws.openNow();

    // Only t1 is active on screen -> t2 gets SET_TABLE_FOCUS(false); warm facade stays untouched
    engineSocketMux.syncFocusedTables(new Set([t1]));
    const focusFrames1 = ws.sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.type === 'SET_TABLE_FOCUS');
    expect(focusFrames1).toEqual([{ type: 'SET_TABLE_FOCUS', tableId: t2, focused: false }]);

    // Repeating identical syncFocusedTables sends zero duplicate frames
    engineSocketMux.syncFocusedTables(new Set([t1]));
    expect(
      ws.sent.map((s) => JSON.parse(s)).filter((m) => m.type === 'SET_TABLE_FOCUS')
    ).toHaveLength(1);

    // Switching active tab to t2 flips t1 -> false and t2 -> true
    engineSocketMux.syncFocusedTables(new Set([t2]));
    const focusFrames2 = ws.sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.type === 'SET_TABLE_FOCUS');
    expect(focusFrames2).toEqual([
      { type: 'SET_TABLE_FOCUS', tableId: t2, focused: false },
      { type: 'SET_TABLE_FOCUS', tableId: t1, focused: false },
      { type: 'SET_TABLE_FOCUS', tableId: t2, focused: true },
    ]);

    for (const frame of focusFrames2) {
      expect(isReadOnlySpectatorSocketType(frame.type, JSON.stringify(frame))).toBe(true);
    }

    // Desktop tile view (`Set([t1, t2])`) restores t1 -> true
    engineSocketMux.syncFocusedTables(new Set([t1, t2]));
    const focusFrames3 = ws.sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.type === 'SET_TABLE_FOCUS');
    expect(focusFrames3[focusFrames3.length - 1]).toEqual({
      type: 'SET_TABLE_FOCUS',
      tableId: t1,
      focused: true,
    });

    f1.close();
    f2.close();
    fWarm?.close();
    engineSocketMux.syncFocusedTables(null);
  });
});
