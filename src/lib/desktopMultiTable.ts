/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DESKTOP MULTI-TABLING, TURN-SWITCH GUARD, URGENT QUEUE & POP-OUT WINDOWS
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Pure geometry and coordination primitives for desktop multi-tabling:
 *   1. Interactive side-by-side grid layouts (1x2 for 2 tables, 1x3 for 3 tables
 *      on >= 1500px monitors, 2x2 for 3-4 tables) while leaving mobile / tablet
 *      (< 1024px) tile view unchanged.
 *   2. 250ms turn-switch anti-misclick guard so an urgent table focus switch or
 *      clicking into another live pane never accidentally fires Fold/Call/All-In
 *      on the newly focused table.
 *   3. Aspect-locked Pop-Out Table Window (`620x980`) with multi-monitor layout
 *      memory, bounds clamping, and `BroadcastChannel` coordination across windows.
 *   4. Action-first urgent queue sorting (strictly advisory / user-triggered;
 *      never auto-switches tables) and smart per-table audio gating.
 */

import { openNamedWindow } from './openExternal';

export const DESKTOP_INTERACTIVE_GRID_MIN_W = 1024;
export const DESKTOP_INTERACTIVE_GRID_MIN_H = 560;
export const DESKTOP_THREE_COL_MIN_W = 1500;

/**
 * Duration (ms) after a table gains turn/focus during which accidental clicks
 * or hotkeys are absorbed on multi-table switches.
 */
export const TURN_FOCUS_GUARD_MS = 250;

export const TABLE_POPOUT_CHANNEL_NAME = 'sp_club_arena_table_windows_v1';
export const TABLE_POPOUT_WINDOW_WIDTH = 620;
export const TABLE_POPOUT_WINDOW_HEIGHT = 980;
export const POPOUT_GEOMETRY_STORAGE_KEY = 'sp_desktop_popout_geometry_v1';
export const POPOUT_MIN_WIDTH = 420;
export const POPOUT_MIN_HEIGHT = 540;

