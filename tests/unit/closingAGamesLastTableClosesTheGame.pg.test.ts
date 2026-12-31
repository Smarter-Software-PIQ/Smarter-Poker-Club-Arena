import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * CLOSING A GAME'S LAST TABLE CLOSES THE GAME (2026-12-31), on real isolated
 * PostgreSQL: the installed door, then the migration as shipped over it. A
 * Lightning game opens on a feeder, so the installed door left it switched on.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/close-managed-game-installed-20261231.sql');
const MIGRATION = read(
  'supabase/migrations/20261231193155_closing_a_games_last_table_closes_the_game.sql'
);
const CLUB = '10000000-0000-0000-0000-000000000001';
const OWNER = '10000000-0000-0000-0000-0000000000aa';
const GAME = '20000000-0000-0000-0000-000000000001';
const T1 = '30000000-0000-0000-0000-000000000001';
const T2 = '30000000-0000-0000-0000-000000000002';

it('closes a Lightning game its owner closes, and nothing else with it', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the game close regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'close-last-table-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[], input?: string) => {
    const drop = asRoot && cmd !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${cmd}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'postgres.log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    sql(`CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
      CREATE FUNCTION public.fn_can_create_games(c uuid, u uuid) RETURNS boolean LANGUAGE sql AS
        $$ SELECT u = '${OWNER}'::uuid $$;
      CREATE TABLE public.cash_games(id uuid PRIMARY KEY, enabled boolean, state text,
        closed_at timestamptz, closed_by uuid, updated_at timestamptz);
      CREATE TABLE public.tables(id uuid PRIMARY KEY, club_id uuid, cluster_id uuid, role text,
        status text, lifecycle text, current_players int, is_deleted boolean DEFAULT false,
        updated_at timestamptz);
      CREATE TABLE public.table_seats(table_id uuid, left_at timestamptz);
      CREATE TABLE public.tournaments(id uuid, club_id uuid, status text);
      CREATE TABLE public.tournament_players(tournament_id uuid);
      CREATE TABLE public.lightning_pool_session(cluster_id uuid, exited_at timestamptz);
      ${INSTALLED}`);
    /** One game with these open tables, then the owner closes the first: [answer, game on, tables open]. */
    const close = (roles: string[], extra = '', actor = OWNER) => {
      sql(`TRUNCATE public.cash_games, public.tables, public.table_seats, public.lightning_pool_session;
        INSERT INTO public.cash_games VALUES('${GAME}', true, 'dormant');
        ${roles.map((role, i) => `INSERT INTO public.tables(id,club_id,cluster_id,role,status,lifecycle) VALUES('${[T1, T2][i]}','${CLUB}','${GAME}','${role}','waiting','live');`).join('\n')}
        ${extra}`);
      const answer = one(
        `SELECT set_config('request.jwt.claims','{"sub":"${actor}"}',false); SELECT public.fn_close_managed_game('table','${T1}')`
      )
        .split('\n')
        .pop()!;
      return [
        JSON.parse(answer).reason ?? 'closed',
        one('SELECT enabled FROM public.cash_games') === 't',
        Number(one("SELECT count(*) FROM public.tables WHERE status <> 'closed'")),
      ];
    };

    expect(close(['feeder']), 'the installed door left the Lightning game on').toEqual([
      'closed',
      true,
      0,
    ]);

    sql(MIGRATION);

    expect(close(['feeder']), "a Lightning game's only table").toEqual(['closed', false, 0]);
    expect(one(`SELECT state || closed_by FROM public.cash_games`)).toBe(`dormant${OWNER}`);
    expect(close(['main']), 'an ordinary game').toEqual(['closed', false, 0]);
    expect(close(['feeder', 'main']), 'one feeder beside its main').toEqual(['closed', true, 1]);
    expect(close(['main', 'feeder']), 'the main table still ends the game').toEqual([
      'closed',
      false,
      1,
    ]);
    // A table already closed or deleted does not keep the game on.
    expect(
      close(['feeder', 'feeder'], `UPDATE public.tables SET status='closed' WHERE id='${T2}';`)
    ).toEqual(['closed', false, 0]);
    expect(
      close(['feeder', 'feeder'], `UPDATE public.tables SET is_deleted=true WHERE id='${T2}';`)
    ).toEqual(['closed', false, 1]);

    // Nobody is closed out from under: on a chair, or between hands in the pool.
    expect(close(['feeder'], `INSERT INTO public.table_seats VALUES('${T1}');`)).toEqual([
      'players_seated',
      true,
      1,
    ]);
    const inPool = `INSERT INTO public.lightning_pool_session VALUES('${GAME}', NULL);`;
    expect(close(['feeder'], inPool)).toEqual(['players_seated', true, 1]);
    expect(close(['main'], inPool)).toEqual(['players_seated', true, 1]);
    expect(close(['feeder'], inPool.replace('NULL', 'now()'))).toEqual(['closed', false, 0]);
    expect(close(['feeder'], '', CLUB)).toEqual(['not_authorized', true, 1]);
    expect(
      one(
        "SELECT string_agg(r||':'||has_function_privilege(r,'public.fn_close_managed_game(text,uuid)','EXECUTE'),',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r"
      )
    ).toBe('anon:false,authenticated:false,service_role:true');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
