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
export const TABLE_POPOUT_STORAGE_RELAY_KEY = 'sp_club_arena_table_windows_relay_v1';
export const TABLE_POPOUT_POSTMESSAGE_KIND = 'sp_club_arena_table_popout_v1';
const POPOUT_STORAGE_RELAY_MAX_AGE_MS = 15_000;
const POPOUT_TRANSPORT_DEDUPE_MS = 150;
const POPOUT_GEOMETRY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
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
  readonly updatedAt?: number;
}

export interface ScreenVirtualBounds {
  readonly availLeft: number;
  readonly availTop: number;
  readonly availWidth: number;
  readonly availHeight: number;
  /**
   * Standard Screen.isExtended (Chromium/Edge/Firefox/modern Safari): when
   * explicitly `false` we know the host currently has a single display only
   * (for example after unplugging an external monitor), so remembered coords
   * must clamp strictly inside the single screen rather than ghost-monitor
   * virtual space.
   */
  readonly isExtended?: boolean;
}

function popoutGeometryStorageKey(userId?: string | null): string {
  const clean = typeof userId === 'string' ? userId.trim() : '';
  if (!clean || clean === 'guest') return POPOUT_GEOMETRY_STORAGE_KEY;
  return `${POPOUT_GEOMETRY_STORAGE_KEY}:${clean}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function clearStoredPopoutGeometries(userId?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const scopedKey = popoutGeometryStorageKey(userId);
    window.localStorage.removeItem(scopedKey);
    if (scopedKey !== POPOUT_GEOMETRY_STORAGE_KEY) {
      window.localStorage.removeItem(POPOUT_GEOMETRY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures.
  }
}

export function readStoredPopoutGeometry(
  slotKey: string,
  userId?: string | null
): StoredPopoutGeometry | null {
  if (typeof window === 'undefined' || !slotKey) return null;
  try {
    const scopedKey = popoutGeometryStorageKey(userId);
    const raw = window.localStorage.getItem(scopedKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return null;
    const entry = parsed[slotKey];
    if (!isPlainRecord(entry)) return null;
    if (
      typeof entry.updatedAt === 'number' &&
      Number.isFinite(entry.updatedAt) &&
      Date.now() - entry.updatedAt > POPOUT_GEOMETRY_TTL_MS
    ) {
      return null;
    }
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

export function saveStoredPopoutGeometry(
  slotKey: string,
  geom: StoredPopoutGeometry,
  userId?: string | null
): void {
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
    const storageKey = popoutGeometryStorageKey(userId);
    const raw = window.localStorage.getItem(storageKey);
    let map: Record<string, StoredPopoutGeometry> = {};
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (isPlainRecord(parsed)) {
          map = parsed as Record<string, StoredPopoutGeometry>;
        }
      } catch {
        map = {};
      }
    }
    const now = Date.now();
    // Prune expired entries older than 30 days before writing.
    for (const key of Object.keys(map)) {
      const rec = map[key];
      if (
        !isPlainRecord(rec) ||
        (typeof rec.updatedAt === 'number' &&
          Number.isFinite(rec.updatedAt) &&
          now - rec.updatedAt > POPOUT_GEOMETRY_TTL_MS)
      ) {
        delete map[key];
      }
    }
    map[slotKey] = {
      left: Math.round(geom.left),
      top: Math.round(geom.top),
      width: Math.round(geom.width),
      height: Math.round(geom.height),
      updatedAt: now,
    };
    // Cap stored keys to prevent unbounded localStorage growth.
    const keys = Object.keys(map);
    if (keys.length > 16) {
      for (const oldKey of keys.slice(0, keys.length - 16)) {
        delete map[oldKey];
      }
    }
    window.localStorage.setItem(storageKey, JSON.stringify(map));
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

  // Single-monitor guarantee: when `screen.isExtended === false` (e.g. an
  // external monitor was just unplugged), clamp strictly onto the active
  // primary display so a remembered pop-out can never spawn off-screen on a
  // ghost monitor.
  if (bounds.isExtended === false) {
    const maxSingleLeft = availLeft + Math.max(0, availW - width);
    const maxSingleTop = availTop + Math.max(0, availH - height);
    const rawLeft = Math.round(geom.left);
    const rawTop = Math.round(geom.top);
    const left =
      rawLeft < availLeft || rawLeft > maxSingleLeft
        ? availLeft + Math.max(0, Math.round((availW - width) / 2))
        : rawLeft;
    const top =
      rawTop < availTop || rawTop > maxSingleTop
        ? availTop + Math.max(0, Math.round((availH - height) / 2))
        : rawTop;
    return { left, top, width, height };
  }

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
    // 2 columns: single row for 2 tables, balanced 2 rows for 3–4 tables so
    // extra tables never spill into an undersized implicit grid row.
    return count > 2
      ? {
          interactive: true,
          columns: 2,
          rows: 2,
          layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-2',
        }
      : {
          interactive: true,
          columns: 2,
          rows: 1,
          layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-2-row-1',
        };
  }

  if (preferred === '1x3') {
    if (count >= 3 && vw >= DESKTOP_THREE_COL_MIN_W) {
      return count >= 4
        ? {
            interactive: true,
            columns: 3,
            rows: 2,
            layoutClass: 'multi-table-grid--desktop-interactive multi-table-grid--cols-3-row-2',
          }
        : {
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
  if (tableCount >= 3) {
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
  if (tag === 'BODY' || tag === 'HTML') return false;
  if (
    el.isContentEditable ||
    tag === 'BUTTON' ||
    tag === 'A' ||
    tag === 'INPUT' ||
    tag === 'SELECT' ||
    tag === 'TEXTAREA' ||
    tag === 'SUMMARY' ||
    tag === 'DETAILS' ||
    tag === 'IFRAME' ||
    tag === 'AUDIO' ||
    tag === 'VIDEO'
  ) {
    return true;
  }
  const rawTabIdx = el.getAttribute?.('tabindex')?.trim();
  if (rawTabIdx && Number.isFinite(Number(rawTabIdx)) && Number(rawTabIdx) >= 0) {
    return true;
  }
  return Boolean(
    el.closest?.(
      '.action-panel, .pre-action-bar, .tournament-dock, .table-hud, .table-menu__dropdown, .desktop-left-dock, .desktop-fit-hint, .table-chat, .hh-panel, .table-tab-bar, .multi-table-grid__pane-bar, .multi-table-page__urgent-strip, .multi-table-page__popout-blocked, .multi-table-page__quickjoin, .multi-table-page__session-agg, .multi-table-page__take-seat, .multi-table-page__lobby-tab, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="combobox"], [role="listbox"], [role="slider"], [role="spinbutton"], [role="textbox"], [role="searchbox"], [role="treeitem"], [role="menu"], [role="tablist"], [role="toolbar"], [role="dialog"], [role="alertdialog"], [contenteditable="true"], [contenteditable=""]'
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

    const turnDeadline =
      c.isMyTurn && typeof c.turnDeadlineMs === 'number' && Number.isFinite(c.turnDeadlineMs)
        ? c.turnDeadlineMs
        : Number.POSITIVE_INFINITY;
    const decisionDeadline = hasLiveDecision ? c.decisionDeadlineMs! : Number.POSITIVE_INFINITY;
    const deadlineMs = Math.min(turnDeadline, decisionDeadline);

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
  | { type: 'POPOUT_OPENED'; tableId: string; senderId: string; userId?: string }
  | { type: 'POPOUT_CLOSED'; tableId: string; senderId: string; userId?: string }
  | { type: 'POPOUT_FOCUS'; tableId: string; senderId: string; userId?: string }
  | { type: 'POPOUT_MUTE_SYNC'; tableId: string; muted: boolean; senderId: string; userId?: string }
  | {
      type: 'LEADER_ANNOUNCE';
      tableId: string;
      senderId: string;
      sentAt: number;
      priority: number;
      userId?: string;
    }
  | { type: 'LEADER_RESIGN'; tableId: string; senderId: string; userId?: string };

export function isValidPopoutMessage(data: unknown): data is TablePopoutMessage {
  if (!isPlainRecord(data)) return false;
  const { type, tableId, senderId, userId } = data;
  if (typeof type !== 'string' || typeof tableId !== 'string' || tableId.length === 0) return false;
  if (typeof senderId !== 'string' || senderId.length === 0) return false;
  if (userId !== undefined && typeof userId !== 'string') return false;
  switch (type) {
    case 'POPOUT_OPENED':
    case 'POPOUT_CLOSED':
    case 'POPOUT_FOCUS':
    case 'LEADER_RESIGN':
      return true;
    case 'POPOUT_MUTE_SYNC':
      return typeof data.muted === 'boolean';
    case 'LEADER_ANNOUNCE':
      return (
        typeof data.sentAt === 'number' &&
        Number.isFinite(data.sentAt) &&
        typeof data.priority === 'number' &&
        Number.isFinite(data.priority)
      );
    default:
      return false;
  }
}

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
const trackedPopoutWindows = new Map<string, Window>();

/**
 * Inspects child pop-out `Window` references opened by this main window and
 * returns every `tableId` whose pop-out window has already closed (`win.closed`),
 * removing stale handles. Recovers main-tab audio immediately on Safari and
 * crashed pop-out tabs where `beforeunload` / `pagehide` never fired.
 */
export function sweepClosedPopoutWindows(): string[] {
  const closedIds: string[] = [];
  for (const [tableId, win] of trackedPopoutWindows.entries()) {
    let isClosed = false;
    try {
      isClosed = !win || win.closed === true;
    } catch {
      isClosed = true;
    }
    if (isClosed) {
      trackedPopoutWindows.delete(tableId);
      closedIds.push(tableId);
    }
  }
  return closedIds;
}

/** Test-only helper to reset tracked pop-out child handles between unit tests. */
export function _clearTrackedPopoutWindowsForTests(): void {
  trackedPopoutWindows.clear();
}

function popoutMessageSignature(msg: TablePopoutMessage): string {
  const mutedPart = msg.type === 'POPOUT_MUTE_SYNC' ? String(msg.muted) : '';
  const sentAtPart = msg.type === 'LEADER_ANNOUNCE' ? String(msg.sentAt) : '';
  return `${msg.type}|${msg.tableId}|${msg.senderId}|${msg.userId ?? ''}|${mutedPart}|${sentAtPart}`;
}

function postViaWindowPostMessage(msg: TablePopoutMessage): void {
  if (typeof window === 'undefined') return;
  const targetOrigin =
    typeof window.location?.origin === 'string' &&
    window.location.origin.length > 0 &&
    window.location.origin !== 'null'
      ? window.location.origin
      : null;
  if (!targetOrigin) return;
  const envelope = { kind: TABLE_POPOUT_POSTMESSAGE_KIND, msg };

  try {
    const opener = window.opener as Window | null | undefined;
    if (opener && opener !== window && !opener.closed) {
      opener.postMessage(envelope, targetOrigin);
    }
  } catch {
    // Ignore cross-origin or detached opener failures.
  }

  for (const [tableId, child] of trackedPopoutWindows.entries()) {
    try {
      if (!child || child.closed) {
        trackedPopoutWindows.delete(tableId);
        continue;
      }
      child.postMessage(envelope, targetOrigin);
    } catch {
      // Ignore closed/detached child window errors.
    }
  }
}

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

function postViaStorageFallback(msg: TablePopoutMessage): void {
  if (typeof window === 'undefined') return;
  try {
    const envelope = JSON.stringify({
      msg,
      ts: Date.now(),
      nonce: Math.random().toString(36).slice(2, 8),
    });
    window.localStorage.setItem(TABLE_POPOUT_STORAGE_RELAY_KEY, envelope);
    window.localStorage.removeItem(TABLE_POPOUT_STORAGE_RELAY_KEY);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function postTablePopoutMessage(msg: TablePopoutMessage): void {
  if (!isValidPopoutMessage(msg)) return;
  // 3rd transport tier: direct same-origin opener/child `window.postMessage`
  // keeps pop-out mute/focus/close sync alive even in strict Safari/Brave/Firefox
  // partitioned-storage contexts where BroadcastChannel and localStorage are isolated.
  postViaWindowPostMessage(msg);
  if (typeof BroadcastChannel === 'undefined') {
    postViaStorageFallback(msg);
    return;
  }
  try {
    const ch = getSharedPopoutPostChannel();
    if (!ch) {
      postViaStorageFallback(msg);
      return;
    }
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
      if (fresh) {
        fresh.postMessage(msg);
      } else {
        postViaStorageFallback(msg);
      }
    } catch {
      postViaStorageFallback(msg);
    }
  }
}

export function subscribeTablePopoutChannel(
  onMessage: (msg: TablePopoutMessage) => void
): () => void {
  const primarySeenAt = new Map<string, number>();
  const postMsgSeenAt = new Map<string, number>();

  const pruneSeen = (map: Map<string, number>, now: number) => {
    if (map.size <= 32) return;
    for (const [k, ts] of map.entries()) {
      if (now - ts > POPOUT_TRANSPORT_DEDUPE_MS) map.delete(k);
    }
  };

  const safeDispatch = (raw: unknown, transport: 'primary' | 'postMessage') => {
    if (!isValidPopoutMessage(raw)) return;
    const now = Date.now();
    const sig = popoutMessageSignature(raw);
    if (transport === 'primary') {
      const twinTs = postMsgSeenAt.get(sig);
      if (twinTs !== undefined && now - twinTs <= POPOUT_TRANSPORT_DEDUPE_MS) {
        postMsgSeenAt.delete(sig);
        return;
      }
      primarySeenAt.set(sig, now);
      pruneSeen(primarySeenAt, now);
    } else {
      const twinTs = primarySeenAt.get(sig);
      if (twinTs !== undefined && now - twinTs <= POPOUT_TRANSPORT_DEDUPE_MS) {
        primarySeenAt.delete(sig);
        return;
      }
      postMsgSeenAt.set(sig, now);
      pruneSeen(postMsgSeenAt, now);
    }
    try {
      onMessage(raw);
    } catch {
      // Never let one subscriber error tear down cross-window coordination.
    }
  };

  const cleanups: Array<() => void> = [];

  if (typeof window !== 'undefined') {
    const onWindowMessage = (event: MessageEvent<unknown>) => {
      const expectedOrigin = window.location?.origin;
      if (!expectedOrigin || expectedOrigin === 'null' || event.origin !== expectedOrigin) {
        return;
      }
      if (!isPlainRecord(event.data) || event.data.kind !== TABLE_POPOUT_POSTMESSAGE_KIND) {
        return;
      }
      safeDispatch(event.data.msg, 'postMessage');
    };
    window.addEventListener('message', onWindowMessage);
    cleanups.push(() => window.removeEventListener('message', onWindowMessage));
  }

  let wiredBroadcast = false;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(TABLE_POPOUT_CHANNEL_NAME);
      const handler = (event: MessageEvent<unknown>) => safeDispatch(event.data, 'primary');
      ch.addEventListener('message', handler);
      cleanups.push(() => {
        ch.removeEventListener('message', handler);
        ch.close();
      });
      wiredBroadcast = true;
    } catch {
      // Fall through to localStorage storage-event fallback below.
    }
  }

  if (!wiredBroadcast && typeof window !== 'undefined') {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== TABLE_POPOUT_STORAGE_RELAY_KEY || !event.newValue) return;
      try {
        const envelope: unknown = JSON.parse(event.newValue);
        if (!isPlainRecord(envelope)) return;
        const ts = Number(envelope.ts);
        if (Number.isFinite(ts) && Math.abs(Date.now() - ts) > POPOUT_STORAGE_RELAY_MAX_AGE_MS) {
          return;
        }
        safeDispatch(envelope.msg, 'primary');
      } catch {
        // Ignore corrupt storage relay entries.
      }
    };
    window.addEventListener('storage', onStorage);
    cleanups.push(() => window.removeEventListener('storage', onStorage));
  }

  return () => {
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // Ignore cleanup errors on teardown.
      }
    }
  };
}

export function openTablePopoutWindow(
  tableId: string,
  senderId = 'main',
  options?: { landscapeMode?: boolean; userId?: string | null }
): { opened: boolean; url: string; geometry: StoredPopoutGeometry } {
  const url = buildPopoutTableUrl(tableId);
  const availH = typeof screen !== 'undefined' && screen.availHeight ? screen.availHeight : 1080;
  const availW = typeof screen !== 'undefined' && screen.availWidth ? screen.availWidth : 1920;
  const rawScreen =
    typeof screen !== 'undefined'
      ? (screen as Screen & { availLeft?: number; availTop?: number; isExtended?: boolean })
      : undefined;
  const availLeft = typeof rawScreen?.availLeft === 'number' ? rawScreen.availLeft : 0;
  const availTop = typeof rawScreen?.availTop === 'number' ? rawScreen.availTop : 0;
  const isExtended = typeof rawScreen?.isExtended === 'boolean' ? rawScreen.isExtended : undefined;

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

  const saved = options?.userId
    ? readStoredPopoutGeometry(tableId, options.userId)
    : readStoredPopoutGeometry(tableId);
  const geometry = saved
    ? clampPopoutGeometry(saved, {
        availLeft,
        availTop,
        availWidth: availW,
        availHeight: availH,
        isExtended,
      })
    : defaultGeom;

  if (typeof window === 'undefined') return { opened: false, url, geometry };

  const features = `popup=yes,width=${geometry.width},height=${geometry.height},left=${geometry.left},top=${geometry.top},resizable=yes,scrollbars=no`;
  const win = openNamedWindow(url, `sp-table-${tableId}`, features);
  if (win && !win.closed) {
    trackedPopoutWindows.set(tableId, win);
    try {
      win.focus();
    } catch {
      // Ignore focus restriction.
    }
    const cleanUid =
      typeof options?.userId === 'string' &&
      options.userId.trim().length > 0 &&
      options.userId.trim() !== 'guest'
        ? options.userId.trim()
        : undefined;
    postTablePopoutMessage({
      type: 'POPOUT_OPENED',
      tableId,
      senderId,
      ...(cleanUid ? { userId: cleanUid } : {}),
    });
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
