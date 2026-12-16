import { serverNow } from '../utils/serverClock';

/**
 * Isolated 1 Hz clock store so per-second turn/sit-out/decision countdowns
 * only re-renders tiny tab-bar / dock / urgent-queue chrome components — never
 * MultiTablePage itself, hidden ClubHomePage/TournamentDetails lobby tabs, or
 * mounted TablePage instances.
 */
export interface MultiTableClockStore {
  value: number;
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => number;
  setNowMs: (next: number) => void;
}

export function createMultiTableClockStore(): MultiTableClockStore {
  const listeners = new Set<() => void>();
  const store: MultiTableClockStore = {
    value: serverNow(),
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    getSnapshot: () => store.value,
    setNowMs: (next: number) => {
      if (store.value === next) return;
      store.value = next;
      listeners.forEach((cb) => cb());
    },
  };
  return store;
}

/**
 * Drives a MultiTableClockStore across idle <-> active transitions and tab
 * visibility changes:
 * - Syncs immediately whenever `anyTurnLive` transitions (`false -> true`
 *   BEFORE arming the 1s interval, AND `true -> false` so expired decisions
 *   clear off the tab bar immediately).
 * - Syncs immediately on `visibilitychange` (`visible`) so backgrounded tabs
 *   never display stale countdowns for up to 1s after returning.
 */
export function bindMultiTableClock(options: {
  anyTurnLive: boolean;
  syncNow: () => number;
  onTick?: (nowMs: number) => void;
}): () => void {
  const { anyTurnLive, syncNow, onTick } = options;
  syncNow();
  const onVisibility = () => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    onTick?.(syncNow());
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }
  const iv = anyTurnLive
    ? setInterval(() => {
        onTick?.(syncNow());
      }, 1000)
    : null;
  return () => {
    if (iv !== null) clearInterval(iv);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
  };
}

/**
 * Same-reference updater for HAND_COMPLETED pot updates so events for tables
 * not open in `prev` or unchanged pots return `prev` without forcing a full
 * MultiTablePage re-render.
 */
export function applyHandCompletedPot<T extends { id: string; pot?: number }>(
  prev: T[],
  tableId: string,
  nextPot: number
): T[] {
  const idx = prev.findIndex((t) => t.id === tableId);
  if (idx === -1 || prev[idx].pot === nextPot) return prev;
  const next = prev.slice();
  next[idx] = { ...prev[idx], pot: nextPot };
  return next;
}
