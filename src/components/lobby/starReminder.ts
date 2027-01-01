/**
 * A STAR ON A SCHEDULED TOURNAMENT IS A REMINDER (owner, 2026-12-31).
 *
 * A player who stars a scheduled tournament is sent a push notification three
 * minutes before it starts, every day it runs. The database sends it; this
 * file is the client's half:
 *   - starGetsReminder       which stars carry a reminder at all
 *   - starReminderPromptFor  what, if anything, to tell a player who has just
 *                            starred one on a device that cannot receive it
 *   - offerStarReminderPrompt  says it, once per browser session, through the
 *                            Toast layer, with the app's one enrolment door
 *                            (enablePush in lib/pushClient)
 *
 * Measured the day this was written: 11 of the 50 players with a starred
 * tournament had a device enrolled, so 39 would have starred and heard nothing.
 *
 * Sit N Gos and Spins start when they fill, so they have no start to be
 * reminded of, and a cash star is not a tournament. Only kind 'mtt' qualifies.
 * The prompt never blocks, delays or undoes the star itself.
 *
 * A PLAYER WHO SAID NO IS NOT ASKED AGAIN. One who switched Favorite Tournament
 * Reminders off (or snoozed it, or turned its phone push off), muted every
 * notification, or turned notifications off for the account is not prompted:
 * starReminderTurnedOff reads the same switches the database obeys. When they
 * cannot be read the prompt behaves as it did before (it asks).
 */
import type { ToastContextValue } from '../common/Toast';
import {
  enablePush,
  hasLocalSubscription,
  isIos,
  isIosStandalonePwa,
  isWebPushSupported,
  notificationPermission,
  type PushPermission,
  type PushResult,
} from '../../lib/pushClient';
import { readNotificationSwitches } from '../../lib/notificationTypeMute';
import { supabase } from '../../lib/supabase';
import type { LobbyEntry } from './lobbyEntries';

export const STAR_REMINDER_LABEL = 'Reminder On: 3 Minutes Before Start';
export const STAR_REMINDER_ANNOUNCEMENT =
  'Star A Tournament To Be Reminded 3 Minutes Before It Starts';
export const STAR_REMINDER_ASK = 'Turn On Notifications To Be Reminded 3 Minutes Before It Starts';
export const STAR_REMINDER_ASK_ACTION = 'Turn On';
export const STAR_REMINDER_BLOCKED =
  'Notifications Are Blocked In This Browser. Allow Them In Your Browser Site Settings To Be Reminded';
export const STAR_REMINDER_INSTALL =
  'To Be Reminded, Add Smarter Poker To Your Home Screen, Then Turn On Notifications';
export const STAR_REMINDER_ENABLED =
  'Notifications Are On. You Will Be Reminded 3 Minutes Before It Starts';
export const STAR_REMINDER_FAILED = 'Could Not Turn On Notifications. Try Again In Settings';

/** Only a scheduled, multi-table tournament has a start to be reminded of. */
export function starGetsReminder(kind: LobbyEntry['kind'] | undefined): boolean {
  return kind === 'mtt';
}

export interface StarReminderDevice {
  /** This device can receive our notifications at all. */
  supported: boolean;
  /** An iPhone or iPad in a browser tab: push exists only once installed. */
  iosNeedsInstall: boolean;
  permission: PushPermission;
  /** This device holds a push subscription now. */
  subscribed: boolean;
}

export type StarReminderPrompt = 'none' | 'ask' | 'blocked' | 'install';

export function starReminderPromptFor(input: {
  kind: LobbyEntry['kind'] | undefined;
  /** True when the tap turned the star ON. */
  on: boolean;
  /** A prompt was already shown in this browser session. */
  alreadyOffered: boolean;
  device: StarReminderDevice;
}): StarReminderPrompt {
  if (!input.on || input.alreadyOffered || !starGetsReminder(input.kind)) return 'none';
  const { device } = input;
  if (!device.supported) return device.iosNeedsInstall ? 'install' : 'none';
  if (device.permission === 'denied') return 'blocked';
  if (device.subscribed && device.permission === 'granted') return 'none';
  return 'ask';
}

/* Once per browser session. sessionStorage so a reload does not ask again; the
   module flag covers a browser that refuses storage. */
const OFFERED_KEY = 'ca_star_reminder_prompt_offered';
let offeredInMemory = false;

export function starReminderPromptOffered(): boolean {
  if (offeredInMemory) return true;
  try {
    return sessionStorage.getItem(OFFERED_KEY) === '1';
  } catch {
    return false;
  }
}

function markStarReminderPromptOffered(): void {
  offeredInMemory = true;
  try {
    sessionStorage.setItem(OFFERED_KEY, '1');
  } catch {
    /* The module flag already holds it for this page. */
  }
}

/** Test seam: forget that this session was asked. */
export function resetStarReminderPromptForTests(): void {
  offeredInMemory = false;
  try {
    sessionStorage.removeItem(OFFERED_KEY);
  } catch {
    /* nothing stored */
  }
}

/** The switch the database files a starred tournament's reminder under. */
export const STAR_REMINDER_PREFERENCE_KEY = 'tournament_favorite';

