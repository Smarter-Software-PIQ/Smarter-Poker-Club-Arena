/**
 * LAW: A RETIRED OR UNLISTED COMMANDER VENUE HOLDS NO OPEN ROOM STATE (2026-12-31)
 *
 * Registry: docs/laws.d/retired-commander-venue-winds-down-open-room-state.md
 *
 * Root cause of Daily Operations Digest commander_room_health alert on venue 1996
 * (Club JAQK): retiring a poker_venues row deactivated venue_daily_tournaments
 * (trg_pnm_venue_unlisting_retires_tournaments) without disabling commander_enabled
 * or winding down open Commander tournaments, games, sessions, seats, or room_open.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { engineObjectsChanged, isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const MIGRATION_PATH = resolve(
  __dirname,
  '../supabase/migrations/20261231160235_retired_commander_venue_winds_down_open_room_state.sql'
);

describe('retired Commander venue winds down open room state', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('classifies strictly as a non-engine migration with zero engine objects touched', () => {
    expect(engineObjectsChanged(sql)).toEqual([]);
    expect(isNonEngineMigration(sql)).toBe(true);
  });

  it('declares bounded transaction timeouts, privilege revocations, live-proof, and probe', () => {
    expect(sql).toMatch(/^--\s*@live-proof:/m);
    expect(sql).toContain('BEGIN;');
    expect(sql).toContain("SET LOCAL lock_timeout = '3s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.wind_down_retired_commander_venue(integer, timestamptz)'
    );
    expect(sql).toContain('CREATE TRIGGER trg_commander_wind_down_on_venue_retirement');
    expect(sql).toContain('-- @probe-for: smarter_private.wind_down_retired_commander_venue');
    expect(sql).toContain('COMMIT;');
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

  it.skipIf(!bin || asRoot)(
    'executes on scratch PostgreSQL: existing retired venue 1996 and newly retired venues wind down completely',
    () => {
      const scratch = mkdtempSync(resolve(tmpdir(), 'cmd-retire-'));
      const socket = scratchPostgresSocket();
      const data = resolve(scratch, 'data');
      const log = resolve(scratch, 'pg.log');
      chmodSync(scratch, 0o700);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        LC_ALL: 'C',
        PGHOST: socket,
        PGPORT: SCRATCH_POSTGRES_PORT,
        PGDATABASE: 'postgres',
      };
      const psql = (query: string): string =>
        execFileSync(`${bin}/psql`, ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', query], {
          env,
          encoding: 'utf8',
        }).trim();

      let started = false;
      try {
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

        psql(`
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

          -- Seed already-retired venue 1996 (Club JAQK) + active venue 2500
          INSERT INTO public.poker_venues VALUES
            (1996, 'Club JAQK', false, true, true, '2026-12-29T22:20:43Z'),
            (2500, 'Active Room', true, false, true, NULL);
          INSERT INTO public.commander_venue_settings VALUES
            (1996, true, '{"tc_config":{"room_status":"open"}}'::jsonb, now()),
            (2500, true, '{"tc_config":{"room_status":"open"}}'::jsonb, now());
          INSERT INTO public.commander_tournaments VALUES
            ('10000000-0000-4000-8000-000000000001', 1996, 'running', NULL, true, 2, '{"clock_state":{"isRunning":true}}'::jsonb, now()),
            ('10000000-0000-4000-8000-000000000002', 2500, 'running', NULL, true, 2, '{"clock_state":{"isRunning":true}}'::jsonb, now());
          INSERT INTO public.commander_games VALUES
            ('20000000-0000-4000-8000-000000000001', 1996, 'running', NULL, 6),
            ('20000000-0000-4000-8000-000000000002', 2500, 'running', NULL, 6);
          INSERT INTO public.commander_table_sessions VALUES
            ('30000000-0000-4000-8000-000000000001', 1996, 'active', NULL, now()),
            ('30000000-0000-4000-8000-000000000002', 2500, 'active', NULL, now());
          INSERT INTO public.commander_table_seats VALUES
            ('40000000-0000-4000-8000-000000000001', 1996, 'occupied', 'Test', NULL, now(), NULL, NULL, 0, 500, now()),
            ('40000000-0000-4000-8000-000000000002', 2500, 'occupied', 'Live', NULL, now(), NULL, NULL, 0, 500, now());
        `);

        // Before migration: retired venue 1996 still has room_open = true and open play
        expect(
          psql('SELECT room_open FROM public.commander_venue_settings WHERE venue_id = 1996')
        ).toBe('t');

        // Apply migration
        execFileSync(`${bin}/psql`, ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', MIGRATION_PATH], {
          env,
          stdio: 'pipe',
        });

        // Venue 1996 is completely wound down, while active venue 2500 is untouched
        expect(psql('SELECT commander_enabled FROM public.poker_venues WHERE id = 1996')).toBe('f');
        expect(
          psql('SELECT room_open FROM public.commander_venue_settings WHERE venue_id = 1996')
        ).toBe('f');
        expect(psql('SELECT status FROM public.commander_tournaments WHERE venue_id = 1996')).toBe(
          'cancelled'
        );
        expect(psql('SELECT status FROM public.commander_games WHERE venue_id = 1996')).toBe(
          'closed'
        );
        expect(
          psql('SELECT status FROM public.commander_table_sessions WHERE venue_id = 1996')
        ).toBe('ended');
        expect(psql('SELECT status FROM public.commander_table_seats WHERE venue_id = 1996')).toBe(
          'empty'
        );

        expect(
          psql('SELECT room_open FROM public.commander_venue_settings WHERE venue_id = 2500')
        ).toBe('t');
        expect(psql('SELECT status FROM public.commander_tournaments WHERE venue_id = 2500')).toBe(
          'running'
        );

        // Future retirement of venue 2500 automatically triggers full wind-down
        psql(
          'UPDATE public.poker_venues SET is_active = false, is_suppressed = true, retired_at = now() WHERE id = 2500;'
        );
        expect(psql('SELECT commander_enabled FROM public.poker_venues WHERE id = 2500')).toBe('f');
        expect(
          psql('SELECT room_open FROM public.commander_venue_settings WHERE venue_id = 2500')
        ).toBe('f');
        expect(psql('SELECT status FROM public.commander_tournaments WHERE venue_id = 2500')).toBe(
          'cancelled'
        );
        expect(psql('SELECT status FROM public.commander_games WHERE venue_id = 2500')).toBe(
          'closed'
        );
        expect(
          psql('SELECT status FROM public.commander_table_sessions WHERE venue_id = 2500')
        ).toBe('ended');
        expect(psql('SELECT status FROM public.commander_table_seats WHERE venue_id = 2500')).toBe(
          'empty'
        );
      } finally {
        if (started) {
          try {
            execFileSync(`${bin}/pg_ctl`, ['-D', data, '-m', 'immediate', 'stop'], {
              env,
              stdio: 'ignore',
            });
          } catch {
            /* ignore cleanup stop error */
          }
        }
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    60_000
  );
});
