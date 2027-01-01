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
 * A KNOCKOUT BACKLOG PAGES WHILE HANDS ARE BEING DEALT, on real isolated
 * PostgreSQL (owner order, Dan, 2026-12-30).
 *
 * The Nightly 35K (8dc7e413) had knocked-out players waiting from 21:02:30
 * Chicago and the four-minute page first raised at 21:23:00, counting 6 of
 * the 49 who had waited. This replays that night's clock on the function
 * production ran (migration 20261229141500), shows the miss, installs
 * migration 20261231054704 and shows the page at the 21:07 run.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const read = (suffix: string) =>
  readFileSync(resolve(DIR, readdirSync(DIR).find((f) => f.endsWith(suffix))!), 'utf8');
const functionFrom = (text: string, name: string) => {
  const from = text.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  const to = text.indexOf('$fn$;', from);
  if (from < 0 || to < 0) throw new Error(`${name} not found`);
  return text.slice(from, to + '$fn$;'.length);
};
const LIVE_MINUTES = functionFrom(
  read('_a_frozen_engine_minute_is_not_a_stuck_minute.sql'),
  'fn_ca_engine_live_minutes'
);
const BEFORE = functionFrom(
  read('_attention_five_non_engine_root_cause_fixes.sql'),
  'fn_ca_bust_backlog_stalled'
);
const MIG = read('_a_knockout_backlog_pages_while_hands_are_dealt.sql');

const EVENT = '8dc7e413-de2f-40fe-be2b-8e819e709e5a';
const TABLE = '653514e9-f2e2-406a-b898-c7f3f6ee052b';
const STUB = `
CREATE ROLE postgres SUPERUSER LOGIN; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, name text, variant text, status text, on_break boolean,
  break_started_at timestamptz, break_ends_at timestamptz, updated_at timestamptz DEFAULT now());
CREATE TABLE public.tables (id uuid PRIMARY KEY, tournament_id uuid);
CREATE TABLE public.hand_history (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, table_id uuid,
  started_at timestamptz, created_at timestamptz);
CREATE INDEX idx_hand_history_tournament_created ON public.hand_history (tournament_id, created_at DESC)
  WHERE tournament_id IS NOT NULL;
CREATE TABLE public.tournament_knockout_candidates (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid,
  eliminated_user_id uuid DEFAULT gen_random_uuid(), hand_number bigint DEFAULT 1, state text DEFAULT 'pending',
  created_at timestamptz, resolved_at timestamptz);
CREATE TABLE public.ca_tournament_break_resumptions (tournament_id uuid PRIMARY KEY, last_break_started_at timestamptz,
  last_break_ended_at timestamptz, updated_at timestamptz DEFAULT now());
CREATE TABLE public.engine_maintenance_break_log (break_started_at timestamptz, break_ended_at timestamptz);
CREATE TABLE public.engine_maintenance_break (enforce_freeze boolean, break_started_at timestamptz, announced_at timestamptz);
${LIVE_MINUTES}
${BEFORE}
INSERT INTO public.tournaments (id, name, variant, status) VALUES ('${EVENT}', 'Nightly 35K (NLH)', 'nlh', 'RUNNING');
INSERT INTO public.tables VALUES ('${TABLE}', '${EVENT}');
`;

