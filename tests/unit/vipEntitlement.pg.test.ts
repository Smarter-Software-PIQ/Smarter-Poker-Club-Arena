import { expect, it } from 'vitest';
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

const ROOT = resolve(__dirname, '../..');
const ALLOWANCES =
  'supabase/migrations/20261223044912_vip_monthly_allowances_have_one_server_source.sql';
const MIGRATION =
  'supabase/migrations/20261223065216_the_first_week_is_free_and_one_function_answers_who_is_vip.sql';

/**
 * Owner ruling, December 22, 2026: a new player gets the first week of VIP features free, from
 * their first seat, once a person, never after VIP; a pass opens the same features for a day.
 *
 * Installs the two real migrations in their order over the bodies production held, on a private
 * PostgreSQL server, then asks the one entitlement answer and every function that reads it. The
 * second half opens real connections: two accounts of one person, one last free rabbit hunt asked
 * for twice, and a seat taken while the trial table is held locked by somebody else.
 */
it('answers who is VIP, on the free week or on a pass from one place, and the seat never waits for it', async () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the VIP entitlement proof');

  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'vip-entitlement-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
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
    return out.stderr ?? '';
  };
  const file = (path: string) =>
    run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', resolve(ROOT, path)]);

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
    file('tests/sql/vip-monthly-allowances/fixture.sql');
    file('tests/sql/vip-monthly-allowances/preimage.sql');
    file(ALLOWANCES);
    file('tests/sql/vip-entitlement/fixture.sql');
    file('tests/sql/vip-entitlement/preimage.sql');
    file(MIGRATION);
    expect(file('tests/sql/vip-entitlement/assertions.sql').match(/NOTICE: {2}ok /g)).toHaveLength(
      24
    );

    /** One connection of its own; resolves with what it printed and how long it took. */
    const session = (sql: string) =>
      new Promise<{ out: string; ms: number }>((done, fail) => {
        const began = Date.now();
        const child = spawn(
          `${bin}/psql`,
          ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql],
          { cwd: scratch, env, stdio: ['ignore', 'pipe', 'pipe'] }
        );
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        child.on('close', (code) =>
          code === 0 ? done({ out: out.trim(), ms: Date.now() - began }) : fail(new Error(err))
        );
      });
    const until = async (sql: string) => {
      for (let i = 0; i < 100; i += 1) {
        if ((await session(sql)).out === 't') return;
        await new Promise((next) => setTimeout(next, 50));
      }
      throw new Error(`never became true: ${sql}`);
    };
    const id = (n: number) => `aaaaaaaa-0000-0000-0000-${String(n).padStart(12, '0')}`;
    const engine = `SET request.jwt.claim.role = 'service_role';`;

    // Two accounts of one person: the second does not wait for the first, and does not get a week.
    const first = session(
      `BEGIN; SELECT public.fn_vip_trial_record('${id(50)}'); SELECT pg_sleep(3); COMMIT;`
    );
    await until(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted)`);
    const second = await session(`SELECT public.fn_vip_trial_record('${id(51)}')`);
    expect(second.out).toBe('f');
    // A seat for the same player, while their week is being written by somebody else.
    const seat = await session(
      `INSERT INTO public.table_seats (table_id, user_id) VALUES (gen_random_uuid(), '${id(50)}') RETURNING 'seated'`
    );
    expect(seat.out).toBe('seated');
    await until(`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted)`);
    expect((await first).out).toContain('t');
    expect(
      (
        await session(
          `SELECT count(*) || ' ' || (SELECT status FROM public.fn_vip_trial_window('${id(51)}')) FROM public.vip_trials WHERE user_id IN ('${id(50)}', '${id(51)}')`
        )
      ).out
    ).toBe('1 person_had_trial');

    // One free rabbit hunt left, asked for twice at once: one free, one charged.
    const hunt = () =>
      session(
        `${engine} SELECT public.fn_consume_rabbit_hunt_v2('${id(52)}', gen_random_uuid())->>'source'`
      );
    const hunts = await Promise.all([hunt(), hunt()]);
    expect(hunts.map((h) => h.out).sort()).toEqual(['diamonds', 'vip_trial']);

    // The trial tables locked outright: the seat is taken while the lock is held.
    const holder = session(
      `BEGIN; LOCK TABLE public.vip_trials, public.vip_trial_identities IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(3); COMMIT;`
    );
    const held = `SELECT EXISTS (SELECT 1 FROM pg_locks WHERE relation = 'public.vip_trials'::regclass AND mode = 'AccessExclusiveLock' AND granted)`;
    await until(held);
    const seated = await session(
      `INSERT INTO public.table_seats (table_id, user_id) VALUES (gen_random_uuid(), '${id(52)}') RETURNING 'seated'`
    );
    expect(seated.out).toBe('seated');
    // The recorder gives up by itself instead of waiting for the holder.
    const gaveUp = await session(`SELECT public.fn_vip_trial_record('${id(52)}')`);
    expect(gaveUp.out).toBe('f');
    expect((await session(held)).out, 'the lock was still held when both answered').toBe('t');
    await holder;
  } finally {
    if (started) {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      } catch {
        // best-effort shutdown
      }
    }
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
