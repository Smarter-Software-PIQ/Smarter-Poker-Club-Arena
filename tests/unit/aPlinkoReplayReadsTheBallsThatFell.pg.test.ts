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
import { parseBonusReplay } from '../../src/services/DiamondReplayService';

/**
 * A PLINKO REPLAY READS THE BALLS THAT FELL (2026-12-31), on real isolated
 * PostgreSQL: the readers production ran, then the migration as shipped. The
 * entry of a wheel Plinko game is written before its first ball, so every one
 * of 324 games was listed as paying 0 chips and could not be opened. What the
 * database answers is handed to the app's own reader, because the two together
 * are what the player meets.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/diamond-bonus-replays-installed-20261231.sql');
const MIGRATION = read(
  'supabase/migrations/20270101041828_a_plinko_replay_reads_the_balls_that_fell.sql'
);
const [PLAYER, OTHER, CLUB] = [1, 2, 3].map((n) => `10000000-0000-4000-8000-00000000000${n}`);
const [PAID, TOPPED, FALLING, OLD, CRASH, ROAD, COINS, MINES] = [1, 2, 3, 4, 5, 6, 7, 8].map(
  (n) => `20000000-0000-4000-8000-00000000000${n}`
);
const commit = (id: string) => id.replace(/^2/, '3');

// Two balls down the middle of a board of 1.5x and up.
const BOARD = [
  4494, 1365, 424, 185, 160, 154, 151, 150, 150, 150, 151, 154, 160, 185, 424, 1365, 4494,
];
const ball = (index: number, multiplier: number, chips: number) => ({
  index,
  path_bits: 0b11111111,
  slot: 8,
  multiplier_cents: multiplier,
  payout_chips: chips,
});
const board = (over: object) => ({
  table_name: 'Diamond',
  diamonds_per_drop: 10,
  multipliers_cents: BOARD,
  bonus: { boost_multiplier: 1 },
  ...over,
});
const BEFORE_THE_FIRST_BALL = board({ drops: [], payout_chips: 0 });
const SEALED = board({ drops: [ball(0, 150, 0.15), ball(1, 150, 0.15)], payout_chips: 0.3 });
const json = (value: object) => `'${JSON.stringify(value)}'::jsonb`;

it('opens every Plinko game that finished, for what it paid', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the Plinko replay regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'plinko-replay-'));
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
    sql(`CREATE SCHEMA auth;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
      CREATE TABLE public.diamond_bonus_entries(id uuid, user_id uuid, club_id uuid, game text, commit_id uuid,
        total_diamonds integer, result jsonb, created_at timestamptz);
      CREATE TABLE public.crash_rounds(id uuid, user_id uuid, commit_id uuid, status text, growth_k numeric,
        cap_cents integer, elapsed_ms integer, cashout_cents integer, crash_cents integer,
        auto_cashout_cents integer, payout_chips numeric, settled_at timestamptz);
      CREATE TABLE public.diamond_choice_rounds(id uuid, user_id uuid, commit_id uuid, status text, mode text,
        payout_version integer, server_seed text, client_seed text, nonce bigint, max_steps integer, prizes numeric[],
        picked integer[], mine_cells integer[], road_roll bigint, bet_chips numeric, minimum_payout_chips numeric,
        payout_chips numeric, settled_at timestamptz);
      CREATE TABLE public.wheel_plinko_sessions(award_id uuid PRIMARY KEY, user_id uuid, club_id uuid,
        commit_id uuid UNIQUE, sealed_result jsonb, released_count integer, released_chips numeric, complete boolean);
      ${INSTALLED}
      INSERT INTO public.diamond_bonus_entries VALUES
        ('${PAID}', '${PLAYER}', '${CLUB}', 'plinko', '${commit(PAID)}', 20, ${json(BEFORE_THE_FIRST_BALL)}, '2026-12-31 20:04+00'),
        ('${TOPPED}', '${PLAYER}', '${CLUB}', 'plinko', '${commit(TOPPED)}', 20, ${json(BEFORE_THE_FIRST_BALL)}, '2026-12-31 20:03+00'),
        ('${FALLING}', '${PLAYER}', '${CLUB}', 'plinko', '${commit(FALLING)}', 20, ${json(BEFORE_THE_FIRST_BALL)}, '2026-12-31 20:02+00'),
        ('${OLD}', '${PLAYER}', '${CLUB}', 'plinko', '${commit(OLD)}', 20, ${json(SEALED)}, '2026-10-31 20:01+00');
      -- The other games answer from the same function, and each branch of it is asked once.
      CREATE FUNCTION public.fn_choice_road_coins_vn(integer, text, text, bigint, integer) RETURNS boolean[]
        LANGUAGE sql AS $$ SELECT ARRAY[true, false] $$;
      CREATE FUNCTION public.fn_choice_road_end_v6(boolean[]) RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
      INSERT INTO public.diamond_bonus_entries
        SELECT v.id, '${PLAYER}', '${CLUB}', v.game, replace(v.id::text, '20000000', '30000000')::uuid, 20,
          '{"bonus":{"boost_multiplier":1}}', '2026-09-01 20:00+00'
        FROM (VALUES ('${CRASH}'::uuid, 'crash'), ('${ROAD}', 'crossing'), ('${COINS}', 'crossing'),
          ('${MINES}', 'mines')) v(id, game);
      INSERT INTO public.crash_rounds VALUES ('${CRASH}', '${PLAYER}', '${commit(CRASH)}', 'cashed', 0.05, 3000, 8110,
        150, 150, NULL, 0.3, '2026-09-01 20:01+00');
      INSERT INTO public.diamond_choice_rounds VALUES
        ('${ROAD}', '${PLAYER}', '${commit(ROAD)}', 'cashed', 'road', 10, NULL, NULL, 1, 2, '{0.3,0.5}', '{0}', '{}', 0, 0.2, 0.1, 0.3, '2026-09-01 20:01+00'),
        ('${COINS}', '${PLAYER}', '${commit(COINS)}', 'cashed', 'road', 8, 's', 'c', 1, 2, '{0.3,0.5}', '{0}', '{}', 0, 0.2, 0.1, 0.3, '2026-09-01 20:01+00'),
        ('${MINES}', '${PLAYER}', '${commit(MINES)}', 'cashed', '6', 11, NULL, NULL, 1, 2, '{0.3,0.5}', '{0}', '{1,2,3,4,5,6}', 0, 0.2, 0.3, 0.3, '2026-09-01 20:01+00');
      INSERT INTO public.wheel_plinko_sessions VALUES
        ('${PAID}', '${PLAYER}', '${CLUB}', '${commit(PAID)}', ${json(SEALED)}, 2, 0.3, true),
        ('${TOPPED}', '${PLAYER}', '${CLUB}', '${commit(TOPPED)}', ${json({ ...SEALED, payout_chips: 1.5 })}, 2, 1.5, true),
        ('${FALLING}', '${PLAYER}', '${CLUB}', '${commit(FALLING)}', ${json(SEALED)}, 1, 0.15, false);`);
    const as = (who: string, call: string) =>
      JSON.parse(
        one(
          `SELECT set_config('request.jwt.claims','{"sub":"${who}"}',false); SELECT public.${call}`
        )
          .split('\n')
          .slice(1)
          .join('\n')
      );
    const list = () =>
      as(PLAYER, `fn_diamond_bonus_replays('${CLUB}')`).replays.map(
        (r: { id: string; payout_chips: number }) => [r.id, r.payout_chips]
      );
    const open = (id: string) => as(PLAYER, `fn_diamond_bonus_replay('${id}')`);

    // What every player met: a game that paid 0.30, listed as 0 and unopenable.
    expect(list()).toContainEqual([PAID, 0]);
    expect(() => parseBonusReplay(open(PAID).replay)).toThrow(
      'This Plinko Replay Could Not Be Read'
    );

    const others = [CRASH, ROAD, COINS, MINES];
    const asBefore = others.map(open);
    for (const answer of asBefore) expect(parseBonusReplay(answer.replay).payout_chips).toBe(0.3);

    sql(MIGRATION);

    expect(list().slice(0, 3)).toEqual([
      [PAID, 0.3],
      [TOPPED, 1.5],
      [OLD, 0.3],
    ]);
    expect(others.map(open), 'the other three games are answered as they were').toEqual(asBefore);
    for (const [id, chips, added] of [
      [PAID, 0.3, 0],
      [TOPPED, 1.5, 1.2],
      [OLD, 0.3, 0],
    ] as const) {
      const replay = parseBonusReplay(open(id).replay);
      expect(replay.payout_chips).toBe(chips);
      expect(replay.data).toMatchObject({ guarantee_top_up_chips: added });
      expect((replay.data as { drops: unknown[] }).drops).toHaveLength(2);
    }
    // A ball that has not fallen is never told, and neither is another player's game.
    expect(open(FALLING)).toEqual({ ok: false, error: 'Finish This Bonus Before Replaying It' });
    expect(as(OTHER, `fn_diamond_bonus_replay('${PAID}')`)).toEqual({
      ok: false,
      error: 'Replay Not Found',
    });
    expect(
      one(`SELECT string_agg(r||':'||has_function_privilege(r,f,'EXECUTE'),',' ORDER BY f,r)
        FROM unnest(ARRAY['anon','authenticated']) r,
          unnest(ARRAY['public.fn_diamond_bonus_replay(uuid)','public.fn_diamond_bonus_replays(uuid,timestamptz,uuid)']) f`)
    ).toBe('anon:false,authenticated:true,anon:false,authenticated:true');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