export interface StoredPopoutGeometry {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ScreenVirtualBounds {
  readonly availLeft: number;
  readonly availTop: number;
  readonly availWidth: number;
  readonly availHeight: number;
}

export function clearStoredPopoutGeometries(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(POPOUT_GEOMETRY_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
}

export function readStoredPopoutGeometry(slotKey: string): StoredPopoutGeometry | null {
  if (typeof window === 'undefined' || !slotKey) return null;
  try {
    const raw = window.localStorage.getItem(POPOUT_GEOMETRY_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, unknown>;
    const entry = map?.[slotKey] as Record<string, unknown> | undefined;
    if (!entry || typeof entry !== 'object') return null;
    const left = Number(entry.left);
    const top = Number(entry.top);
    const width = Number(entry.width);
    const height = Number(entry.height);
    if (
      !Number.isFinite(left) ||
      !Number.isFinite(top) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < POPOUT_MIN_WIDTH ||
      height < POPOUT_MIN_HEIGHT
    ) {
      return null;
    }
    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(width),
      height: Math.round(height),
    };
  } catch {
    return null;
  }
}

export function saveStoredPopoutGeometry(slotKey: string, geom: StoredPopoutGeometry): void {
  if (typeof window === 'undefined' || !slotKey) return;
  if (
    !Number.isFinite(geom.left) ||
    !Number.isFinite(geom.top) ||
    !Number.isFinite(geom.width) ||
    !Number.isFinite(geom.height) ||
    geom.width < POPOUT_MIN_WIDTH ||
    geom.height < POPOUT_MIN_HEIGHT
  ) {
    return;
  }
  try {
    const raw = window.localStorage.getItem(POPOUT_GEOMETRY_STORAGE_KEY);
    const map: Record<string, StoredPopoutGeometry> = raw ? JSON.parse(raw) : {};
    map[slotKey] = {
      left: Math.round(geom.left),
      top: Math.round(geom.top),
      width: Math.round(geom.width),
      height: Math.round(geom.height),
    };
    // Cap stored keys to prevent unbounded localStorage growth.
    const keys = Object.keys(map);
    if (keys.length > 16) {
      for (const oldKey of keys.slice(0, keys.length - 16)) {
        delete map[oldKey];
      }
    }
    window.localStorage.setItem(POPOUT_GEOMETRY_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / private-mode failures.
  }
}

/**
 * Clamps a remembered pop-out window geometry so a disconnected external monitor
 * or resized desktop never strands the pop-out window off-screen, while still
 * allowing valid multi-monitor virtual desktop offsets (including negative left/top).
 */
export function clampPopoutGeometry(
  geom: StoredPopoutGeometry,
  bounds: ScreenVirtualBounds
): StoredPopoutGeometry {
  const availW = Math.max(POPOUT_MIN_WIDTH, Math.round(bounds.availWidth || 1920));
  const availH = Math.max(POPOUT_MIN_HEIGHT, Math.round(bounds.availHeight || 1080));
  const availLeft = Number.isFinite(bounds.availLeft) ? Math.round(bounds.availLeft) : 0;
  const availTop = Number.isFinite(bounds.availTop) ? Math.round(bounds.availTop) : 0;

  const width = Math.min(availW, Math.max(POPOUT_MIN_WIDTH, Math.round(geom.width)));
  const height = Math.min(availH, Math.max(POPOUT_MIN_HEIGHT, Math.round(geom.height)));

  // Keep a generous multi-monitor reach (up to 1.5x current display width on either side)
  // while ensuring coordinates that are wildly off-desktop snap back safely.
  const minLeft = availLeft - availW;
  const maxLeft = availLeft + availW * 2 - Math.min(width, 200);
  const minTop = availTop - Math.round(availH * 0.5);
  const maxTop = availTop + availH - Math.min(height, 160);

  let left = Math.round(geom.left);
  let top = Math.round(geom.top);
  if (left < minLeft || left > maxLeft) {
    left = availLeft + Math.max(0, Math.round((availW - width) / 2));
  }
  if (top < minTop || top > maxTop) {
    top = availTop + Math.max(0, Math.round((availH - height) / 2));
  }

  return { left, top, width, height };
}

export function captureCurrentWindowGeometry(): StoredPopoutGeometry | null {
  if (typeof window === 'undefined') return null;
  const width = Math.round(window.outerWidth || window.innerWidth || 0);
  const height = Math.round(window.outerHeight || window.innerHeight || 0);
  const left = Math.round(
    typeof window.screenX === 'number'
      ? window.screenX
      : typeof window.screenLeft === 'number'
        ? window.screenLeft
        : 0
  );
  const top = Math.round(
    typeof window.screenY === 'number'
      ? window.screenY
      : typeof window.screenTop === 'number'
        ? window.screenTop
        : 0
  );
  if (width < POPOUT_MIN_WIDTH || height < POPOUT_MIN_HEIGHT) return null;
  return { left, top, width, height };
}

export type DesktopMultiTableLayoutMode = 'auto' | 'single' | '1x2' | '1x3' | '2x2';

export const DESKTOP_LAYOUT_MODE_LABELS: Readonly<Record<DesktopMultiTableLayoutMode, string>> = {
  auto: 'Auto',
  single: 'Single',
  '1x2': '1x2',
  '1x3': '1x3',
  '2x2': '2x2',
};

export interface DesktopGridLayout {
  readonly interactive: boolean;
  readonly columns: number;
  readonly rows: number;
  readonly layoutClass: string;
}

export function computeDesktopGridLayout(input: {
  viewportWidth: number;
  viewportHeight: number;
  tableCount: number;
  preferredMode?: DesktopMultiTableLayoutMode;
}): DesktopGridLayout {
  const vw = Number.isFinite(input.viewportWidth) ? input.viewportWidth : 0;
  const vh = Number.isFinite(input.viewportHeight) ? input.viewportHeight : 0;
  const count = Math.max(0, Math.floor(input.tableCount || 0));
  const preferred = input.preferredMode ?? 'auto';

  if (preferred === 'single') {
    return {
      interactive: false,
      columns: 1,
      rows: 1,
      layoutClass: '',
    };
  }

  if (count < 2 || vw < DESKTOP_INTERACTIVE_GRID_MIN_W || vh < DESKTOP_INTERACTIVE_GRID_MIN_H) {
    return {
      interactive: false,
      columns: 2,
      rows: 2,
      layoutClass: '',
    };
  }

  if (preferred === '1x2') {
    return {
      interactive: true,
      columns: 2,
      rows: 1,
      layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-1',
    };
  }

  if (preferred === '1x3') {
    if (count >= 3 && vw >= DESKTOP_THREE_COL_MIN_W) {
      return {
        interactive: true,
        columns: 3,
        rows: 1,
        layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-3-row-1',
      };
    }
    return count === 2
      ? {
          interactive: true,
          columns: 2,
          rows: 1,
          layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-1',
        }
      : {
          interactive: true,
          columns: 2,
          rows: 2,
          layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-2',
        };
  }

  if (preferred === '2x2') {
    return {
      interactive: true,
      columns: 2,
      rows: 2,
      layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-2',
    };
  }

  if (count === 2) {
    return {
      interactive: true,
      columns: 2,
      rows: 1,
      layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-1',
    };
  }

  if (count === 3 && vw >= DESKTOP_THREE_COL_MIN_W) {
    return {
      interactive: true,
      columns: 3,
      rows: 1,
      layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-3-row-1',
    };
  }

  return {
    interactive: true,
    columns: 2,
    rows: 2,
    layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-2',
  };
}

/**
 * Cycles explicit desktop multi-table layout modes for the current monitor width
 * and open table count (omitting 1x3 on narrow screens < 1500px so every offered
 * option produces a distinct, crisp layout).
 */
export function cycleDesktopMultiTableLayoutMode(
  current: DesktopMultiTableLayoutMode,
  tableCount: number,
  viewportWidth: number
): DesktopMultiTableLayoutMode {
  const modes: DesktopMultiTableLayoutMode[] = ['auto', 'single', '1x2'];
  if (tableCount >= 3 && viewportWidth >= DESKTOP_THREE_COL_MIN_W) {
    modes.push('1x3');
  }
  if (tableCount >= 2) {
    modes.push('2x2');
  }
  const idx = modes.indexOf(current);
  return modes[(idx + 1) % modes.length];
}

/**
 * WCAG 2.1 AA safe Tab focus detection for MultiTablePage: returns true when
 * keyboard focus is currently on or inside an interactive control/panel so
 * native Tab / Shift+Tab focus traversal works instead of hijacking Tab to
 * switch tables. Pressing Tab from the felt/body still cycles open tables.
 */
export function isInteractiveTabFocusTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const el = target as HTMLElement;
  const tag = el.tagName.toUpperCase();
  if (
    tag === 'BUTTON' ||
    tag === 'A' ||
    tag === 'INPUT' ||
    tag === 'SELECT' ||
    tag === 'TEXTAREA' ||
    tag === 'SUMMARY'
  ) {
    return true;
  }
  const tabIdxAttr = el.getAttribute?.('tabindex');
  if (tabIdxAttr !== null && tabIdxAttr !== undefined && Number(tabIdxAttr) >= 0) {
    return true;
  }
  return Boolean(
    el.closest?.(
      '.action-panel, .desktop-left-dock, .table-chat, .hh-panel, .table-tab-bar, .multi-table-grid__pane-bar, .multi-table-page__urgent-strip, [role="menu"], [role="tablist"], [role="dialog"]'
    )
  );
}

/**
 * Returns true while the post-focus / turn-arrival anti-misclick guard window
 * is active. Null/non-finite timestamps never block actions.
 */
export function isTurnFocusGuardActive(
  armedAtMs: number | null | undefined,
  nowMs: number = Date.now(),
  guardMs: number = TURN_FOCUS_GUARD_MS
): boolean {
  if (armedAtMs == null || !Number.isFinite(armedAtMs) || guardMs <= 0) return false;
  const elapsed = nowMs - armedAtMs;
  return elapsed >= 0 && elapsed < guardMs;
}

export interface UrgentQueueCandidate {
  readonly id: string;
  readonly name: string;
  readonly gameCode?: string;
  readonly stakes?: string;
  readonly isTable: boolean;
  readonly isMyTurn: boolean;
  readonly turnDeadlineMs?: number;
  /** Optional non-turn timed decision deadline in epoch ms (RIT / insurance / discard). */
  readonly decisionDeadlineMs?: number;
  readonly decisionKind?: string;
}

export interface UrgentQueueEntry {
  readonly tableId: string;
  readonly label: string;
  readonly secondsLeft: number | null;
  readonly deadlineMs: number;
  readonly critical: boolean;
  readonly isDecision: boolean;
}

/**
 * Pure urgent action queue calculator for desktop multi-tabling.
 * Strictly advisory (displayed in the user-clickable Action Queue strip and
 * triggered ONLY by explicit clicks or the user's Alt+U hotkey; NEVER drives
 * automatic table switching).
 */
export function computeUrgentActionQueue(
  candidates: readonly UrgentQueueCandidate[],
  nowMs: number = Date.now()
): UrgentQueueEntry[] {
  const entries: UrgentQueueEntry[] = [];
  for (const c of candidates) {
    if (!c.isTable) continue;
    const hasLiveDecision =
      typeof c.decisionDeadlineMs === 'number' &&
      Number.isFinite(c.decisionDeadlineMs) &&
      c.decisionDeadlineMs > nowMs;
    if (!c.isMyTurn && !hasLiveDecision) continue;

    const deadlineMs = hasLiveDecision
      ? c.decisionDeadlineMs!
      : typeof c.turnDeadlineMs === 'number' && Number.isFinite(c.turnDeadlineMs)
        ? c.turnDeadlineMs
        : Number.POSITIVE_INFINITY;

    const secondsLeft = Number.isFinite(deadlineMs)
      ? Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000))
      : null;

    const cleanName = (c.name || c.gameCode || 'Table').trim();
    const label =
      c.stakes && !cleanName.includes(c.stakes) ? `${cleanName} ${c.stakes}` : cleanName;

    entries.push({
      tableId: c.id,
      label,
      secondsLeft,
      deadlineMs,
      critical: secondsLeft !== null && secondsLeft <= 6,
      isDecision: hasLiveDecision,
    });
  }

