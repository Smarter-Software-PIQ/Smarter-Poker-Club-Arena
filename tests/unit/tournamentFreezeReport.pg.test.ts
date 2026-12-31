import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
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
 * WHO WAITED, AND HOW LONG, WHEN A TOURNAMENT FROZE, on real isolated
 * PostgreSQL (owner order, Dan, 2026-12-30, Nightly 35K restart loop).
 *
 * Installs migration 20261231055540 whole and reads a small event shaped like
 * that night: one table frozen for ten minutes, a synchronized break, a
 * player knocked out whose knockout was recorded late, and a Horse.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const MIG = readFileSync(
  resolve(DIR, readdirSync(DIR).find((f) => f.endsWith('_tournament_freeze_report.sql'))!),
  'utf8'
);
const EVENT = '8dc7e413-de2f-40fe-be2b-8e819e709e5a';
const T8 = '00000000-0000-4000-8000-000000000008';
const T9 = '00000000-0000-4000-8000-000000000009';
const ANN = 'a0000000-0000-4000-8000-000000000001';
const BOB = 'b0000000-0000-4000-8000-000000000002';
const CAT = 'c0000000-0000-4000-8000-000000000003';
const HORSE = 'd0000000-0000-4000-8000-000000000004';
const GONE = 'e0000000-0000-4000-8000-000000000005';
/** Minutes after 20:00 Chicago on the night, as a timestamp. */
const at = (minute: number) =>
  `(timestamptz '2026-12-31 02:00:00+00' + interval '${Math.round(minute * 60)} seconds')`;
const hand = (table: string, start: number, end: number, players: string[]) =>
  `INSERT INTO public.hand_history (tournament_id, table_id, started_at, ended_at, created_at, players) VALUES ('${EVENT}', '${table}', ${at(start)}, ${at(end)}, ${at(end + 0.01)}, '${JSON.stringify(players.map((userId, i) => ({ seat: i + 1, userId, username: 'x' })))}');`;

const STUB = `
CREATE ROLE postgres SUPERUSER LOGIN; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.role', true), '') $$;
CREATE FUNCTION public.fn_is_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_setting('test.admin', true) = 'yes' $$;
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_setting('test.live', true) = 'yes' $$;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, name text, synchronized_breaks boolean);
CREATE TABLE public.tables (id uuid PRIMARY KEY, name text, tournament_id uuid);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, display_name text, username text, is_horse boolean);
CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, username text, status text,
  eliminated_at timestamptz, "position" integer);
CREATE TABLE public.hand_history (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, table_id uuid,
  started_at timestamptz, ended_at timestamptz, created_at timestamptz, players jsonb);
INSERT INTO public.tournaments VALUES ('${EVENT}', 'Nightly 35K (NLH)', true);
INSERT INTO public.tables VALUES ('${T8}', 'Nightly 35K (NLH) - Table 8', '${EVENT}'), ('${T9}', 'Nightly 35K (NLH) - Table 9', '${EVENT}');
INSERT INTO public.profiles VALUES ('${ANN}', 'Ann', 'ann', false), ('${BOB}', '', 'bob', false), ('${CAT}', 'Cat', 'cat', false),
  ('${HORSE}', 'Horse', 'horse', true), ('${GONE}', 'Gone', 'gone', false);
INSERT INTO public.tournament_players VALUES
  ('${EVENT}', '${ANN}', 'ann', 'playing', NULL, NULL),
  ('${EVENT}', '${BOB}', 'bob', 'eliminated', ${at(88)}, 412),
  ('${EVENT}', '${CAT}', 'cat', 'playing', NULL, NULL),
  ('${EVENT}', '${HORSE}', 'horse', 'playing', NULL, NULL),
  ('${EVENT}', '${GONE}', 'gone', 'eliminated', ${at(20)}, 700);
-- Before the window (20:45 to 21:30): everyone is dealt a hand ending 20:44.
${hand(T8, 43, 44, [ANN, BOB, HORSE])}
${hand(T9, 43, 44, [CAT, HORSE])}
${hand(T9, 19, 20, [GONE, HORSE])}
-- Table 8: one hand 20:46 to 20:47, then frozen until 20:54:30 (7.5 minutes),
-- the break 20:55 to 21:02, a hand 21:02 to 21:03 in which Bob busts, then
-- frozen again until 21:13 (10 minutes), then steady play to the end.
${hand(T8, 46, 47, [ANN, BOB, HORSE])}
${hand(T8, 54.5, 54.9, [ANN, BOB, HORSE])}
${hand(T8, 62, 63, [ANN, BOB, HORSE])}
${[...Array(17).keys()].map((i) => hand(T8, 73 + i, 73.9 + i, [ANN, HORSE])).join('\n')}
${hand(T8, 90, 91, [ANN, HORSE])}
-- Table 9: steady play, a hand a minute, with the break; Cat waits only for it.
${[...Array(11).keys()].map((i) => hand(T9, 44.1 + i, 44.9 + i, [CAT, HORSE])).join('\n')}
${[...Array(29).keys()].map((i) => hand(T9, 62 + i, 62.9 + i, [CAT, HORSE])).join('\n')}
`;

