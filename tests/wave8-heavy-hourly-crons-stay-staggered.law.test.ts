/**
 * LAW: HEAVY HOURLY CRONS STAY STAGGERED FOR 2XL I/O HEADROOM (2026-12-15).
 *
 * `spin_unpaid_check` runs at :27 for ~3.5 minutes of storage I/O. Scheduling
 * `ca-ratchet-watch-hourly` at :29 collided directly with it and pushed user
 * reads past the 8s browser statement_timeout on Supabase 2XL. Similarly,
 * `ca-horse-exposure-watch-hourly` and `refresh-player-stats-hourly` both
 * fired at :17 alongside 3 other jobs, and `sp_prune_hand_history_10m` ran
 * every 30 seconds.
 *
 * This law pins their staggered slots in `docs/attestation/cron-roster.tsv` so
 * a future edit cannot quietly re-stack them onto :17 or :27-:29.
 *
 * 2026-12-17: the law used to freeze the exact minutes (:56, :46, :51). When
 * 20261217185840_heavy_sweeps_leave_the_hourly_break moved the ratchet watch
 * to :16 and the stats refresh to :13 (out of the :50-:05 tournament break),
 * the frozen minutes went red although the separation this law exists for
 * still held. It now states the separation itself: each job's minute is
 * pinned by its migration (tests/helpers/cronRosterSupersession.ts) and by
 * heavy-sweeps-leave-the-hourly-break.law.test.ts, and this law refuses only
 * the collisions it was written against.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROSTER_PATH = resolve(process.cwd(), 'docs/attestation/cron-roster.tsv');

function loadCronMap(): Map<string, string> {
  const lines = readFileSync(ROSTER_PATH, 'utf8').split('\n');
  const map = new Map<string, string>();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [name, schedule] = line.split('\t');
    if (name && schedule) map.set(name, schedule);
  }
  return map;
}

/** Minute of a single-minute hourly schedule ("M * * * *"), else null. */
function hourlyMinute(schedule: string | undefined): number | null {
  const m = /^(\d{1,2}) \* \* \* \*$/.exec(schedule ?? '');
  return m ? Number(m[1]) : null;
}

/** Circular distance between two minutes of the hour. */
function apart(a: number, b: number): number {
  const d = Math.abs(a - b) % 60;
  return Math.min(d, 60 - d);
}

describe('heavy hourly crons stay staggered for 2XL I/O headroom', () => {
  it('keeps ca-ratchet-watch-hourly separated from spin_unpaid_check (:27) and :35 sweeps', () => {
    const crons = loadCronMap();
    expect(crons.get('spin_unpaid_check')).toBe('27 * * * *');
    const ratchet = hourlyMinute(crons.get('ca-ratchet-watch-hourly'));
    expect(ratchet, 'ca-ratchet-watch-hourly must stay a once-an-hour job').not.toBeNull();
    // spin_unpaid_check holds storage I/O for ~3.5 minutes from :27.
    expect(apart(ratchet!, 27)).toBeGreaterThanOrEqual(5);
    expect(ratchet).not.toBe(35);
  });

  it('keeps ca-horse-exposure-watch-hourly and refresh-player-stats-hourly off the :17 pileup', () => {
    const crons = loadCronMap();
    for (const job of ['ca-horse-exposure-watch-hourly', 'refresh-player-stats-hourly']) {
      const minute = hourlyMinute(crons.get(job));
      expect(minute, `${job} must stay a once-an-hour job`).not.toBeNull();
      expect([17, 27, 28, 29], `${job} is back on the :17 / :27-:29 pileup`).not.toContain(minute);
    }
    expect(
      hourlyMinute(crons.get('ca-horse-exposure-watch-hourly')),
      'the two jobs moved off :17 together; they must not re-stack on one minute'
    ).not.toBe(hourlyMinute(crons.get('refresh-player-stats-hourly')));
  });

  it('sp_prune_hand_history_10m stays off :00 and clears more hands a day than arrive', () => {
    expect(loadCronMap().get('sp_prune_hand_history_10m')).toBe('1-59 * * * *');
    // At 1-51/10 and 75 a run it cleared 10,800 a day while 70,000 to 88,000 arrived (2026-12-26: 14 days behind).
    const migration = readFileSync(
      resolve(
        __dirname,
        '../supabase/migrations/20261226143514_old_horse_hands_are_cleared_as_fast_as_they_arrive.sql'
      ),
      'utf8'
    );
    const perRun = Number(/THEN 15 ELSE (\d+) END';\nBEGIN/.exec(migration)?.[1]);
    const primeMinutes = 165;
    const perDay = ((24 * 60 - primeMinutes) * perRun * 59) / 60 + (primeMinutes * 15 * 59) / 60;
    expect(perDay).toBeGreaterThan(110_000);
    expect(perRun, 'the retention helpers refuse a batch over 250').toBeLessThanOrEqual(250);
  });

  it('still refuses the collisions it was written against', () => {
    expect(apart(29, 27)).toBeLessThan(5);
    expect(apart(56, 27)).toBeGreaterThanOrEqual(5);
    expect(apart(1, 58)).toBe(3);
    expect(hourlyMinute('16 * * * *')).toBe(16);
    expect(hourlyMinute('12,42 * * * *')).toBeNull();
  });
});
