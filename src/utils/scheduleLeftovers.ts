import type {
  PostedScheduleEvent,
  ScheduleRecurrence,
} from '../services/TournamentScheduleService';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Which events posted under `before` the edited schedule leaves behind.
 *
 * The engine moves a posted event by itself when each start time was swapped
 * for another (planOccurrenceConform in ScheduledTournamentService), so those
 * are never offered for removal: a removed date is not posted again. A zone
 * change re-reads every date, so nothing is claimed to be left behind there.
 */
export function eventsLeftBehind(
  before: ScheduleRecurrence,
  after: ScheduleRecurrence
): (event: PostedScheduleEvent) => boolean {
  if (after.interval_minutes) return () => !before.interval_minutes;
  if (before.interval_minutes || before.time_zone !== after.time_zone) return () => false;
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone: before.time_zone ?? 'UTC',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const moves = before.start_times_utc.length === after.start_times_utc.length;
  return (event) => {
    const part = Object.fromEntries(
      clock.formatToParts(new Date(event.start_time)).map((p) => [p.type, p.value])
    );
    if (!after.days_of_week.includes(WEEKDAYS.indexOf(part.weekday))) return true;
    return !moves && !after.start_times_utc.includes(`${part.hour}:${part.minute}`);
  };
}