  entries.sort((a, b) => a.deadlineMs - b.deadlineMs);
  return entries;
}

/**
 * Smart multi-table audio alert gate: respects per-table mute for EVERY sound
 * tier (including 5s urgent warnings and background turn-start chimes) so a
 * muted or popped-out table never bleeds audio into the main window.
 */
export function shouldPlayTableAudioAlert(input: {
  tableId: string;
  mutedIds: readonly string[];
  soundEnabled: boolean;
}): boolean {
  if (!input.soundEnabled) return false;
  if (input.mutedIds.includes(input.tableId)) return false;
  return true;
}

export type TablePopoutMessage =
  | { type: 'POPOUT_OPENED'; tableId: string; senderId: string }
  | { type: 'POPOUT_CLOSED'; tableId: string; senderId: string }
  | { type: 'POPOUT_FOCUS'; tableId: string; senderId: string }
  | { type: 'POPOUT_MUTE_SYNC'; tableId: string; muted: boolean; senderId: string }
  | { type: 'LEADER_ANNOUNCE'; tableId: string; senderId: string; sentAt: number; priority: number }
  | { type: 'LEADER_RESIGN'; tableId: string; senderId: string };

export function isPopoutTableWindow(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('popout') === '1';
  } catch {
    return false;
  }
}

