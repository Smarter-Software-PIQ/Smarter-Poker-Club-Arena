import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
 * A premium pass is bought in one server transaction (2026-12-23).
 *
 * Runs the real migration over production's own deduct_diamonds, journal
 * classifier and register reader on a private PostgreSQL server, then buys
 * passes: once, twice with one request id, with too few Diamonds, on top of an
 * active pass, as a VIP, and from two connections at the same moment.
 */
const ROOT = resolve(__dirname, '../..');
const FIXTURES = 'tests/sql/premium-pass-purchase';
const MIGRATION =
  'supabase/migrations/20261223063806_a_premium_day_pass_is_bought_in_one_server_transaction.sql';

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
  if (!bin) throw new Error('PostgreSQL binaries are required for the premium pass proof');
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(resolve(cache, 'premium-pass-'));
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
  file(MIGRATION);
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

describe('fn_purchase_premium_pass', () => {
  it('sells, replays and refuses as the rules say', () => {
    const notices = file(`${FIXTURES}/assertions.sql`);
    expect(notices.match(/NOTICE: {2}ok /g)).toHaveLength(26);
  }, 60_000);

  const newPlayer = (id: string) =>
    query(
      `INSERT INTO public.profiles (id, is_vip, diamonds, diamond_balance) VALUES ('${id}', false, 100, 100)`
    );
  const books = (id: string) =>
    query(`SELECT (SELECT diamonds FROM public.profiles WHERE id = '${id}') || '/' ||
      (SELECT count(*) FROM public.diamond_transactions WHERE user_id = '${id}') || '/' ||
      (SELECT count(*) FROM public.premium_feature_access WHERE user_id = '${id}')`);

  it('two different requests at once sell one pass', async () => {
    const id = '00000000-0000-4000-8000-000000000201';
    newPlayer(id);
    const answers = await Promise.all([
      buyHolding(id, 'lives', '11111111-1111-4111-8111-111111111111', 1),
      buyHolding(id, 'lives', '22222222-2222-4222-8222-222222222222', 1),
    ]);
    expect(answers.filter((a) => a.success === true)).toHaveLength(1);
    expect(answers.filter((a) => a.code === 'PASS_ACTIVE')).toHaveLength(1);
    expect(books(id)).toBe('75/1/1');
  }, 30_000);

  it('one request sent twice at once is charged once and answered the same', async () => {
    const id = '00000000-0000-4000-8000-000000000202';
    newPlayer(id);
    const request = '33333333-3333-4333-8333-333333333333';
    const [first, second] = await Promise.all([
      buyHolding(id, 'lives', request, 1),
      buyHolding(id, 'lives', request, 1),
    ]);
    expect(first.success).toBe(true);
    expect(second).toEqual(first);
    expect(books(id)).toBe('75/1/1');
  }, 30_000);

  it('a player who becomes a VIP while the debit waits is not charged', async () => {
    const id = '00000000-0000-4000-8000-000000000203';
    newPlayer(id);
    const membership = spawn(`${bin}/psql`, ['-X', '-q', '-v', 'ON_ERROR_STOP=1'], {
      cwd: scratch,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const committed = new Promise((done) => membership.on('close', done));
    const holding = new Promise((done) => membership.stdout.once('data', done));
    membership.stdin.end(`
      BEGIN;
      UPDATE public.profiles SET is_vip = true, vip_expires_at = now() + interval '30 days' WHERE id = '${id}';
      SELECT 'holding';
      SELECT pg_sleep(1.5);
      COMMIT;
    `);
    await holding;
    const request = '44444444-4444-4444-8444-444444444444';
    await expect(buyHolding(id, 'lives', request, 0)).rejects.toThrow(/became a VIP/);
    await committed;
    expect(books(id)).toBe('100/0/0');
    expect(await buyHolding(id, 'lives', request, 0)).toMatchObject({ code: 'VIP_INCLUDED' });
  }, 30_000);

  it('asks fn_vip_entitlement once it is installed, before any debit', async () => {
    // The signature of migration 20261223065216, answering what the test says.
    query(`CREATE TABLE public.fixture_entitlement (user_id uuid PRIMARY KEY, state text);
      CREATE FUNCTION public.fn_vip_entitlement(p_user_id uuid, p_at timestamptz DEFAULT now())
       RETURNS TABLE(state text, is_vip boolean, starts_at timestamptz, ends_at timestamptz,
                     features jsonb, allowances jsonb, meter_source text, meter_key text,
                     metered_from timestamptz, pass_ends_at timestamptz)
       LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
        SELECT f.state, false, null::timestamptz, null::timestamptz, null::jsonb, null::jsonb,
               null::text, null::text, null::timestamptz, null::timestamptz
          FROM public.fixture_entitlement f WHERE f.user_id = p_user_id $$`);
    const cases = [
      ['trial', 'FREE_WEEK_ACTIVE'],
      ['vip', 'VIP_INCLUDED'],
      ['lifetime', 'VIP_INCLUDED'],
      ['none', undefined],
    ] as const;
    for (const [n, [state, code]] of cases.entries()) {
      const id = `00000000-0000-4000-8000-00000000030${n}`;
      newPlayer(id);
      query(`INSERT INTO public.fixture_entitlement VALUES ('${id}', '${state}')`);
      const answer = await buyHolding(id, 'lives', `5555555${n}-5555-4555-8555-555555555555`, 0);
      expect(answer.code, state).toBe(code);
      expect(answer.success, state).toBe(code === undefined);
      expect(books(id), state).toBe(code ? '100/0/0' : '75/1/1');
    }
  }, 30_000);
});
