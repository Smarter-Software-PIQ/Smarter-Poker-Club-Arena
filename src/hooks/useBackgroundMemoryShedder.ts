import { useEffect, useRef } from 'react';

/**
 * Background Memory Shedder (`hidden >= 30s` / `freeze`) to defeat iOS Safari
 * and mobile WebView Jetsam background tab terminations.
 *
 * - Maintains a singleton pub/sub registry (`registerMemoryShedHandler`).
 * - When `document.visibilityState === 'hidden'` continuously for at least
 *   `DEFAULT_BACKGROUND_SHED_DELAY_MS` (30,000 ms), invokes all registered shed
 *   handlers once with `'hidden_timeout'`.
 * - If the user returns (`document.visibilityState === 'visible'`) within 30s,
 *   cancels the pending shed timer cleanly without closing any UI.
 * - On the Page Lifecycle `'freeze'` event, cancels any pending timer and
 *   invokes all registered shed handlers immediately with `'freeze'`.
 */

export const DEFAULT_BACKGROUND_SHED_DELAY_MS = 30_000;

export type MemoryShedReason = 'hidden_timeout' | 'freeze';
export type MemoryShedHandler = (reason: MemoryShedReason) => void;

const handlers = new Set<MemoryShedHandler>();
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
let listenersBound = false;
let hasShedForCurrentHiddenSpan = false;
let shedDelayMs = DEFAULT_BACKGROUND_SHED_DELAY_MS;

function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false;
  return document.visibilityState === 'hidden' || document.hidden === true;
}

function clearHiddenTimer(): void {
  if (hiddenTimer !== null) {
    clearTimeout(hiddenTimer);
    hiddenTimer = null;
  }
}

function invokeHandlers(reason: MemoryShedReason): void {
  hasShedForCurrentHiddenSpan = true;
  for (const handler of [...handlers]) {
    try {
      handler(reason);
    } catch {
      /* One throwing subscriber must never block other memory shedders. */
    }
  }
}

function armHiddenTimerIfNeeded(): void {
  if (handlers.size === 0 || !isDocumentHidden() || hasShedForCurrentHiddenSpan) {
    return;
  }
  if (hiddenTimer !== null) return;
  hiddenTimer = setTimeout(() => {
    hiddenTimer = null;
    if (handlers.size === 0 || !isDocumentHidden()) return;
    invokeHandlers('hidden_timeout');
  }, shedDelayMs);
}

function handleVisibilityChange(): void {
  if (isDocumentHidden()) {
    armHiddenTimerIfNeeded();
  } else {
    clearHiddenTimer();
    hasShedForCurrentHiddenSpan = false;
  }
}

function handleDocumentFreeze(): void {
  clearHiddenTimer();
  if (handlers.size === 0) return;
  invokeHandlers('freeze');
}

function bindDocumentListeners(): void {
  if (listenersBound) return;
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('freeze', handleDocumentFreeze);
    listenersBound = true;
  }
}

function unbindDocumentListenersIfIdle(): void {
  if (handlers.size > 0 || !listenersBound) return;
  if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    document.removeEventListener('freeze', handleDocumentFreeze);
  }
  listenersBound = false;
}

export function registerMemoryShedHandler(handler: MemoryShedHandler): () => void {
  const wasEmpty = handlers.size === 0;
  handlers.add(handler);
  bindDocumentListeners();
  if (wasEmpty) {
    hasShedForCurrentHiddenSpan = false;
  }
  if (isDocumentHidden()) {
    armHiddenTimerIfNeeded();
  }

  return () => {
    handlers.delete(handler);
    if (handlers.size === 0) {
      clearHiddenTimer();
      hasShedForCurrentHiddenSpan = false;
      unbindDocumentListenersIfIdle();
    }
  };
}

export function useBackgroundMemoryShedder(
  onShed: MemoryShedHandler,
  options?: { enabled?: boolean }
): void {
  const enabled = options?.enabled !== false;
  const handlerRef = useRef<MemoryShedHandler>(onShed);
  handlerRef.current = onShed;

  useEffect(() => {
    if (!enabled) return undefined;
    return registerMemoryShedHandler((reason) => {
      handlerRef.current(reason);
    });
  }, [enabled]);
}

export function getRegisteredMemoryShedHandlerCount(): number {
  return handlers.size;
}

export function isBackgroundShedTimerArmed(): boolean {
  return hiddenTimer !== null;
}

export function configureBackgroundShedDelayForTests(delayMs: number): void {
  shedDelayMs = Math.max(10, Math.trunc(delayMs));
}

export function __resetBackgroundMemoryShedderForTests(): void {
  clearHiddenTimer();
  handlers.clear();
  hasShedForCurrentHiddenSpan = false;
  shedDelayMs = DEFAULT_BACKGROUND_SHED_DELAY_MS;
  unbindDocumentListenersIfIdle();
}
