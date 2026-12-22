import { zonedStartUtc } from '../../server/src/services/scheduleWallClock';
import { supabase } from '../lib/supabase';
import type { RecurrenceSave } from '../lib/tableConfigRecurrence';
import { resolveClubUUID } from './clubIdResolver';
import { runWithRequestDeadline } from './requestDeadline';

type Schedule = {
  id?: string;
  name?: string;
  days_of_week: number[];
  start_times_utc: string[];
  interval_minutes: number | null;
  time_zone: string | null;
  cadence?: string | null;
  month_day?: string | number | null;
};
type EventRow = { name: string; start_time: string | null; schedule_id?: string | null };
export type ScheduleCheck = {
  name: string;
  start: string;
  schedule?: Schedule;
};

export function reviewSchedule(
  { schedule, configKeys }: RecurrenceSave,
  timeZone: string | null,
  id?: string
): Schedule {
  return {
    id,
    days_of_week: schedule.daysOfWeek,
    start_times_utc: schedule.mode === 'times' ? schedule.startTimesUtc.filter(Boolean) : [],
    interval_minutes: schedule.mode === 'interval' ? schedule.intervalMinutes : null,
    time_zone: timeZone,
    cadence: configKeys.recurrenceCadence,
    month_day: configKeys.recurrenceDayOfMonth,
  };
}

const dayMs = 86400000;
const normalize = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const partial = 'Schedule Check Incomplete. Review Existing Events Before Publishing.';
const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;

// Match the spawner's weekday and monthly filter in the schedule's own
// calendar. A 31st never spills into the next month. Include a local day
// either side of the UTC range for zones that cross midnight.
function* slots(row: Schedule, from: number, to: number) {
  const monthly = row.cadence?.toLowerCase() === 'monthly';
  const dateNumber = Number(row.month_day ?? 1);
  if (
    !row.days_of_week?.length ||
    !row.start_times_utc?.length ||
    (monthly && (!Number.isInteger(dateNumber) || dateNumber < 1 || dateNumber > 31))
  )
    throw new Error('Invalid Schedule');
  const first = Math.floor(from / dayMs) * dayMs - dayMs;
  for (let clock = first; clock <= to + dayMs; clock += dayMs) {
    const day = new Date(clock);
    if (!row.days_of_week.includes(day.getUTCDay()) || (monthly && day.getUTCDate() !== dateNumber))
      continue;
    const date = day.toISOString().slice(0, 10);
    for (const time of row.start_times_utc) {
      if (!hhmm.test(time)) throw new Error('Invalid Schedule Time');
      const at =
        row.time_zone && row.time_zone !== 'UTC'
          ? zonedStartUtc(date, time, row.time_zone).getTime()
          : Date.parse(date + 'T' + time + ':00Z');
      if (at >= from && at <= to) yield at;
    }
  }
}

export function scheduleWarnings(
  draft: ScheduleCheck,
  events: EventRow[],
  schedules: Schedule[],
  now: number
) {
  const notes = new Set<string>();
  const name = normalize(draft.name);
  const start = draft.start ? Date.parse(draft.start) : NaN;
  const end = now + 62 * dayMs;
  const starts = new Set<number>();
  if (Number.isFinite(start)) starts.add(start);
  if (draft.schedule) {
    if (draft.schedule.interval_minutes) {
      notes.add('Interval Starts Depend On The Previous Finish. Check Overlaps Manually.');
    } else {
      try {
        if (new Set(draft.schedule.start_times_utc).size !== draft.schedule.start_times_utc.length)
          notes.add('This Schedule Lists The Same Start Time More Than Once.');
        for (const at of slots(draft.schedule, now, end)) {
          if (at === start) notes.add('The One-Off Event And Its Repeat Share A Start Time.');
          starts.add(at);
        }
      } catch {
        notes.add(partial);
      }
    }
  }
  for (const event of events) {
    const sameName = typeof event.name === 'string' && normalize(event.name) === name;
    const at = event.start_time ? Date.parse(event.start_time) : NaN;
    // A saved repeat's own scheduled occurrences are expected. A separately
    // proposed one-off at that instant still needs a warning.
    if (event.schedule_id && event.schedule_id === draft.schedule?.id && at !== start) continue;
    if (starts.has(at))
      notes.add(
        sameName
          ? 'A Tournament With This Name Already Has This Start Time.'
          : 'Other Tournaments Start At This Time.'
      );
    else if (sameName) notes.add('Another Active Tournament Uses This Name.');
  }
  for (const rule of schedules) {
    if (rule.id && rule.id === draft.schedule?.id) continue;
    const sameName = typeof rule.name === 'string' && normalize(rule.name) === name;
    if (sameName)
      notes.add(
        'An Active Schedule Uses This Name. Compare Its Days And Times Before Creating Another.'
      );
    const collision = sameName
      ? 'An Active Schedule Repeats This Name And Start Time.'
      : 'An Active Schedule Shares A Start Time.';
    if (!starts.size || rule.interval_minutes || notes.has(collision)) continue;
    try {
      // Also compare a separately scheduled start beyond the rolling window.
      const windows = draft.schedule && !draft.schedule.interval_minutes ? [[now, end]] : [];
      if (Number.isFinite(start) && (!windows.length || start > end || start < now))
        windows.push([start, start]);
      for (const [from, to] of windows) {
        for (const at of slots(rule, from, to)) {
          if (!starts.has(at)) continue;
          notes.add(collision);
          break;
        }
      }
    } catch {
      notes.add(partial);
    }
  }
  return [...notes].join(' ');
}

