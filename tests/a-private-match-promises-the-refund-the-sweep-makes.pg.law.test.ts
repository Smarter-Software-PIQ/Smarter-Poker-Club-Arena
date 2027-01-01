/**
 * LAW: the refund time a waiting player is shown is the time the sweeps refund.
 *
 * fn_private_match_refund_promise is a second reading of two sweeps' rules, so
 * it can drift from them. This runs it beside the exact installed bodies of
 * fn_spin_expire_unfilled and fn_daily_window_close_seat_first_lobbies (their
 * md5 is production's, read December 31, 2026) on PostgreSQL. A few seconds
 * before the promised time the sweep refunds nobody; a few seconds after, it
 * refunds this match. The operator's policy row decides the time, not a number
 * in this repository, and a Heads-Up is promised only the nightly close.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installNewest } from './helpers/newestFunctionText';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const DIR = resolve(__dirname, '../supabase/migrations');
const read = (file: string) => readFileSync(join(DIR, file), 'utf8');
const PROMISE = read('20261231160616_a_private_match_says_when_it_refunds.sql');
/** One whole CREATE FUNCTION out of the migration that last wrote it. */
const bodyOf = (file: string, name: string) => {
  const sql = read(file);
  const at = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  const end = sql.indexOf('$function$;', at);
  if (at < 0 || end < 0) throw new Error(`${name} is not written whole in ${file}`);
  return sql.slice(at, end + '$function$;'.length);
};
const SPIN_SWEEP = bodyOf(
  '20261121200024_lobby_close_and_spin_expiry_respect_maintenance_freeze.sql',
  'fn_spin_expire_unfilled'
);
const NIGHTLY_SWEEP = bodyOf(
  '20261222081500_alert_twin_daily_window_and_notif_link_parity.sql',
  'fn_daily_window_close_seat_first_lobbies'
);
const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/bin',
].find((d) => d && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(join(d, n))));

/** The tables and helpers both sides read, in the smallest form. Only the cancellation is a stand-in. */
const WORLD = `
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA smarter_private; CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, name text, status text, variant text, tournament_type text, max_players integer,
  started_at timestamptz, created_at timestamptz DEFAULT now(), spin_multiplier numeric DEFAULT 0, buy_in_amount numeric DEFAULT 5,
  satellite_target uuid, satellite_target_id uuid);
CREATE TABLE public.tables (id uuid PRIMARY KEY, tournament_id uuid);
CREATE TABLE public.table_seats (table_id uuid, user_id uuid, joined_at timestamptz, left_at timestamptz);
CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, status text);
CREATE TABLE public.private_seat_first_matches (tournament_id uuid PRIMARY KEY, creator_user_id uuid, format text, status text, closed_at timestamptz);
CREATE TABLE public.private_game_admissions (tournament_id uuid, user_id uuid);
CREATE TABLE public.spin_reserve_ledger (tournament_id uuid, kind text);
CREATE TABLE public.spin_draw_receipts (tournament_id uuid);
CREATE TABLE public.spin_bonus_pools (club_id uuid PRIMARY KEY, is_active boolean, deactivated_at timestamptz, balance numeric);
CREATE TABLE public.spin_fill_policy (id boolean PRIMARY KEY DEFAULT true, unfilled_timeout_minutes integer);
CREATE TABLE smarter_private.daily_window_policy (singleton boolean PRIMARY KEY DEFAULT true, time_zone text, spin_sng_stop time,
  last_hand time, window_start time, window_end time);
CREATE TABLE public.operational_alert_events (source text, alertname text, event_key text, status text, last_received_at timestamptz, payload jsonb);
CREATE TABLE public.test_freeze (frozen boolean);
CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT frozen FROM public.test_freeze $$;
CREATE FUNCTION public.fn_daily_window_seat_first_kind(p_type text, p_max_players integer) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT upper(coalesce(p_type,'')) IN ('SPIN','SNG') OR (upper(coalesce(p_type,''))='SATELLITE' AND p_max_players IS NOT NULL) $$;
CREATE FUNCTION public.fn_daily_window_seat_first_lobby_unused(uuid) RETURNS boolean LANGUAGE sql AS $$
 SELECT NOT EXISTS (SELECT 1 FROM public.tournament_players WHERE tournament_id = $1) $$;
CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_sweep_member(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_sync_seat_first_player_count(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_record_operational_alert(text, text, text, text, text, jsonb) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.atomic_cancel_tournament(p_id uuid, p_actor uuid) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
 UPDATE public.tournaments SET status = 'CANCELLED' WHERE id = p_id;
 UPDATE public.table_seats SET left_at = now() WHERE table_id IN (SELECT id FROM public.tables WHERE tournament_id = p_id);
 RETURN jsonb_build_object('ok', true, 'status', 'CANCELLED', 'fully_settled', true, 'tournament_id', p_id); END $$;
`;

