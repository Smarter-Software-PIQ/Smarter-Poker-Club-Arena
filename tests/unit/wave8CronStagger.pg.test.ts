import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';

const PG_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const MIGRATION_PATH = resolve(
  __dirname,
  '../../supabase/migrations/20261215170800_stagger_heavy_hourly_crons_and_hand_history_prune.sql'
);

async function canConnect(): Promise<boolean> {
  const client = new Client({ connectionString: PG_URL, connectionTimeoutMillis: 1500 });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

describe('Wave 8 migration: stagger heavy hourly crons and hand-history prune cadence (PG)', () => {
  let available = false;
  let client: Client;
  const schema = `wave8_cron_${Date.now()}_${Math.floor(Math.random() * 10000)}`;

  beforeAll(async () => {
    available = await canConnect();
    if (!available) return;
    client = new Client({ connectionString: PG_URL });
    await client.connect();
    await client.query(`CREATE SCHEMA IF NOT EXISTS cron`);
  });

  afterAll(async () => {
    if (client) {
      await client.end().catch(() => undefined);
    }
  });

  it('staggers the 4 target cron jobs cleanly inside a rolled-back transaction', async () => {
    if (!available) return;
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(`CREATE TEMP TABLE pg_temp_marker (id int)`);
      await client.query(`
        CREATE SCHEMA IF NOT EXISTS ${schema};
        SET LOCAL search_path = ${schema}, public;
      `);
      // Install a transaction-local mock cron.job + cron.alter_job if pg_cron is absent.
      const hasCron = await client.query(`
        SELECT EXISTS (
          SELECT 1 FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'cron' AND p.proname = 'alter_job'
        ) AS ok
      `);
      if (!hasCron.rows[0]?.ok) {
        await client.query(`
          CREATE TABLE IF NOT EXISTS cron.job (
            jobid bigint PRIMARY KEY,
            jobname text UNIQUE,
            schedule text NOT NULL
          );
          CREATE OR REPLACE FUNCTION cron.alter_job(p_jobid bigint, schedule text DEFAULT NULL)
          RETURNS void LANGUAGE plpgsql AS $fn$
          BEGIN
            UPDATE cron.job SET schedule = COALESCE(alter_job.schedule, cron.job.schedule)
            WHERE jobid = p_jobid;
          END;
          $fn$;
        `);
      }

      await client.query(`
        INSERT INTO cron.job (jobid, jobname, schedule) VALUES
          (999101, 'ca-ratchet-watch-hourly', '29 * * * *'),
          (999102, 'ca-horse-exposure-watch-hourly', '17 * * * *'),
          (999103, 'refresh-player-stats-hourly', '17 * * * *'),
          (999104, 'sp_prune_hand_history_10m', '30 seconds')
        ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule
      `);

      await client.query(sql);

      const res = await client.query(`
        SELECT jobname, schedule
        FROM cron.job
        WHERE jobname IN (
          'ca-ratchet-watch-hourly',
          'ca-horse-exposure-watch-hourly',
          'refresh-player-stats-hourly',
          'sp_prune_hand_history_10m'
        )
        ORDER BY jobname
      `);

      expect(res.rows).toEqual([
        { jobname: 'ca-horse-exposure-watch-hourly', schedule: '46 * * * *' },
        { jobname: 'ca-ratchet-watch-hourly', schedule: '32 * * * *' },
        { jobname: 'refresh-player-stats-hourly', schedule: '51 * * * *' },
        { jobname: 'sp_prune_hand_history_10m', schedule: '* * * * *' },
      ]);
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
