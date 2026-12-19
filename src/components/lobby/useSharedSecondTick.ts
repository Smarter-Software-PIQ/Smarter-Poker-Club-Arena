import { useRef, useSyncExternalStore } from 'react';

const tickSubscribers = new Set<() => void>();
let tickInterval: ReturnType<typeof setInterval> | null = null;
let visBound = false;
let snapshotNow = Date.now();

function isDocVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

function clearSharedInterval(): void {
  if (tickInterval != null) {
    clearInterval(tickInterval);
    tickInterval = null;
  }
}

function notifyAll(): void {
  snapshotNow = Date.now();
  tickSubscribers.forEach((f) => f());
}

function ensureRunning(): void {
  if (tickSubscribers.size === 0 || !isDocVisible()) {
    clearSharedInterval();
    return;
  }
  if (tickInterval == null) {
    tickInterval = setInterval(() => {
      notifyAll();
    }, 1000);
  }
}

function onVisibilityChange(): void {
  if (tickSubscribers.size === 0) {
    clearSharedInterval();
    return;
  }
  if (isDocVisible()) {
    notifyAll();
    ensureRunning();
  } else {
    clearSharedInterval();
  }
}

function subscribeActive(cb: () => void): () => void {
  if (tickSubscribers.size === 0) snapshotNow = Date.now();
  tickSubscribers.add(cb);
  if (!visBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    visBound = true;
  }
  ensureRunning();
  return () => {
    tickSubscribers.delete(cb);
    if (tickSubscribers.size === 0) {
      clearSharedInterval();
      if (visBound && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
        visBound = false;
      }
    }
  };
}

const subscribeNoop = () => () => {};
const getActiveNow = () => snapshotNow;

export function useSharedSecondTick(active = true): number {
  const idleNowRef = useRef<number>(0);
  if (idleNowRef.current === 0) idleNowRef.current = Date.now();
  const sub = active ? subscribeActive : subscribeNoop;
  const snap = active ? getActiveNow : () => idleNowRef.current;
  return useSyncExternalStore(sub, snap, snap);
}
