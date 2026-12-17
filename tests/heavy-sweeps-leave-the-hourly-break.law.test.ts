/**
 * HEAVY SWEEPS LEAVE THE HOURLY BREAK (2026-12-17).
 *
 * Registry: docs/laws.d/heavy-sweeps-leave-the-hourly-break.md
 *
 * On Supabase 2XL (32 GB, since 2026-12-13) the working set no longer fits in
 * memory and a sweep's disk reads queue with the hand commits. The hourly
 * tournament break (:50-:05 UTC) is when every table pauses, resumes and posts
 * add-ons at once; union-integrity-sweep (:03, 45 s avg, 137 s max),
 * club-tournament-leaderboard-fold (:54, 24 s / 106 s), ca-ratchet-watch-hourly
 * (:56) and refresh-player-stats-hourly (:51) all fired inside it. Migration
 * 20261217185840 moved them out. This law keeps every heavy sweep's minutes
 * (as docs/attestation/cron-roster.tsv records them) out of :50-:05.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const ROSTER = join(__dirname, '..', 'docs', 'attestation', 'cron-roster.tsv');

/** Sweeps measured at 10 s or more per run on 2XL (cron.job_run_details, 2026-12-17). */
export const HEAVY_SWEEPS = [
  'ca-conservation-sweep-hourly',
  'ca-horse-exposure-watch-hourly',
  'rake-bbj-invariant-audit-hourly',
  'union-integrity-sweep',
  'club-tournament-leaderboard-fold',
  'ca-pay-backed-payout-shortfalls-hourly',
  'ca-ratchet-watch-hourly',
  'ca-free-buy-funding-watch-15m',
  'db-saturation-selftest',
  'tournament_rake_settlement_check_hourly',
  'ca-diamond-health-watch-hourly',
  'ca-diamond-trial-balance-hourly',
  'sp_prune_ca_settlements_10m',
  'spin_unpaid_check',
  'ca-settlement-correctness-30m',
  'club-rake-rollup-catchup',
  'refresh-player-stats-hourly',
  'ca-escrow-shadow-hourly',
  'rake-law-adherence-hourly',
] as const;

/** Minutes of the hourly break, :50 through :05 inclusive. */
export const BREAK = new Set([50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 0, 1, 2, 3, 4, 5]);

export function minutesOf(field: string): number[] | null {
  const out: number[] = [];
  for (const part of field.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    let lo = 0;
    let hi = 59;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-').map(Number);
      lo = a;
      hi = b ?? (m[2] ? 59 : a);
    }
    for (let x = lo; x <= hi; x += step) out.push(x);
  }
  return out;
}

const roster = new Map<string, string>();
for (const raw of readFileSync(ROSTER, 'utf8').split('\n')) {
  if (!raw.trim() || raw.startsWith('#')) continue;
  const [name, schedule] = raw.split('\t');
  if (name && schedule) roster.set(name.trim(), schedule.trim());
}

describe('heavy sweeps leave the hourly break', () => {
  it('reads cron minute fields the way pg_cron does', () => {
    expect(minutesOf('12,42')).toEqual([12, 42]);
    expect(minutesOf('4-59/10')).toEqual([4, 14, 24, 34, 44, 54]);
    expect(minutesOf('*/15')).toEqual([0, 15, 30, 45]);
  });

  for (const job of HEAVY_SWEEPS) {
    it(`${job} never fires in :50-:05`, () => {
      const schedule = roster.get(job);
      expect(schedule, `${job} is missing from cron-roster.tsv`).toBeDefined();
      const minutes = minutesOf(schedule!.split(/\s+/)[0]);
      expect(minutes, `${job}: ${schedule}`).not.toBeNull();
      expect(
        minutes!.filter((m) => BREAK.has(m)),
        `${job} (${schedule}) fires inside the hourly break`
      ).toEqual([]);
    });
  }
});
