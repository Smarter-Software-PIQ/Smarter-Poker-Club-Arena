/**
 * THE START TIME ON A TOURNAMENT CARD (owner, 2027-01-01): "Tournaments cards
 * should have the 'starts in' count down clock but also have the 'Displayed
 * Starting Time' based on there location." and, choosing the layout the same
 * day: "use the first one with the 'starting time' on top. but make sure the
 * count down clock is centered under the starts at time. and make sure the
 * starting time is displayed by the users time zone they are currently in."
 *
 * The zone is the one the viewer's device is in NOW: `viewerTimeZone()` asks
 * Intl on every call, so a player who travels sees the new local time on the
 * card's next render (the card re-renders every second from the shared tick).
 * It is never the club's zone, nothing asks for a position, and nothing is
 * stored. Club Arena has no player time-zone setting (searched 2027-01-01:
 * the only fixed zones in the lobby are the club's own schedule day in
 * lobbyDay.ts and lateRegCountdown.ts, which decide dates, not this display).
 *
 * The card prints the clock time alone when the event starts on the viewer's
 * own calendar day ("12:30 PM"), the weekday when it starts on another day
 * within the coming week ("Sat 12:30 PM"), and the date beyond that
 * ("Jan 9 12:30 PM"), where a weekday alone would name the wrong week. The
 * zone's name is not printed: the exact-start toggle on the same card already
 * shows it ("12:30 PM CST") one tap away.
 */

/** The IANA zone the viewer's device is in at this moment; undefined when the runtime cannot say. */
export function viewerTimeZone(): string | undefined {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export interface CardStartTimeOptions {
  /** IANA zone, for tests. Omitted: the zone the viewer's device is in now. */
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
  const timeZone = options.timeZone ?? viewerTimeZone();
  const at = partsIn(startMs, timeZone);
  const today = partsIn(nowMs, timeZone);
  if (!at || !today) return null;
  const time = `${at.hour}:${at.minute} ${at.dayPeriod}`;
  if (at.year === today.year && at.month === today.month && at.day === today.day) return time;
  // A weekday names one day only inside the coming week (and never a past one).
  const ahead = startMs - nowMs;
  if (ahead > 0 && ahead < 6 * DAY_MS) return `${at.weekday} ${time}`;
  return `${at.month} ${at.day} ${time}`;
}
