/**
 * Per-frame UI coalescing helper for non-gameplay metadata, HUD, and cross-feed
 * standings bursts during Prime-Time multi-table play.
 *
 * - Coalesces repeated `schedule()` calls within a single animation frame into
 *   one trailing invocation.
 * - Falls back immediately when `requestAnimationFrame` is unavailable (SSR /
 *   Node test harnesses) or when `document.hidden === true` (backgrounded tabs
 *   where browsers throttle or pause `requestAnimationFrame`).
 * - `cancel()` cleanly aborts any pending frame on component unmount.
 * - NEVER use on discrete gameplay `onEvent` / `onUserEvent` table state commits.
 */

export interface RafBatcher {
  schedule: () => void;
  flushNow: () => void;
  cancel: () => void;
  isPending: () => boolean;
}

function canUseAnimationFrame(): boolean {
  if (typeof requestAnimationFrame !== 'function') return false;
  if (typeof document !== 'undefined' && document.hidden === true) return false;
  return true;
}

export function createRafBatcher(flush: () => void): RafBatcher {
  let rafId: number | null = null;
  let pending = false;

  const cancel = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    pending = false;
  };

  const flushNow = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    if (!pending) return;
    pending = false;
    flush();
  };

  const schedule = () => {
    if (!canUseAnimationFrame()) {
      cancel();
      flush();
      return;
    }
    if (pending) return;
    pending = true;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (!pending) return;
      pending = false;
      flush();
    });
  };

  return {
    schedule,
    flushNow,
    cancel,
    isPending: () => pending,
  };
}
