/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  SOUND GATE — the single place that decides whether the app makes noise
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * ANIMATION/SOUND AUDIT 2026-08-20.
 *
 * Club Arena has two sound switches a player can reach, and they wrote
 * different keys to different engines. The result was that NEITHER switch
 * actually muted the app:
 *
 *   Settings / HamburgerMenu  writes 'club_arena_sounds'
 *       -> read by PremiumSFX
 *       -> NEVER calls soundService.setEnabled(), so the main engine — which
 *          is every card, chip, fold, all-in and pot sound — kept playing.
 *
 *   In-table Sounds toggle    writes 'ca_sound_enabled' (useTableSound)
 *       -> calls soundService.setEnabled(), muting the main engine
 *       -> PremiumSFX never reads that key, so premium cues kept playing.
 *
 * And because useTableSound re-applies 'ca_sound_enabled' to the service on
 * every mount, opening a table would silently undo a mute set in Settings.
 *
 * A player turning sound off and still hearing the table is about as clear a
 * "the app is ignoring me" signal as exists, so this gate fails CLOSED on the
 * player's intent: EITHER switch being off silences EVERYTHING.
 *
 * There is a third key, 'table_sound_muted', which exactly one line ever read
 * (TableMenu) and which nothing has ever written. It is not part of the
 * contract; that read now comes here instead.
 */

const SETTINGS_KEY = 'club_arena_sounds'; // STORAGE_KEYS.SOUNDS
const IN_TABLE_KEY = 'ca_sound_enabled'; // useTableSound
const SOUND_SYNC_CHANNEL = 'ca.soundGate.sync.v1';

const soundGateSenderId =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `sound-${Math.random().toString(36).slice(2)}-${Date.now()}`;

let soundSyncChannel: BroadcastChannel | null = null;
let fallbackBroadcastSoundAllowed: boolean | null = null;
let cachedSoundAllowed: boolean | null = null;

const STORAGE_INVALIDATORS_KEY = Symbol.for('ca.localStorageMutationInvalidators');

function registerLocalStorageInvalidator(invalidate: (changedKey: string | null) => void): void {
  if (typeof window === 'undefined') return;
  try {
    const ls = window.localStorage;
    const target =
      ls && Object.prototype.hasOwnProperty.call(ls, 'setItem')
        ? ls
        : (ls && Object.getPrototypeOf(ls)) ||
          (typeof Storage !== 'undefined' ? Storage.prototype : null);
    if (!target) return;
    const host = target as Record<symbol, Set<(changedKey: string | null) => void> | undefined> &
      Storage;
    let listeners = host[STORAGE_INVALIDATORS_KEY];
    if (!listeners) {
      listeners = new Set<(changedKey: string | null) => void>();
      host[STORAGE_INVALIDATORS_KEY] = listeners;
      const notify = (changedKey: string | null) => {
        for (const fn of listeners!) {
          try {
            fn(changedKey);
          } catch {
            /* ignore */
          }
        }
      };
      const origSetItem = target.setItem;
      const origRemoveItem = target.removeItem;
      const origClear = target.clear;
      if (typeof origSetItem === 'function') {
        target.setItem = function (this: Storage, key: string, value: string): void {
          try {
            return origSetItem.call(this, key, value);
          } finally {
            notify(String(key));
          }
        };
      }
      if (typeof origRemoveItem === 'function') {
        target.removeItem = function (this: Storage, key: string): void {
          try {
            return origRemoveItem.call(this, key);
          } finally {
            notify(String(key));
          }
        };
      }
      if (typeof origClear === 'function') {
        target.clear = function (this: Storage): void {
          try {
            return origClear.call(this);
          } finally {
            notify(null);
          }
        };
      }
    }
    listeners.add(invalidate);
  } catch {
    /* private mode / restricted prototype */
  }
}

function ensureSoundSyncChannel(): void {
  if (soundSyncChannel || typeof BroadcastChannel !== 'function' || typeof window === 'undefined') {
    return;
  }
  try {
    const ch = new BroadcastChannel(SOUND_SYNC_CHANNEL);
    ch.addEventListener('message', (event: MessageEvent) => {
      const msg = event?.data as { senderId?: string; enabled?: unknown } | null | undefined;
      if (!msg || typeof msg !== 'object' || msg.senderId === soundGateSenderId) return;
      if (typeof msg.enabled !== 'boolean') return;
      fallbackBroadcastSoundAllowed = msg.enabled;
      cachedSoundAllowed = null;
      try {
        window.dispatchEvent(new Event(SOUND_PREFERENCE_EVENT));
      } catch {
        /* ignore */
      }
    });
    soundSyncChannel = ch;
  } catch {
    soundSyncChannel = null;
  }
}

if (typeof window !== 'undefined') {
  ensureSoundSyncChannel();
  registerLocalStorageInvalidator((changedKey) => {
    if (changedKey === null || changedKey === IN_TABLE_KEY || changedKey === SETTINGS_KEY) {
      cachedSoundAllowed = null;
    }
  });
  try {
    window.addEventListener('storage', (event: StorageEvent) => {
      if (event.key === null || event.key === IN_TABLE_KEY || event.key === SETTINGS_KEY) {
        cachedSoundAllowed = null;
      }
    });
  } catch {
    /* ignore */
  }
}

/** True when the player has not switched sound off in either place. */
export function isSoundAllowed(): boolean {
  if (cachedSoundAllowed !== null) {
    return cachedSoundAllowed;
  }
  try {
    const inTable = localStorage.getItem(IN_TABLE_KEY);
    const settings = localStorage.getItem(SETTINGS_KEY);
    let allowed = true;
    if (inTable === 'false' || settings === 'false') {
      allowed = false;
    } else if (inTable === null && settings === null && fallbackBroadcastSoundAllowed !== null) {
      allowed = fallbackBroadcastSoundAllowed;
    }
    cachedSoundAllowed = allowed;
    return allowed;
  } catch {
    // localStorage unavailable (private mode, embedded webview): honor last
    // BroadcastChannel sync state if received, else default to audible.
    return fallbackBroadcastSoundAllowed ?? true;
  }
}

/**
 * Write the player's choice to BOTH keys.
 *
 * Whichever switch the player touched, the other must agree — otherwise the
 * next mount reads the stale one and undoes them. Callers should still update
 * their own React state; this only owns the persisted truth.
 */
export function persistSoundPreference(enabled: boolean): void {
  try {
    localStorage.setItem(IN_TABLE_KEY, String(enabled));
    localStorage.setItem(SETTINGS_KEY, String(enabled));
  } catch {
    /* unavailable */
  }
  fallbackBroadcastSoundAllowed = enabled;
  cachedSoundAllowed = enabled;
  ensureSoundSyncChannel();
  if (soundSyncChannel) {
    try {
      soundSyncChannel.postMessage({ senderId: soundGateSenderId, enabled });
    } catch {
      /* ignore */
    }
  }
  /* Tell every mounted switch (2026-11-14). The gate was readable and silent:
     a switch that had read it once had no way to learn it had moved, which is
     how one table's Sounds row went stale when another table changed it. Same
     shape as the vibration gate's event. */
  try {
    window.dispatchEvent(new Event(SOUND_PREFERENCE_EVENT));
  } catch {
    /* no window (tests, workers): nothing is mounted to tell */
  }
}

/** Test-only: clear the in-memory sound preference cache. */
export function __resetSoundGateCacheForTests(): void {
  cachedSoundAllowed = null;
  fallbackBroadcastSoundAllowed = null;
}

/** Fired on `window` whenever the persisted sound preference is written. */
export const SOUND_PREFERENCE_EVENT = 'ca:sound-preference';
