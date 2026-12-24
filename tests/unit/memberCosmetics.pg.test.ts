import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';
import { AVATAR_AURAS, AVATAR_FRAMES } from '../../src/cosmetics/avatarCosmetics';

/**
 * Each paid VIP month keeps a cosmetic, and 3, 6 and 12 keep a frame (2026-12-24).
 *
 * Installs the real migration on a private PostgreSQL server over production's
 * own ownership check, then pays months: once, twice, thirteen times, with art
 * already owned, with none left, with a fault, and after VIP has ended.
 */
const ROOT = resolve(__dirname, '../..');
const FIXTURES = 'tests/sql/member-cosmetics';
const MIGRATION =
  'supabase/migrations/20261224144437_each_paid_vip_month_keeps_a_cosmetic_and_loyalty_frames.sql';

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

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL binaries are required for the member cosmetics proof');
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(resolve(cache, 'member-cosmetics-'));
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

describe('member cosmetics', () => {
  it('are given once a paid month, kept after VIP ends, and never cost a payment', () => {
    const notices = file(`${FIXTURES}/assertions.sql`);
    expect(notices.match(/NOTICE: {2}ok /g)).toHaveLength(15);
  }, 60_000);

  it('are drawn by the client: every token in the schedule is a known VIP cosmetic', () => {
    const known = new Map(
      [...AVATAR_FRAMES, ...AVATAR_AURAS].map((c) => [c.unlockToken, c.tier] as const)
    );
    const tokens = query('SELECT unlock_token FROM public.fn_vip_member_cosmetics()').split('\n');
    expect(new Set(tokens).size).toBe(13);
    for (const token of tokens) expect(known.get(token), token).toBe('vip');
  });
});
