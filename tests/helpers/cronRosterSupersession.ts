/**
 * A cron-roster pin that a later migration may legitimately move.
 *
 * Several older laws pinned the exact schedule a migration gave a job in
 * docs/attestation/cron-roster.tsv. That is right on the day the migration
 * lands and wrong the day a newer migration moves the same job on purpose
 * (2026-12-17: 20261217185840_heavy_sweeps_leave_the_hourly_break moved
 * club-tournament-leaderboard-fold, ca-ratchet-watch-hourly and
 * refresh-player-stats-hourly, and two older snapshot laws went red).
 *
 * `rosterKeepsOrSupersedes` keeps the law's real promise, "the roster records
 * the schedule the migrations gave this job", without freezing the job: the
 * roster must carry either the schedule the pinning migration set, or a
 * schedule that a strictly newer migration file names for the same job. A
 * hand edit of the roster with no migration behind it still fails.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..', '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const ROSTER_PATH = join(ROOT, 'docs', 'attestation', 'cron-roster.tsv');

export function rosterSchedules(text = readFileSync(ROSTER_PATH, 'utf8')): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.startsWith('#')) continue;
    const [name, schedule] = raw.split('\t');
    if (name && schedule) out.set(name.trim(), schedule.trim());
  }
  return out;
}

/** Migration files strictly newer than `afterVersion` that name `jobname` with `schedule`. */
export function newerMigrationsSetting(
  jobname: string,
  schedule: string,
  afterVersion: string
): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f.slice(0, 14) > afterVersion)
    .sort()
    .filter((f) => {
      const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
      return sql.includes(`'${jobname}'`) && sql.includes(`'${schedule}'`);
    });
}

export type RosterPinVerdict =
  | { ok: true; schedule: string; via: 'pinning migration' | string }
  | { ok: false; reason: string };

export function rosterKeepsOrSupersedes(
  jobname: string,
  pinnedSchedule: string,
  pinnedByVersion: string,
  roster: Map<string, string> = rosterSchedules()
): RosterPinVerdict {
  const current = roster.get(jobname);
  if (current === undefined)
    return { ok: false, reason: `${jobname} is missing from cron-roster.tsv` };
  if (current === pinnedSchedule) return { ok: true, schedule: current, via: 'pinning migration' };
  const newer = newerMigrationsSetting(jobname, current, pinnedByVersion);
  if (newer.length > 0) return { ok: true, schedule: current, via: newer[newer.length - 1] };
  return {
    ok: false,
    reason: `${jobname} is '${current}' in cron-roster.tsv, but ${pinnedByVersion} set '${pinnedSchedule}' and no newer migration sets '${current}'`,
  };
}

// This one-time cleanup removes its own job once no open pairs remain.
// On Dec 29 production had neither the job nor any qualifying rows.
// Bind the retirement to the exact reviewed SQL, never a later reschedule.
export function completedOneTimeJob(file: string, job: string, sql: string): boolean {
  return (
    file === '20261222195000_the_open_horse_collusion_rows_close_in_small_steps.sql' &&
    job === 'collusion-horse-rows-close-once' &&
    createHash('sha256').update(sql).digest('hex') ===
      'b9e5afcfea7447cbdb89ef6dd8882fff827f262d6cd3d5e595dd47a3ec14b01f'
  );
}
