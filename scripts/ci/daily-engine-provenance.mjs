import { msUntilNextAnnouncement } from './await-engine-gameplay.mjs';
import { pathToFileURL } from 'node:url';

/**
 * When a merged engine change is overdue.
 *
 * leadMinutes: how long before a cycle it must be on main to be able to ride it.
 * cycles: how many cycles it may take from there.
 *
 * Daily: the 03:30 snapshot, and the first release after it.
 *
 * Three-hourly: 100 minutes, because Stage reserves a cycle at most that early
 * and the candidate is certified on Backup first; and two cycles, because Backup
 * certifies one commit at a time, so a cycle may rightly seal the older commit
 * that is already certified. Measured 2026-12-26 over the 118 engine changes
 * sealed in the three weeks before: fastest 103 minutes from main to SEALED,
 * median 3 hours. The daily rule called 50 of the 118 "production is not running
 * main". This one names 11.
 */
export const DUE = {
  daily: { leadMinutes: 30, cycles: 1 },
  'three-hourly': { leadMinutes: 100, cycles: 2 },
};

/** Expected queue only, never evidence that an unshipped change is live. */
export function queuedDailyRelease(health, oldestUnservedAt, now = Date.now()) {
  const schedule = health?.maintenance?.schedule;
  const first = Date.parse(oldestUnservedAt);
  if (
    schedule?.timeZone !== 'America/Chicago' ||
    schedule.startHour !== 4 ||
    schedule.startMinute !== 0 ||
    schedule.hourlyCashFreeze !== false ||
    !Number.isFinite(first) ||
    first > now
  )
    return null;
  // Later merges cannot reset the oldest unserved change. The announcement is two
  // minutes before its cycle, hence the subtraction.
  const threeHourly = schedule.frequency === 'three-hourly';
  const { leadMinutes, cycles } = DUE[threeHourly ? 'three-hourly' : 'daily'];
  let clock = first + (leadMinutes - 2) * 60_000 - 1;
  let announcement = clock;
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    announcement = clock + msUntilNextAnnouncement(clock, threeHourly ? schedule : undefined);
    clock = announcement + 60_000;
  }
  const dueAt = announcement + 2 * 60_000 + 15 * 60_000;
  return now < dueAt ? { dueAt, oldestUnservedAt: first, status: 'queued' } : null;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let body = '';
  for await (const chunk of process.stdin) body += chunk;
  let queued = null;
  try {
    queued = queuedDailyRelease(JSON.parse(body), process.argv[2]);
  } catch {}
  if (!queued) process.exitCode = 1;
  else process.stdout.write(new Date(queued.dueAt).toISOString());
}
