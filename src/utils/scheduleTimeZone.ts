/**
 * A SCHEDULE KEEPS ITS TIME ZONE (2026-09-24): the client's half.
 *
 * A recurring tournament schedule saves the creator's wall-clock weekday and
 * time together with their IANA zone (tournament_schedules.time_zone, migration
 * 20260924045822). The engine converts each occurrence for its own date, so a
 * "Repeats Weekly, 8:00 PM" event stays at 8:00 PM local across daylight
 * saving. A row with no zone is UTC, exactly as every row was before.
 */

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/**
 * The device's IANA time zone (e.g. 'America/Chicago'), or null when the
 * runtime cannot name one. Only an Area/Location name or UTC is returned: the
 * server refuses anything else (fn_schedule_time_zone_is_known), and a null
 * zone keeps the schedule on UTC rather than guessing.
 */
export function deviceTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof zone !== 'string') return null;
    if (zone === 'UTC' || /^[A-Z][A-Za-z]+\/[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)?$/.test(zone)) {
      return zone;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The zone every new schedule is written with: the owner's own (2026-12-31).
 *
 * Until then a hand-set switch held this at UTC, waiting for the engine release
 * that reads zones (#5188). That release had long been live, and the Midway
 * schedules ran on Chicago time, while every club that made its own was still
 * saved in UTC and moved an hour at each daylight-saving change. There is no
 * switch now. Null only when the device cannot name a zone.
 */
export function scheduleWriteTimeZone(): string | null {
  return deviceTimeZone();
}

/**
 * The zone name shown beside a schedule's times; NULL means UTC. Display
 * only: an IANA id's underscore is not a word, so "America/Argentina/
 * Buenos_Aires" prints as "Buenos Aires" (visual acceptance 2026-09-24), the
 * way the Day Schedule editor already lists zones. Never write this back.
 */
export function scheduleZoneLabel(timeZone: string | null | undefined): string {
  return timeZone ? timeZone.replace(/_/g, ' ') : 'UTC';
}

/** 'HH:MM' (24h) of a Date on the device's own clock. */
export function localClockTime(at: Date): string {
  return at.toTimeString().slice(0, 5);
}
