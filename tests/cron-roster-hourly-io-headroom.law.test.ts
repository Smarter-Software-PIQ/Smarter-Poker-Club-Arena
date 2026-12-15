/**
 * LAW: CRON ROSTER HOURLY I/O HEADROOM (2026-12-15).
 *
 * On Supabase 2XL (32 GB RAM, bounded EBS IOPS), stacking heavy hourly jobs on
 * the same minute or within +/-4 minutes of `spin_unpaid_check` (:27, ~214s of
 * storage I/O) pushes interactive user reads past the 8s browser statement_timeout.
 *
 * This law enforces two structural bounds on `docs/attestation/cron-roster.tsv`:
 *   1. No heavy hourly watch fires within +/-4 minutes of `spin_unpaid_check`.
 *   2. No single minute (0..59) stacks more than 3 hourly (`<min> * * * *`) jobs.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROSTER_PATH = resolve(process.cwd(), 'docs/attestation/cron-roster.tsv');

const HEAVY_HOURLY_WATCHES = [
  'ca-ratchet-watch-hourly',
  'ca-horse-exposure-watch-hourly',
  'refresh-player-stats-hourly',
  'ca-conservation-sweep-hourly',
  'rake-law-adherence-hourly',
];

function parseHourlyMinutes(): { byName: Map<string, number>; byMinute: Map<number, string[]> } {
  const byName = new Map<string, number>();
  const byMinute = new Map<number, string[]>();
  const lines = readFileSync(ROSTER_PATH, 'utf8').split('\n');
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [name, schedule] = line.split('\t');
    if (!name || !schedule) continue;
    const fields = schedule.trim().split(/\s+/);
    if (fields.length === 5 && /^\d+$/.test(fields[0]!) && fields[1] === '*') {
      const minute = Number(fields[0]);
      byName.set(name, minute);
      const list = byMinute.get(minute) ?? [];
      list.push(name);
      byMinute.set(minute, list);
    }
  }
  return { byName, byMinute };
}

function circularMinuteDistance(a: number, b: number): number {
  const diff = Math.abs(a - b);
  return Math.min(diff, 60 - diff);
}

describe('cron-roster hourly I/O headroom', () => {
  it('keeps heavy hourly watches at least 5 minutes clear of spin_unpaid_check', () => {
    const { byName } = parseHourlyMinutes();
    const spinMinute = byName.get('spin_unpaid_check');
    expect(spinMinute).toBe(27);

    const collisions: string[] = [];
    for (const name of HEAVY_HOURLY_WATCHES) {
      const minute = byName.get(name);
      if (minute === undefined) continue;
      if (circularMinuteDistance(minute, spinMinute!) <= 4) {
        collisions.push(`${name}@:${String(minute).padStart(2, '0')}`);
      }
    }
    expect(collisions).toEqual([]);
  });

  it('never stacks more than 3 hourly jobs on any single minute', () => {
    const { byMinute } = parseHourlyMinutes();
    const overcrowded: Array<{ minute: number; jobs: string[] }> = [];
    for (const [minute, jobs] of byMinute.entries()) {
      if (jobs.length > 3) {
        overcrowded.push({ minute, jobs });
      }
    }
    expect(overcrowded).toEqual([]);
  });
});
