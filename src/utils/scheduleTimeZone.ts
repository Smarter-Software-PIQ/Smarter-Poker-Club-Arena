/**
 * A SCHEDULE KEEPS ITS TIME ZONE (2026-09-24): the client's half.
 *
 * A recurring tournament schedule saves the creator's wall-clock weekday and
 * time together with their IANA zone (tournament_schedules.time_zone, migration
 * 20260924045822). The engine converts each occurrence for its own date, so a
 * "Repeats Weekly, 8:00 PM" event stays at 8:00 PM local across daylight
 * saving. A row with no zone is UTC, exactly as every row was before.
 */

import { wallClockMs } from '../../server/src/services/scheduleWallClock';
import type { TournamentScheduleRow } from '../services/TournamentScheduleService';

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

const DAY_MINUTES = 24 * 60;
const isUtc = (zone: string | null) => !zone || /^(Etc\/)?(UTC|GMT)$/.test(zone);

type ScheduleClock = Pick<TournamentScheduleRow, 'days_of_week' | 'start_times_utc' | 'time_zone'>;

/**
 * A schedule saved in UTC, re-read on the owner's clock (2026-12-31): the same
 * starts its players see now, in `zone`. Null when there is nothing to move:
 * it already has a zone, it repeats by the minute, or the device is on UTC.
 *
 * Each day and time is converted as a pair, since 01:00 UTC on Saturday is
 * Friday evening in Chicago. One schedule runs every time on every one of its
 * days, so when some of its times change day and others do not, no one schedule
 * says the same thing: that is 'split', and nothing is guessed.
 */
export function scheduleOnClock(
  row: ScheduleClock & Pick<TournamentScheduleRow, 'interval_minutes' | 'config'>,
  zone: string | null,
  now: number = Date.now()
): ScheduleClock | 'split' | null {
  if (!isUtc(row.time_zone) || isUtc(zone) || row.interval_minutes) return null;
  if (row.start_times_utc.length === 0) return null;
  const minute = Math.floor(now / 60_000) * 60_000;
  const shift = Math.round((wallClockMs(minute, zone!) - minute) / 60_000);
  let days: string | null = null;
  const times: string[] = [];
  for (const time of row.start_times_utc) {
    const [hour, min] = time.split(':').map(Number);
    const at = hour * 60 + min + shift;
    const moved = Math.floor(at / DAY_MINUTES);
    // A monthly event also keeps a day of the month, which cannot move a day.
    if (moved !== 0 && String(row.config?.recurrenceCadence).toLowerCase() === 'monthly')
      return 'split';
    const onDays = [...new Set(row.days_of_week.map((day) => (day + moved + 7) % 7))].sort();
    if (days !== null && days !== onDays.join()) return 'split';
    days = onDays.join();
    const clock = at - moved * DAY_MINUTES;
    times.push(
      `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}`
    );
  }
  return {
    days_of_week: days ? days.split(',').map(Number) : [],
    start_times_utc: times.sort(),
    time_zone: zone,
  };
}