/**
 * The player's own notification choices, as /api/notifications/push-types
 * answers them. True when they turned this reminder off themselves: the type
 * is off or snoozed, its phone push is off, everything is muted, or
 * notifications are off for the account. A key the answer does not carry is
 * on, exactly as the database reads it (fn_notification_pref_off).
 */
export function starReminderTurnedOff(
  answer: { prefs?: unknown; muteAll?: unknown; pushEnabled?: unknown } | null | undefined,
  now: number = Date.now()
): boolean {
  if (!answer || typeof answer !== 'object') return false;
  if (answer.muteAll === true || answer.pushEnabled === false) return true;
  const prefs =
    answer.prefs && typeof answer.prefs === 'object' && !Array.isArray(answer.prefs)
      ? (answer.prefs as Record<string, unknown>)
      : null;
  const switches = readNotificationSwitches(prefs, now);
  return (
    switches.off.has(STAR_REMINDER_PREFERENCE_KEY) ||
    switches.phoneOff.has(STAR_REMINDER_PREFERENCE_KEY)
  );
}

export interface StarReminderDeps {
  readDevice: () => Promise<StarReminderDevice>;
  /**
   * Did the player turn this reminder off themselves? null when it could not
   * be read, which is never treated as "off". Optional so an older caller
   * keeps the behaviour it had.
   */
  readTurnedOff?: () => Promise<boolean | null>;
  enable: () => Promise<PushResult>;
  permission: () => PushPermission;
}

async function readDevice(): Promise<StarReminderDevice> {
  const supported = isWebPushSupported();
  return {
    supported,
    iosNeedsInstall: !supported && isIos() && !isIosStandalonePwa(),
    permission: notificationPermission(),
    subscribed: supported ? await hasLocalSubscription() : false,
  };
}

/* The prompt waits on this read, so it is given a short time to answer. */
const PREFERENCES_READ_MS = 4000;

async function readTurnedOff(): Promise<boolean | null> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), PREFERENCES_READ_MS) : null;
  try {
    const { data, error } = await supabase.auth.getSession();
    // A session that could not be read is "could not tell", never "turned off".
    if (error) return null;
    const token = data?.session?.access_token;
    if (!token) return null;
    const res = await fetch('/api/notifications/push-types', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return null;
    const answer: unknown = await res.json();
    if (!answer || typeof answer !== 'object') return null;
    return starReminderTurnedOff(answer as Record<string, unknown>);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const defaultDeps: StarReminderDeps = {
  readDevice,
  readTurnedOff,
  enable: () => enablePush(),
  permission: notificationPermission,
};

type ToastDoor = Pick<ToastContextValue, 'showToast'>;

const VITAL = (duration: number) => ({ vital: true as const, duration });

/**
 * The player tapped Turn On. enable() is called before anything is awaited:
 * iOS only honours the permission dialog while the tap is still alive.
 */
function turnOnFromPrompt(toast: ToastDoor, deps: StarReminderDeps): Promise<void> {
  return deps
    .enable()
    .then((result) => {
      if (result.ok) {
        toast.showToast(STAR_REMINDER_ENABLED, 'success', VITAL(5000));
      } else if (deps.permission() === 'denied') {
        toast.showToast(STAR_REMINDER_BLOCKED, 'info', VITAL(8000));
      } else {
        toast.showToast(result.error || STAR_REMINDER_FAILED, 'error');
      }
    })
    .catch(() => {
      toast.showToast(STAR_REMINDER_FAILED, 'error');
    });
}

/**
 * Called after a star is toggled. Resolves with what was shown. Never throws,
 * and the star is already saved by the time this runs.
 */
export async function offerStarReminderPrompt(
  toast: ToastDoor,
  kind: LobbyEntry['kind'] | undefined,
  on: boolean,
  deps: StarReminderDeps = defaultDeps
): Promise<StarReminderPrompt> {
  try {
    if (!on || !starGetsReminder(kind) || starReminderPromptOffered()) return 'none';
    const device = await deps.readDevice();
    // Two stars tapped while the first read was in flight ask once.
    const prompt = starReminderPromptFor({
      kind,
      on,
      alreadyOffered: starReminderPromptOffered(),
      device,
    });
    if (prompt === 'none') return 'none';
    /* Asked only when there is something to say. A player who turned this
       reminder off is left alone, and is not counted as offered: turning it
       back on later in the session still gets the prompt. A read that fails
       or throws is "could not tell", and the prompt goes ahead as before. */
    const turnedOff = deps.readTurnedOff ? await deps.readTurnedOff().catch(() => null) : null;
    if (turnedOff === true) return 'none';
    if (starReminderPromptOffered()) return 'none';
    markStarReminderPromptOffered();
    if (prompt === 'ask') {
      toast.showToast(STAR_REMINDER_ASK, 'info', VITAL(12000), undefined, undefined, {
        label: STAR_REMINDER_ASK_ACTION,
        onAction: () => {
          void turnOnFromPrompt(toast, deps);
        },
      });
    } else {
      toast.showToast(
        prompt === 'blocked' ? STAR_REMINDER_BLOCKED : STAR_REMINDER_INSTALL,
        'info',
        VITAL(8000)
      );
    }
    return prompt;
  } catch {
    return 'none';
  }
}
