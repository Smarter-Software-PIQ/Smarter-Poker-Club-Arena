/**
 * LAW: A SANDBOX ROOM IS NEVER WOUND DOWN AS RETIRED (2026-12-31)
 *
 * Registry: docs/laws.d/a-sandbox-room-is-never-wound-down.md
 *
 * 20261231160235 closed every inactive or suppressed Commander venue. The sandbox
 * rooms are both by design, so it cancelled the event the hourly cashier probe
 * registers into (alerts 466665, 466666, 466667).
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATIONS = resolve(__dirname, '../supabase/migrations');
const WIND_DOWN = resolve(
  MIGRATIONS,
  '20261231160235_retired_commander_venue_winds_down_open_room_state.sql'
);
const FIX = resolve(MIGRATIONS, '20261231190806_a_sandbox_room_is_never_wound_down_as_retired.sql');
const EVENT = '2f1412c8-f81e-4d23-b9db-decb9af7e914';
const OTHER_EVENT = '10000000-0000-4000-8000-000000000009';

const SCHEMA = `
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE TABLE public.poker_venues (
  id integer PRIMARY KEY,
  name text,
  is_active boolean DEFAULT true,
  is_suppressed boolean DEFAULT false,
  commander_enabled boolean DEFAULT true,
  is_sandbox boolean DEFAULT false,
  retired_at timestamptz
);
CREATE TABLE public.commander_venue_settings (
  venue_id integer PRIMARY KEY,
  room_open boolean,
  desk_customization jsonb DEFAULT '{}'::jsonb,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_tournaments (
  id uuid PRIMARY KEY,
  venue_id integer,
  status text,
  ended_at timestamptz,
  late_reg_open boolean DEFAULT true,
  tables_remaining integer DEFAULT 1,
  settings jsonb DEFAULT '{"clock_state":{"isRunning":true}}'::jsonb,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_tournament_entries (
  id uuid PRIMARY KEY,
  tournament_id uuid,
  status text,
  table_number integer,
  seat_number integer
);
CREATE TABLE public.commander_games (
  id uuid PRIMARY KEY,
  venue_id integer,
  status text,
  closed_at timestamptz,
  current_players integer DEFAULT 6
);
CREATE TABLE public.commander_seats (
  id uuid PRIMARY KEY,
  game_id uuid,
  status text,
  player_id uuid,
  player_name text
);
CREATE TABLE public.commander_tables (
  id uuid PRIMARY KEY,
  venue_id integer,
  status text,
  current_game_id uuid,
  tournament_id uuid,
  mode text,
  table_purpose text,
  game_type text,
  stakes text,
  assigned_at timestamptz,
  occupied_seats integer,
  player_count integer
);
CREATE TABLE public.commander_table_sessions (
  id uuid PRIMARY KEY,
  venue_id integer,
  status text,
  ended_at timestamptz,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.commander_table_seats (
  id uuid PRIMARY KEY,
  venue_id integer,
  status text,
  player_name text,
  member_id uuid,
  seated_at timestamptz,
  away_status text,
  away_since timestamptz,
  missed_blinds integer DEFAULT 0,
  current_chips integer,
  last_chip_count_at timestamptz
);
CREATE TABLE public.commander_dealers (
  id uuid PRIMARY KEY,
  venue_id integer,
  current_status text,
  break_started_at timestamptz
);
CREATE TABLE public.commander_dealer_rotations (
  id uuid PRIMARY KEY,
  venue_id integer,
  dealer_id uuid,
  ended_at timestamptz
);
`;

describe('a sandbox room is never wound down as retired', () => {
  it('is a non-engine migration', () => {
    expect(isNonEngineMigration(readFileSync(FIX, 'utf8'))).toBe(true);
  });

  it('the newest definition of the wind-down still leaves sandbox rooms alone', () => {
    const newest = readdirSync(MIGRATIONS)
      .filter((name) => name.endsWith('.sql') && name >= '20261231160235')
      .sort()
      .map((name) => readFileSync(resolve(MIGRATIONS, name), 'utf8'))
      .filter((sql) =>
        /CREATE OR REPLACE FUNCTION\s+smarter_private\.wind_down_retired_commander_venue/i.test(sql)
      )
      .pop();
    expect(newest).toMatch(/pv\.is_sandbox IS TRUE AND pv\.retired_at IS NULL/);
  });

  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

  describe.skipIf(!bin || asRoot)('on scratch PostgreSQL', () => {
    let scratch = '';
    let started = false;
    let env: NodeJS.ProcessEnv = {};
    const psql = (...args: string[]): string =>
      execFileSync(`${bin}/psql`, ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', ...args], {
        env,
        encoding: 'utf8',
        stdio: 'pipe',
      }).trim();
    const status = (id: string): string =>
      psql('-c', `SELECT status FROM public.commander_tournaments WHERE id = '${id}'`);

    beforeAll(() => {
      scratch = mkdtempSync(resolve(tmpdir(), 'cmd-sandbox-'));
      chmodSync(scratch, 0o700);
      const socket = scratchPostgresSocket();
      const log = resolve(scratch, 'pg.log');
      const data = resolve(scratch, 'data');
      env = {
        ...process.env,
        LC_ALL: 'C',
        PGHOST: socket,
        PGPORT: SCRATCH_POSTGRES_PORT,
        PGDATABASE: 'postgres',
      };
      execFileSync(
        `${bin}/initdb`,
        ['-D', data, '--auth=trust', '--no-locale', '--encoding=UTF8'],
        { env, stdio: 'pipe' }
      );
      try {
        execFileSync(
          `${bin}/pg_ctl`,
          ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socket), '-w', 'start'],
          { env, stdio: 'pipe' }
        );
        started = true;
      } catch (err) {
        showServerLogWhenStartFails(err, log);
        throw err;
      }
      psql(
        '-c',
        `${SCHEMA}
        INSERT INTO public.poker_venues (id, name, is_active, is_suppressed, is_sandbox)
          VALUES (3712, 'Cashier Sandbox', false, true, true), (2500, 'Real Room', true, false, false);
        INSERT INTO public.commander_tournaments (id, venue_id, status, settings) VALUES
          ('${EVENT}', 3712, 'registration', '{"cashier_probe":true}'),
          ('${OTHER_EVENT}', 3712, 'registration', '{}');`
      );
    }, 60_000);

    afterAll(() => {
      if (started) {
        execFileSync(`${bin}/pg_ctl`, ['-D', resolve(scratch, 'data'), '-m', 'immediate', 'stop'], {
          env,
          stdio: 'ignore',
        });
      }
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    });

    it('the first wind-down cancelled the probe event, and the fix reopens only that one', () => {
      psql('-f', WIND_DOWN);
      expect(status(EVENT)).toBe('cancelled');
      // The production install's own timestamp, which is what the repair matches on.
      psql(
        '-c',
        `UPDATE public.commander_tournaments SET ended_at = '2026-12-31 17:27:02.549877+00' WHERE id = '${EVENT}'`
      );
      psql('-f', FIX);
      expect(status(EVENT)).toBe('registration');
      expect(
        psql(
          '-c',
          `SELECT ended_at IS NULL AND late_reg_open IS NULL FROM public.commander_tournaments WHERE id = '${EVENT}'`
        )
      ).toBe('t');
      expect(status(OTHER_EVENT)).toBe('cancelled');
    });

    it('unlisting a sandbox again leaves its event open', () => {
      psql('-c', 'UPDATE public.poker_venues SET is_active = true WHERE id = 3712');
      psql('-c', 'UPDATE public.poker_venues SET is_active = false WHERE id = 3712');
      expect(status(EVENT)).toBe('registration');
    });

    it('a sandbox that is really retired, and a real room that is unlisted, still wind down', () => {
      psql(
        '-c',
        `INSERT INTO public.commander_tournaments (id, venue_id, status)
           VALUES ('10000000-0000-4000-8000-000000000010', 2500, 'running')`
      );
      psql('-c', 'UPDATE public.poker_venues SET is_active = false WHERE id = 2500');
      expect(status('10000000-0000-4000-8000-000000000010')).toBe('cancelled');
      psql('-c', 'UPDATE public.poker_venues SET retired_at = now() WHERE id = 3712');
      expect(status(EVENT)).toBe('cancelled');
    });
  });
});
