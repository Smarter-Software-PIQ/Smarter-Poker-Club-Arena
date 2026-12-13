import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clampPopoutGeometry,
  clearStoredPopoutGeometries,
  computeUrgentActionQueue,
  handleMultiTableAltShortcut,
  openTablePopoutWindow,
  readStoredPopoutGeometry,
  saveStoredPopoutGeometry,
  shouldPlayTableAudioAlert,
  subscribeTablePopoutChannel,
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

  it('mutes the popped-out table in the main window when announced and keeps the pop-out unmuted', () => {
    let mainMutedIds: string[] = [];
    let popMutedIds: string[] = [];

    const mainRelay = createDesktopPopoutRelay({
      isPopout: false,
      windowId: 'main_1',
      onMessage: (msg) => {
        if (msg.type === 'POPOUT_OPENED') {
          mainMutedIds = mainMutedIds.includes(msg.tableId)
            ? mainMutedIds
            : [...mainMutedIds, msg.tableId];
        } else if (msg.type === 'POPOUT_CLOSED') {
          mainMutedIds = mainMutedIds.filter((id) => id !== msg.tableId);
        }
      },
    });

    const popRelay = createDesktopPopoutRelay({
      isPopout: true,
      windowId: 'pop_1',
      onMessage: (msg) => {
        if (msg.type === 'POPOUT_OPENED') {
          // Pop-out windows never self-mute on POPOUT_OPENED.
          return;
        }
        if (msg.type === 'POPOUT_MUTE_SYNC') {
          popMutedIds = msg.muted
            ? [...new Set([...popMutedIds, msg.tableId])]
            : popMutedIds.filter((id) => id !== msg.tableId);
        }
      },
    });

    // Main opens pop-out window (its own BroadcastChannel message has senderId=main_1 so
    // mainRelay ignores self-echo), and the pop-out window announces ownership on mount.
    vi.spyOn(openExternal, 'openNamedWindow').mockReturnValue({
      focus: vi.fn(),
    } as unknown as Window);
    const res = openTablePopoutWindow('tbl-pop-1', mainRelay.windowId);
    expect(res.opened).toBe(true);

    // Pop-out announces POPOUT_OPENED -> main mutes tbl-pop-1 while pop-out stays unmuted.
    popRelay.announceOpened('tbl-pop-1');
    expect(mainMutedIds).toEqual(['tbl-pop-1']);
    expect(popMutedIds).toEqual([]);
    expect(
      shouldPlayTableAudioAlert({
        tableId: 'tbl-pop-1',
        mutedIds: mainMutedIds,
        soundEnabled: true,
      })
    ).toBe(false);
    expect(
      shouldPlayTableAudioAlert({
        tableId: 'tbl-pop-1',
        mutedIds: popMutedIds,
        soundEnabled: true,
      })
    ).toBe(true);

    mainRelay.destroy();
    popRelay.destroy();
  });

  it('delivers POPOUT_CLOSED once on beforeunload and unmutes the table in the main window', () => {
    let mainMutedIds = ['tbl-close-1'];
    const mainClosedMsgs: TablePopoutMessage[] = [];

    // Peer BroadcastChannel simulating the separate main browser window (which
    // stays open when the pop-out window dispatches `beforeunload` / `pagehide`).
    const stopMainPeer = subscribeTablePopoutChannel((msg) => {
      if (msg.type === 'POPOUT_CLOSED') {
        mainClosedMsgs.push(msg);
        mainMutedIds = mainMutedIds.filter((id) => id !== msg.tableId);
      }
    });

    const popRelay = createDesktopPopoutRelay({
      isPopout: true,
      windowId: 'pop_unload',
      onMessage: () => {},
      onBeforeUnload: (r) => {
        r.announceClosed('tbl-close-1');
      },
    });

    // Also simulate a trailing beforeunload listener registered AFTER createDesktopPopoutRelay
    // (the exact race that previously dropped POPOUT_CLOSED).
    const trailingUnload = () => {
      popRelay.announceClosed('tbl-close-1');
    };
    window.addEventListener('beforeunload', trailingUnload);

    try {
      window.dispatchEvent(new Event('beforeunload'));
      // A follow-up pagehide and React cleanup destroy() must NOT emit a duplicate POPOUT_CLOSED.
      window.dispatchEvent(new Event('pagehide'));
      popRelay.destroy();
    } finally {
      window.removeEventListener('beforeunload', trailingUnload);
      stopMainPeer();
    }

    expect(mainClosedMsgs).toEqual([
      { type: 'POPOUT_CLOSED', tableId: 'tbl-close-1', senderId: 'pop_unload' },
    ]);
    expect(mainMutedIds).toEqual([]);
  });

  it('delivers POPOUT_CLOSED on pagehide even when caller relies on a separate beforeunload/pagehide listener', () => {
    const mainClosedMsgs: TablePopoutMessage[] = [];
    const stopMainPeer = subscribeTablePopoutChannel((msg) => {
      if (msg.type === 'POPOUT_CLOSED') mainClosedMsgs.push(msg);
    });

    const popRelay = createDesktopPopoutRelay({
      isPopout: true,
      windowId: 'pop_pagehide',
      onMessage: () => {},
    });

    const trailingPagehide = () => {
      popRelay.announceClosed('tbl-pagehide-1');
    };
    window.addEventListener('pagehide', trailingPagehide);
    try {
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('beforeunload'));
    } finally {
      window.removeEventListener('pagehide', trailingPagehide);
      popRelay.destroy();
      stopMainPeer();
    }

    expect(mainClosedMsgs).toEqual([
      { type: 'POPOUT_CLOSED', tableId: 'tbl-pagehide-1', senderId: 'pop_pagehide' },
    ]);
  });

  it('does not hijack Alt+ArrowLeft on single or multi-table, reorders on Alt+Shift+ArrowLeft, and supports macOS Option+U (KeyU/Dead)', () => {
    const onSelectTable = vi.fn();
    const onReorder = vi.fn();

    // 1. Plain Alt+ArrowLeft with 1 table must NOT call preventDefault() (preserves browser Back).
    const altLeftSingle = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      altKey: true,
      cancelable: true,
    });
    expect(
      handleMultiTableAltShortcut(altLeftSingle, {
        tables: [{ id: 't1' }],
        activeIndex: 0,
        urgentQueue: [],
        modalOpen: false,
        onSelectTable,
        onReorder,
      })
    ).toBe(false);
    expect(altLeftSingle.defaultPrevented).toBe(false);
    expect(onReorder).not.toHaveBeenCalled();

    // 2. Plain Alt+ArrowLeft even with 2 tables must NOT preventDefault() (moved to Alt+Shift+Arrow).
    const altLeftMulti = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      altKey: true,
      cancelable: true,
    });
    expect(
      handleMultiTableAltShortcut(altLeftMulti, {
        tables: [{ id: 't1' }, { id: 't2' }],
        activeIndex: 1,
        urgentQueue: [],
        modalOpen: false,
        onSelectTable,
        onReorder,
      })
    ).toBe(false);
    expect(altLeftMulti.defaultPrevented).toBe(false);
    expect(onReorder).not.toHaveBeenCalled();

    // 3. Alt+Shift+ArrowLeft with 1 table is a no-op and must NOT preventDefault().
    const altShiftLeftSingle = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      altKey: true,
      shiftKey: true,
      cancelable: true,
    });
    expect(
      handleMultiTableAltShortcut(altShiftLeftSingle, {
        tables: [{ id: 't1' }],
        activeIndex: 0,
        urgentQueue: [],
        modalOpen: false,
        onSelectTable,
        onReorder,
      })
    ).toBe(false);
    expect(altShiftLeftSingle.defaultPrevented).toBe(false);
    expect(onReorder).not.toHaveBeenCalled();

    // 4. Alt+Shift+ArrowLeft with 2 tables prevents default and reorders active tab left.
    const altShiftLeftMulti = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      altKey: true,
      shiftKey: true,
      cancelable: true,
    });
    expect(
      handleMultiTableAltShortcut(altShiftLeftMulti, {
        tables: [{ id: 't1' }, { id: 't2' }],
        activeIndex: 1,
        urgentQueue: [],
        modalOpen: false,
        onSelectTable,
        onReorder,
      })
    ).toBe(true);
    expect(altShiftLeftMulti.defaultPrevented).toBe(true);
    expect(onReorder).toHaveBeenCalledWith('t2', 0);

    // 5. macOS Option+U produces { altKey: true, code: 'KeyU', key: 'Dead' } -> triggers urgent jump.
    const macOptionU = new KeyboardEvent('keydown', {
      key: 'Dead',
      code: 'KeyU',
      altKey: true,
      cancelable: true,
    });
    expect(
      handleMultiTableAltShortcut(macOptionU, {
        tables: [{ id: 't1' }, { id: 't2' }],
        activeIndex: 0,
        urgentQueue: [{ tableId: 't2' }],
        modalOpen: false,
        onSelectTable,
        onReorder,
      })
    ).toBe(true);
    expect(macOptionU.defaultPrevented).toBe(true);
    expect(onSelectTable).toHaveBeenCalledWith('t2');
  });
});
