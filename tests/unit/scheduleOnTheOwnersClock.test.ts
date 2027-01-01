/**
 * A SCHEDULE SAVED IN UTC MOVES TO ITS OWNER'S CLOCK (2026-12-31): the same
 * starts, read on another clock, and never a guess.
 */
import { describe, expect, it } from 'vitest';
import { timedSpawnsDue } from '../../server/src/services/ScheduledTournamentService';
import { scheduleOnClock } from '../../src/utils/scheduleTimeZone';

const WINTER = Date.parse('2027-01-06T18:00:00Z');
const SUMMER = Date.parse('2027-07-07T18:00:00Z');
const row = (days: number[], times: string[], extra = {}) => ({
  days_of_week: days,
  start_times_utc: times,
  interval_minutes: null,
  time_zone: null as string | null,
  config: {},
  ...extra,
});
const DAILY = [0, 1, 2, 3, 4, 5, 6];
const instants = (r: object, now: number) =>
  timedSpawnsDue({ id: 's', ...r } as never, new Date(now), 6 * 86_400_000)
    .map((d) => d.startTime.toISOString())
    .sort();

describe('the same starts on the owner clock', () => {
  it.each([
    ['same day', row([5], ['20:00']), WINTER, [5], ['14:00']],
    ['the day before', row([6], ['01:00']), WINTER, [5], ['19:00']],
    ['Sunday becomes Saturday', row([0], ['01:00']), WINTER, [6], ['19:00']],
    ['every time moves a day', row([0, 6], ['01:00', '02:30']), WINTER, [5, 6], ['19:00', '20:30']],
    [
      'every day, some times move',
      row(DAILY, ['01:00', '20:00']),
      WINTER,
      DAILY,
      ['14:00', '19:00'],
    ],
    ['summer offset', row([6], ['01:00']), SUMMER, [5], ['20:00']],
    ['written UTC', row([5], ['20:00'], { time_zone: 'UTC' }), WINTER, [5], ['14:00']],
  ])('%s', (_name, before, now, days, times) => {
    const after = scheduleOnClock(before, 'America/Chicago', now);
    expect(after).toEqual({
      days_of_week: days,
      start_times_utc: times,
      time_zone: 'America/Chicago',
    });
    expect(instants(after as object, now)).toEqual(instants(before, now));
    expect(instants(before, now).length).toBeGreaterThan(0);
  });

  it('moves a day forward too, and by half an hour', () => {
    expect(scheduleOnClock(row([6], ['20:00']), 'Asia/Kolkata', WINTER)).toEqual({
      days_of_week: [0],
      start_times_utc: ['01:30'],
      time_zone: 'Asia/Kolkata',
    });
  });

  it('refuses what one schedule cannot say', () => {
    expect(scheduleOnClock(row([5], ['01:00', '20:00']), 'America/Chicago', WINTER)).toBe('split');
    const monthly = { config: { recurrenceCadence: 'monthly', recurrenceDayOfMonth: 15 } };
    expect(scheduleOnClock(row(DAILY, ['01:00'], monthly), 'America/Chicago', WINTER)).toBe(
      'split'
    );
    expect(
      scheduleOnClock(row(DAILY, ['20:00'], monthly), 'America/Chicago', WINTER)
    ).toMatchObject({
      start_times_utc: ['14:00'],
    });
  });

  it.each([
    [
      'it already has a zone',
      row([5], ['20:00'], { time_zone: 'America/Denver' }),
      'America/Chicago',
    ],
    ['it repeats by the minute', row(DAILY, [], { interval_minutes: 60 }), 'America/Chicago'],
    ['the device is on UTC', row([5], ['20:00']), 'UTC'],
    ['the device names no zone', row([5], ['20:00']), null],
  ])('offers nothing when %s', (_name, before, zone) => {
    expect(scheduleOnClock(before, zone, WINTER)).toBeNull();
  });
});
