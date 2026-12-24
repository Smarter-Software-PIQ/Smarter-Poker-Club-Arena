import { expect, it } from 'vitest';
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

const ROOT = resolve(__dirname, '../..');
const MIGRATION =
  'supabase/migrations/20261223044912_vip_monthly_allowances_have_one_server_source.sql';

/**
 * Owner ruling, December 22, 2026: a monthly VIP gets 500 rabbit hunts and 200 time banks (4,000
 * seconds) a month; throwables stay 500; Lifetime stays unlimited; a non-VIP pays as before.
 *
 * Runs the real migration over the seven bodies production held (its pre-image check refuses any
 * other), on a private PostgreSQL server, then meters each allowance at its edge: the last free
 * use is free, the next one is charged, and the month's use recorded under the old allowance is
 * kept. The migration's own probes and post-image check run here too.
 */
it('meters 500 rabbit hunts, 4000 time bank seconds and 500 throwables from the one source', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the VIP allowance proof');

  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'vip-allowances-'));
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
    file(MIGRATION);
    expect(
      file('tests/sql/vip-monthly-allowances/assertions.sql').match(/NOTICE: {2}ok /g)
    ).toHaveLength(16);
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
