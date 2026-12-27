/**
 * THE BROWSER EVENT LOG KEEPS SEVEN DAYS (2026-12-26).
 *
 * The clean-up looked for old events by reading the whole table, once a day, in 5 seconds. After
 * one owner's tabs wrote 848,805 events in a day it timed out, deleted nothing, and the table it
 * had to read next day was larger. This installs both migrations on an isolated PostgreSQL and
 * plays a run against a table with a backlog.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const FIRST = '20261027190154_bus_event_logs_obey_their_existing_seven_day_retention.sql';
const NOW = '20261226224551_the_browser_event_log_keeps_seven_days.sql';
const read = (name: string) => readFileSync(join('supabase/migrations', name), 'utf8');
const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];

let dir = '';
let started = false;
let socket = '';
const play = (sql: string) => {
  const r = spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', SCRATCH_POSTGRES_PORT],
      ...['-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  dir = mkdtempSync(join(tmpdir(), 'ca-event-log-'));
  socket = scratchPostgresSocket();
  const data = join(dir, 'd');
  const log = join(dir, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      [
        ...['-D', data, '-l', log, '-w'],
        ...['-o', `${scratchPostgresListenOptions(socket)} -c fsync=off`, 'start'],
      ],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  play(`
    create role anon; create role authenticated; create role service_role;
    create table bus_event_log(id uuid primary key default gen_random_uuid(), event_type text,
      payload jsonb, user_id uuid, created_at timestamptz);
    create index idx_bus_event_log_user on bus_event_log(user_id);
    create schema cron;
    create table cron.job(jobid bigserial, jobname text, schedule text, command text, active boolean default true);
    create function cron.schedule(text,text,text) returns bigint language sql as
      $$insert into cron.job(jobname,schedule,command) values($1,$2,$3) returning jobid$$;
    create function cron.alter_job(job_id bigint, schedule text default null, command text default null,
      database text default null, username text default null, active boolean default null) returns void language sql as
      $$update cron.job j set schedule=coalesce(alter_job.schedule,j.schedule),
        command=coalesce(alter_job.command,j.command) where jobid=job_id$$;
    insert into bus_event_log(event_type,created_at)
      select 'OLD', now()-interval '8 days'+n*interval '1 second' from generate_series(1,60000) n;
    insert into bus_event_log(event_type,created_at)
      select 'KEPT', now()-interval '6 days'+n*interval '1 second' from generate_series(1,60000) n;
    insert into bus_event_log(event_type,created_at) values('UNKNOWN_AGE',null);
  `);
  play(read(FIRST));
  play(read(NOW));
  play('analyze bus_event_log');
}, 120_000);
afterAll(() => {
  if (started)
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(dir, 'd'), '-m', 'immediate', 'stop'], { env });
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it('runs twice an hour, removes the oldest first and keeps every newer event', () => {
  expect(play('select schedule from cron.job')).toBe('11,41 * * * *');
  const command = play('select command from cron.job');
  expect(play(command)).toBe('25000');
  // The oldest 25,000 went: what is left begins at the 25,001st.
  expect(
    play(
      `select round(extract(epoch from min(created_at)-(now()-interval '8 days'))/100)*100 from bus_event_log where event_type='OLD'`
    )
  ).toMatch(/^(24[89]00|25000)/);
  play(command);
  expect(play(command)).toBe('10000');
  expect(play(command)).toBe('0');
  expect(
    play('select event_type, count(*) from bus_event_log group by 1 order by 1').split('\n')
  ).toEqual(['KEPT|60000', 'UNKNOWN_AGE|1']);
}, 60_000);

it('finds what is old through the index, not by reading the table', () => {
  const body = play(`select prosrc from pg_proc where proname='fn_prune_bus_event_log'`);
  const select = /AS \(([\s\S]*?)\n \)/.exec(body)![1].replace('p_batch', '25000');
  const plan = play(`explain ${select}`);
  expect(plan).toContain('Index Scan using idx_bus_event_log_created_at');
  expect(plan).not.toContain('Seq Scan');
});

it('can remove in a day more than the worst day ever wrote', () => {
  const later = readdirSync('supabase/migrations').filter(
    (name) => name > NOW && read(name).includes('bus-event-log-retention-daily')
  );
  expect(later, 'a later file changes the schedule: play that one here').toEqual([]);
  const [minutes, hours] = play('select schedule from cron.job').split(' ');
  const batch = Number(
    /fn_prune_bus_event_log\((\d+)\)/.exec(play('select command from cron.job'))![1]
  );
  expect(hours).toBe('*');
  expect(minutes.split(',').length * 24 * batch).toBeGreaterThan(848_805);
});
