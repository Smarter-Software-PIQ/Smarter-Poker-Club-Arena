import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * A VIP-only event asks the one entitlement answer (2026-12-24).
 *
 * Installs the migration over production's own four entry doors on a private
 * PostgreSQL server, with the real fn_vip_entitlement body answering, and knocks
 * on three of them as seven kinds of player.
 */
const ROOT = resolve(__dirname, '../..');
const FIXTURES = 'tests/sql/vip-only-events';
const ENTITLEMENT =
  'supabase/migrations/20261223065216_the_first_week_is_free_and_one_function_answers_who_is_vip.sql';
const MIGRATION =
  'supabase/migrations/20261224145115_a_vip_only_event_asks_the_one_entitlement_answer.sql';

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
  if (!bin) throw new Error('PostgreSQL binaries are required for the VIP-only event proof');
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  scratch = mkdtempSync(resolve(cache, 'vip-only-'));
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
  const installed = readFileSync(resolve(ROOT, ENTITLEMENT), 'utf8');
  for (const name of ['fn_vip_entitlement_features', 'fn_vip_entitlement']) {
    const body = installed.match(
      new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\([\\s\\S]*?\\$function\\$;`)
    );
    if (!body) throw new Error(`${name} is not in ${ENTITLEMENT}`);
    query(body[0]);
  }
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

describe('a VIP-only event', () => {
  it('admits members at every door, and the weekly freeroll waits switched off', () => {
    const notices = file(`${FIXTURES}/assertions.sql`);
    expect(notices.match(/NOTICE: {2}ok /g)).toHaveLength(6);
  }, 60_000);
});
