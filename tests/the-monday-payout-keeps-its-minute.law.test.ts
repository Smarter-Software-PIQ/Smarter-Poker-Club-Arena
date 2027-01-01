/**
 * LAW: THE MONDAY PAYOUT KEEPS ITS MINUTE, AND A WEEKLY JOB NEVER FREEZES THE SCHEDULER
 *
 * The payout runner pays one unit a tick, so its cadence IS how long players
 * wait. On 2026-12-29 it was cut to one tick in four to lower a job count, and
 * nothing failed. And a two-statement pg_cron command that sends a NOTICE stops
 * the whole scheduler until it ends (17 times on 2026-12-28, up to 261 s).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { postgresBin } from './helpers/postgresBin';
import { isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { findCronJobDirectDmlViolations } from '../scripts/ci/check-new-migration-law-invariants.mjs';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const NAME = readdirSync(DIR).find((f) => f.includes('_the_monday_payout_runs_every_minute'))!;
const SQL = readFileSync(resolve(DIR, NAME), 'utf8');
const roster = new Map(
  readFileSync(resolve(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split('\t') as [string, string])
);
const WEEKLY_QUIET = [
  'union-weekly-rakeback-close',
  'weekly-union-books',
  'weekly-payout-rounds',
  'weekly-payout-owner-updates',
  'agent-weekly-statements',
  'weekly-close-blocker-watch',
  'weekly-close-check',
];

function minutesOf(schedule: string): number {
  const set = new Set<number>();
  for (const part of schedule.split(/\s+/)[0].split(',')) {
    const [range, step] = part.split('/');
    const [lo, hi] = range === '*' ? [0, 59] : range.split('-').map(Number);
    for (let m = lo; m <= (hi ?? lo); m += Number(step ?? 1)) set.add(m);
  }
  return set.size;
}

describe('the Monday payout cadence and the scheduler it runs on', () => {
  it('pays every minute of Monday and Tuesday', () => {
    expect(roster.get('weekly-payout-rounds')).toBe('* * * * 1,2');
  });

  it('prepares in at least 44 minutes of every Monday hour, on each shard', () => {
    for (const shard of [0, 1, 2, 3]) {
      const schedule = roster.get(`weekly-prep-shard-${shard}`)!;
      expect(minutesOf(schedule), `shard ${shard}: ${schedule}`).toBeGreaterThanOrEqual(44);
      expect(schedule).toMatch(/ 6-23 \* \* 1$/);
    }
  });

  it('the migration changes schedules and command fronts only, in one transaction, for every weekly command that sets options first', () => {
    expect(migrationTransactionShape(NAME, SQL).ok).toBe(true);
    expect(isNonEngineMigration(SQL)).toBe(true);
    expect(findCronJobDirectDmlViolations(SQL)).toEqual([]);
    const code = SQL.replace(/--[^\n]*/g, '');
    expect(code).not.toMatch(/cron\.(un)?schedule\(/);
    for (const job of WEEKLY_QUIET) expect(code).toContain(`'${job}'`);
  });

  it('no later migration gives one of these jobs a command that can freeze the scheduler', () => {
    for (const file of readdirSync(DIR).filter((f) => f.endsWith('.sql') && f > NAME)) {
      const code = readFileSync(resolve(DIR, file), 'utf8').replace(/--[^\n]*/g, '');
      if (!/cron\.(schedule|alter_job)\s*\(/.test(code)) continue;
      for (const job of WEEKLY_QUIET) {
        if (!code.includes(`'${job}'`) || !/command\s*:=|cron\.schedule\s*\(/.test(code)) continue;
        expect(code, `${file} sets a command for ${job}`).toContain('client_min_messages');
      }
    }
  });

  it('is proved on a real pg_cron: the old front stops the scheduler, the new one does not', () => {
    // This runner has no pg_cron, so here the script may say "skipped". The weekly refusal cover
    // job has one and may not skip it: a-postgres-proof-is-never-skipped-in-ci.law.test.ts.
    const bin = postgresBin();
    if (!bin) return;
    const out = execFileSync(
      'python3',
      ['-B', resolve(ROOT, 'scripts/ci/test-weekly-cron-cadence-and-freeze.py'), '--pg-bin', bin],
      { cwd: ROOT, encoding: 'utf8', timeout: 90_000 }
    );
    expect(out).toMatch(/PASSED|skipped: this machine has no pg_cron/);
  }, 90_000);
});
