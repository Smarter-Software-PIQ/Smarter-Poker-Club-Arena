import { afterEach, describe, expect, it } from 'vitest';
import { formatCardStartTime, viewerTimeZone } from '../../src/components/lobby/cardStartTime';

const ORIGINAL_TZ = process.env.TZ;
afterEach(() => {
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

const CHICAGO = { timeZone: 'America/Chicago' };

describe('the start time a tournament card prints in the viewer zone', () => {
  it('prints the clock time alone when the event starts on the viewer calendar day', () => {
    // 12:53 AM Friday in Chicago; the event starts 12:30 PM the same day.
    const now = Date.parse('2027-01-01T06:53:00Z');
    expect(formatCardStartTime('2027-01-01T18:30:00Z', now, CHICAGO)).toBe('12:30 PM');
  });

  it('names the weekday when the start is on another day this week', () => {
    const now = Date.parse('2027-01-01T06:53:00Z');
    expect(formatCardStartTime('2027-01-02T18:30:00Z', now, CHICAGO)).toBe('Sat 12:30 PM');
    expect(formatCardStartTime('2027-01-06T01:05:00Z', now, CHICAGO)).toBe('Tue 7:05 PM');
  });

  it('prints the date once a weekday alone would name the wrong week', () => {
    const now = Date.parse('2027-01-01T06:53:00Z');
    expect(formatCardStartTime('2027-01-08T18:30:00Z', now, CHICAGO)).toBe('Jan 8 12:30 PM');
    expect(formatCardStartTime('2027-01-09T18:30:00Z', now, CHICAGO)).toBe('Jan 9 12:30 PM');
  });

  it('treats midnight as the start of the next day, and 11:59 PM as today', () => {
    // 11:50 PM Friday in Chicago.
    const now = Date.parse('2027-01-02T05:50:00Z');
    expect(formatCardStartTime('2027-01-02T05:59:00Z', now, CHICAGO)).toBe('11:59 PM');
    expect(formatCardStartTime('2027-01-02T06:00:00Z', now, CHICAGO)).toBe('Sat 12:00 AM');
    expect(formatCardStartTime('2027-01-02T06:30:00Z', now, CHICAGO)).toBe('Sat 12:30 AM');
  });

  it('follows the viewer, not the club: one start reads differently in each zone', () => {
    // A Chicago club's 7:00 PM Friday event.
    const start = '2027-01-02T01:00:00Z';
    const now = Date.parse('2027-01-01T20:00:00Z');
    expect(formatCardStartTime(start, now, CHICAGO)).toBe('7:00 PM');
    expect(formatCardStartTime(start, now, { timeZone: 'America/Los_Angeles' })).toBe('5:00 PM');
    expect(formatCardStartTime(start, now, { timeZone: 'America/New_York' })).toBe('8:00 PM');
    // For a viewer in London it is already Friday evening and the event is on Saturday.
    expect(formatCardStartTime(start, now, { timeZone: 'Europe/London' })).toBe('Sat 1:00 AM');
    // In Manila it is already Saturday morning, so the same event is today.
    expect(formatCardStartTime(start, now, { timeZone: 'Asia/Manila' })).toBe('9:00 AM');
  });

  it('reads the wall clock on both daylight saving days', () => {
    // Spring forward, March 14, 2027: 2:00 AM does not exist in Chicago.
    const spring = Date.parse('2027-03-14T06:30:00Z'); // 12:30 AM CST
    expect(formatCardStartTime('2027-03-14T07:30:00Z', spring, CHICAGO)).toBe('1:30 AM');
    expect(formatCardStartTime('2027-03-14T08:30:00Z', spring, CHICAGO)).toBe('3:30 AM');
    expect(formatCardStartTime('2027-03-15T00:00:00Z', spring, CHICAGO)).toBe('7:00 PM');
    // Fall back, November 7, 2027: 1:30 AM happens twice and both read 1:30 AM.
    const fall = Date.parse('2027-11-07T05:30:00Z'); // 12:30 AM CDT
    expect(formatCardStartTime('2027-11-07T06:30:00Z', fall, CHICAGO)).toBe('1:30 AM');
    expect(formatCardStartTime('2027-11-07T07:30:00Z', fall, CHICAGO)).toBe('1:30 AM');
    expect(formatCardStartTime('2027-11-08T01:00:00Z', fall, CHICAGO)).toBe('7:00 PM');
  });

  it('prints nothing for a start it cannot read', () => {
    const now = Date.parse('2027-01-01T06:53:00Z');
    for (const bad of [null, undefined, '', 'not a date', NaN, new Date(NaN)])
      expect(formatCardStartTime(bad, now, CHICAGO)).toBeNull();
    expect(formatCardStartTime('2027-01-01T18:30:00Z', NaN, CHICAGO)).toBeNull();
    expect(
      formatCardStartTime('2027-01-01T18:30:00Z', now, { timeZone: 'Mars/Olympus' })
    ).toBeNull();
  });

  it('uses plain spaces, so the label never carries a narrow no-break space', () => {
    const text = formatCardStartTime(
      '2027-01-02T18:30:00Z',
      Date.parse('2027-01-01T06:53:00Z'),
      CHICAGO
    );
    expect(text).toMatch(/^[A-Za-z0-9: ]+$/);
  });

  it('uses the zone the device is in when none is passed', () => {
    const now = Date.parse('2027-01-01T06:53:00Z');
    expect(formatCardStartTime('2027-01-02T18:30:00Z', now)).toBe(
      formatCardStartTime('2027-01-02T18:30:00Z', now, { timeZone: viewerTimeZone() })
    );
  });

  it('follows a traveller: the next call after the device changes zone prints the new local time', () => {
    // Owner, 2027-01-01: "displayed by the users time zone they are currently in".
    const start = '2027-01-02T01:00:00Z';
    const now = Date.parse('2027-01-01T20:00:00Z');
    process.env.TZ = 'America/Chicago';
    expect(viewerTimeZone()).toBe('America/Chicago');
    expect(formatCardStartTime(start, now)).toBe('7:00 PM');
    process.env.TZ = 'America/Los_Angeles';
    expect(viewerTimeZone()).toBe('America/Los_Angeles');
    expect(formatCardStartTime(start, now)).toBe('5:00 PM');
    process.env.TZ = 'Asia/Manila';
    expect(formatCardStartTime(start, now)).toBe('9:00 AM');
  });

  it('keeps no zone of its own: the module stores nothing between calls', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/components/lobby/cardStartTime.ts', 'utf8');
    expect(source).not.toMatch(/localStorage|sessionStorage|America\/|^(const|let) \w*[zZ]one\b/m);
  });
});
