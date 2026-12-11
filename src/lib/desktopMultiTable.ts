/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DESKTOP MULTI-TABLING, TURN-SWITCH GUARD & POP-OUT WINDOWS
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Pure geometry and coordination primitives for desktop multi-tabling:
 *   1. Interactive side-by-side grid layouts (1x2 for 2 tables, 1x3 for 3 tables
 *      on >= 1500px monitors, 2x2 for 3–4 tables) while leaving mobile / tablet
 *      (< 1024px) tile view unchanged.
 *   2. 250ms turn-switch anti-misclick guard so an urgent table focus switch or
 *      clicking into another live pane never accidentally fires Fold/Call/All-In
 *      on the newly focused table.
 *   3. Aspect-locked Pop-Out Table Window (`window.open` 620x980) with
 *      `BroadcastChannel` coordination across windows.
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
}): DesktopGridLayout {
  const vw = Number.isFinite(input.viewportWidth) ? input.viewportWidth : 0;
  const vh = Number.isFinite(input.viewportHeight) ? input.viewportHeight : 0;
  const count = Math.max(0, Math.floor(input.tableCount || 0));

  if (count < 2 || vw < DESKTOP_INTERACTIVE_GRID_MIN_W || vh < DESKTOP_INTERACTIVE_GRID_MIN_H) {
    return {
      interactive: false,
      columns: 2,
      rows: 2,
      layoutClass: '',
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

export type TablePopoutMessage =
  | { type: 'POPOUT_OPENED'; tableId: string; senderId: string }
  | { type: 'POPOUT_CLOSED'; tableId: string; senderId: string }
  | { type: 'POPOUT_FOCUS'; tableId: string; senderId: string };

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

export function postTablePopoutMessage(msg: TablePopoutMessage): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(TABLE_POPOUT_CHANNEL_NAME);
    ch.postMessage(msg);
    ch.close();
  } catch {
    // Ignore restricted/private BroadcastChannel contexts.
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
  senderId = 'main'
): { opened: boolean; url: string } {
  const url = buildPopoutTableUrl(tableId);
  if (typeof window === 'undefined') return { opened: false, url };
  const availH = typeof screen !== 'undefined' && screen.availHeight ? screen.availHeight : 1080;
  const availW = typeof screen !== 'undefined' && screen.availWidth ? screen.availWidth : 1920;
  const h = Math.min(TABLE_POPOUT_WINDOW_HEIGHT, Math.max(640, availH - 80));
  const w = Math.min(TABLE_POPOUT_WINDOW_WIDTH, Math.max(460, Math.round(h * 0.632)));
  const left = Math.max(0, Math.round((availW - w) / 2));
  const top = Math.max(0, Math.round((availH - h) / 2));
  const features = `popup=yes,width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=no`;
  const win = openNamedWindow(url, `sp-table-${tableId}`, features);
  if (win) {
    try {
      win.focus();
    } catch {
      // Ignore focus restriction.
    }
    postTablePopoutMessage({ type: 'POPOUT_OPENED', tableId, senderId });
    return { opened: true, url };
  }
  return { opened: false, url };
}