// Advisory and read-only. The creation service still owns the durable intent
// and all admission checks. A lookup failure never creates or retires a request.
export async function inspectSchedule(
  club: string,
  union: string | undefined,
  draft: ScheduleCheck,
  signal?: AbortSignal
) {
  if (!draft.name.trim()) return '';
  try {
    return await runWithRequestDeadline(
      async (requestSignal) => {
        const id = await resolveClubUUID(club, requestSignal);
        if (!id) throw new Error('Missing Club');
        const activeEvents = () => {
          const query = supabase
            .from('tournaments')
            .select('name,start_time,schedule_id')
            .in('status', ['ANNOUNCED', 'REGISTERING', 'RUNNING', 'LATE_REG']);
          return union ? query.eq('union_id', union) : query.eq('club_id', id).is('union_id', null);
        };
        const events = activeEvents();
        let schedules = supabase
          .from('tournament_schedules')
          .select(
            'id,name,days_of_week,start_times_utc,interval_minutes,time_zone,cadence:config->>recurrenceCadence,month_day:config->>recurrenceDayOfMonth'
          )
          .eq('active', true);
        schedules = union
          ? schedules.eq('union_id', union)
          : schedules.eq('club_id', id).is('union_id', null);
        const READ_CAP = 500;
        const [active, rules] = await Promise.allSettled([
          events.limit(READ_CAP + 1).abortSignal(requestSignal),
          schedules.limit(READ_CAP + 1).abortSignal(requestSignal),
        ]);
        const rawEventRows =
          active.status === 'fulfilled' && !active.value.error ? active.value.data : null;
        const rawRuleRows =
          rules.status === 'fulfilled' && !rules.value.error ? rules.value.data : null;
        const eventsTruncated = Boolean(rawEventRows && rawEventRows.length > READ_CAP);
        const rulesTruncated = Boolean(rawRuleRows && rawRuleRows.length > READ_CAP);
        let eventRows = rawEventRows ? rawEventRows.slice(0, READ_CAP) : null;
        const ruleRows = rawRuleRows ? rawRuleRows.slice(0, READ_CAP) : null;
        // Preserve the exact start check on large boards even when names
        // and projected repeats cannot all be compared within the read cap.
        if (draft.start && eventRows && eventsTruncated) {
          const exact = await activeEvents()
            .eq('start_time', new Date(draft.start).toISOString())
            .limit(READ_CAP)
            .abortSignal(requestSignal);
          if (!exact.error && exact.data) eventRows = [...eventRows, ...exact.data];
        }
        const warnings = scheduleWarnings(draft, eventRows ?? [], ruleRows ?? [], Date.now());
        const incomplete =
          active.status === 'rejected' ||
          Boolean(active.value.error) ||
          !active.value.data ||
          eventsTruncated ||
          rules.status === 'rejected' ||
          Boolean(rules.value.error) ||
          !rules.value.data ||
          rulesTruncated;
        return incomplete && !warnings.includes(partial)
          ? [warnings, partial].filter(Boolean).join(' ')
          : warnings;
      },
      { signal, timeoutMs: 3000 }
    );
  } catch {
    return 'Schedule Check Unavailable. Verify The Schedule Before Publishing.';
  }
}
