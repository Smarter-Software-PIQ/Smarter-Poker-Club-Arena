/**
 * LAW: THE OPEN HORSE COLLUSION ROWS CLOSE IN SMALL STEPS (2026-12-22).
 *
 * Dan, 2026-12-22: "there can never be collusion if its against a horse".
 *
 * WHY THIS EXISTS: the workers scan had filed 426,000 open collusion rows naming
 * a Horse. 20261222170143 stopped new ones and closed 36,000; 390,058 did not fit
 * in one migration's 8 seconds. A timed job closes the rest. A clean-up job is only
 * safe when it is capped, leaves rows between two people alone, stays out of the
 * hourly break and ends itself. Each of those is proven here.
 *
 * Runs the shipped migration on a real scratch PostgreSQL, on the closing function
 * and the table guard exactly as 20261222170143 ships them, with a stand-in for
 * pg_cron's schedule, unschedule and job table.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
const read = (suffix: string) => {
  const file = readdirSync(MIGRATIONS).find((f) => f.endsWith(suffix));
  if (!file) throw new Error(`migration ${suffix} not found`);
  return readFileSync(join(MIGRATIONS, file), 'utf8');
};
const RULE = read('_a_routine_promo_record_or_a_horse_pair_is_not_chip_dumping.sql');
const NEW = read('_the_open_horse_collusion_rows_close_in_small_steps.sql');
const cut = (from: string, to: string) => {
  const at = RULE.indexOf(from);
  const end = RULE.indexOf(to, at);
  if (at < 0 || end < 0) throw new Error(`not found in the rule migration: ${from}`);
  return RULE.slice(at, end + to.length);
};
const CLOSER = cut(
  'CREATE OR REPLACE FUNCTION smarter_private.collusion_close_horse_pairs(',
  '$close$;'
);
const GUARD =
  cut(
    'CREATE OR REPLACE FUNCTION smarter_private.collusion_tracking_refuses_a_horse_pair()',
    '$guard$;'
  ) +
  cut(
    'CREATE TRIGGER a_horse_pair_is_never_collusion',
    'smarter_private.collusion_tracking_refuses_a_horse_pair();'
  );
const JOB = 'collusion-horse-rows-close-once';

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

function run(sql: string) {
  return spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir],
      ...['-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
}
function psql(sql: string) {
  const r = run(sql);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const P1 = '00000000-0000-0000-0000-0000000000a1';
const P2 = '00000000-0000-0000-0000-0000000000a2';
const P3 = '00000000-0000-0000-0000-0000000000a3';
const H1 = '00000000-0000-0000-0000-0000000000b1';
const H2 = '00000000-0000-0000-0000-0000000000b2';
const rows = (a: string, b: string, pattern: string, copies: number) =>
  `INSERT INTO public.collusion_tracking
     (player_a, player_b, pattern_type, suspicion_score, window_start, window_end)
   SELECT '${a}', '${b}', '${pattern}', 90, now(), now() FROM generate_series(1, ${copies});`;
const openHorseRows = () =>
  Number(
    psql(`SELECT count(*) FROM public.collusion_tracking c WHERE c.status = 'open'
            AND EXISTS (SELECT 1 FROM public.profiles o
                         WHERE o.id IN (c.player_a, c.player_b) AND o.is_horse);`)
  );
/** Every column of every row between two people, as one fingerprint. */
const people = () =>
  psql(`SELECT count(*) || ':' || md5(string_agg(c::text, '|' ORDER BY c.id))
          FROM public.collusion_tracking c
         WHERE NOT EXISTS (SELECT 1 FROM public.profiles o
                            WHERE o.id IN (c.player_a, c.player_b) AND o.is_horse);`);
const jobs = () => psql(`SELECT count(*) FROM cron.job WHERE jobname = '${JOB}';`);
const step = (cap: number) =>
  Number(psql(`SELECT smarter_private.collusion_horse_rows_close_step(${cap}, 3000);`));

