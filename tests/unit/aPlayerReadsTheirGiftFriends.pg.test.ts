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
 * THE FRIENDS A PLAYER CAN SEND DIAMONDS TO (2027-01-02), the migration as
 * shipped on real isolated PostgreSQL. The browser used to work this list out
 * itself and offered 158 deleted, banned or test accounts.
 */
const ROOT = resolve(__dirname, '../..');
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20270102181757_a_player_reads_the_friends_they_can_gift_in_one_request.sql'
  ),
  'utf8'
);
const [ME, OUT, IN, BOTH, GONE, ASKED, STRANGER] = [1, 2, 3, 4, 5, 6, 7].map(
  (n) => `20000000-0000-0000-0000-00000000000${n}`
);

it('gives a player their own accepted, listed friends and nobody else', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the gift friends regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'gift-friends-'));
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
    sql(`CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
      CREATE TABLE public.friendships(user_id uuid, friend_id uuid, status text);
      CREATE TABLE public.profiles(id uuid PRIMARY KEY, alias text, username text, display_name text,
        full_name text, player_number int, status text);
      CREATE FUNCTION smarter_private.fn_ca_listed_player(p uuid) RETURNS boolean LANGUAGE sql STABLE AS
        $$ SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = p AND status IS DISTINCT FROM 'deleted') $$;
      INSERT INTO public.profiles VALUES
        ('${ME}', 'Me', 'me', NULL, NULL, 1, 'active'),
        ('${OUT}', 'River', 'river', 'Jane Doe', ' jane doe', 2, 'active'),
        ('${IN}', NULL, 'ace', 'Ace High', 'John Roe', 3, 'active'),
        ('${BOTH}', NULL, 'both', NULL, NULL, 4, 'active'),
        ('${GONE}', NULL, 'gone', NULL, NULL, 5, 'deleted'),
        ('${ASKED}', NULL, 'asked', NULL, NULL, 6, 'active'),
        ('${STRANGER}', NULL, 'stranger', NULL, NULL, 7, 'active');
      INSERT INTO public.friendships VALUES
        ('${ME}', '${OUT}', 'accepted'), ('${IN}', '${ME}', 'accepted'),
        ('${ME}', '${BOTH}', 'accepted'), ('${BOTH}', '${ME}', 'accepted'),
        ('${ME}', '${GONE}', 'accepted'), ('${ME}', '${ASKED}', 'pending'),
        ('${OUT}', '${STRANGER}', 'accepted'), ('${ME}', '${ME}', 'accepted');`);
    sql(MIGRATION);
    const ask = (who: string, args = '') =>
      JSON.parse(
        one(
          `SELECT set_config('request.jwt.claims','${who && `{"sub":"${who}"}`}',false); SELECT public.fn_my_gift_friends(${args})`
        )
          .split('\n')
          .pop()!
      ) as Array<{ id: string; display_name: string | null; player_number: number }>;
    const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();

    const mine = ask(ME);
    expect(ids(mine)).toEqual([OUT, IN, BOTH]);
    expect(mine.find((f) => f.id === IN)).toEqual({
      id: IN,
      alias: null,
      username: 'ace',
      display_name: 'Ace High',
      player_number: 3,
    });
    // A legal name never leaves the database, whatever its spacing or case.
    expect(mine.find((f) => f.id === OUT)?.display_name).toBeNull();
    // Only friends can be asked about: naming a stranger tells nothing.
    expect(ids(ask(ME, `ARRAY['${OUT}','${GONE}','${STRANGER}']::uuid[]`))).toEqual([OUT]);
    expect(ask(ME, `'{}'::uuid[]`)).toEqual([]);
    expect(ids(ask(STRANGER))).toEqual([OUT]);
    expect(ask('')).toEqual([]);

    expect(
      one(
        "SELECT string_agg(r||':'||has_function_privilege(r,'public.fn_my_gift_friends(uuid[])','EXECUTE'),',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated']) r"
      )
    ).toBe('anon:false,authenticated:true');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
