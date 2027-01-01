/**
 * "NOT TODAY" FOR A STARRED TOURNAMENT (owner, 2026-12-31).
 *
 * A star on a scheduled tournament sends a reminder before it starts, every
 * day it runs. This is the player's way to skip one edition and keep the star:
 * the details page shows "Reminder On For Today" with a Not Today key, and
 * after a skip "No Reminder Today" with a Remind Me key.
 *
 * The database owns it (fn_my_favorite_reminder_options reads the skipped
 * editions, fn_set_my_favorite_reminder_skip changes one). This file is the
 * decision only, so it is tested without the page:
 *   - readReminderOptions   what the options read says
 *   - reminderTodayView     whether the control is drawn, and in which state
 *   - readSkipAnswer        what the server answered to a tap
 *   - skipOutcomeEffect     what the player is shown and told for that answer
 *
 * Two rules. The control is never drawn on a guess: an event that has started,
 * a Sit N Go or a Spin, an event that is not starred, a read that failed, and
 * a database that does not have the functions yet (PGRST202 / 42883) all draw
 * nothing. And success is never shown unless the server said ok.
 */

export const REMINDER_OPTIONS_RPC = 'fn_my_favorite_reminder_options';
export const REMINDER_SKIP_RPC = 'fn_set_my_favorite_reminder_skip';

export const REMINDER_TODAY_ON = 'Reminder On For Today';
export const REMINDER_TODAY_OFF = 'No Reminder Today';
export const REMINDER_TODAY_SENT = 'Reminder Already Sent Today';
export const REMINDER_TODAY_SKIP = 'Not Today';
export const REMINDER_TODAY_RESTORE = 'Remind Me';

export const REMINDER_SKIPPED_MESSAGE = 'No Reminder Today. Your Star Stays On';
export const REMINDER_RESTORED_MESSAGE = 'Reminder Back On For Today';
export const REMINDER_ALREADY_SENT_MESSAGE =
  'The Reminder For Today Was Already Sent, So It Could Not Be Skipped';
export const REMINDER_NOT_UPCOMING_MESSAGE =
  'This Tournament Has Started Or Is No Longer Scheduled, So There Is No Reminder To Change';
export const REMINDER_NOT_A_FAVORITE_MESSAGE =
  'This Tournament Is Not One Of Your Favorites. Star It To Be Reminded';
export const REMINDER_UNAVAILABLE_MESSAGE = 'Reminder Choices Are Not Available Yet';
export const REMINDER_FAILED_MESSAGE = 'Could Not Change The Reminder. Try Again';

export interface RpcReply {
  data: unknown;
  error: { code?: string | null; message?: string | null } | null | undefined;
}

/** PostgREST and Postgres both say "no such function"; the feature is absent. */
export function isMissingFunction(error: RpcReply['error']): boolean {
  const code = error?.code;
  return code === 'PGRST202' || code === '42883';
}

export type ReminderOptionsRead =
  /** The server answered; these editions are skipped. */
  | { status: 'ready'; skipped: string[] }
  /** The database does not have the function yet: the feature is absent. */
  | { status: 'missing' }
  /** The read failed or answered something unreadable: could not tell. */
  | { status: 'unknown' };

export function readReminderOptions(reply: RpcReply): ReminderOptionsRead {
  if (reply.error) {
    return isMissingFunction(reply.error) ? { status: 'missing' } : { status: 'unknown' };
  }
  const data = reply.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { status: 'unknown' };
  const skipped = (data as { skipped?: unknown }).skipped;
  if (!Array.isArray(skipped)) return { status: 'unknown' };
  return {
    status: 'ready',
    skipped: skipped.filter((id): id is string => typeof id === 'string' && id.length > 0),
  };
}

export type ReminderTodayView =
  /** Draw nothing. */
  | 'hidden'
  /** "Reminder On For Today" with Not Today. */
  | 'on'
  /** "No Reminder Today" with Remind Me. */
  | 'skipped'
  /** The reminder for this edition already went out: said, with no key. */
  | 'sent';

