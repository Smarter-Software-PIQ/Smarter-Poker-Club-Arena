/**
 * HORSE HAND REVIEWS OLDER THAN 30 DAYS ARE REMOVED (2026-12-26).
 *
 * The clean-up joined 33.8 million certificates to 4.2 million reviews to find 250, was cancelled
 * at 8 seconds every time, and the table went back 15 weeks. It now walks the reviews by date and
 * remembers its place. This installs the migration on an isolated PostgreSQL, with the table's
 * own guard, and plays it over reviews that may go and reviews that must stay.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATION = readFileSync(
  'supabase/migrations/20261227023724_horse_hand_reviews_older_than_thirty_days_are_removed.sql',
  'utf8'
);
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
const psql = (sql: string) =>
  spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', SCRATCH_POSTGRES_PORT],
      ...['-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
const play = (sql: string) => {
  const r = psql(sql);
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  dir = mkdtempSync(join(tmpdir(), 'ca-refund-date-'));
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
    create schema smarter_private; create schema cron;
    create table cron.job(jobname text, schedule text, command text, active boolean default true);
    create table horse_hand_reviews(id uuid primary key default gen_random_uuid(), hand_id uuid, table_id uuid,
      played_at timestamptz, created_at timestamptz, what text);
    create index idx_hhr_played on horse_hand_reviews(played_at desc);
    create table certificates(hand_id uuid primary key);
    create function smarter_private.horse_review_raw_disposable(p_hand uuid, p_table uuid, p_played timestamptz)
      returns boolean language sql stable as
      $$select p_played < now()-interval '8 days' and exists(select 1 from public.certificates c where c.hand_id=p_hand)$$;
    -- Production's guard, for DELETE.
    create function guard() returns trigger language plpgsql as $$ begin
      if old.created_at >= now()-interval '30 days'
         or not smarter_private.horse_review_raw_disposable(old.hand_id,old.table_id,old.played_at) then
        raise exception 'HORSE_REVIEW_PROTECTED_SOURCE'; end if; return old; end $$;
    create trigger guard before delete on horse_hand_reviews for each row execute function guard();
    create table horse_daily_nets(day date); create table horse_daily_play(day date);
    create table horse_tournament_daily(day date);
    insert into horse_daily_nets values(current_date-181),(current_date);
    create function sp_prune_horse_hand_reviews() returns integer language sql as $$select 0$$;
    insert into horse_hand_reviews(hand_id,played_at,created_at,what)
      select gen_random_uuid(), t, t, w from (
        select now()-interval '100 days'+n*interval '1 minute' t,
          case when n<=300 then 'A PERSON PLAYED' else 'OLD' end w from generate_series(1,1300) n
        union all select now()-interval '40 days'+n*interval '1 minute', 'LATE' from generate_series(1,5) n
        union all select now()-interval '29 days'+n*interval '1 minute', 'RECENT' from generate_series(1,50) n) x;
    insert into horse_hand_reviews(hand_id,played_at,created_at,what)
      values(gen_random_uuid(), now()-interval '31 days', now()-interval '29 days', 'WRITTEN LATE');
    insert into certificates select hand_id from horse_hand_reviews where what in ('OLD','RECENT','WRITTEN LATE');
    analyze horse_hand_reviews;
  `);
  // pg_cron is not in the scratch copy: its call is kept, its extension check is not. The body it
  // replaces is production's, whose hash is checked where it installs.
  play(
    `create function cron.schedule(text,text,text) returns void language sql as
       $$insert into cron.job values($1,$2,$3)$$;` +
      MIGRATION.replace(/IF \(SELECT md5\(prosrc\)[\s\S]*?END IF;/, '').replace(
        /IF EXISTS \(SELECT 1 FROM pg_extension[^\n]*THEN/,
        'IF true THEN'
      )
  );
}, 120_000);
afterAll(() => {
  if (started)
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(dir, 'd'), '-m', 'immediate', 'stop'], { env });
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const step = (n = 400) => Number(play(`select smarter_private.prune_horse_hand_reviews(${n})`));
const left = () =>
  play('select what, count(*) from horse_hand_reviews group by 1 order by 1').split('\n');

it('removes certified reviews past 30 days, passes the ones that stay, and comes back for late ones', () => {
  // 300 reviews that must stay are the oldest: the first page takes 100 behind them.
  expect(step()).toBe(100);
  expect([step(), step(), step()]).toEqual([400, 400, 100]);
  expect(left()).toEqual(['A PERSON PLAYED|300', 'LATE|5', 'RECENT|50', 'WRITTEN LATE|1']);

  // The end: back 30 days. Certificates that came since are honored, and nothing else moves.
  expect(step()).toBe(0);
  play(`insert into certificates select hand_id from horse_hand_reviews where what='LATE'`);
  expect(step()).toBe(5);
  expect(step()).toBe(0);
  expect(left()).toEqual(['A PERSON PLAYED|300', 'RECENT|50', 'WRITTEN LATE|1']);
}, 60_000);

it('finds its page by the index, whatever the size of the certificates', () => {
  const body = play(`select prosrc from pg_proc where proname='prune_horse_hand_reviews'`);
  const page = /FROM \((SELECT r\.played_at[\s\S]*?LIMIT) v_limit\)/.exec(body)![1];
  const plan = play(
    `set enable_seqscan=off; explain ${page.replace('v_from', "'-infinity'")} 1500`
  );
  expect(plan).toContain('idx_hhr_played');
  expect(plan).not.toContain('Sort');
  expect(body).not.toMatch(/JOIN/i);
});

it('runs often enough to pass a million reviews a day, and the daily totals keep their 180 days', () => {
  const [schedule, command] = play('select schedule, command from cron.job').split('|');
  expect(schedule).toBe('1-59/2 * * * *');
  const page = Number(/prune_horse_hand_reviews\((\d+)\)/.exec(command)![1]);
  expect(30 * 24 * page).toBeGreaterThan(1_000_000);
  expect(play('select sp_prune_horse_hand_reviews()')).toBe('1');
  expect(play('select count(*) from horse_daily_nets')).toBe('1');
});
