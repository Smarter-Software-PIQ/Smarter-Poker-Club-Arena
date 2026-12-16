import { expect, it } from 'vitest';
import {
  reviewSchedule,
  scheduleWarnings,
  type ScheduleCheck,
} from '../../src/utils/mttScheduleReview';
import { recurrenceForSave } from '../../src/lib/tableConfigRecurrence';
import { registrationDeadlineProblem } from '../../src/lib/mttCreatorVersions';

const now = Date.parse('2026-02-01T00:00Z');
const weekly = {
  days_of_week: [0],
  start_times_utc: ['18:00'],
  time_zone: null,
  interval_minutes: null,
};
const draft: ScheduleCheck = { name: 'Night Game', start: '', schedule: weekly };
it('recognizes shared names separately from real weekday overlap and skips its own accepted row', () => {
  const monday = { ...weekly, days_of_week: [1], name: ' night   GAME ' };
  expect(scheduleWarnings(draft, [], [monday], now)).toMatch(/Uses This Name/);
  expect(scheduleWarnings(draft, [], [monday], now)).not.toMatch(
    /Shares A Start|Repeats This Name/
  );
  expect(scheduleWarnings(draft, [], [{ ...weekly, name: 'Other' }], now)).toMatch(
    /Shares A Start/
  );
  expect(
    scheduleWarnings(
      { ...draft, schedule: { ...weekly, id: 'own' } },
      [],
      [{ ...weekly, id: 'own', name: draft.name }],
      now
    )
  ).toBe('');
});
it('matches monthly cadence on the schedule calendar, skipping short months and handling the UTC day boundary', () => {
  const rule = reviewSchedule(
    recurrenceForSave({
      cadence: 'monthly',
      dayOfMonth: 31,
      schedule: {
        daysOfWeek: [1],
        startTimesUtc: ['23:30'],
        intervalMinutes: 60,
        mode: 'interval',
      },
    }),
    'America/Chicago'
  );
  const when = (start: string) => scheduleWarnings({ name: 'Event', start }, [], [rule], now);
  expect(when('2026-03-01T05:30Z')).toBe('');
  expect(when('2026-04-01T04:30Z')).toMatch(/Shares A Start/);
  expect(when('2026-11-01T04:30Z')).toMatch(/Shares A Start/);
  expect(when('2026-04-01T05:30Z')).toBe('');
});
it('uses engine gap and fold instants, not a fixed timezone offset', () => {
  const test = (start: string, time: string) =>
    scheduleWarnings(
      { name: 'Event', start },
      [],
      [{ ...weekly, start_times_utc: [time], time_zone: 'America/Chicago' }],
      now
    );
  expect(test('2026-03-08T08:00Z', '02:30')).toMatch(/Shares A Start/);
  expect(test('2026-11-01T06:30Z', '01:30')).toMatch(/Shares A Start/);
  expect(test('2026-11-01T07:30Z', '01:30')).toBe('');
});
it('warns about an event colliding with a future repeat, duplicate times and interval uncertainty', () => {
  const event = { name: 'Night Game', start_time: '2026-02-08T18:00:00+00:00' };
  expect(scheduleWarnings(draft, [event], [], now)).toMatch(/Already Has This Start/);
  expect(scheduleWarnings({ ...draft, start: event.start_time }, [], [], now)).toMatch(/One-Off/);
  expect(
    scheduleWarnings(
      { ...draft, schedule: { ...weekly, start_times_utc: ['18:00', '18:00'] } },
      [],
      [],
      now
    )
  ).toMatch(/More Than Once/);
  expect(
    scheduleWarnings(
      { ...draft, schedule: { ...weekly, interval_minutes: 60, start_times_utc: [] } },
      [],
      [],
      now
    )
  ).toMatch(/Previous Finish/);
  expect(scheduleWarnings(draft, [], [{ ...weekly, time_zone: 'No/Such_Zone' }], now)).toMatch(
    /Incomplete/
  );
});
it('distinguishes close-at-start from absent, partial, or out-of-control-range deadlines', () => {
  for (const cutoff of [0, '0', 1, '8', 20]) expect(registrationDeadlineProblem(cutoff)).toBeNull();
  for (const cutoff of ['', null, undefined, -1, 2.5, '3h', 21, NaN])
    expect(registrationDeadlineProblem(cutoff)).toBeTruthy();
});

it('does not flag the saved rule’s own spawned events unless a separate one-off also uses their slot', () => {
  const event = { name: draft.name, start_time: '2026-02-08T18:00Z', schedule_id: 'saved' };
  const saved = { ...draft, schedule: { ...weekly, id: 'saved' } };
  expect(scheduleWarnings(saved, [event], [], now)).toBe('');
  expect(scheduleWarnings({ ...saved, start: event.start_time }, [event], [], now)).toMatch(
    /Already Has This Start/
  );
});
