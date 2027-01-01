/**
 * THE MULTI-ACCOUNT CHECK ASKS ABOUT EACH PLAYER ONCE (2027-01-01), on real isolated PostgreSQL.
 *
 * The installed function is rebuilt from the migration that made it and checked against
 * production's md5. Its staff check counts its calls. Then the new migration runs over it as
 * shipped: the rows must not change, and the calls must follow players, not sightings.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const migration = (name: string) =>
  readFileSync(resolve(__dirname, '../../supabase/migrations', `${name}.sql`), 'utf8');
const INSTALLED = migration(
  '20261216170723_money_integrity_accounting_timeouts_and_disposal_alerts'
).match(
  /CREATE OR REPLACE FUNCTION public\.detect_multi_account_v3\([\s\S]*?\$function\$[\s\S]*?\$function\$;/
)![0];
const NEW = migration('20270101012420_the_multi_account_check_asks_about_each_player_once');
const LIVE_MD5 = '6379f10332f0167b237c98414570826f';

const BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
if (!BIN) throw new Error('PostgreSQL binaries are required for the multi-account regression');

const asRoot = process.getuid?.() === 0;
const socket = scratchPostgresSocket();
const scratch = mkdtempSync(resolve(tmpdir(), 'multi-account-'));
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

const PLAYERS = 60;
const SIGHTINGS = PLAYERS * 40;
const definition = () =>
  sql(
    "SELECT md5(pg_get_functiondef('public.detect_multi_account_v3(timestamptz,timestamptz)'::regprocedure));"
  );
/** The rows one run returns, and how often it asked whether somebody is staff. */
const run = () => {
  sql('ALTER SEQUENCE asked RESTART; SELECT nextval($$asked$$);');
  const rows = sql(
    "SELECT jsonb_agg(to_jsonb(r) ORDER BY r.user_a, r.user_b) FROM public.detect_multi_account_v3('2027-01-01Z'::timestamptz - interval '14 days', '2027-01-01Z') r;"
  );
  return {
    rows: JSON.parse(rows) as unknown[],
    asked: Number(sql('SELECT last_value - 1 FROM asked;')),
  };
};

let before: ReturnType<typeof run>;
let installedMd5 = '';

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
      scratchPostgresListenOptions(socket),
      '-w',
      'start',
    ])
  );
  sql(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SEQUENCE asked;
    CREATE TABLE action_audit_logs(user_id uuid, ip_address text, created_at timestamptz NOT NULL);
    CREATE TABLE anti_cheat_device_sightings(user_id uuid NOT NULL, device_id text NOT NULL, ip text, last_seen timestamptz NOT NULL);
    CREATE TABLE anti_cheat_exemptions(player_id uuid NOT NULL, flag_type text NOT NULL);
    CREATE TABLE anti_cheat_shared_ip_ranges(cidr cidr NOT NULL);
    CREATE TABLE hand_history(hand_number bigint, players jsonb, created_at timestamptz);
    -- Player 1 is staff. STABLE, as in production: that is what lets the planner move the call.
    CREATE FUNCTION fn_anti_cheat_never_flag(p uuid) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
      BEGIN PERFORM nextval('asked'); RETURN p = '00000000-0000-4000-8000-000000000001'; END $$;
    -- Every player is seen many times. Players 2k and 2k+1 share an address; 10 and 11 a device too.
    INSERT INTO action_audit_logs
      SELECT format('00000000-0000-4000-8000-%s', lpad(p::text, 12, '0'))::uuid, format('203.0.113.%s', p / 2),
             '2027-01-01Z'::timestamptz - n * interval '8 hours'
        FROM generate_series(1, ${PLAYERS}) p, generate_series(1, ${SIGHTINGS / PLAYERS}) n;
    INSERT INTO anti_cheat_device_sightings
      SELECT format('00000000-0000-4000-8000-%s', lpad(p::text, 12, '0'))::uuid, CASE WHEN p IN (10, 11) THEN 'shared' ELSE 'own-' || p END,
             format('198.51.100.%s', p), '2027-01-01Z'::timestamptz - interval '1 hour'
        FROM generate_series(1, ${PLAYERS}) p;
    INSERT INTO hand_history
      SELECT p, jsonb_build_array(
               jsonb_build_object('userId', format('00000000-0000-4000-8000-%s', lpad(p::text, 12, '0'))),
               jsonb_build_object('userId', format('00000000-0000-4000-8000-%s', lpad((p + 1)::text, 12, '0')))),
             '2027-01-01Z'::timestamptz - interval '8 hours'
        FROM generate_series(2, 20, 2) p;
    ANALYZE;`);
  sql(INSTALLED);
  sql(`REVOKE ALL ON FUNCTION detect_multi_account_v3(timestamptz, timestamptz) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION detect_multi_account_v3(timestamptz, timestamptz) TO service_role;`);
  installedMd5 = definition();
  before = run();
  sql(NEW);
}, 120_000);

afterAll(() => {
  try {
    server('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
});

describe('the multi-account check asks about each player once', () => {
  it('starts from the function production runs', () => {
    expect(installedMd5).toBe(LIVE_MD5);
  });

  it('asked once for every sighting before the change', () => {
    expect(before.asked).toBeGreaterThan(SIGHTINGS / 2);
  });

  it('asks at most twice a player after it: once in the list, once for the devices', () => {
    const { asked } = run();
    expect(asked).toBeGreaterThanOrEqual(PLAYERS);
    expect(asked).toBeLessThanOrEqual(2 * PLAYERS);
  });

  it('finds exactly the same pairs, and never staff', () => {
    const after = run();
    expect(after.rows).toEqual(before.rows);
    expect(after.rows.length).toBeGreaterThan(5);
    expect(JSON.stringify(after.rows)).toContain('same_device');
    expect(JSON.stringify(after.rows)).not.toContain('000000000001"');
  });

  it('keeps its limit and who may call it, and refuses to run twice', () => {
    expect(
      sql(
        "SELECT array_to_string(proconfig, ',') FROM pg_proc WHERE proname = 'detect_multi_account_v3';"
      )
    ).toContain('statement_timeout=18s');
    expect(
      sql(
        "SELECT has_function_privilege('authenticated', 'detect_multi_account_v3(timestamptz,timestamptz)', 'EXECUTE');"
      )
    ).toBe('f');
    expect(() => sql(NEW)).toThrow(/not the definition this was proved against/);
  });
});
