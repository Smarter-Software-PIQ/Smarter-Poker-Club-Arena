/**
 * AN EMERGENCY FREEZE SIGNAL REACHES A PLAYER (2026-12-25).
 *
 * The Join buttons used to listen to a table that realtime never carried, so
 * they joined, looked healthy and could not fire. This runs the shipped
 * migration on a real PostgreSQL: opening and clearing a freeze each send one
 * empty signal, a signed-in player may read it and nobody else, and a signal
 * that cannot be sent never blocks the freeze itself.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const ROOT = resolve(__dirname, '..');
const FIX = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261225175257_an_emergency_money_freeze_tells_every_open_screen_the_moment.sql'
  ),
  'utf8'
);

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

let scratch = '';
let socketDir = '';
let started = false;
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG') && k !== 'PG_BIN') delete env[k];

function psql(sql: string) {
  const r = spawnSync(
    `${PG_BIN}/psql`,
    [
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      socketDir,
      '-p',
      SCRATCH_POSTGRES_PORT,
      '-U',
      'postgres',
      '-d',
      'postgres',
    ],
    { input: sql, encoding: 'utf8', env }
  );
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const sent = () => psql(`SELECT count(*) FROM realtime.messages WHERE topic = 'platform-freeze'`);
const readAs = (role: string, topic = 'platform-freeze') =>
  psql(
    `BEGIN; SET LOCAL realtime.topic = '${topic}'; SET LOCAL ROLE ${role};
     SELECT count(*) FROM realtime.messages; ROLLBACK;`
  );
const open = (reason: string) =>
  psql(
    `INSERT INTO public.ca_emergency_money_freeze (opened_by_label, reason) VALUES ('operator', '${reason}')`
  );

beforeAll(() => {
  if (!PG_BIN)
    throw new Error(
      'PostgreSQL binaries required for an-emergency-freeze-signal-reaches-a-player.law.test.ts'
    );
  scratch = mkdtempSync(join(tmpdir(), 'ca-freeze-20261225-'));
  socketDir = scratchPostgresSocket();
  const log = join(scratch, 'pg.log');
  execFileSync(
    `${PG_BIN}/initdb`,
    ['-D', join(scratch, 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale'],
    { env, stdio: 'pipe' }
  );
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      [
        '-D',
        join(scratch, 'd'),
        '-l',
        log,
        '-o',
        scratchPostgresListenOptions(socketDir),
        '-w',
        'start',
      ],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA smarter_private; CREATE SCHEMA realtime;
    GRANT USAGE ON SCHEMA realtime TO anon, authenticated;
    CREATE TABLE realtime.messages (topic text, extension text, payload jsonb, event text, private boolean);
    ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT ON realtime.messages TO anon, authenticated;
    CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('realtime.topic', true), '') $$;
    CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean) RETURNS void
      LANGUAGE sql AS $$ INSERT INTO realtime.messages VALUES ($3, 'broadcast', $1, $2, $4) $$;
    CREATE TABLE public.ca_emergency_money_freeze (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      opened_by uuid, opened_by_label text NOT NULL, reason text NOT NULL,
      cleared_at timestamptz, cleared_by uuid, cleared_by_label text, clear_reason text);
  `);
  psql(FIX);
}, 120_000);

afterAll(() => {
  if (started)
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('an emergency freeze signal reaches a player', () => {
  it('opening sends one signal, an unrelated edit none, clearing one', () => {
    open('drill');
    expect(sent()).toBe('1');
    psql(`UPDATE public.ca_emergency_money_freeze SET reason = 'reworded'`);
    expect(sent()).toBe('1');
    psql(
      `UPDATE public.ca_emergency_money_freeze SET cleared_at = now(), cleared_by_label = 'operator'`
    );
    expect(sent()).toBe('2');
  });

  it('it says nothing but that it happened, privately', () => {
    expect(psql('SELECT DISTINCT payload::text, event, private FROM realtime.messages')).toBe(
      '{}|emergency_money_freeze|t'
    );
  });

  it('a signed-in player reads it, only on its own topic; nobody signed out does', () => {
    expect(readAs('authenticated')).toBe('2');
    expect(readAs('authenticated', 'another-topic')).toBe('0');
    expect(readAs('anon')).toBe('0');
  });

  it('a player cannot send one', () => {
    expect(() =>
      psql(
        `BEGIN; SET LOCAL realtime.topic = 'platform-freeze'; SET LOCAL ROLE authenticated;
         INSERT INTO realtime.messages VALUES ('platform-freeze', 'broadcast', '{}', 'emergency_money_freeze', true); COMMIT;`
      )
    ).toThrow(/row-level security/);
  });

  it('a signal that cannot be sent never blocks the freeze', () => {
    psql(`CREATE OR REPLACE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean)
      RETURNS void LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'realtime is down'; END $$;`);
    open('during an outage');
    expect(
      psql(
        `SELECT count(*) FROM public.ca_emergency_money_freeze WHERE reason = 'during an outage'`
      )
    ).toBe('1');
  });
});
