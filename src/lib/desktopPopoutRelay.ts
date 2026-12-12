/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DESKTOP POP-OUT RELAY & NOTIFICATION LEADER COORDINATION
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Event-driven BroadcastChannel coordinator for multi-window desktop sessions:
 *   - Elects a single notification leader across main + pop-out windows so OS
 *     Web Notifications never fire twice for the same turn.
 *   - Relays POPOUT_OPENED, POPOUT_CLOSED, POPOUT_FOCUS, and POPOUT_MUTE_SYNC
 *     between windows while filtering out self-echoed messages.
 *   - Uses explicit lifecycle events (mount / focus / visibilitychange /
 *     beforeunload) — zero polling loops, zero background repair timers.
 */

import {
  postTablePopoutMessage,
  subscribeTablePopoutChannel,
  type TablePopoutMessage,
} from './desktopMultiTable';

export interface DesktopPopoutRelayOptions {
  readonly isPopout: boolean;
  readonly onMessage: (msg: TablePopoutMessage) => void;
  readonly onLeaderChange?: (isLeader: boolean) => void;
  /**
   * Optional hook invoked once during `beforeunload`, `pagehide`, or `destroy()`
   * BEFORE the relay marks itself destroyed, guaranteeing `POPOUT_CLOSED` is
   * broadcast to peer windows without racing internal unload teardown.
   */
  readonly onBeforeUnload?: (relay: Pick<DesktopPopoutRelay, 'announceClosed'>) => void;
  readonly windowId?: string;
}

export interface DesktopPopoutRelay {
  readonly windowId: string;
  isLeader: () => boolean;
  announceOpened: (tableId: string) => void;
  announceClosed: (tableId: string) => void;
  requestFocus: (tableId: string) => void;
  syncMute: (tableId: string, muted: boolean) => void;
  destroy: () => void;
}

const LEADER_LEASE_MS = 120_000;

function makeWindowId(isPopout: boolean): string {
  const prefix = isPopout ? 'pop' : 'main';
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

export function createDesktopPopoutRelay(options: DesktopPopoutRelayOptions): DesktopPopoutRelay {
  const windowId = options.windowId || makeWindowId(options.isPopout);
  // Main window has higher leadership priority (2) than pop-out windows (1) so
  // the primary window owns OS notifications when open; if the main window closes,
  // a surviving pop-out cleanly takes over leadership.
  const myPriority = options.isPopout ? 1 : 2;
  let leaderId = windowId;
  let leaderPriority = myPriority;
  let leaderSeenAt = Date.now();
  let destroyed = false;
  let destroyedByUnload = false;
  let beforeUnloadRan = false;
  const closedTables = new Set<string>();

  const notifyLeader = (wasLeader: boolean) => {
    const nowLeader = isLeader();
    if (nowLeader !== wasLeader) {
      options.onLeaderChange?.(nowLeader);
    }
  };

  const isLeader = (): boolean => {
    if (leaderId === windowId) return true;
    // If the previously observed leader's lease expired without a resignation
    // (e.g. abrupt browser crash), reclaim leadership cleanly on read.
    if (Date.now() - leaderSeenAt > LEADER_LEASE_MS) {
      leaderId = windowId;
      leaderPriority = myPriority;
      leaderSeenAt = Date.now();
      return true;
    }
    return false;
  };

  const announceLeader = () => {
    if (destroyed) return;
    postTablePopoutMessage({
      type: 'LEADER_ANNOUNCE',
      tableId: '__global__',
      senderId: windowId,
      sentAt: Date.now(),
      priority: myPriority,
    });
  };

  const unsubscribe = subscribeTablePopoutChannel((msg) => {
    if (destroyed || msg.senderId === windowId) return;

    if (msg.type === 'LEADER_ANNOUNCE') {
      const wasLeader = isLeader();
      const peerWins =
        msg.priority > leaderPriority ||
        (msg.priority === leaderPriority && msg.senderId < leaderId);
      if (peerWins || msg.senderId === leaderId) {
        leaderId = msg.senderId;
        leaderPriority = msg.priority;
        leaderSeenAt = Date.now();
        notifyLeader(wasLeader);
      } else if (leaderId === windowId) {
        // Re-assert leadership once so lower-priority newly opened pop-outs defer.
        announceLeader();
      }
      return;
    }

    if (msg.type === 'LEADER_RESIGN') {
      if (msg.senderId === leaderId) {
        const wasLeader = isLeader();
        leaderId = windowId;
        leaderPriority = myPriority;
        leaderSeenAt = Date.now();
        announceLeader();
        notifyLeader(wasLeader);
      }
      return;
    }

    options.onMessage(msg);
  });

  const onFocusOrVisible = () => {
    if (destroyed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (isLeader()) announceLeader();
  };

  const resignIfLeader = () => {
    if (leaderId === windowId) {
      postTablePopoutMessage({
        type: 'LEADER_RESIGN',
        tableId: '__global__',
        senderId: windowId,
      });
    }
  };

  const announceOpened = (tableId: string) => {
    if (!tableId || destroyed) return;
    closedTables.delete(tableId);
    postTablePopoutMessage({ type: 'POPOUT_OPENED', tableId, senderId: windowId });
  };

  const announceClosed = (tableId: string) => {
    if (!tableId) return;
    if (destroyed && !destroyedByUnload) return;
    if (closedTables.has(tableId)) return;
    closedTables.add(tableId);
    postTablePopoutMessage({ type: 'POPOUT_CLOSED', tableId, senderId: windowId });
  };

  const runBeforeUnloadOnce = () => {
    if (beforeUnloadRan) return;
    beforeUnloadRan = true;
    try {
      options.onBeforeUnload?.({ announceClosed });
    } catch {
      // Never block unload or leader resignation if caller cleanup throws.
    }
  };

  const removeListeners = () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onFocusOrVisible);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pagehide', onUnload);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    }
  };

  const onUnload = () => {
    if (destroyed) return;
    runBeforeUnloadOnce();
    destroyed = true;
    destroyedByUnload = true;
    unsubscribe();
    resignIfLeader();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onFocusOrVisible);
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pagehide', onUnload);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onFocusOrVisible);
  }

  announceLeader();

  return {
    windowId,
    isLeader,
    announceOpened,
    announceClosed,
    requestFocus: (tableId: string) => {
      if (!tableId || destroyed) return;
      postTablePopoutMessage({ type: 'POPOUT_FOCUS', tableId, senderId: windowId });
    },
    syncMute: (tableId: string, muted: boolean) => {
      if (!tableId || destroyed) return;
      postTablePopoutMessage({ type: 'POPOUT_MUTE_SYNC', tableId, muted, senderId: windowId });
    },
    destroy: () => {
      if (destroyed) {
        removeListeners();
        return;
      }
      runBeforeUnloadOnce();
      destroyed = true;
      destroyedByUnload = false;
      unsubscribe();
      resignIfLeader();
      removeListeners();
    },
  };
}
