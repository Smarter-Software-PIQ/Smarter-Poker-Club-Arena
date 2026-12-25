import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * The week pass: 600 Diamonds, seven days (2026-12-24).
 *
 * Installs the day pass migration and then the week pass migration over
 * production's own debit and journal classifier on a private PostgreSQL server,
 * with the real fn_vip_entitlement body answering. Reads the debit back, retries
 * it, refuses it, and buys from two connections at the same moment.
 */
const ROOT = resolve(__dirname, '../..');
const FIXTURES = 'tests/sql/premium-pass-purchase';
const DAY_PASS =
  'supabase/migrations/20261223063806_a_premium_day_pass_is_bought_in_one_server_transaction.sql';
const ENTITLEMENT =
  'supabase/migrations/20261223065216_the_first_week_is_free_and_one_function_answers_who_is_vip.sql';
const WEEK_PASS =
  'supabase/migrations/20261224143114_a_week_pass_opens_the_same_features_for_seven_days.sql';

const bin = [
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));

const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const serverUser = 'nobody';
let scratch = '';
let socket = '';
let started = false;
let env: NodeJS.ProcessEnv = {};

const run = (cmd: string, args: string[]) => {
  const dropRoot = asRoot && cmd !== 'psql';
  const out = spawnSync(
    dropRoot ? 'runuser' : `${bin}/${cmd}`,
    dropRoot ? ['-u', serverUser, '--', `${bin}/${cmd}`, ...args] : args,
    {
      cwd: scratch,
      env,
      encoding: 'utf8',
      stdio: ['ignore', cmd === 'pg_ctl' ? 'ignore' : 'pipe', 'pipe'],
    }
  );
  if (out.status !== 0) throw new Error(`${cmd} failed: ${out.stderr || out.error}`);
  return { stdout: out.stdout ?? '', stderr: out.stderr ?? '' };
};
const file = (path: string) =>
  run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', resolve(ROOT, path)]).stderr;
const query = (sql: string) =>
  run('psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]).stdout.trim();

/** One connection that buys, holds its transaction open for a while, then commits. */
const buyHolding = (user: string, feature: string, request: string, holdSeconds: number) =>
  new Promise<Record<string, unknown>>((done, fail) => {
    const child = spawn(`${bin}/psql`, ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], {
      cwd: scratch,
      env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', fail);
    child.on('close', (code) => {
      if (code !== 0) return fail(new Error(stderr));
      done(JSON.parse(stdout.trim().split('\n')[0]));
    });
    child.stdin.end(`
      SET request.jwt.claims = '{"role":"service_role"}';
      BEGIN;
      SELECT public.fn_purchase_premium_pass('${user}', '${feature}', '${request}');
      DO $$ BEGIN PERFORM pg_sleep(${holdSeconds}); END $$;
      COMMIT;
    `);
  });

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL binaries are required for the week pass proof');
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(resolve(cache, 'week-pass-'));
  if (asRoot) chmodSync(scratch, 0o777);
  socket = scratchPostgresSocket();
  env = {
    ...process.env,
    LC_ALL: process.env.LC_ALL || 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const data = resolve(scratch, 'data');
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
  file(`${FIXTURES}/fixture.sql`);
  file(`${FIXTURES}/production.sql`);
  file(DAY_PASS);
  // The two entitlement bodies as they were installed; what they call is a stand-in.
  const installed = readFileSync(resolve(ROOT, ENTITLEMENT), 'utf8');
  query(`CREATE FUNCTION public.fn_vip_monthly_allowances() RETURNS jsonb LANGUAGE sql IMMUTABLE AS
      $$ SELECT '{"rabbit_hunt":500,"time_bank_seconds":4000,"throwable":500}'::jsonb $$;
    CREATE FUNCTION public.fn_vip_trial_window(p_user_id uuid)
      RETURNS TABLE(started_at timestamptz, ends_at timestamptz) LANGUAGE sql STABLE AS
      $$ SELECT now(), now() WHERE false $$`);
  for (const name of ['fn_vip_entitlement_features', 'fn_vip_entitlement']) {
    const body = installed.match(
      new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\([\\s\\S]*?\\$function\\$;`)
    );
    if (!body) throw new Error(`${name} is not in ${ENTITLEMENT}`);
    query(body[0]);
  }
  file(WEEK_PASS);
}, 120_000);

afterAll(() => {
  if (started) {
    try {
      run('pg_ctl', ['-D', resolve(scratch, 'data'), '-m', 'immediate', 'stop']);
    } catch {
      // best-effort shutdown
    }
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socket) rmSync(socket, { recursive: true, force: true });
});

describe('the week pass', () => {
  it('charges 600 once, lasts seven days, and a refusal records nothing', () => {
    const notices = file('tests/sql/week-pass/assertions.sql');
    expect(notices.match(/NOTICE: {2}ok /g)).toHaveLength(17);
  }, 60_000);

  const newPlayer = (id: string) =>
    query(
      `INSERT INTO public.profiles (id, is_vip, diamonds, diamond_balance) VALUES ('${id}', false, 2000, 2000)`
    );
  const books = (id: string) =>
    query(`SELECT (SELECT diamonds FROM public.profiles WHERE id = '${id}') || '/' ||
      (SELECT count(*) FROM public.diamond_transactions WHERE user_id = '${id}') || '/' ||
      (SELECT count(*) FROM public.premium_feature_access WHERE user_id = '${id}')`);

  it('a week and a day bought at the same moment sell one pass', async () => {
    const id = '00000000-0000-4000-8000-000000000601';
    newPlayer(id);
    const answers = await Promise.all([
      buyHolding(id, 'weekly_unlock_all', '11111111-1111-4111-8111-111111111111', 1),
      buyHolding(id, 'daily_unlock_all', '22222222-2222-4222-8222-222222222222', 1),
    ]);
    expect(answers.filter((a) => a.success === true)).toHaveLength(1);
    expect(answers.filter((a) => a.code === 'PASS_ACTIVE')).toHaveLength(1);
    expect(books(id)).toMatch(/^(1400|1850)\/1\/1$/);
  }, 30_000);

  it('one request sent twice at once is charged once and answered the same', async () => {
    const id = '00000000-0000-4000-8000-000000000602';
    newPlayer(id);
    const request = '33333333-3333-4333-8333-333333333333';
    const [first, second] = await Promise.all([
      buyHolding(id, 'weekly_unlock_all', request, 1),
      buyHolding(id, 'weekly_unlock_all', request, 1),
    ]);
    expect(first.success).toBe(true);
    expect(second).toEqual(first);
    expect(books(id)).toBe('1400/1/1');
  }, 30_000);
});
