/**
 * LAW: THE WELCOME BACK PUSH COUNTS AS THE DAY'S ONE PROMO MESSAGE (2026-12-25).
 *
 * World Hub puts every automatic promotional message behind one claim a player a
 * day. "Your 25 Free Chips Are Still Waiting" was raised inside the database,
 * before that job saw the player, so it went out on a day the player had already
 * been told something else.
 *
 * Runs the function production held and the one that replaces it on a real
 * PostgreSQL, against production's own limit functions (fixture, md5 checked).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
const migration = (suffix: string): string => {
  const file = readdirSync(MIGRATIONS).find((f) => f.endsWith(suffix));
  if (!file) throw new Error(`migration not found: ${suffix}`);
  return readFileSync(join(MIGRATIONS, file), 'utf8');
};
const RUN = 'CREATE OR REPLACE FUNCTION public.fn_sp_signup_welcome_back_run(';
const body = (sql: string) =>
  sql.slice(sql.indexOf(RUN), sql.indexOf('$function$;', sql.indexOf(RUN)) + '$function$;'.length);
const BEFORE = body(migration('_signup_promo_chips_granted_at_signup_through_promotion_only.sql'));
const AFTER = migration('_the_welcome_back_push_counts_as_the_days_one_promo_message.sql');
const MORNING = migration('_the_welcome_back_bell_waits_for_morning.sql');
/** The function in force, on a Chicago clock that reads the given hour. */
const at = (hour: number) => {
  const zone = "AT TIME ZONE 'America/Chicago'";
  if (MORNING.split(zone).length !== 2) throw new Error('one hour check expected');
  return MORNING.replace(zone, `AT TIME ZONE interval '${hour - new Date().getUTCHours()} hours'`);
};
const WORLD_HUB = readFileSync(
  resolve(__dirname, 'fixtures/one-promo-message-a-day/world-hub.sql'),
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
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

let scratch = '';
let socketDir = '';
let started = false;
function psql(sql: string): string {
  const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir];
  args.push('-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres');
  const r = spawnSync(`${PG_BIN}/psql`, args, { input: sql, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const PLAYER = '00000000-0000-0000-0000-000000000031';
const run = () => JSON.parse(psql('SELECT public.fn_sp_signup_welcome_back_run();'));
const pushes = () => psql('SELECT count(*) FROM public.pushed;');
const told = (stage: string, hoursAgo: number) =>
  psql(`INSERT INTO public.low_chip_notices (user_id, stage, bust_key, channels, created_at)
    VALUES ('${PLAYER}', '${stage}', gen_random_uuid(), '{"email":"sent"}', now() - interval '${hoursAgo} hours');`);

describe("the welcome back push and the day's one promo message", () => {
  beforeAll(() => {
    if (!PG_BIN) throw new Error('PostgreSQL binaries (initdb/pg_ctl/psql) are required');
    scratch = mkdtempSync(join(tmpdir(), 'ca-one-promo-'));
    socketDir = scratchPostgresSocket();
    const dataDir = join(scratch, 'pgdata');
    const logFile = join(scratch, 'pg.log');
    execFileSync(`${PG_BIN}/initdb`, ['-D', dataDir, '-U', 'postgres', '--auth=trust'], {
      env,
      stdio: 'pipe',
    });
    const up = spawnSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', dataDir, '-l', logFile, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, encoding: 'utf8' }
    );
    if (up.status !== 0) throw new Error(showServerLogWhenStartFails(logFile, up.stderr));
    started = true;
    psql(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA smarter_private;
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text);
      CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text);
      CREATE TABLE public.union_wallets (union_id uuid, promo_wallet numeric);
      CREATE TABLE public.sp_signup_welcome_back_awards (user_id uuid PRIMARY KEY, club_id uuid, email text,
        phone text, amount numeric, status text, awarded_at timestamptz, play_nudge_notified_at timestamptz,
        last_error text, updated_at timestamptz);
      CREATE TABLE public.pushed (user_id uuid, type text);
      CREATE FUNCTION public.fn_sp_setting(text, numeric) RETURNS numeric LANGUAGE sql AS 'SELECT $2';
      CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
      CREATE FUNCTION public.fn_sp_player_has_played(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
      CREATE FUNCTION smarter_private.weekly_kings_member(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT true';
      CREATE FUNCTION public.fn_raise_notification(u uuid, t text, a text, b text, l text, d jsonb) RETURNS void
        LANGUAGE sql AS 'INSERT INTO public.pushed VALUES ($1, $2)';
      INSERT INTO public.profiles VALUES ('${PLAYER}', 'river');
    `);
    psql(WORLD_HUB);
  }, 120_000);
  afterAll(() => {
    if (started)
      spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'pgdata'), '-m', 'immediate', 'stop'], {
        env,
      });
    for (const dir of [scratch, socketDir]) if (dir) rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    psql(`TRUNCATE public.pushed, public.low_chip_notices, public.sp_signup_welcome_back_awards;
      INSERT INTO public.sp_signup_welcome_back_awards (user_id, amount, status, awarded_at)
        VALUES ('${PLAYER}', 25, 'awarded', now() - interval '4 days');`);
  });

  it("the fixture is production's own limit", () => {
    const md5 = (f: string) => psql(`SELECT md5(pg_get_functiondef('public.${f}'::regprocedure));`);
    expect(md5('fn_promo_told_today(uuid,uuid)')).toBe('06fa5415ed446cd346c52f2fde658de0');
    expect(md5('fn_promo_message_claim(uuid,text,text,text,boolean,uuid)')).toBe(
      '75d3a09af2e1dd884e248d5fb7198907'
    );
    expect(md5('fn_promo_message_finish(uuid,text,text)')).toBe('94d82327903e2874ef71f583dd79e23c');
    expect(md5('fn_promo_texts_used_up(uuid,uuid)')).toBe('0e07823d8568dbf211815d47203499a4');
  });

  it('the function production held pushed to a player told an hour before', () => {
    psql(BEFORE);
    told('first_play', 1);
    expect(run().play_nudge_count).toBe(1);
    expect(pushes()).toBe('1');
  });

  describe('after the migration', () => {
    beforeAll(() => {
      psql(BEFORE);
      psql(AFTER);
      psql(at(12));
    });

    it('waits for morning: at 3 AM nobody is told or marked, and by 9 AM he is', () => {
      for (const night of [3, 20]) {
        psql(at(night));
        expect(run().play_nudge_count).toBe(0);
      }
      expect(psql('SELECT count(*) FROM public.low_chip_notices;')).toBe('0');
      psql(at(9));
      expect(run().play_nudge_count).toBe(1);
      psql(at(12));
    });

    it('holds the push on a day the player was told, marks nothing, and sends it the next day', () => {
      told('first_play', 1);
      expect(run().play_nudge_count).toBe(0);
      expect(pushes()).toBe('0');
      expect(
        psql('SELECT play_nudge_notified_at IS NULL FROM public.sp_signup_welcome_back_awards;')
      ).toBe('t');
      psql("UPDATE public.low_chip_notices SET created_at = now() - interval '25 hours';");
      expect(run().play_nudge_count).toBe(1);
      expect(pushes()).toBe('1');
    });

    it('goes out on the day his chips arrived: news does not take the day', () => {
      told('welcome_back_chips', 1);
      expect(run().play_nudge_count).toBe(1);
      expect(pushes()).toBe('1');
    });

    it("takes the player's day, and leaves the same reminder's email and text free to go", () => {
      expect(run().play_nudge_count).toBe(1);
      const claim = (stage: string, key: string, channel: string) =>
        JSON.parse(
          psql(
            `SELECT public.fn_promo_message_claim('${PLAYER}', '${stage}', '${key}', '${channel}');`
          )
        );
      expect(claim('join_club', 'join-club:1', 'email').reason).toBe('told_today');
      // The key World Hub's welcomeBack/run.mjs sends this reminder's email and text by.
      for (const channel of ['email', 'sms'])
        expect(claim('welcome_back', `welcome-back-play-nudge-${PLAYER}`, channel).ok).toBe(true);
      expect(psql('SELECT count(*) FROM public.low_chip_notices;')).toBe('1');
      expect(run().play_nudge_count).toBe(0);
      expect(pushes()).toBe('1');
    });

    it('a push that cannot be raised gives the day back', () => {
      psql('ALTER TABLE public.pushed ADD CONSTRAINT refused CHECK (false) NOT VALID;');
      expect(run().play_nudge_count).toBe(0);
      expect(psql('SELECT count(*) FROM public.low_chip_notices;')).toBe('0');
      psql('ALTER TABLE public.pushed DROP CONSTRAINT refused;');
      expect(run().play_nudge_count).toBe(1);
    });
  });
});
