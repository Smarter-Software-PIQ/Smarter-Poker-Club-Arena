/**
 * LAW: A BLIND RAISE PUBLISHES NO MEMBER RECORD (2026-12-23).
 *
 * WHY THIS BROKE: raising the blinds rewrites `stakes` on every table of a
 * tournament while the event's settlement lane is held. The trigger
 * member_record_table republished every seated player's record, roster and
 * wallet for it, inside that transaction. With 802 players that took 5.5 s, hit
 * the 8 s limit in production, and cancelled the hand saves waiting behind it.
 *
 * Runs the shipped migration on a real scratch PostgreSQL, over the function
 * production runs (its md5 is the migration's own pin). The per-player
 * publisher is a stand-in that records who was published.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
const file = readdirSync(MIGRATIONS).find((f) =>
  f.endsWith('_a_blind_raise_publishes_no_member_record.sql')
);
if (!file) throw new Error('the migration is missing');
const MIGRATION = readFileSync(join(MIGRATIONS, file), 'utf8');
const before = readFileSync(
  join(MIGRATIONS, '20261018195412_member_record_all_field_source_events.sql'),
  'utf8'
);
const start = before.indexOf('CREATE FUNCTION public.fn_publish_member_record_context()');
const INSTALLED = before.slice(start, before.indexOf('END $$;', start) + 'END $$;'.length);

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

function psql(sql: string) {
  const r = spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir],
      ...['-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}
const EVENT = '00000000-0000-0000-0000-0000000000e1';
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const CASH = id(900);
/** How many players a statement publishes. */
const published = (sql: string) =>
  Number(psql(`TRUNCATE public.published; ${sql}; SELECT count(*) FROM public.published;`));
const raise = (stakes: string) =>
  `UPDATE public.tables SET stakes = '${stakes}' WHERE tournament_id = '${EVENT}'`;

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-blind-raise-'));
  socketDir = scratchPostgresSocket();
  const data = join(scratch, 'd');
  const log = join(scratch, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.published (user_id uuid);
    CREATE FUNCTION public.fn_publish_member_record_user(p_user uuid) RETURNS void
      LANGUAGE sql AS 'INSERT INTO public.published VALUES (p_user)';
    CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text);
    CREATE TABLE public.club_members (club_id uuid, user_id uuid);
    CREATE TABLE public.tables (id uuid PRIMARY KEY, status text, club_id uuid, name text,
      stakes text, tournament_id uuid, is_deleted boolean);
    CREATE TABLE public.table_seats (table_id uuid, user_id uuid, left_at timestamptz);
    ${INSTALLED}
    CREATE TRIGGER member_record_table
      AFTER UPDATE OF status, club_id, name, stakes, tournament_id, is_deleted ON public.tables
      FOR EACH ROW EXECUTE FUNCTION public.fn_publish_member_record_context();
    CREATE TRIGGER member_record_club AFTER UPDATE OF name ON public.clubs
      FOR EACH ROW EXECUTE FUNCTION public.fn_publish_member_record_context();
    INSERT INTO public.clubs VALUES ('${id(1)}', 'Club');
    INSERT INTO public.club_members SELECT '${id(1)}', gen_random_uuid() FROM generate_series(1, 3);
    INSERT INTO public.tables SELECT ('00000000-0000-0000-0000-' || lpad((100 + i)::text, 12, '0'))::uuid,
      'running', '${id(1)}', 'Event', '10/20', '${EVENT}', false FROM generate_series(1, 5) i;
    INSERT INTO public.tables VALUES ('${CASH}', 'running', '${id(1)}', 'Cash', '1/2', NULL, false);
    INSERT INTO public.table_seats SELECT t.id, gen_random_uuid(), NULL
      FROM public.tables t, generate_series(1, 8);
  `);
}, 120_000);

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  for (const dir of [scratch, socketDir]) if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('a blind raise publishes no member record', () => {
  it('published every seated player before the migration, and nobody after it', () => {
    expect(published(raise('15/30'))).toBe(40);
    psql(MIGRATION);
    expect(published(raise('20/40'))).toBe(0);
  });

  it('still publishes every other change to a tournament table', () => {
    const one = `WHERE id = '${id(101)}'`;
    expect(published(`UPDATE public.tables SET status = 'paused' ${one}`)).toBe(8);
    expect(published(`UPDATE public.tables SET name = 'Final', stakes = '25/50' ${one}`)).toBe(8);
    expect(published(`UPDATE public.tables SET is_deleted = true ${one}`)).toBe(8);
    expect(published(`UPDATE public.tables SET tournament_id = NULL ${one}`)).toBe(8);
  });

  it('still publishes a cash table whose stakes change, and a club rename', () => {
    expect(published(`UPDATE public.tables SET stakes = '2/5' WHERE id = '${CASH}'`)).toBe(8);
    expect(published(`UPDATE public.tables SET stakes = stakes WHERE id = '${CASH}'`)).toBe(0);
    expect(published(`UPDATE public.clubs SET name = 'Renamed'`)).toBe(3);
  });
});
