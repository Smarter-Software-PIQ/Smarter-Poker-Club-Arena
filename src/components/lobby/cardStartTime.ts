/**
 * THE START TIME ON A TOURNAMENT CARD (owner, 2027-01-01): "Tournaments cards
 * should have the 'starts in' count down clock but also have the 'Displayed
 * Starting Time' based on there location."
 *
 * "Their location" is the viewer's own time zone as the browser reports it.
 * Nothing asks for a position and nothing is stored: Intl already formats in
 * the device zone, which is also what every other clock in the lobby does
 * (StartsCell, the exact-start toggle). There is no player time-zone setting
 * in Club Arena; when one exists, pass it as `timeZone` here and every card
 * follows.
 *
 * The card prints the clock time alone when the event starts on the viewer's
 * own calendar day ("12:30 PM"), the weekday when it starts on another day
 * within the coming week ("Sat 12:30 PM"), and the date beyond that
 * ("Jan 9 12:30 PM"), where a weekday alone would name the wrong week. The
 * zone's name is not printed: the exact-start toggle on the same card already
 * shows it ("12:30 PM CST") one tap away.
 */

/**
 * Where the start time prints on a scheduled tournament card.
 *  - `label`  (Option A): the countdown's own label, "Starts 12:30 PM" over the clock.
 *  - `cell`   (Option B): its own "Start Time" cell between Starts In and Entries.
 *  - `banner` (Option C): a chrome time chip in the upper-right corner of the art.
 *  - `off`: the card as it was before 2027-01-01.
 */
export type CardStartTimeLayout = 'label' | 'cell' | 'banner' | 'off';

/** The layout every card uses unless its board passes another (LobbyRowContext.startTimeLayout). */
export const CARD_START_TIME_LAYOUT: CardStartTimeLayout = 'label';

export interface CardStartTimeOptions {
  /** IANA zone. Omitted: the viewer's device zone. */
  timeZone?: string;
}

const DAY_MS = 86_400_000;

function partsIn(ms: number, timeZone: string | undefined): Record<string, string> | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).formatToParts(new Date(ms));
    return Object.fromEntries(parts.map((part) => [part.type, part.value]));
  } catch {
    // An unrecognised zone name: the card prints no time instead of a wrong one.
    return null;
  }
}

function instant(value: string | number | Date | null | undefined): number {
  if (value == null || value === '') return NaN;
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * "12:30 PM", "Sat 12:30 PM" or "Jan 9 12:30 PM" in the viewer's zone; null
 * when the start is missing or unreadable, so the caller prints nothing.
 */
export function formatCardStartTime(
  start: string | number | Date | null | undefined,
  now: number | Date,
  options: CardStartTimeOptions = {}
): string | null {
  const startMs = instant(start);
  const nowMs = instant(now);
  if (!Number.isFinite(startMs) || !Number.isFinite(nowMs)) return null;
  const at = partsIn(startMs, options.timeZone);
  const today = partsIn(nowMs, options.timeZone);
  if (!at || !today) return null;
  const time = `${at.hour}:${at.minute} ${at.dayPeriod}`;
  if (at.year === today.year && at.month === today.month && at.day === today.day) return time;
  // A weekday names one day only inside the coming week (and never a past one).
  const ahead = startMs - nowMs;
  if (ahead > 0 && ahead < 6 * DAY_MS) return `${at.weekday} ${time}`;
  return `${at.month} ${at.day} ${time}`;
}

/** The full local date, time and zone, for a title or a screen reader. */
export function describeCardStartTime(
  start: string | number | Date | null | undefined,
  options: CardStartTimeOptions = {}
): string | null {
  const startMs = instant(start);
  if (!Number.isFinite(startMs)) return null;
  try {
    return new Date(startMs).toLocaleString('en-US', {
      timeZone: options.timeZone,
      dateStyle: 'full',
      timeStyle: 'long',
    });
  } catch {
    return null;
  }
}
