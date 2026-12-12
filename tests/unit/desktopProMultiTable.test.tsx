import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clampPopoutGeometry,
  clearStoredPopoutGeometries,
  computeUrgentActionQueue,
  openTablePopoutWindow,
  readStoredPopoutGeometry,
  saveStoredPopoutGeometry,
  shouldPlayTableAudioAlert,
  TABLE_POPOUT_CHANNEL_NAME,
  type TablePopoutMessage,
} from '@/lib/desktopMultiTable';
import { createDesktopPopoutRelay } from '@/lib/desktopPopoutRelay';
import * as openExternal from '@/lib/openExternal';

class MockBroadcastChannel {
  static channels = new Map<string, Set<MockBroadcastChannel>>();
  readonly name: string;
  private listeners = new Set<(event: MessageEvent) => void>();

  constructor(name: string) {
    this.name = name;
    const set = MockBroadcastChannel.channels.get(name) ?? new Set();
    set.add(this);
    MockBroadcastChannel.channels.set(name, set);
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    if (type === 'message') this.listeners.add(listener);
  }

  removeEventListener(type: string, listener: (event: MessageEvent) => void) {
    if (type === 'message') this.listeners.delete(listener);
  }

  postMessage(data: unknown) {
    const peers = MockBroadcastChannel.channels.get(this.name);
    if (!peers) return;
    for (const peer of peers) {
      if (peer === this) continue;
      for (const listener of peer.listeners) {
        listener({ data } as MessageEvent);
      }
    }
  }

  close() {
    MockBroadcastChannel.channels.get(this.name)?.delete(this);
    this.listeners.clear();
  }

  static reset() {
    MockBroadcastChannel.channels.clear();
  }
}

