import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * A REBUY OFFER IS HELD OVER AN ENGINE BREAK (2026-12-27), on real isolated
 * PostgreSQL. All 754 Horse offers made in the two minutes before a break
 * between December 15 and 27 ran out while the engine was frozen, and every one
 * was recorded as a knockout.
 *
 * The new functions and trigger are installed from the migration itself; the
 * replaced doors are pinned by tests/a-rebuy-offer-is-held-over-a-break.law.test.ts.
 */
const ROOT = resolve(__dirname, '../..');
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261227061845_a_rebuy_offer_is_held_over_a_break_and_a_thin_field_is_measu.sql'
  ),
  'utf8'
);
const NEW_OBJECTS = MIGRATION.slice(
  MIGRATION.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_rebuy_offer_held_until'),
  MIGRATION.indexOf('DO $bodies$')
);
/** The field depth as it stands now: 20261227192737 counts a satellite in seats. */
const SEATS = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261227192737_satellite_rebuy_field_depth_counts_the_seats_its_pool_funds.sql'
  ),
  'utf8'
);
const FIELD_DEPTH = SEATS.slice(
  SEATS.indexOf('DO $preimage$'),
  SEATS.indexOf('-- Run the new body, reading only')
);
const EVENT = 'aaaaaaaa-0000-4000-8000-000000000001';
const STUB = `
DO $r$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $r$;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, lifecycle_status text);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, club_id uuid, status text, payout_depth_percent numeric(5,2), payout_percent smallint, prize_pool numeric);
CREATE TABLE public.tournament_satellite_economic_snapshots (tournament_id uuid PRIMARY KEY, configured_seats integer, ticket_value numeric);
CREATE TABLE public.tournament_players (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, user_id uuid, status text, chips numeric, rebuys integer, rebuy_prompt_until timestamptz);
CREATE TABLE public.tournament_knockout_candidates (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, eliminated_user_id uuid, state text DEFAULT 'pending', rebuy_prompt_until timestamptz, created_at timestamptz);
CREATE TABLE public.engine_maintenance_break (id boolean PRIMARY KEY, announced_at timestamptz, break_ends_at timestamptz, enforce_freeze boolean);
CREATE TABLE public.boundary (t timestamptz);
CREATE FUNCTION public.fn_active_maintenance_release_boundary() RETURNS timestamptz LANGUAGE sql AS 'SELECT max(t) FROM public.boundary';
CREATE FUNCTION public.fn_ca_effective_payout_depth(numeric, smallint) RETURNS numeric LANGUAGE sql IMMUTABLE AS 'SELECT COALESCE($1, $2::numeric, 12.5)';
`;

const bin = [
  process.env.PG_BIN ?? '',
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
let scratch = '';
let socket = '';
let started = false;

function run(cmd: string, args: string[], input?: string): string {
  const drop = asRoot && cmd !== 'psql';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: 'postgres',
  };
  return execFileSync(
    drop ? 'runuser' : `${bin}/${cmd}`,
    drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
    { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
}
const sql = (text: string) => run('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], text).trim();

/** Bust `n`, `ago` seconds ago, with an offer of `length` seconds. */
const bust = (n: number, ago: number, length: number) => `
  INSERT INTO tournament_players (tournament_id, user_id, status, chips, rebuys, rebuy_prompt_until)
  VALUES ('${EVENT}', lpad('${n}', 32, '0')::uuid, 'playing', 0, 0, now() + interval '${length - ago} s');
  INSERT INTO tournament_knockout_candidates (tournament_id, eliminated_user_id, rebuy_prompt_until, created_at)
  VALUES ('${EVENT}', lpad('${n}', 32, '0')::uuid, now() + interval '${length - ago} s', now() - interval '${ago} s');`;
const offers = () =>
  sql(`SELECT right(c.eliminated_user_id::text, 1) || ':' || round(extract(epoch FROM c.rebuy_prompt_until - now()) / 5) * 5
              || ':' || (abs(extract(epoch FROM c.rebuy_prompt_until - tp.rebuy_prompt_until)) < 1)
         FROM tournament_knockout_candidates c JOIN tournament_players tp ON tp.user_id = c.eliminated_user_id ORDER BY 1`)
    .split('\n')
    .filter(Boolean);

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL binaries are required for the held rebuy offer proof');
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(resolve(cache, 'held-rebuy-'));
  if (asRoot) chmodSync(scratch, 0o777);
  socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  run('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres']);
  const log = resolve(scratch, 'postgres.log');
  showServerLogWhenStartFails(log, () =>
    run('pg_ctl', [
      '-D',
      data,
      '-l',
      log,
      '-o',
      scratchPostgresListenOptions(socket),
      '-w',
      'start',
    ])
  );
  started = true;
  sql(STUB);
  sql(NEW_OBJECTS);
  sql(FIELD_DEPTH);
  sql(`INSERT INTO tournaments VALUES ('${EVENT}', NULL, 'RUNNING', NULL, 15)`);
}, 60_000);
afterAll(() => {
  if (started) run('pg_ctl', ['-D', resolve(scratch, 'data'), '-m', 'immediate', '-w', 'stop']);
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socket) rmSync(socket, { recursive: true, force: true });
});