export function buildPopoutTableUrl(tableId: string, origin?: string, basePath?: string): string {
  const safeId = encodeURIComponent(tableId);
  const resolvedOrigin =
    origin ?? (typeof window !== 'undefined' ? window.location.origin : 'https://smarter.poker');
  const rawBase =
    basePath ??
    (typeof window !== 'undefined' && window.location.pathname.startsWith('/hub/club-arena')
      ? '/hub/club-arena/'
      : '/');
  const normalizedBase = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  return `${resolvedOrigin}${normalizedBase}table/${safeId}?popout=1`;
}

let sharedPopoutPostChannel: BroadcastChannel | null = null;
let sharedPopoutPostChannelCtor: typeof BroadcastChannel | null = null;

function getSharedPopoutPostChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (sharedPopoutPostChannel && sharedPopoutPostChannelCtor === BroadcastChannel) {
    return sharedPopoutPostChannel;
  }
  try {
    sharedPopoutPostChannel?.close();
  } catch {
    // Ignore prior channel close errors.
  }
  try {
    sharedPopoutPostChannel = new BroadcastChannel(TABLE_POPOUT_CHANNEL_NAME);
    sharedPopoutPostChannelCtor = BroadcastChannel;
    return sharedPopoutPostChannel;
  } catch {
    sharedPopoutPostChannel = null;
    sharedPopoutPostChannelCtor = null;
    return null;
  }
}