it('pages four minutes after a knockout waits while hands are dealt, and still forgives a real break', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the knockout backlog regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'knockout-backlog-'));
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

    /**
     * The night's clock, with "now" standing where the watch ran. Minutes are
     * minutes after 20:55:00 Chicago, the start of the synchronized break:
     * hands resumed at +6 (21:01), players busted from +7.5 (21:02:30), and
     * the tournament row was not released from its break until +27 (21:22).
     */
    const at = (runAt: number, minute: number) =>
      `now() - interval '${((runAt - minute) * 60).toFixed(0)} seconds'`;
    const stage = (runAt: number, rowReleased: boolean) => {
      const busts = [7.5, 7.6, 7.7, 7.8, 8.5, 8.9, 11.2, 12.1, 12.3, 13.5, 14.2, 17.0, 20.5, 25.4];
      sql(`
        TRUNCATE public.hand_history, public.tournament_knockout_candidates, public.ca_tournament_break_resumptions;
        UPDATE public.tournaments SET on_break = ${!rowReleased}, break_started_at = ${at(runAt, 0)}, break_ends_at = NULL;
        ${rowReleased ? `INSERT INTO public.ca_tournament_break_resumptions VALUES ('${EVENT}', ${at(runAt, 0)}, ${at(runAt, 27)});` : ''}
        -- Hands in the air at the break finish inside its first two minutes.
        INSERT INTO public.hand_history (tournament_id, table_id, started_at, created_at)
          VALUES ('${EVENT}', '${TABLE}', ${at(runAt, -0.5)}, ${at(runAt, 0.4)}),
                 ('${EVENT}', '${TABLE}', ${at(runAt, -0.2)}, ${at(runAt, 1.6)});
        -- Play resumes at +6 and continues.
        INSERT INTO public.hand_history (tournament_id, table_id, started_at, created_at)
          SELECT '${EVENT}', '${TABLE}', ${at(runAt, 6)} + g * interval '1 minute', ${at(runAt, 6.8)} + g * interval '1 minute'
            FROM generate_series(0, ${Math.floor(runAt - 7)}) g;
        ${busts
          .filter((m) => m < runAt)
          .map(
            (m) =>
              `INSERT INTO public.tournament_knockout_candidates (tournament_id, created_at) VALUES ('${EVENT}', ${at(runAt, m)});`
          )
          .join('\n')}
      `);
    };
    const watch = () =>
      one(
        `SELECT COALESCE((SELECT backlog || ' waiting, oldest ' || oldest_mins FROM public.fn_ca_bust_backlog_stalled(4)), 'nothing')`
      );

    // BEFORE. The 21:07 run (+12): four players have waited 4.5 minutes, hands
    // are being dealt, and the row still says "on break": nothing.
    stage(12, false);
    expect(watch()).toBe('nothing');
    // The 21:21 run (+26): 13 have waited, the oldest 18.5 minutes: nothing.
    stage(26, false);
    expect(watch()).toBe('nothing');
    // The 21:23 run (+28): the row was released at +27, so the recorded break
    // reads 20:55 to 21:22 and everyone is credited 15 minutes. The page that
    // production sent: 6 players, 20.5 minutes.
    stage(28, true);
    expect(watch()).toBe('6 waiting, oldest 20.5');

    // The real migration, whole: its pre-image check passes because the body
    // this server holds is byte for byte the one production holds.
    const image = () =>
      one(
        `SELECT md5(pg_get_functiondef('public.fn_ca_bust_backlog_stalled(integer)'::regprocedure))`
      );
    expect(image()).toBe('9e0366876c2dc57779e69733015c9409');
    sql(MIG);
    expect(image()).toBe('d60e914a0baf787ddfa54b51dfb1b662');
    expect(
      one(
        `SELECT has_function_privilege('service_role', 'public.fn_ca_bust_backlog_stalled(integer)', 'EXECUTE')::text || has_function_privilege('anon', 'public.fn_ca_bust_backlog_stalled(integer)', 'EXECUTE')::text || has_function_privilege('authenticated', 'public.fn_ca_bust_backlog_stalled(integer)', 'EXECUTE')::text`
      )
    ).toBe('truefalsefalse');

    // AFTER. The same three runs.
    stage(12, false);
    expect(watch()).toBe('4 waiting, oldest 4.5');
    stage(26, false);
    expect(watch()).toBe('13 waiting, oldest 18.5');
    stage(28, true);
    expect(watch()).toBe('13 waiting, oldest 20.5');
    // The run before (+10, 21:05): the oldest has waited 2.5 minutes. Not yet.
    stage(10, false);
    expect(watch()).toBe('nothing');

    // A REAL BREAK IS STILL FORGIVEN. A player busts on the last hand before
    // the break (+0.5 minutes) and no hand starts until play resumes at +7.
    const realBreak = (runAt: number, resumed: boolean) =>
      sql(`
        TRUNCATE public.hand_history, public.tournament_knockout_candidates, public.ca_tournament_break_resumptions;
        UPDATE public.tournaments SET on_break = ${!resumed}, break_started_at = ${at(runAt, 0)}, break_ends_at = NULL;
        ${resumed ? `INSERT INTO public.ca_tournament_break_resumptions VALUES ('${EVENT}', ${at(runAt, 0)}, ${at(runAt, 7)});` : ''}
        INSERT INTO public.hand_history (tournament_id, table_id, started_at, created_at)
          VALUES ('${EVENT}', '${TABLE}', ${at(runAt, -0.5)}, ${at(runAt, 0.5)}),
                 ('${EVENT}', '${TABLE}', ${at(runAt, -0.3)}, ${at(runAt, 1.8)});
        ${resumed ? `INSERT INTO public.hand_history (tournament_id, table_id, started_at, created_at) VALUES ('${EVENT}', '${TABLE}', ${at(runAt, 7)}, ${at(runAt, 7.6)});` : ''}
        INSERT INTO public.tournament_knockout_candidates (tournament_id, created_at) VALUES ('${EVENT}', ${at(runAt, 0.5)});
      `);
    // +6: on break, the player has waited 5.5 minutes of break: forgiven.
    realBreak(6, false);
    expect(watch()).toBe('nothing');
    // +10: play resumed at +7, three live minutes have passed: forgiven.
    realBreak(10, true);
    expect(watch()).toBe('nothing');
    // +12: five live minutes since play resumed and still not recorded: paged.
    realBreak(12, true);
    expect(watch()).toBe('1 waiting, oldest 11.5');
    // A break that never ends is forgiven for ten minutes, not thirty: at +15
    // the player has waited 14.5 minutes, 9.5 of them forgiven, 5 not.
    realBreak(15, false);
    expect(watch()).toBe('1 waiting, oldest 14.5');
    realBreak(13, false);
    expect(watch()).toBe('nothing');

    // A maintenance minute inside the break is not forgiven twice. Break at 0,
    // maintenance +5 to +10, play resumes at +10, run at +13: the player busted
    // at +0.5 has 12.5 minutes of wall clock, 5 frozen, 4.5 of break before the
    // freeze: three live minutes outside the break. Not yet. At +15: five.
    const withMaintenance = (runAt: number) => {
      sql(`
        TRUNCATE public.hand_history, public.tournament_knockout_candidates, public.ca_tournament_break_resumptions, public.engine_maintenance_break_log;
        UPDATE public.tournaments SET on_break = false, break_started_at = ${at(runAt, 0)};
        INSERT INTO public.ca_tournament_break_resumptions VALUES ('${EVENT}', ${at(runAt, 0)}, ${at(runAt, 10)});
        INSERT INTO public.engine_maintenance_break_log VALUES (${at(runAt, 5)}, ${at(runAt, 10)});
        INSERT INTO public.hand_history (tournament_id, table_id, started_at, created_at)
          VALUES ('${EVENT}', '${TABLE}', ${at(runAt, 10)}, ${at(runAt, 10.7)});
        INSERT INTO public.tournament_knockout_candidates (tournament_id, created_at) VALUES ('${EVENT}', ${at(runAt, 0.5)});
      `);
    };
    withMaintenance(13);
    expect(watch()).toBe('nothing');
    withMaintenance(15);
    expect(watch()).toBe('1 waiting, oldest 14.5');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
