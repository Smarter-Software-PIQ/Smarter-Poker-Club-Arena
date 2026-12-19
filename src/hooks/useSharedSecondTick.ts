import { useRef, useSyncExternalStore } from 'react';

/**
 * Shared 1 Hz visibility-aware clock hook backed by a single module-level
 * 1000 ms `setInterval`.
 *
 * - Runs the underlying `setInterval` ONLY while `subscribers.size > 0` AND
 *   `document.visibilityState === 'visible'` (zero background timer wakeups).
 * - Immediately emits a fresh timestamp and restarts the interval when the tab
 *   transitions back to `'visible'` on `visibilitychange`.
 * - Inactive callers (`useSharedSecondTick(false)`) attach zero subscriptions.
 */

const subscribers = new Set<() => void>();
let tickInterval: ReturnType<typeof setInterval> | null = null;
let visibilityListenerAttached = false;
let currentNow = Date.now();

function isDocumentVisible(): boolean {
  if (typeof document === 'undefined' || typeof document.visibilityState !== 'string') {
    return true;
  }
  return document.visibilityState === 'visible';
}

function stopTimer(): void {
  if (tickInterval !== null) {
    clearInterval(tickInterval);
    tickInterval = null;
  }
}

function emitTick(): void {
  currentNow = Date.now();
  for (const notify of subscribers) {
    notify();
  }
}

function syncTimerState(): void {
  if (subscribers.size === 0 || !isDocumentVisible()) {
    stopTimer();
    return;
  }
  if (tickInterval === null) {
    tickInterval = setInterval(emitTick, 1_000);
  }
}

function handleVisibilityChange(): void {
  if (subscribers.size === 0) {
    stopTimer();
    return;
  }
  if (isDocumentVisible()) {
    emitTick();
    syncTimerState();
  } else {
    stopTimer();
  }
}

function ensureVisibilityListener(): void {
  if (visibilityListenerAttached) return;
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    visibilityListenerAttached = true;
  }
}

function releaseVisibilityListenerIfIdle(): void {
  if (subscribers.size > 0 || !visibilityListenerAttached) return;
  if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
  visibilityListenerAttached = false;
}

export function subscribeSharedSecondTick(onStoreChange: () => void): () => void {
  if (subscribers.size === 0) {
    currentNow = Date.now();
  }
  subscribers.add(onStoreChange);
  ensureVisibilityListener();
  syncTimerState();

  return () => {
    subscribers.delete(onStoreChange);
    if (subscribers.size === 0) {
      stopTimer();
      releaseVisibilityListenerIfIdle();
    }
  };
}

function subscribeInactive(): () => void {
  return () => {};
}

function getActiveSnapshot(): number {
  return currentNow;
}

export function useSharedSecondTick(active = true): number {
  const inactiveSeedRef = useRef<number>(0);
  if (inactiveSeedRef.current === 0) {
    inactiveSeedRef.current = Date.now();
  }
  const subscribe = active ? subscribeSharedSecondTick : subscribeInactive;
  const getSnapshot = active ? getActiveSnapshot : () => inactiveSeedRef.current;
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function getSharedSecondTickSubscriberCount(): number {
  return subscribers.size;
}

export function isSharedSecondTickTimerRunning(): boolean {
  return tickInterval !== null;
}

export function __resetSharedSecondTickForTests(): void {
  stopTimer();
  subscribers.clear();
  releaseVisibilityListenerIfIdle();
  currentNow = Date.now();
}
