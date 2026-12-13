/**
 * THE NATIVE APP COMING TO THE FOREGROUND IS A RESUME (2026-10-05).
 *
 * The table transports resync on `pageshow` and `visibilitychange`. Inside the
 * Capacitor shell neither is guaranteed when the OS brings the app back: the
 * reliable signal is `App.appStateChange { isActive: true }`, and until today
 * the shell used it only to resume audio. A phone returning to a hand could
 * sit on a stale felt until the next 30-second retry or watchdog tick.
 *
 * The shell dispatches this window event on that edge, and every
 * EngineStateClient handles it exactly as a `pageshow`: a healthy link runs
 * its bounded resync, a broken one takes the single-flight reconnect path.
 * A window event rather than a direct import keeps the transports out of the
 * native shell's lazy chunk.
 */
export const NATIVE_RESUME_EVENT = 'ca:native-resume';
export const NATIVE_PAUSE_EVENT = 'ca:native-pause';
let nativeAppActive = true;

export function isNativeAppActive(): boolean {
  return nativeAppActive;
}

export function announceNativePause(): void {
  nativeAppActive = false;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(NATIVE_PAUSE_EVENT));
}

export function announceNativeResume(): void {
  nativeAppActive = true;
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(NATIVE_RESUME_EVENT));
}

const MAX_TRACKED_VISIBILITY_ROOMS = 256;
const roomVisibilitySeq = new Map<string, number>();

/**
 * Monotonic per-room sequence counter shared by POST /away beacons and
 * foreground WS RESYNC frames so the engine ignores a delayed /away from an
 * earlier hide after a newer foreground RESYNC has already arrived.
 */
export function nextRoomVisibilitySeq(roomId: string): number {
  if (!roomId) return 0;
  const next = (roomVisibilitySeq.get(roomId) ?? 0) + 1;
  roomVisibilitySeq.set(roomId, next);
  if (roomVisibilitySeq.size > MAX_TRACKED_VISIBILITY_ROOMS) {
    const oldest = roomVisibilitySeq.keys().next().value;
    if (oldest !== undefined && oldest !== roomId) roomVisibilitySeq.delete(oldest);
  }
  return next;
}

/** Tests only: clear per-room visibility sequence state. */
export function resetRoomVisibilitySeqForTests(): void {
  roomVisibilitySeq.clear();
}
