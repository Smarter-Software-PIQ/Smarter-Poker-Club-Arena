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
}

/** True when the player has not switched sound off in either place. */
export function isSoundAllowed(): boolean {
  try {
    const inTable = localStorage.getItem(IN_TABLE_KEY);
    const settings = localStorage.getItem(SETTINGS_KEY);
    if (inTable === 'false') return false;
    if (settings === 'false') return false;
    if (inTable === null && settings === null && fallbackBroadcastSoundAllowed !== null) {
      return fallbackBroadcastSoundAllowed;
    }
    return true;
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

/** Fired on `window` whenever the persisted sound preference is written. */
export const SOUND_PREFERENCE_EVENT = 'ca:sound-preference';
