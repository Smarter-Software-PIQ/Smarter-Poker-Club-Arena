import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * THE STATS ROLLUP DOES ONLY THE WORK THAT IS LEFT (2026-12-31), on real
 * isolated PostgreSQL. The installed function is rebuilt from the migrations
 * that made it and checked against production's md5; then the new migration is
 * applied over it as shipped. The facts reader counts its calls, and the clock
 * is a table, so prime time can be entered on purpose.
 */
const ROOT = resolve(__dirname, '../..');
const migration = (name: string) =>
  readFileSync(resolve(ROOT, 'supabase/migrations', `${name}.sql`), 'utf8');
const editOf = (sql: string) => sql.match(/DO \$(edit_roll\w*stats\w*)\$[\s\S]*?END \$\1\$;/)![0];
const FIRST = migration(
  '20261111031027_the_stats_rollup_leaves_young_hands_to_the_live_projection'
).match(
  /CREATE OR REPLACE FUNCTION public\.ca_roll_hand_stats_forward[\s\S]*?\$function\$[\s\S]*?\$function\$/
)![0];
const EDITS = [
  '20261215063000_fix_outbox_procedures_promo_digest_and_stats_batching',
  '20261216114500_wave6c_diamond_spins_stats_roster_indexes_and_cron_sync',
  '20261224043000_primetime_phase7_indexes_pool_addons_watch_alerts_and_crons',
].map((name) => editOf(migration(name)));
const NEW = migration(
  '20261231201332_the_stats_rollup_skips_hands_already_written_and_trims_by_pl'
);
const LIVE_MD5 = '177492b3a75f5660742ff8e9bf24ac73';

const BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
if (!BIN) throw new Error('PostgreSQL binaries are required for the stats rollup regression');