describe('a rebuy offer is held over a break', () => {
  it('holds an offer still open at the announcement and nothing else', () => {
    expect(sql(`SELECT fn_ca_rebuy_offer_held_until(now() + interval '20 s') IS NULL`)).toBe('t');
    sql(
      `INSERT INTO engine_maintenance_break VALUES (true, now() - interval '3 min', now() + interval '4 min', true)`
    );
    const held = (until: string) =>
      sql(`SELECT round(extract(epoch FROM fn_ca_rebuy_offer_held_until(${until}) - now()))`);
    expect(held(`now() - interval '150 s'`)).toBe('270');
    expect(held(`now() - interval '181 s'`)).toBe('');
    expect(held('NULL')).toBe('');
    sql(`UPDATE engine_maintenance_break SET enforce_freeze = false`);
    expect(held(`now() - interval '150 s'`)).toBe('');
    sql(`UPDATE engine_maintenance_break SET enforce_freeze = true`);
  });

  it('gives each held offer its own length again from the moment play resumes, on both rows', () => {
    // 1 before the notice, 2 in the last hand, 3 lapsed before the notice, 4 a 10 s offer.
    sql(bust(1, 190, 30) + bust(2, 90, 30) + bust(3, 240, 30) + bust(4, 90, 10));
    // The old thaw moved only the player's row.
    sql(
      `UPDATE tournament_players SET rebuy_prompt_until = rebuy_prompt_until + interval '5 min' WHERE user_id = lpad('2', 32, '0')::uuid`
    );
    sql(
      `INSERT INTO boundary VALUES (now() + interval '20 s'); DELETE FROM engine_maintenance_break`
    );
    expect(offers()).toEqual(['1:50:true', '2:50:true', '3:-210:true', '4:30:true']);
  });

  it('never holds the platform shut: a failure leaves the offers and clears the break', () => {
    sql(`INSERT INTO engine_maintenance_break VALUES (true, now() - interval '3 min', now(), true);
         ALTER TABLE boundary RENAME TO boundary_away;`);
    sql('DELETE FROM engine_maintenance_break');
    expect(sql('SELECT count(*) FROM engine_maintenance_break')).toBe('0');
    sql('ALTER TABLE boundary_away RENAME TO boundary');
  });

  it('measures the field: players left, entries with rebuys, places those entries pay', () => {
    sql(`DELETE FROM tournament_players;
      INSERT INTO tournament_players (tournament_id, user_id, status, chips, rebuys)
      SELECT '${EVENT}', gen_random_uuid(), CASE WHEN g <= 39 THEN 'eliminated' ELSE 'playing' END,
             CASE WHEN g <= 39 THEN 0 ELSE 1000 END, CASE WHEN g <= 10 THEN 3 ELSE 2 END
        FROM generate_series(1, 61) g`);
    expect(JSON.parse(sql(`SELECT fn_ca_rebuy_field_depth('${EVENT}')`))).toEqual({
      players_left: 22,
      entries: 193,
      paid_places: 28,
    });
    expect(sql(`SELECT fn_ca_rebuy_field_depth(gen_random_uuid()) IS NULL`)).toBe('t');
  });

  it('measures a satellite in the seats its pool funds, as the payer books them', () => {
    // December 27, 12:15 PM: 28 players, 29 rebuys, a 1,039.50 pool of 100-chip seats.
    sql(`DELETE FROM tournament_players;
      INSERT INTO tournament_players (tournament_id, user_id, status, chips, rebuys)
      SELECT '${EVENT}', gen_random_uuid(), CASE WHEN g <= 13 THEN 'eliminated' ELSE 'playing' END,
             CASE WHEN g <= 13 THEN 0 ELSE 1000 END, CASE WHEN g = 1 THEN 2 ELSE 1 END
        FROM generate_series(1, 28) g;
      UPDATE tournaments SET payout_percent = 10, prize_pool = 1039.50`);
    const depth = () => JSON.parse(sql(`SELECT fn_ca_rebuy_field_depth('${EVENT}')`));
    expect(depth()).toEqual({ players_left: 15, entries: 57, paid_places: 5 });
    sql(`INSERT INTO tournament_satellite_economic_snapshots VALUES ('${EVENT}', 1, 100)`);
    const places = (pool: string, configured = 1) => {
      sql(`UPDATE tournaments SET prize_pool = ${pool};
           UPDATE tournament_satellite_economic_snapshots SET configured_seats = ${configured}`);
      return depth().paid_places;
    };
    expect(depth()).toEqual({ players_left: 15, entries: 57, paid_places: 11 });
    expect(places('1000')).toBe(10); // nothing left over, no cash place
    expect(places('99.99')).toBe(1); // the promised seat, nothing over
    expect(places('99.99', 0)).toBe(1); // no seat funded, the pool is one cash place
    expect(places('NULL', 3)).toBe(3);
    expect(places('NULL', 0)).toBe(1);
    expect(places('9000')).toBe(28); // never more places than players
  });
});