export function postTablePopoutMessage(msg: TablePopoutMessage): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = getSharedPopoutPostChannel();
    if (!ch) return;
    ch.postMessage(msg);
  } catch {
    // Reset cached channel on error (e.g. closed/invalidated context) and retry once.
    try {
      sharedPopoutPostChannel?.close();
    } catch {
      // Ignore close failure.
    }
    sharedPopoutPostChannel = null;
    sharedPopoutPostChannelCtor = null;
    try {
      const fresh = getSharedPopoutPostChannel();
      fresh?.postMessage(msg);
    } catch {
      // Ignore restricted/private BroadcastChannel contexts.
    }
  }
}

export function subscribeTablePopoutChannel(
  onMessage: (msg: TablePopoutMessage) => void
): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  try {
    const ch = new BroadcastChannel(TABLE_POPOUT_CHANNEL_NAME);
    const handler = (event: MessageEvent<TablePopoutMessage>) => {
      if (
        event.data &&
        typeof event.data.type === 'string' &&
        typeof event.data.tableId === 'string'
      ) {
        onMessage(event.data);
      }
    };
    ch.addEventListener('message', handler);
    return () => {
      ch.removeEventListener('message', handler);
      ch.close();
    };
  } catch {
    return () => {};
  }
}

export function openTablePopoutWindow(
  tableId: string,
  senderId = 'main',
  options?: { landscapeMode?: boolean }
): { opened: boolean; url: string; geometry: StoredPopoutGeometry } {
  const url = buildPopoutTableUrl(tableId);
  const availH = typeof screen !== 'undefined' && screen.availHeight ? screen.availHeight : 1080;
  const availW = typeof screen !== 'undefined' && screen.availWidth ? screen.availWidth : 1920;
  const rawScreen =
    typeof screen !== 'undefined'
      ? (screen as Screen & { availLeft?: number; availTop?: number })
      : undefined;
  const availLeft = typeof rawScreen?.availLeft === 'number' ? rawScreen.availLeft : 0;
  const availTop = typeof rawScreen?.availTop === 'number' ? rawScreen.availTop : 0;

  const landscape = options?.landscapeMode === true && availW >= 1100 && availH >= 640;
  const defaultW = landscape
    ? Math.min(1180, Math.max(980, availW - 120))
    : Math.min(
        TABLE_POPOUT_WINDOW_WIDTH,
        Math.max(
          460,
          Math.round(Math.min(TABLE_POPOUT_WINDOW_HEIGHT, Math.max(640, availH - 80)) * 0.632)
        )
      );
  const defaultH = landscape
    ? Math.min(760, Math.max(620, Math.round(defaultW * 0.65)), Math.max(620, availH - 80))
    : Math.min(TABLE_POPOUT_WINDOW_HEIGHT, Math.max(640, availH - 80));
  const defaultGeom: StoredPopoutGeometry = {
    left: availLeft + Math.max(0, Math.round((availW - defaultW) / 2)),
    top: availTop + Math.max(0, Math.round((availH - defaultH) / 2)),
    width: defaultW,
    height: defaultH,
  };

  const saved = readStoredPopoutGeometry(tableId);
  const geometry = saved
    ? clampPopoutGeometry(saved, { availLeft, availTop, availWidth: availW, availHeight: availH })
    : defaultGeom;

  if (typeof window === 'undefined') return { opened: false, url, geometry };

  const features = `popup=yes,width=${geometry.width},height=${geometry.height},left=${geometry.left},top=${geometry.top},resizable=yes,scrollbars=no`;
  const win = openNamedWindow(url, `sp-table-${tableId}`, features);
  if (win) {
    try {
      win.focus();
    } catch {
      // Ignore focus restriction.
    }
    postTablePopoutMessage({ type: 'POPOUT_OPENED', tableId, senderId });
    return { opened: true, url, geometry };
  }
  return { opened: false, url, geometry };
}

