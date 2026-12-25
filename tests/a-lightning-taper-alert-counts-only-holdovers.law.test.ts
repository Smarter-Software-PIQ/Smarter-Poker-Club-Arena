/**
 * A LIGHTNING TAPER ALERT COUNTS ONLY HORSES HELD OVER (2026-12-24, alert 463577).
 *
 * The alert for Horses stranded after the nightly wind-down counted every seat,
 * so Horses who started the game again an hour later were reported as stranded.
 *
 * Runs the replaced body and the new one on a scratch PostgreSQL over the same
 * seats. The first case fails on the body it replaces.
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
const read = (suffix: string) => {
  const file = readdirSync(MIGRATIONS).find((f) => f.endsWith(suffix));
  if (!file) throw new Error(`migration ${suffix} not found`);
  return readFileSync(join(MIGRATIONS, file), 'utf8');
};
const OLD = read('_lightning_wave4_audit_hardening.sql').match(
  /CREATE OR REPLACE FUNCTION public\.fn_cash_lightning_taper_health\([\s\S]*?AS (\$\w*\$)[\s\S]*?\1;/
)![0];
const NEW = read('_a_lightning_taper_alert_counts_only_horses_held_over_from_be.sql');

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

const GAME = 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5';
const TABLE = '5e24d10d-2957-4c40-904b-9e76bc46252b';

/** Seat `n` Horses whose sessions opened `minutesAgo`; null seats them with no session. */
const seat = (n: number, minutesAgo: number | null) =>
  psql(`WITH p AS (
          INSERT INTO public.profiles (id, is_horse) SELECT gen_random_uuid(), true
            FROM generate_series(1, ${n}) RETURNING id
        ), s AS (
          INSERT INTO public.table_seats (table_id, user_id) SELECT '${TABLE}', id FROM p
        )
        INSERT INTO public.cash_player_session (cluster_id, player_id, opened_at)
        SELECT '${GAME}', id, now() - make_interval(mins => ${minutesAgo ?? 0}) FROM p
         WHERE ${minutesAgo !== null};`);

/** The check, 140 minutes after the taper ended. */
const check = (fn = 'fn_cash_lightning_taper_health') =>
  JSON.parse(
    psql(`SELECT public.${fn}('${GAME}', 'PLO4',
      '{"active": false, "tapering": false, "since_taper_end_s": 8400}'::jsonb, now());`)
  );
const reset = () =>
  psql(`TRUNCATE public.table_seats, public.cash_player_session, public.lightning_pool_session,
          public.profiles, public.alerts;`);

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-taper-'));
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
  // The columns the function reads. The census counts seats and pool rows as production's does.
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
    CREATE TABLE public.tables (id uuid PRIMARY KEY, cluster_id uuid, tournament_id uuid,
      is_deleted boolean, lifecycle text);
    INSERT INTO public.tables VALUES ('${TABLE}', '${GAME}', NULL, false, 'live');
    CREATE TABLE public.table_seats (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid,
      user_id uuid, left_at timestamptz);
    CREATE TABLE public.lightning_pool_session (cluster_id uuid, player_id uuid, exited_at timestamptz);
    CREATE TABLE public.cash_player_session (cluster_id uuid, player_id uuid,
      opened_at timestamptz, closed_at timestamptz);
    CREATE TABLE public.alerts (message text, context jsonb);
    CREATE FUNCTION public.fn_cash_prime_time_census(p uuid)
      RETURNS TABLE (players integer, people integer, live_tables integer) LANGUAGE sql STABLE AS $$
      WITH a AS (SELECT user_id AS id FROM public.table_seats WHERE left_at IS NULL
                 UNION SELECT player_id FROM public.lightning_pool_session WHERE exited_at IS NULL)
      SELECT count(*)::integer,
             (count(*) FILTER (WHERE pr.is_horse IS DISTINCT FROM true))::integer, 1
        FROM a LEFT JOIN public.profiles pr ON pr.id = a.id $$;
    CREATE FUNCTION public.fn_cash_cluster_human_demand(p uuid, a timestamptz) RETURNS jsonb
      LANGUAGE sql AS $$ SELECT '{"people_present": false, "within_dwell": false}'::jsonb $$;
    CREATE FUNCTION public.fn_lightning_alert_close(k text) RETURNS void
      LANGUAGE sql AS $$ DELETE FROM public.alerts $$;
    CREATE FUNCTION public.fn_lightning_alert_raise(c text, g uuid, k text, s text, m text, x jsonb)
      RETURNS void LANGUAGE sql AS $$ INSERT INTO public.alerts VALUES (m, x) $$;`);
  psql(OLD);
  // The body being replaced, kept beside the new one under another name.
  psql(`DO $$ BEGIN EXECUTE replace(pg_get_functiondef(
    'public.fn_cash_lightning_taper_health(uuid,text,jsonb,timestamptz)'::regprocedure),
    'public.fn_cash_lightning_taper_health', 'public.old_taper_health'); END $$;`);
  psql(NEW);
}, 60_000);

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('a Lightning taper alert counts only Horses held over from before closing', () => {
  it('says nothing about six Horses who started the game again after it closed', () => {
    reset();
    seat(6, 1);
    expect(check('old_taper_health').status).toBe('raised');
    expect(check()).toMatchObject({ status: 'ok', players: 6 });
    expect(psql('SELECT count(*) FROM public.alerts;')).toBe('0');
  });

  it('still reports Horses who never left, and counts only them', () => {
    reset();
    seat(3, 200);
    seat(2, 1);
    expect(check().status).toBe('raised');
    expect(psql(`SELECT message || '|' || (context ->> 'held_over') FROM public.alerts;`)).toBe(
      'PLO4 still has 3 players seated from before its taper ended 140 min ago, with 0 humans|3'
    );
  });

  it('counts a pool row or seat with no open session as held over', () => {
    reset();
    seat(2, null);
    psql(`INSERT INTO public.lightning_pool_session VALUES ('${GAME}', gen_random_uuid(), NULL);
          INSERT INTO public.profiles SELECT player_id, true FROM public.lightning_pool_session;`);
    expect(check().status).toBe('raised');
  });
});
