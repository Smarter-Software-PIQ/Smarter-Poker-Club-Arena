/**
 * LAW: the push alert that sent Lightning pool counts to players stays retired.
 *
 * Owner ruling, Dan, 2026-12-23: "remove any thing that displays any thing about
 * lightning pools. that was an internal thing, and not a forward facing prompt
 * for users. remove it completly."
 *
 * lightning-prime-time-live-alert-5m sent "Lightning Prime Time Is Live" with
 * each pool's player and table count. 20261223173500 unschedules it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const JOB = 'lightning-prime-time-live-alert-5m';
const RETIRED = '20261223173500_lightning_pool_alerts_never_go_to_players.sql';
const dir = join(root, 'supabase/migrations');

describe('the Lightning pool alert job stays retired', () => {
  it('is unscheduled by its migration and absent from the roster', () => {
    expect(readFileSync(join(dir, RETIRED), 'utf8')).toContain('PERFORM cron.unschedule(j.jobid)');
    const roster = readFileSync(join(root, 'docs/attestation/cron-roster.tsv'), 'utf8');
    expect(roster).not.toMatch(new RegExp(`^${JOB}\\t`, 'm'));
  });

  it('no later migration schedules the sender again', () => {
    const again = readdirSync(dir).filter((f) => {
      if (f <= RETIRED || !f.endsWith('.sql')) return false;
      const code = readFileSync(join(dir, f), 'utf8').replace(/--[^\n]*/g, '');
      return /cron\.schedule/.test(code) && code.includes('fn_lightning_prime_time_alert_send');
    });
    expect(again).toEqual([]);
  });
});
