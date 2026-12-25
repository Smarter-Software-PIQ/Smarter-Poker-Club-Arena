/**
 * LAW: THE HOURLY CLOSER NEVER CLOSES A TABLE OF A GAME A PERSON IS IN (2026-12-25).
 *
 * Dan 2026-12-10: "Any table a human starts only adds to the count, never
 * removes or alters the other tables running."
 *
 * A person who joins a full game sits on its new feeder first. The closer looked
 * only at the table it was closing, so it took the full Main 1 of Horses while
 * the person sat alone on the feeder waiting for them.
 *
 * Runs the function production held (20261202174000) and the one that replaces
 * it on a real PostgreSQL. The slot plan's ranking has its own native proof, so
 * here it is a table of answers; the seat, list and profile reads are real.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATIONS = resolve(__dirname, '../supabase/migrations');
const migration = (suffix: string): string => {
  const file = readdirSync(MIGRATIONS).find((f) => f.endsWith(suffix));
  if (!file) throw new Error(`migration not found: ${suffix}`);
  return readFileSync(join(MIGRATIONS, file), 'utf8');
};
const CANDIDATE = migration('_a_persons_game_is_never_closed_under_them.sql');
const BEFORE = (() => {
  const sql = migration('20261202174000_cash_floor_lifecycle_depth_and_cap_hardening.sql');
  const from = sql.indexOf(
    'CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_drain_candidate()'
  );
  const end = '$function$;';
  return sql.slice(from, sql.indexOf(end, from) + end.length);
})();

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

let scratch = '';
let socketDir = '';
let started = false;
function psql(sql: string): string {
  const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir];
  args.push('-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres');
  const r = spawnSync(`${PG_BIN}/psql`, args, { input: sql, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const id = (n: number) => `00000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`;
const [GAME, OTHER, MAIN, FEEDER, ELSEWHERE, PERSON, HORSE] = [1, 2, 11, 12, 21, 31, 32].map(id);
const candidate = () => psql('SELECT public.fn_cash_hourly_table_drain_candidate();');
const sit = (table: string, user: string) =>
  psql(`INSERT INTO public.table_seats(table_id, user_id) VALUES ('${table}', '${user}');`);

describe('the hourly closer and a game a person is in', () => {
  beforeAll(() => {
    if (!PG_BIN) throw new Error('PostgreSQL binaries (initdb/pg_ctl/psql) are required');
    scratch = mkdtempSync(join(tmpdir(), 'ca-persons-game-'));
    socketDir = scratchPostgresSocket();
    const dataDir = join(scratch, 'pgdata');
    const logFile = join(scratch, 'pg.log');
    execFileSync(`${PG_BIN}/initdb`, ['-D', dataDir, '-U', 'postgres', '--auth=trust'], {
      env,
      stdio: 'pipe',
    });
    const up = spawnSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', dataDir, '-l', logFile, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, encoding: 'utf8' }
    );
    if (up.status !== 0) throw new Error(showServerLogWhenStartFails(logFile, up.stderr));
    started = true;
    psql(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
      CREATE TABLE public.tables (id uuid PRIMARY KEY, cluster_id uuid, status text,
        lifecycle text, is_deleted boolean);
      CREATE TABLE public.table_seats (table_id uuid, user_id uuid, left_at timestamptz);
      CREATE TABLE public.cash_game_waitlist (game_id uuid, user_id uuid, status text);
      CREATE TABLE public.cash_hourly_table_pacing (scope text, next_close_at timestamptz);
      CREATE TABLE public.plan (table_id uuid, game_id uuid, occupied boolean, n bigint,
        budget bigint, settled boolean);
      CREATE FUNCTION public.fn_cash_hourly_table_enabled() RETURNS boolean
        LANGUAGE sql AS 'SELECT true';
      CREATE FUNCTION public.fn_cash_hourly_slot_plan() RETURNS SETOF public.plan
        LANGUAGE sql AS 'SELECT * FROM public.plan';
      INSERT INTO public.profiles VALUES ('${PERSON}', false), ('${HORSE}', true);
    `);
  }, 120_000);
  afterAll(() => {
    if (started)
      spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'pgdata'), '-m', 'immediate', 'stop'], {
        env,
      });
    for (const dir of [scratch, socketDir]) if (dir) rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    // The floor is one over: Main 1 of GAME ranks last, a table of OTHER before it.
    psql(`
      TRUNCATE public.tables, public.table_seats, public.cash_game_waitlist, public.plan;
      INSERT INTO public.tables VALUES ('${MAIN}', '${GAME}', 'running', 'live', false),
        ('${FEEDER}', '${GAME}', 'waiting', 'opening', false),
        ('${ELSEWHERE}', '${OTHER}', 'running', 'live', false);
      INSERT INTO public.plan VALUES ('${MAIN}', '${GAME}', true, 3, 2, true),
        ('${ELSEWHERE}', '${OTHER}', true, 2, 2, true);
    `);
    sit(MAIN, HORSE);
    sit(ELSEWHERE, HORSE);
  });

  it('the function production held closed Main 1 around the person on its feeder', () => {
    psql(BEFORE);
    sit(FEEDER, PERSON);
    expect(candidate()).toBe(MAIN);
  });

  describe('after the migration', () => {
    beforeAll(() => void psql(CANDIDATE));

    it('passes over a table whose game a person sits in, and closes nothing within the count', () => {
      sit(FEEDER, PERSON);
      expect(candidate()).toBe('');
    });
    it('still closes the next table that is over the count', () => {
      sit(FEEDER, PERSON);
      psql(`UPDATE public.plan SET budget = 1;`);
      expect(candidate()).toBe(ELSEWHERE);
    });
    it('passes over a game a person is on the list for, waiting or just called', () => {
      for (const status of ['waiting', 'notified']) {
        psql(`TRUNCATE public.cash_game_waitlist;
          INSERT INTO public.cash_game_waitlist VALUES ('${GAME}', '${PERSON}', '${status}');`);
        expect(candidate(), status).toBe('');
      }
    });
    it('closes it as before once the person has left, and for Horses alone', () => {
      sit(FEEDER, PERSON);
      psql(`UPDATE public.table_seats SET left_at = now() WHERE user_id = '${PERSON}';
        INSERT INTO public.cash_game_waitlist VALUES ('${GAME}', '${PERSON}', 'seated'),
          ('${GAME}', '${HORSE}', 'waiting');`);
      sit(FEEDER, HORSE);
      expect(candidate()).toBe(MAIN);
    });
    it('a person in another game protects nothing here', () => {
      psql(`INSERT INTO public.tables VALUES ('${id(22)}', '${OTHER}', 'running', 'live', false);`);
      sit(id(22), PERSON);
      expect(candidate()).toBe(MAIN);
    });
  });
});
