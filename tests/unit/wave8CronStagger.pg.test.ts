import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

/**
 * Wave 8: four heavy crons leave the same minute. Until 2026-12-31 this asked for a database on
 * port 54322 that no runner has, and passed without running; it starts its own now.
 */
const MIGRATION = readFileSync(
  resolve(
    __dirname,
    '../../supabase/migrations/20261215170800_stagger_heavy_hourly_crons_and_hand_history_prune.sql'
  ),
  'utf8'
);

describe('Wave 8 migration: stagger heavy hourly crons and hand-history prune cadence (PG)', () => {
  let s: PromoStory;
  beforeAll(() => {
    s = PromoStory.empty();
    // pg_cron's own table and setter, as far as the migration uses them.
    s.play(`
      create schema cron;
      create table cron.job(jobid bigint primary key, jobname text unique, schedule text not null);
      create function cron.alter_job(job_id bigint, schedule text default null) returns void language plpgsql as $$
      begin update cron.job j set schedule = coalesce(alter_job.schedule, j.schedule) where j.jobid = alter_job.job_id; end $$;
      insert into cron.job values
        (1, 'ca-ratchet-watch-hourly', '29 * * * *'), (2, 'ca-horse-exposure-watch-hourly', '17 * * * *'),
        (3, 'refresh-player-stats-hourly', '17 * * * *'), (4, 'sp_prune_hand_history_10m', '30 seconds'),
        (5, 'another-job', '17 * * * *');`);
  }, 60_000);
  afterAll(() => s?.stop());

  it('gives the four jobs their own minutes, touches no other, and does the same when run again', () => {
    for (const _run of [1, 2]) {
      s.play(MIGRATION);
      expect(
        s.play(
          `select string_agg(jobname || '=' || schedule, ', ' order by jobname) from cron.job;`
        )
      ).toBe(
        [
          'another-job=17 * * * *',
          'ca-horse-exposure-watch-hourly=46 * * * *',
          'ca-ratchet-watch-hourly=32 * * * *',
          'refresh-player-stats-hourly=51 * * * *',
          'sp_prune_hand_history_10m=* * * * *',
        ].join(', ')
      );
    }
  });
});