describe('Phase 3B — Pro Multi-Tabling, Urgent Queue, Audio Gating & Pop-Out Relay', () => {
  const originalBC = globalThis.BroadcastChannel;

  beforeEach(() => {
    clearStoredPopoutGeometries();
    MockBroadcastChannel.reset();
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel =
      MockBroadcastChannel;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearStoredPopoutGeometries();
    MockBroadcastChannel.reset();
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = originalBC;
  });

  it('clamps remembered pop-out geometry safely across multi-monitor and disconnected displays', () => {
    // Valid second monitor to the right (x = 2100 on 1920 primary) stays preserved.
    const secondMonitor = clampPopoutGeometry(
      { left: 2100, top: 60, width: 620, height: 960 },
      { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1080 }
    );
    expect(secondMonitor).toEqual({ left: 2100, top: 60, width: 620, height: 960 });

    // Valid left-hand external monitor (negative x = -800) stays preserved.
    const leftMonitor = clampPopoutGeometry(
      { left: -800, top: 40, width: 600, height: 900 },
      { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1080 }
    );
    expect(leftMonitor).toEqual({ left: -800, top: 40, width: 600, height: 900 });

    // Wildly disconnected off-screen monitor (x = 9999) snaps safely back to center.
    const disconnected = clampPopoutGeometry(
      { left: 9999, top: 5000, width: 2400, height: 1800 },
      { availLeft: 0, availTop: 0, availWidth: 1440, availHeight: 900 }
    );
    expect(disconnected.width).toBe(1440);
    expect(disconnected.height).toBe(900);
    expect(disconnected.left).toBe(0);
    expect(disconnected.top).toBe(0);
  });

  it('restores saved pop-out coordinates when opening a table window and reports popup blocks', () => {
    saveStoredPopoutGeometry('tbl-99', { left: 120, top: 60, width: 610, height: 700 });
    expect(readStoredPopoutGeometry('tbl-99')).toEqual({
      left: 120,
      top: 60,
      width: 610,
      height: 700,
    });

    const spy = vi
      .spyOn(openExternal, 'openNamedWindow')
      .mockReturnValue({ focus: vi.fn() } as unknown as Window);

    const opened = openTablePopoutWindow('tbl-99', 'main-1');
    expect(opened.opened).toBe(true);
    expect(opened.geometry).toEqual({ left: 120, top: 60, width: 610, height: 700 });
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining('/table/tbl-99?popout=1'),
      'sp-table-tbl-99',
      expect.stringContaining('width=610,height=700,left=120,top=60')
    );

    spy.mockReturnValue(null);
    const blocked = openTablePopoutWindow('tbl-99', 'main-1');
    expect(blocked.opened).toBe(false);
  });

  it('orders the advisory urgent action queue by shortest live deadline and ignores expired decisions', () => {
    const now = 100_000;
    const queue = computeUrgentActionQueue(
      [
        {
          id: 'lobby-1',
          name: 'Lobby',
          isTable: false,
          isMyTurn: true,
          turnDeadlineMs: now + 1_000,
        },
        {
          id: 't-slow',
          name: 'Holdem 1',
          stakes: '1/2',
          isTable: true,
          isMyTurn: true,
          turnDeadlineMs: now + 14_000,
        },
        {
          id: 't-critical',
          name: 'PLO 5/10',
          isTable: true,
          isMyTurn: true,
          turnDeadlineMs: now + 4_200,
        },
        {
          id: 't-rit-live',
          name: 'Midway Table 2',
          isTable: true,
          isMyTurn: false,
          decisionDeadlineMs: now + 2_500,
          decisionKind: 'rit',
        },
        {
          id: 't-rit-expired',
          name: 'Old Table',
          isTable: true,
          isMyTurn: false,
          decisionDeadlineMs: now - 500,
          decisionKind: 'rit',
        },
      ],
      now
    );

    expect(queue.map((e) => e.tableId)).toEqual(['t-rit-live', 't-critical', 't-slow']);
    expect(queue[0]).toMatchObject({
      tableId: 't-rit-live',
      secondsLeft: 3,
      critical: true,
      isDecision: true,
    });
    expect(queue[1]).toMatchObject({
      tableId: 't-critical',
      secondsLeft: 5,
      critical: true,
      isDecision: false,
    });
    expect(queue[2]).toMatchObject({
      tableId: 't-slow',
      label: 'Holdem 1 1/2',
      secondsLeft: 14,
      critical: false,
    });
  });

  it('gates multi-table audio alerts strictly by per-table mute and global sound flag', () => {
    expect(shouldPlayTableAudioAlert({ tableId: 't1', mutedIds: ['t1'], soundEnabled: true })).toBe(
      false
    );
    expect(shouldPlayTableAudioAlert({ tableId: 't2', mutedIds: ['t1'], soundEnabled: true })).toBe(
      true
    );
    expect(shouldPlayTableAudioAlert({ tableId: 't2', mutedIds: [], soundEnabled: false })).toBe(
      false
    );
  });

  it('coordinates single notification leadership, mute sync, and focus relay across windows', () => {
    const mainMessages: TablePopoutMessage[] = [];
    const popMessages: TablePopoutMessage[] = [];
    const popLeaderChanges: boolean[] = [];

    const mainRelay = createDesktopPopoutRelay({
      isPopout: false,
      windowId: 'main_a',
      onMessage: (m) => mainMessages.push(m),
    });
    const popRelay = createDesktopPopoutRelay({
      isPopout: true,
      windowId: 'pop_b',
      onMessage: (m) => popMessages.push(m),
      onLeaderChange: (leader) => popLeaderChanges.push(leader),
    });

    // Main window retains leadership over pop-out window.
    expect(mainRelay.isLeader()).toBe(true);
    expect(popRelay.isLeader()).toBe(false);
    expect(TABLE_POPOUT_CHANNEL_NAME).toBe('sp_club_arena_table_windows_v1');

    // Syncing mute from main reaches pop-out without echoing back to main.
    mainRelay.syncMute('tbl-42', true);
    expect(popMessages).toContainEqual({
      type: 'POPOUT_MUTE_SYNC',
      tableId: 'tbl-42',
      muted: true,
      senderId: 'main_a',
    });
    expect(mainMessages).toHaveLength(0);

    // Focus request from pop-out reaches main.
    popRelay.requestFocus('tbl-42');
    expect(mainMessages).toContainEqual({
      type: 'POPOUT_FOCUS',
      tableId: 'tbl-42',
      senderId: 'pop_b',
    });

    // When main window closes, surviving pop-out cleanly takes leadership.
    mainRelay.destroy();
    expect(popRelay.isLeader()).toBe(true);
    expect(popLeaderChanges).toContain(true);
    popRelay.destroy();
  });
});