export interface MultiTableAltShortcutContext {
  readonly tables: readonly { readonly id: string }[];
  readonly activeIndex: number;
  readonly urgentQueue: readonly { readonly tableId: string }[];
  readonly modalOpen: boolean;
  readonly onSelectTable: (tableId: string) => void;
  readonly onReorder: (tableId: string, toIndex: number) => void;
}

/**
 * Handles desktop Alt-modified multi-table shortcuts:
 * - `Alt+U` (matched by `e.code === 'KeyU'` as well as `e.key` so macOS
 *   `Option+U`, which produces `e.key === 'Dead'`, triggers urgent jump).
 * - `Alt+Shift+ArrowLeft` / `Alt+Shift+ArrowRight` reorders the active tab
 *   when more than one tab is open (plain `Alt+ArrowLeft/Right` is never
 *   intercepted so Windows/Linux browser Back/Forward remains intact).
 *
 * Returns `true` when the keydown event was matched as a multi-table shortcut.
 */
export function handleMultiTableAltShortcut(
  e: Pick<
    KeyboardEvent,
    'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'key' | 'code' | 'preventDefault'
  >,
  ctx: MultiTableAltShortcutContext
): boolean {
  if (!e.altKey || e.ctrlKey || e.metaKey) return false;

  // Desktop user-triggered urgent jump (Alt+U / macOS Option+U): focuses the
  // most urgent waiting table ONLY when the player presses Alt+U.
  if (e.code === 'KeyU' || e.key === 'u' || e.key === 'U') {
    if (ctx.modalOpen) return true;
    if (ctx.urgentQueue.length > 0) {
      e.preventDefault();
      const activeId = ctx.tables[ctx.activeIndex]?.id;
      const nextEntry =
        ctx.urgentQueue.find((entry) => entry.tableId !== activeId) ?? ctx.urgentQueue[0];
      ctx.onSelectTable(nextEntry.tableId);
    }
    return true;
  }

  // Keyboard tab reorder (Alt+Shift+ArrowLeft / Alt+Shift+ArrowRight):
  // requires >1 open tab so single-table/lobby views never swallow navigation.
  if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    if (ctx.modalOpen || ctx.tables.length <= 1) return false;
    e.preventDefault();
    const active = ctx.tables[ctx.activeIndex];
    if (active) {
      const to =
        e.key === 'ArrowLeft'
          ? Math.max(0, ctx.activeIndex - 1)
          : Math.min(ctx.tables.length - 1, ctx.activeIndex + 1);
      ctx.onReorder(active.id, to);
    }
    return true;
  }

  return false;
}
