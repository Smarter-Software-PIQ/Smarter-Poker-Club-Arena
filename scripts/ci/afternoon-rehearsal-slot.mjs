#!/usr/bin/env node
/**
 * THE AFTERNOON REHEARSAL'S SLOT (2026-12-18).
 *
 * window-migrations-install-before-merge.yml is scheduled at 21:17 and 21:47
 * UTC (3:17 / 3:47 PM in CST) and at 20:17 and 20:47 UTC (the same in CDT).
 * GitHub cron is UTC only, so each day two of the four fire at 2 PM or 4 PM
 * Chicago; this keeps the pair that belongs to today's offset. A late
 * delivery still runs, as long as it starts before the 5:00 PM window.
 *
 *   node scripts/ci/afternoon-rehearsal-slot.mjs '<github.event.schedule>' [<ISO now>]
 * prints {"run":bool,"backstop":bool,"day":"YYYY-MM-DD","day_start_utc":"...","since_utc":"...","until_utc":"...","why":"..."}
 */
import { pathToFileURL } from 'node:url';

export const SLOTS = {
  '17 21 * * *': { utcHour: 21, backstop: false },
  '47 21 * * *': { utcHour: 21, backstop: true },
  '17 20 * * *': { utcHour: 20, backstop: false },
  '47 20 * * *': { utcHour: 20, backstop: true },
};

/** Chicago's UTC offset in hours (-6 CST, -5 CDT) at `at`. */
export function chicagoOffsetHours(at) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(at);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return Math.round((local - Math.floor(at.getTime() / 60000) * 60000) / 3600000);
}

export function chicagoDay(at) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(at);
}

export function slot(schedule, at = new Date()) {
  const s = SLOTS[String(schedule ?? '').trim()];
  const day = chicagoDay(at);
  const offset = chicagoOffsetHours(at);
  const dayStartUtc = new Date(Date.parse(`${day}T00:00:00Z`) - offset * 3600000).toISOString();
  // Runs created 3:00-4:00 PM Chicago: a slot that stood down (2 PM or 4 PM
  // there) also ends "success", so only a run of that hour can be the rehearsal.
  const sinceUtc = new Date(Date.parse(dayStartUtc) + 15 * 3600000).toISOString();
  const untilUtc = new Date(Date.parse(sinceUtc) + 3600000).toISOString();
  const base = { run: false, backstop: Boolean(s?.backstop), day, day_start_utc: dayStartUtc, since_utc: sinceUtc, until_utc: untilUtc };
  if (!s) return { ...base, why: `unknown schedule '${schedule}'` };
  // 15 = the cron's UTC hour plus Chicago's offset in its own season.
  if (s.utcHour + offset !== 15) {
    return { ...base, why: `the ${schedule} slot is not 3 PM in Chicago today (offset ${offset})` };
  }
  const minutes = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: '2-digit', hourCycle: 'h23' }).format(at)) * 60
    + Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', minute: '2-digit' }).format(at));
  if (minutes >= 17 * 60) {
    return { ...base, why: 'delivered after the 5:00 PM window opened; tonight is already being played' };
  }
  return { ...base, run: true, why: `3 PM Chicago slot (offset ${offset})` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv[3] ? new Date(process.argv[3]) : new Date();
  console.log(JSON.stringify(slot(process.argv[2], at)));
}