let before = '';

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-horse-rows-'));
  socketDir = scratchPostgresSocket();
  const data = join(scratch, 'd');
  const log = join(scratch, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'], {
    env,
    stdio: 'pipe',
  });
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE SCHEMA smarter_private;
    CREATE SCHEMA cron;
    CREATE TABLE cron.job (
      jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text,
      active boolean NOT NULL DEFAULT true);
    CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint
      LANGUAGE sql AS $f$ INSERT INTO cron.job (jobname, schedule, command)
        VALUES (job_name, schedule, command) RETURNING jobid $f$;
    CREATE FUNCTION cron.unschedule(job_id bigint) RETURNS boolean
      LANGUAGE sql AS $f$ DELETE FROM cron.job WHERE jobid = job_id RETURNING true $f$;
    INSERT INTO cron.job (jobname, schedule, command) VALUES ('another-job', '* * * * *', 'SELECT 1');
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
    INSERT INTO public.profiles VALUES
      ('${P1}', false), ('${P2}', false), ('${P3}', NULL), ('${H1}', true), ('${H2}', true);
    CREATE TABLE public.collusion_tracking (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), scan_date date NOT NULL DEFAULT CURRENT_DATE,
      player_a uuid NOT NULL, player_b uuid, pattern_type text NOT NULL,
      suspicion_score smallint NOT NULL, evidence jsonb NOT NULL DEFAULT '{}',
      window_start timestamptz NOT NULL, window_end timestamptz NOT NULL,
      status text NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'reviewed', 'cleared', 'actioned')),
      reviewed_by uuid, reviewed_at timestamptz, notes text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    ${rows(P1, H1, 'CHIP_DUMP', 40)}
    ${rows(H1, H2, 'TIMING_CORRELATION', 50)}
    ${rows(H2, P2, 'WIN_RATE_ANOMALY', 5)}
    ${rows(P1, H2, 'SOFT_PLAY', 5)}
    ${rows(P1, P2, 'TIMING_CORRELATION', 45)}
    ${rows(P2, P3, 'CHIP_DUMP', 3)}
    ${CLOSER}
    ${GUARD}
  `);
  before = people();
}, 120_000);

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('the open Horse collusion rows close in small steps', () => {
  it('installs, proof included, schedules the job once and closes nothing by itself', () => {
    const r = run(NEW);
    expect(r.status, r.stderr).toBe(0);
    expect(jobs()).toBe('1');
    expect(openHorseRows()).toBe(100);
    expect(people()).toBe(before);
  });

  it('the job runs capped, with a time limit, and never inside :50 to :05', () => {
    const [schedule, command] = psql(
      `SELECT schedule, command FROM cron.job WHERE jobname = '${JOB}';`
    ).split('|');
    const [, from, to, every] = /^(\d+)-(\d+)\/(\d+) \* \* \* \*$/.exec(schedule)!.map(Number);
    expect(from).toBeGreaterThan(5);
    expect(to).toBeLessThan(50);
    expect(every).toBeGreaterThanOrEqual(2);
    expect(command).toContain("SET statement_timeout = '10s'; SET lock_timeout = '1s';");
    const [, cap, budget] = /close_step\((\d+), (\d+)\)/.exec(command)!.map(Number);
    expect(cap).toBeLessThanOrEqual(10_000);
    expect(budget).toBeLessThanOrEqual(3_000);
  });

  it('a step closes at most its cap and the job stays while Horse rows are open', () => {
    expect(step(30)).toBe(30);
    expect(openHorseRows()).toBe(70);
    expect(jobs()).toBe('1');
    expect(people()).toBe(before);
  });

  it('a step that cannot take the lock does nothing', () => {
    const r = psql(`
      CREATE EXTENSION IF NOT EXISTS dblink;
      SELECT dblink_connect('other', 'host=${socketDir} port=${SCRATCH_POSTGRES_PORT} user=postgres dbname=postgres');
      SELECT dblink_exec('other', 'BEGIN');
      SELECT x FROM dblink('other', $q$SELECT pg_advisory_xact_lock(hashtext('${JOB}'))::text$q$) t(x text);
      SELECT 'step=' || smarter_private.collusion_horse_rows_close_step(30, 3000);
      SELECT dblink_exec('other', 'ROLLBACK');`);
    expect(r).toContain('step=-1');
    expect(openHorseRows()).toBe(70);
  });

  it('runs to zero, then the job removes itself and nothing else', () => {
    expect(step(10_000)).toBe(70);
    expect(openHorseRows()).toBe(0);
    expect(jobs()).toBe('1');
    expect(step(10_000)).toBe(0);
    expect(jobs()).toBe('0');
    expect(psql(`SELECT string_agg(jobname, ',') FROM cron.job;`)).toBe('another-job');
    // A late run after the job is gone is harmless.
    expect(step(10_000)).toBe(0);
  });

  it('closes a row with its reason and never deletes one', () => {
    expect(
      psql(`SELECT count(*), count(*) FILTER (WHERE status = 'cleared' AND reviewed_at IS NOT NULL
              AND notes LIKE 'Closed by owner ruling 2026-12-22:%') FROM public.collusion_tracking c
             WHERE EXISTS (SELECT 1 FROM public.profiles o
                            WHERE o.id IN (c.player_a, c.player_b) AND o.is_horse);`)
    ).toBe('100|100');
  });

  it('every row between two people is exactly as it was', () => {
    expect(before.startsWith('48:')).toBe(true);
    expect(people()).toBe(before);
  });

  it('a copy with no Horse row gets no job', () => {
    const r = run(NEW);
    expect(r.status, r.stderr).toBe(0);
    expect(jobs()).toBe('0');
  });

  it('players cannot call the step', () => {
    expect(
      psql(`SELECT has_function_privilege('authenticated',
              'smarter_private.collusion_horse_rows_close_step(integer,integer)', 'EXECUTE');`)
    ).toBe('f');
  });
});
