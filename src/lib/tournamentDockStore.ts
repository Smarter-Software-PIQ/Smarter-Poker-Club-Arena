/**
 * The tournament info dock's collapse toggle, ONE value for every table open
 * in this browser tab — and synchronized across dual-monitor / multi-window
 * sessions via BroadcastChannel with automatic `storage` event fallback.
 *
 * Each mounted table page used to read localStorage once and keep its own
 * copy, so collapsing the dock on one tournament tab left every other
 * already-mounted tournament tab open, with its action bar on a different
 * line (review of the 2026-10-04 dock, item 8). The flag is a preference about
 * the player's screen, not about a table: one store, every page subscribes.
 */
const KEY = 'ca.tournamentDock.collapsed';
const MULTI_TABLE_KEY = 'ca.tournamentDock.collapsed.multiTable';
const CLOSED_KEY = 'ca.tournamentDock.closed';
const CHANNEL_NAME = 'ca.tournamentDock.sync.v1';

type DockSyncKind = 'collapsed' | 'multiTableCollapsed' | 'closed';
interface DockSyncMessage {
  senderId: string;
  kind: DockSyncKind;
  value: boolean;
}

const senderId =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tdock-${Math.random().toString(36).slice(2)}-${Date.now()}`;

let closed: boolean | null = null;
let multiTableCollapsed: boolean | null = null;
let collapsed: boolean | null = null;
let syncChannel: BroadcastChannel | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of Array.from(listeners)) listener();
}

function handleBroadcastMessage(event: MessageEvent): void {
  const msg = event?.data as Partial<DockSyncMessage> | null | undefined;
  if (!msg || typeof msg !== 'object' || msg.senderId === senderId) return;
  if (typeof msg.value !== 'boolean') return;
  if (msg.kind === 'closed') {
    if (msg.value === closed) return;
    closed = msg.value;
    notifyListeners();
    return;
  }
  if (msg.kind === 'multiTableCollapsed') {
    if (msg.value === multiTableCollapsed) return;
    multiTableCollapsed = msg.value;
    notifyListeners();
    return;
  }
  if (msg.kind === 'collapsed') {
    if (msg.value === collapsed) return;
    collapsed = msg.value;
    notifyListeners();
  }
}

function openBroadcastChannel(): BroadcastChannel | null {
  if (syncChannel) return syncChannel;
  if (typeof BroadcastChannel !== 'function') return null;
  try {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.addEventListener('message', handleBroadcastMessage);
    syncChannel = channel;
    return channel;
  } catch {
    return null;
  }
}

function closeBroadcastChannel(): void {
  if (!syncChannel) return;
  try {
    syncChannel.removeEventListener('message', handleBroadcastMessage);
    syncChannel.close();
  } catch {
    /* ignore */
  }
  syncChannel = null;
}

function broadcastDockChange(kind: DockSyncKind, value: boolean): void {
  const payload: DockSyncMessage = { senderId, kind, value };
  if (syncChannel) {
    try {
      syncChannel.postMessage(payload);
    } catch {
      /* ignore */
    }
    return;
  }
  if (typeof BroadcastChannel !== 'function') return;
  try {
    const transient = new BroadcastChannel(CHANNEL_NAME);
    transient.postMessage(payload);
    // Defer closing to the next macrotask so WebKit flushes the queued IPC message.
    setTimeout(() => {
      try {
        transient.close();
      } catch {
        /* ignore */
      }
    }, 0);
  } catch {
    /* ignore */
  }
}

export function tournamentDockClosed(): boolean {
  if (closed === null) {
    try {
      closed = window.localStorage.getItem(CLOSED_KEY) === '1';
    } catch {
      closed = false;
    }
  }
  return closed;
}

export function setTournamentDockClosed(value: boolean): void {
  if (value === tournamentDockClosed()) return;
  closed = value;
  try {
    window.localStorage.setItem(CLOSED_KEY, value ? '1' : '0');
  } catch {
    /* Private mode keeps the choice for this visit. */
  }
  broadcastDockChange('closed', value);
  notifyListeners();
}

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function readMultiTable(): boolean {
  try {
    return window.localStorage.getItem(MULTI_TABLE_KEY) === '1';
  } catch {
    return false;
  }
}

export function tournamentDockCollapsed(): boolean {
  if (collapsed === null) collapsed = read();
  return collapsed;
}

export function tournamentDockCollapsedMultiTable(): boolean {
  if (multiTableCollapsed === null) multiTableCollapsed = readMultiTable();
  return multiTableCollapsed;
}

export function tournamentDockCollapsedFor(multiTable: boolean): boolean {
  return multiTable ? tournamentDockCollapsedMultiTable() : tournamentDockCollapsed();
}

/**
 * Another browser tab changed the choice: adopt it, so two open tabs agree on
 * one dock. Installed with the first subscriber and removed with the last.
 */
function onStorage(e: StorageEvent): void {
  if (e.key === null) {
    // localStorage.clear() from another tab resets all cached preferences.
    const changed = collapsed !== false || multiTableCollapsed !== false || closed !== false;
    collapsed = false;
    multiTableCollapsed = false;
    closed = false;
    if (changed) notifyListeners();
    return;
  }
  if (e.key === CLOSED_KEY) {
    const nextClosed = e.newValue === '1';
    if (nextClosed === closed) return;
    closed = nextClosed;
    notifyListeners();
    return;
  }
  if (e.key === MULTI_TABLE_KEY) {
    const nextMulti = e.newValue === '1';
    if (nextMulti === multiTableCollapsed) return;
    multiTableCollapsed = nextMulti;
    notifyListeners();
    return;
  }
  if (e.key !== KEY) return;
  const next = e.newValue === '1';
  if (next === collapsed) return;
  collapsed = next;
  notifyListeners();
}

export function subscribeTournamentDock(listener: () => void): () => void {
  if (listeners.size === 0) {
    try {
      window.addEventListener('storage', onStorage);
    } catch {
      /* No window (prerender): nothing to sync with. */
    }
    openBroadcastChannel();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      try {
        window.removeEventListener('storage', onStorage);
      } catch {
        /* No window (prerender). */
      }
      closeBroadcastChannel();
    }
  };
}

export function setTournamentDockCollapsed(value: boolean, multiTable = false): void {
  if (multiTable) {
    if (value === tournamentDockCollapsedMultiTable()) return;
    multiTableCollapsed = value;
    try {
      window.localStorage.setItem(MULTI_TABLE_KEY, value ? '1' : '0');
    } catch {
      /* Private mode: the choice simply lasts for this visit. */
    }
    broadcastDockChange('multiTableCollapsed', value);
    notifyListeners();
    return;
  }
  if (value === tournamentDockCollapsed()) return;
  collapsed = value;
  try {
    window.localStorage.setItem(KEY, value ? '1' : '0');
  } catch {
    /* Private mode: the choice simply lasts for this visit. */
  }
  broadcastDockChange('collapsed', value);
  notifyListeners();
}

export function toggleTournamentDockCollapsed(): void {
  collapsed = !tournamentDockCollapsed();
  try {
    window.localStorage.setItem(KEY, collapsed ? '1' : '0');
  } catch {
    /* Private mode: the choice simply lasts for this visit. */
  }
  broadcastDockChange('collapsed', collapsed);
  notifyListeners();
}

export function toggleTournamentDockCollapsedFor(multiTable: boolean): void {
  if (!multiTable) {
    toggleTournamentDockCollapsed();
    return;
  }
  setTournamentDockCollapsed(!tournamentDockCollapsedMultiTable(), true);
}

/** Test seam: forget the cached value so the next read comes from storage. */
export function resetTournamentDockStoreForTests(): void {
  collapsed = null;
  multiTableCollapsed = null;
  closed = null;
  listeners.clear();
  closeBroadcastChannel();
  try {
    window.removeEventListener('storage', onStorage);
  } catch {
    /* No window. */
  }
}