export function reminderTodayView(input: {
  tournamentId: string | null | undefined;
  signedIn: boolean;
  /** A scheduled multi-table tournament; never a Sit N Go or a Spin. */
  scheduledMtt: boolean;
  /** Running, in late registration, bagged, finished or cancelled. */
  started: boolean;
  /** The player's star. null while it is not known. */
  starred: boolean | null;
  /** The options read. null while it is not known. */
  options: ReminderOptionsRead | null;
}): ReminderTodayView {
  if (!input.tournamentId || !input.signedIn) return 'hidden';
  if (!input.scheduledMtt || input.started) return 'hidden';
  if (input.starred !== true) return 'hidden';
  if (!input.options || input.options.status !== 'ready') return 'hidden';
  return input.options.skipped.includes(input.tournamentId) ? 'skipped' : 'on';
}

export type SkipOutcome =
  | 'skipped'
  | 'restored'
  | 'already_reminded'
  | 'not_upcoming'
  | 'not_a_favorite'
  | 'missing'
  | 'error';

/**
 * What the server said to fn_set_my_favorite_reminder_skip. `wantedSkip` is
 * what the tap asked for; an ok answer that does not confirm it is an error,
 * never a success.
 */
export function readSkipAnswer(reply: RpcReply, wantedSkip: boolean): SkipOutcome {
  if (reply.error) return isMissingFunction(reply.error) ? 'missing' : 'error';
  const data = reply.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'error';
  const answer = data as {
    ok?: unknown;
    reason?: unknown;
    skipped?: unknown;
    already_reminded?: unknown;
  };
  if (answer.ok === false) {
    if (answer.reason === 'not_upcoming') return 'not_upcoming';
    if (answer.reason === 'not_a_favorite') return 'not_a_favorite';
    return 'error';
  }
  if (answer.ok !== true) return 'error';
  if (wantedSkip) {
    if (answer.skipped === true) return 'skipped';
    if (answer.already_reminded === true) return 'already_reminded';
    return 'error';
  }
  return answer.skipped === false ? 'restored' : 'error';
}

export interface SkipOutcomeEffect {
  view: ReminderTodayView;
  message: string;
  tone: 'success' | 'info' | 'error';
}

/** What the control becomes and what the player is told. `current` is kept on a failure. */
export function skipOutcomeEffect(
  outcome: SkipOutcome,
  current: ReminderTodayView
): SkipOutcomeEffect {
  switch (outcome) {
    case 'skipped':
      return { view: 'skipped', message: REMINDER_SKIPPED_MESSAGE, tone: 'success' };
    case 'restored':
      return { view: 'on', message: REMINDER_RESTORED_MESSAGE, tone: 'success' };
    case 'already_reminded':
      return { view: 'sent', message: REMINDER_ALREADY_SENT_MESSAGE, tone: 'info' };
    case 'not_upcoming':
      return { view: 'hidden', message: REMINDER_NOT_UPCOMING_MESSAGE, tone: 'info' };
    case 'not_a_favorite':
      return { view: 'hidden', message: REMINDER_NOT_A_FAVORITE_MESSAGE, tone: 'info' };
    case 'missing':
      return { view: 'hidden', message: REMINDER_UNAVAILABLE_MESSAGE, tone: 'error' };
    default:
      return { view: current, message: REMINDER_FAILED_MESSAGE, tone: 'error' };
  }
}

/** The line and the key for a drawn state. `sent` has no key. */
export function reminderTodayWords(view: Exclude<ReminderTodayView, 'hidden'>): {
  line: string;
  key: string | null;
} {
  if (view === 'on') return { line: REMINDER_TODAY_ON, key: REMINDER_TODAY_SKIP };
  if (view === 'skipped') return { line: REMINDER_TODAY_OFF, key: REMINDER_TODAY_RESTORE };
  return { line: REMINDER_TODAY_SENT, key: null };
}