const asRoot = process.getuid?.() === 0;
const socket = scratchPostgresSocket();
const scratch = mkdtempSync(resolve(tmpdir(), 'stats-rollup-'));
if (asRoot) chmodSync(scratch, 0o777);
const data = resolve(scratch, 'data');
const env: NodeJS.ProcessEnv = {
  ...process.env,
  LC_ALL: 'C',
  PGHOST: socket,
  PGPORT: SCRATCH_POSTGRES_PORT,
  PGDATABASE: 'postgres',
  PGUSER: 'postgres',
  PGSSLMODE: 'disable',
};
const server = (cmd: string, args: string[]) =>
  execFileSync(
    asRoot ? 'runuser' : `${BIN}/${cmd}`,
    asRoot ? ['-u', 'nobody', '--', `${BIN}/${cmd}`, ...args] : args,
    { cwd: scratch, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
const sql = (text: string) =>
  execFileSync(`${BIN}/psql`, ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    env,
    input: text,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();

const NOON = '2026-12-31 12:00 America/Chicago';
const PRIME = '2026-12-31 21:00 America/Chicago';
const LATE = '2026-12-31 23:00 America/Chicago';
const player = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** `count` finished two-player hands, one a second, ending ten minutes before now. */
const hands = (count: number, written: number) => `
  INSERT INTO hand_history(id, created_at)
    SELECT gen_random_uuid(), now() - interval '10 minutes' - g * interval '1 second'
      FROM generate_series(1, ${count}) g;
  INSERT INTO ca_hand_player_stat(user_id, hand_id, created_at, n_players)
    SELECT p, h.id, h.created_at, 2
      FROM hand_history h, unnest(ARRAY['${player(1)}','${player(2)}']::uuid[]) p
     WHERE ${written} = 2 OR p = '${player(1)}' AND ${written} = 1;`;
const cursor = (ago: string) =>
  `UPDATE ca_hand_player_stat_state SET rolled_ceil = now() - interval '${ago}';`;
const at = (clock: string) =>
  `UPDATE test_clock SET pretend = '${clock}', real = clock_timestamp();`;
const roll = () => Number(sql('SELECT ca_roll_hand_stats_forward();'));
const factsReads = () => Number(sql('SELECT count(*) FROM facts_calls;'));
const rowsOf = (n: number, asset = 'chips') =>
  Number(
    sql(
      `SELECT count(*) FROM ca_hand_player_stat WHERE user_id='${player(n)}' AND asset='${asset}';`
    )
  );
const history = (n: number, count: number, asset: string, ago = '20 minutes') => `
  INSERT INTO ca_hand_player_stat(user_id, hand_id, created_at, n_players, asset)
    SELECT '${player(n)}', gen_random_uuid(), now() - interval '${ago}' - g * interval '1 second', 1, '${asset}'
      FROM generate_series(1, ${count}) g;`;

/** The function under test, reading the pretend clock instead of the real one. */
const useTestClock = () =>
  sql(`DO $$ BEGIN EXECUTE replace(pg_get_functiondef('public.ca_roll_hand_stats_forward()'::regprocedure),
    'clock_timestamp()', 'public.test_now()'); END $$;`);
let installed = '';
let shipped = '';

beforeAll(() => {
  server('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres']);
  const log = resolve(scratch, 'postgres.log');
  showServerLogWhenStartFails(log, () =>
    server('pg_ctl', [
      '-D',
      data,
      '-l',
      log,
      '-o',
      `${scratchPostgresListenOptions(socket)} -c jit=off`,
      '-w',
      'start',
    ])
  );
  sql(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE hand_history(id uuid PRIMARY KEY, created_at timestamptz NOT NULL);
    CREATE INDEX ON hand_history(created_at, id);
    CREATE TABLE ca_hand_fact_revisions(hand_id uuid, user_id uuid);
    CREATE TABLE ca_hand_player_stat_state(id boolean PRIMARY KEY DEFAULT true, rolled_ceil timestamptz,
      rolled_floor timestamptz, complete boolean, updated_at timestamptz);
    INSERT INTO ca_hand_player_stat_state(id) VALUES (true);
    CREATE TABLE ca_hand_player_stat(user_id uuid, hand_id uuid, created_at timestamptz, is_cash boolean,
      tournament_id uuid, game_variant text, big_blind numeric, small_blind numeric, n_players int,
      seat_position text, my_blind numeric, won_amt numeric, is_winner boolean, invested_actions numeric,
      aggro_cnt int, call_cnt int, vpip boolean, pfr boolean, folded boolean, three_bet boolean,
      three_bet_opp boolean, faced_three_bet boolean, folded_to_three_bet boolean, cbet_opp boolean,
      cbet_made boolean, showdown boolean, hand_secs numeric, profit numeric,
      asset text NOT NULL DEFAULT 'chips', PRIMARY KEY(user_id, hand_id));
    CREATE INDEX ON ca_hand_player_stat(hand_id);
    CREATE INDEX ON ca_hand_player_stat(created_at, user_id);
    CREATE INDEX ON ca_hand_player_stat(user_id, asset, created_at DESC, hand_id);
    CREATE TABLE facts_calls(at timestamptz DEFAULT now());
    CREATE FUNCTION ca_hand_player_facts(p_from timestamptz, p_to timestamptz)
      RETURNS SETOF ca_hand_player_stat LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO facts_calls DEFAULT VALUES;
        RETURN QUERY SELECT (jsonb_populate_record(NULL::ca_hand_player_stat, jsonb_build_object(
          'user_id', p, 'hand_id', h.id, 'created_at', h.created_at, 'n_players', 2))).*
          FROM hand_history h, unnest(ARRAY['${player(1)}','${player(2)}']::uuid[]) p
         WHERE h.created_at >= p_from AND h.created_at < p_to;
      END $$;
    CREATE TABLE test_clock(pretend timestamptz, real timestamptz);
    INSERT INTO test_clock DEFAULT VALUES;
    CREATE FUNCTION test_now() RETURNS timestamptz LANGUAGE sql VOLATILE AS
      $$ SELECT pretend + (clock_timestamp() - real) FROM test_clock $$;
    ${FIRST};
    REVOKE ALL ON FUNCTION ca_roll_hand_stats_forward() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION ca_roll_hand_stats_forward() TO service_role;
    ${EDITS.join('\n')}`);
  installed = sql(`SELECT pg_get_functiondef('ca_roll_hand_stats_forward()'::regprocedure);`);
  expect(sql(`SELECT md5(pg_get_functiondef('ca_roll_hand_stats_forward()'::regprocedure));`)).toBe(
    LIVE_MD5
  );
  sql(NEW);
  shipped = sql(`SELECT pg_get_functiondef('ca_roll_hand_stats_forward()'::regprocedure);`);
}, 60_000);

afterAll(() => {
  try {
    server('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
});

const use = (which: 'installed' | 'shipped') => {
  sql(`${which === 'installed' ? installed : shipped};`);
  useTestClock();
};

beforeEach(() => {
  sql('TRUNCATE hand_history, ca_hand_player_stat, ca_hand_fact_revisions, facts_calls;');
  sql(at(NOON) + cursor('1 hour'));
  use('shipped');
});

describe('the stats rollup does only the work that is left', () => {
  it('works nothing out again when the live projection wrote every hand', () => {
    sql(hands(500, 2));
    use('installed');
    expect(roll()).toBe(500);
    expect(factsReads()).toBe(1); // the defect: all 500 worked out, all thrown away
    sql(`TRUNCATE facts_calls; ${cursor('1 hour')}`);
    use('shipped');
    expect(roll()).toBe(500);
    expect(factsReads()).toBe(0);
    expect(
      sql(`SELECT rolled_ceil > now() - interval '6 minutes' FROM ca_hand_player_stat_state;`)
    ).toBe('t');
  });

  it.each([
    ['no rows', 0],
    ['one player short', 1],
  ])('still writes a hand with %s', (_what, written) => {
    sql(hands(50, written));
    expect(roll()).toBe(50);
    expect(factsReads()).toBe(1);
    expect([rowsOf(1), rowsOf(2)]).toEqual([50, 50]);
  });

  it('still leaves a revised hand to its revision', () => {
    sql(
      `${hands(1, 0)} INSERT INTO ca_hand_fact_revisions SELECT id, '${player(2)}' FROM hand_history;`
    );
    roll();
    expect([rowsOf(1), rowsOf(2)]).toEqual([1, 0]);
  });

  it('trims to the same rows as before: the newest 1,000 per player and asset', () => {
    const board =
      history(1, 1005, 'chips') +
      history(1, 400, 'diamonds') +
      history(2, 800, 'chips') +
      history(2, 800, 'diamonds') +
      history(3, 1300, 'diamonds');
    const kept = () =>
      sql(
        'SELECT md5(string_agg(user_id::text||hand_id, $$,$$ ORDER BY user_id, hand_id)) FROM ca_hand_player_stat;'
      );
    sql(`${board} CREATE TABLE board AS TABLE ca_hand_player_stat;`);
    use('installed');
    roll();
    const before = kept();
    sql(
      `TRUNCATE ca_hand_player_stat; INSERT INTO ca_hand_player_stat TABLE board; DROP TABLE board; ${cursor('1 hour')}`
    );
    use('shipped');
    roll();
    expect(kept()).toBe(before);
    expect([
      rowsOf(1),
      rowsOf(1, 'diamonds'),
      rowsOf(2),
      rowsOf(2, 'diamonds'),
      rowsOf(3, 'diamonds'),
    ]).toEqual([1000, 400, 800, 800, 1000]);
  });

  it('keeps up in prime time instead of falling 300 hands at a time behind', () => {
    sql(at(PRIME) + hands(1500, 2));
    use('installed');
    expect(roll()).toBe(300);
    sql(cursor('1 hour'));
    use('shipped');
    expect(roll()).toBe(1500);
  });

  it('in prime time still writes at most one small chunk', () => {
    sql(at(PRIME) + hands(1500, 0));
    expect(roll()).toBe(300);
    expect(factsReads()).toBe(1);
  });

  it('trims an evening player after prime time, though the cursor has moved on', () => {
    sql(at(LATE) + history(4, 1200, 'chips', '2 hours') + cursor('15 minutes'));
    roll();
    expect(rowsOf(4)).toBe(1000);
    // At any other hour a player nobody touched is left for their next hand.
    sql(at(NOON) + history(5, 1200, 'chips', '2 hours') + cursor('15 minutes'));
    roll();
    expect(rowsOf(5)).toBe(1200);
  });

  it('refuses to edit any other body', () => {
    sql(`${installed};`);
    sql(NEW);
    expect(() => sql(NEW)).toThrow(/not the reviewed definition/);
  });
});