const HOST = 'a0000000-0000-0000-0000-000000000001';
const FRIEND = 'a0000000-0000-0000-0000-000000000002';
const STRANGER = 'a0000000-0000-0000-0000-000000000003';
const MATCH = 'c0000000-0000-0000-0000-000000000001';
const TABLE = 'd0000000-0000-0000-0000-000000000001';

const SWEEP_MD5 = `SELECT md5(pg_get_functiondef('public.fn_spin_expire_unfilled(integer)'::regprocedure))
  || ' ' || md5(pg_get_functiondef('public.fn_daily_window_close_seat_first_lobbies(integer,timestamptz,boolean)'::regprocedure));`;
let sweepsInstalled = '';
let scratch = '';
let env: NodeJS.ProcessEnv = {};
let started = false;
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const run = (cmd: string, args: string[], input?: string) => {
  const server = asRoot && cmd !== 'psql';
  return execFileSync(
    server ? 'runuser' : `${PG_BIN}/${cmd}`,
    server ? ['-u', 'nobody', '--', `${PG_BIN}/${cmd}`, ...args] : args,
    { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
  );
};
const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-qAt'], text).trim();

interface Promise_ {
  ok: boolean;
  reason?: string;
  state: string;
  seated: number;
  refund_due_at: string | null;
  refund_basis: string | null;
  refund_checked_every_seconds: number | null;
  platform_frozen: boolean;
}
const promise = (uid = HOST): Promise_ =>
  JSON.parse(
    sql(
      `SET test.uid = '${uid}'; SET ROLE authenticated; SELECT public.fn_private_match_refund_promise('${MATCH}');`
    )
  );
const spinSweep = () =>
  JSON.parse(sql('SELECT public.fn_spin_expire_unfilled(50);')) as { expired: number };
const nightlySweep = (at: string) =>
  JSON.parse(
    sql(`SELECT public.fn_daily_window_close_seat_first_lobbies(10, '${at}'::timestamptz);`)
  ) as { closed: number };
/** Move every seat's arrival, which is the same as moving the clock the sweep reads. */
const seatsJoin = (at: string) => sql(`UPDATE public.table_seats SET joined_at = ${at};`);

/** A policy time zone in which it is now `hour` o'clock, so no test depends on when it runs. */
const localHour = (hour: number) => {
  let offset = hour - new Date().getUTCHours();
  if (offset > 14) offset -= 24;
  if (offset < -12) offset += 24;
  // POSIX sign: Etc/GMT-5 is five hours AHEAD of UTC.
  const zone = offset === 0 ? 'UTC' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
  sql(`UPDATE smarter_private.daily_window_policy SET time_zone = '${zone}';`);
};
const open = (format: 'spin' | 'heads_up', joinedMinutesAgo = 0, players = [HOST]) =>
  sql(`TRUNCATE public.tournaments, public.tables, public.table_seats, public.tournament_players, public.private_seat_first_matches,
    public.private_game_admissions, public.spin_reserve_ledger, public.spin_draw_receipts;
  INSERT INTO public.tournaments (id, name, status, variant, tournament_type, max_players) VALUES ('${MATCH}', 'Test', 'REGISTERING',
    ${format === 'spin' ? "'spin', 'SPIN', 3" : "'sng', 'SNG', 2"});
  INSERT INTO public.tables VALUES ('${TABLE}', '${MATCH}');
  INSERT INTO public.private_seat_first_matches VALUES ('${MATCH}', '${HOST}', '${format}', 'open', NULL);
  INSERT INTO public.private_game_admissions VALUES ('${MATCH}', '${FRIEND}');
  ${players
    .map(
      (
        id,
        i
      ) => `INSERT INTO public.table_seats VALUES ('${TABLE}', '${id}', now() - interval '${joinedMinutesAgo - i} minutes', NULL);
  INSERT INTO public.tournament_players VALUES ('${MATCH}', '${id}', 'registered');`
    )
    .join('\n')}`);

describe('the promised refund time is the sweep that refunds', () => {
  beforeAll(() => {
    if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
    scratch = mkdtempSync(join(tmpdir(), 'pwait-'));
    if (asRoot) chmodSync(scratch, 0o777);
    const socket = scratchPostgresSocket();
    env = {
      ...process.env,
      LC_ALL: 'C',
      PGHOST: socket,
      PGPORT: SCRATCH_POSTGRES_PORT,
      PGDATABASE: 'postgres',
      PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
      PGSSLMODE: 'disable',
    };
    const data = join(scratch, 'data');
    const log = join(scratch, 'postgres.log');
    run('initdb', ['-D', data, '-A', 'trust']);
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
    sql(WORLD);
    sql(`${SPIN_SWEEP}\n${NIGHTLY_SWEEP}`);
    // A replay is harmless.
    sql(PROMISE);
    sql(PROMISE);
    sweepsInstalled = sql(SWEEP_MD5);
    // What a later migration leaves of all three: the promise and the sweeps may not drift apart.
    for (const name of [
      'fn_spin_expire_unfilled',
      'fn_daily_window_close_seat_first_lobbies',
      'fn_private_match_refund_promise',
    ])
      sql(installNewest(name));
  }, 120_000);

  afterAll(() => {
    if (started) run('pg_ctl', ['-D', join(scratch, 'data'), '-m', 'immediate', 'stop']);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    if (env.PGHOST) rmSync(env.PGHOST, { recursive: true, force: true });
  });

  beforeEach(() => {
    sql(`TRUNCATE public.spin_fill_policy, smarter_private.daily_window_policy, public.test_freeze;
      INSERT INTO public.spin_fill_policy VALUES (true, 160);
      INSERT INTO smarter_private.daily_window_policy VALUES (true, 'UTC', '03:00', '03:58', '04:00', '06:00');
      INSERT INTO public.test_freeze VALUES (false);`);
    localHour(12);
  });

  it("runs the sweeps' production bodies", () => {
    expect(sweepsInstalled).toBe(
      '6f7ec84ad4c5b1f2734ceb2e6b457743 24b15f0c7270567cd11e71db09179325'
    );
  });

  it.each([160, 45, 20])(
    'a Spin under a %i minute policy: not refunded 5 seconds before the promise, refunded 5 seconds after',
    (minutes) => {
      sql(`UPDATE public.spin_fill_policy SET unfilled_timeout_minutes = ${minutes};`);
      open('spin', 7);
      const p = promise();
      expect(p).toMatchObject({
        state: 'waiting',
        refund_basis: 'unfilled_timeout',
        refund_checked_every_seconds: 600,
      });
      // How long before the promise the seat was taken, by the promise's own account.
      const wait = `('${p.refund_due_at}'::timestamptz - (SELECT min(joined_at) FROM public.table_seats))`;
      const waited = sql(`SELECT extract(epoch FROM ${wait});`);
      seatsJoin(`clock_timestamp() - interval '${waited} seconds' + interval '5 seconds'`);
      expect(spinSweep().expired).toBe(0);
      expect(promise().state).toBe('waiting');
      seatsJoin(`clock_timestamp() - interval '${waited} seconds' - interval '5 seconds'`);
      expect(Date.parse(promise().refund_due_at!)).toBeLessThan(Date.now());
      expect(spinSweep().expired).toBe(1);
      expect(promise()).toMatchObject({ state: 'refunded', refund_due_at: null });
    }
  );

  it('counts from the longest-seated player, as the sweep does', () => {
    open('spin', 30, [HOST, FRIEND]);
    const due = Date.parse(promise().refund_due_at!);
    expect(Math.abs(due - (Date.now() + 130 * 60_000))).toBeLessThan(5_000);
    expect(promise(FRIEND).refund_due_at).toBe(promise().refund_due_at);
  });

  it('a Heads-Up is never promised the Spin timeout: only the nightly close refunds it', () => {
    open('heads_up', 600);
    expect(spinSweep().expired).toBe(0);
    const p = promise();
    expect(p).toMatchObject({ refund_basis: 'nightly_close', refund_checked_every_seconds: 60 });
    expect(Date.parse(p.refund_due_at!)).toBeGreaterThan(Date.now());
    const at = (shift: string) => sql(`SELECT '${p.refund_due_at}'::timestamptz ${shift};`);
    expect(nightlySweep(at("- interval '1 second'")).closed).toBe(0);
    expect(nightlySweep(at('')).closed).toBe(1);
    expect(promise().state).toBe('refunded');
  });

  it('a Spin opened shortly before the nightly close is promised the close, not the later timeout', () => {
    localHour(1);
    open('spin');
    const p = promise();
    expect(p.refund_basis).toBe('nightly_close');
    expect(nightlySweep(p.refund_due_at!).closed).toBe(1);
  });

  it('inside the nightly window the refund is due now', () => {
    localHour(4);
    open('heads_up');
    expect(Date.parse(promise().refund_due_at!)).toBeLessThanOrEqual(Date.now());
    expect(nightlySweep(new Date().toISOString()).closed).toBe(1);
  });

  it('a policy of 0 switches the timeout off and the promise with it', () => {
    sql('UPDATE public.spin_fill_policy SET unfilled_timeout_minutes = 0;');
    open('spin', 500);
    expect(spinSweep().expired ?? 0).toBe(0);
    expect(promise().refund_basis).toBe('nightly_close');
  });

  it('a full or drawn match is promised nothing, because no sweep would refund it', () => {
    open('spin', 500, [HOST, FRIEND, STRANGER]);
    expect(promise()).toMatchObject({ state: 'starting', refund_due_at: null, refund_basis: null });
    expect(spinSweep().expired).toBe(0);
    open('spin', 500);
    sql(`INSERT INTO public.spin_reserve_ledger VALUES ('${MATCH}', 'jackpot_draw');`);
    expect(promise().refund_due_at).toBeNull();
    expect(spinSweep().expired).toBe(0);
    sql(`UPDATE public.tournaments SET status = 'RUNNING', started_at = now();`);
    expect(promise()).toMatchObject({ state: 'started', refund_due_at: null });
  });

  it('a maintenance break pauses the refund and the answer says so', () => {
    open('spin', 500);
    sql('UPDATE public.test_freeze SET frozen = true;');
    expect(spinSweep().expired).toBe(0);
    expect(promise().platform_frozen).toBe(true);
  });

  it('tells a close by the creator from a refund, and answers nobody else', () => {
    open('spin');
    sql(`UPDATE public.tournaments SET status = 'CANCELLED';
      UPDATE public.private_seat_first_matches SET status = 'closed';`);
    expect(promise(FRIEND).state).toBe('closed_by_creator');
    expect(promise(STRANGER)).toEqual({ ok: false, reason: 'not_in_this_match' });
    expect(() =>
      sql(`SET ROLE anon; SELECT public.fn_private_match_refund_promise('${MATCH}');`)
    ).toThrow(/permission denied/);
    expect(() => sql(`SELECT public.fn_private_match_refund_promise('${MATCH}');`)).toThrow(
      /requires an authenticated caller/
    );
  });
});