it('says who waited and how long, who was knocked out, and answers only platform staff', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the tournament freeze report');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'freeze-report-'));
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
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text])
      .split('\n')
      .filter((line) => line !== 'SET')
      .join('\n')
      .trim();
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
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
    sql(MIG);

    const report = (who = '') =>
      one(
        `${who} SELECT string_agg(concat_ws('|', row_kind, display_name, tables_played, hands_dealt, longest_gap_minutes,
           to_char(longest_gap_from AT TIME ZONE 'America/Chicago', 'HH24:MI'), to_char(longest_gap_to AT TIME ZONE 'America/Chicago', 'HH24:MI'),
           minutes_in_gaps_over_2, minutes_in_gaps_over_2_outside_breaks, knocked_out_in_window,
           to_char(knocked_out_at AT TIME ZONE 'America/Chicago', 'HH24:MI'), to_char(knockout_recorded_at AT TIME ZONE 'America/Chicago', 'HH24:MI'), finish_position), E'\n')
           FROM public.fn_ca_tournament_freeze_report('${EVENT}', ${at(45)}, ${at(90)})`
      ).split('\n');
    const asService = "SET test.role = 'service_role';";

    const rows = report(asService);
    expect(rows).toEqual([
      // Ann: 20:45 to 20:46 (1), 20:47 to 20:54:30 (7.5), 20:54:54 to 21:02 (7.1, all but 6 seconds of it break),
      // 21:03 to 21:13 (10). Over two minutes: 24.6, of which 7 were the break.
      'player|Ann|Nightly 35K (NLH) - Table 8|21|10.0|21:03|21:13|24.6|17.5|f',
      // Bob busted in the 21:02 hand; his knockout was recorded at 21:28, 25 minutes later.
      'player|bob|Nightly 35K (NLH) - Table 8|3|7.5|20:47|20:54|14.6|7.5|t|21:03|21:28|412',
      // Cat's table never froze: her only long wait is the break itself.
      'player|Cat|Nightly 35K (NLH) - Table 9|39|7.1|20:54|21:02|7.1|0.0|f',
      'summary|Nightly 35K (NLH)|63|10.0|46.3|25.0',
    ]);
    // The Horse and the player who was out before the window are not in it.
    expect(rows.join()).not.toMatch(/Horse|Gone/);
    expect(
      one(
        `${asService} SELECT note FROM public.fn_ca_tournament_freeze_report('${EVENT}', ${at(45)}, ${at(90)}) WHERE row_kind = 'summary'`
      )
    ).toBe(
      '3 human player(s) seated in the window; 2 waited more than 2 minutes outside a scheduled break; 1 knocked out in the window. This report measures waiting only. It does not decide or pay any compensation.'
    );

    // WHO MAY CALL IT. Nobody by default; a platform admin only with a live session.
    const refused = (who: string) => {
      try {
        report(who);
        return 'answered';
      } catch (error) {
        return /platform staff/.test(String((error as { stderr?: string }).stderr))
          ? 'refused'
          : String(error);
      }
    };
    expect(refused('')).toBe('refused');
    expect(refused("SET test.role = 'authenticated';")).toBe('refused');
    expect(refused("SET test.role = 'authenticated'; SET test.admin = 'yes';")).toBe('refused');
    expect(
      refused("SET test.role = 'authenticated'; SET test.admin = 'yes'; SET test.live = 'yes';")
    ).toBe('answered');
    expect(
      one(
        `SELECT concat_ws(',', has_function_privilege('anon', p, 'EXECUTE'), has_function_privilege('authenticated', p, 'EXECUTE'), has_function_privilege('service_role', p, 'EXECUTE'), (SELECT provolatile::text || prosecdef::text FROM pg_proc WHERE oid = p::regprocedure))
           FROM (SELECT 'public.fn_ca_tournament_freeze_report(uuid,timestamptz,timestamptz)' AS p) x`
      )
    ).toBe('f,t,t,strue');

    // A window that ends before it starts, or is longer than a day, is refused.
    for (const window of [`${at(90)}, ${at(45)}`, `${at(0)}, ${at(1500)}`]) {
      let message = '';
      try {
        one(
          `${asService} SELECT count(*) FROM public.fn_ca_tournament_freeze_report('${EVENT}', ${window})`
        );
      } catch (error) {
        message = String((error as { stderr?: string }).stderr);
      }
      expect(message).toMatch(/window/);
    }

    // It writes nothing: it is STABLE, and every table is as it was.
    expect(one('SELECT count(*) FROM public.hand_history')).toBe('64');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
