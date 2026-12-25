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
/** What production holds when this migration installs, in order. */
const BEFORE = [
  'tests/sql/vip-monthly-allowances/fixture.sql',
  'tests/sql/vip-monthly-allowances/preimage.sql',
  'supabase/migrations/20261223044912_vip_monthly_allowances_have_one_server_source.sql',
  'tests/sql/vip-entitlement/fixture.sql',
  'tests/sql/vip-entitlement/preimage.sql',
  'supabase/migrations/20261223065216_the_first_week_is_free_and_one_function_answers_who_is_vip.sql',
  'tests/sql/non-vip-prices/fixture.sql',
  'tests/sql/non-vip-prices/preimage.sql',
  'supabase/migrations/20261223071430_table_features_cost_more_without_vip.sql',
  'tests/sql/squeeze-price/fixture.sql',
  'tests/sql/premium-pass-purchase/production.sql',
];
const MIGRATION =
  'supabase/migrations/20261224143846_the_all_in_squeeze_is_sold_by_the_session.sql';

/**
 * Owner-approved 2026-12-22: the all-in squeeze is 10 Diamonds a session without VIP. Runs the real
 * migration over the price migration on a private PostgreSQL server, then buys it as every kind of
 * player and reads the debit back.
 */
it('charges 10 once a session without VIP, and never a player who has it', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the squeeze price proof');

  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'squeeze-price-'));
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
    BEFORE.forEach(file);
    file(MIGRATION);
    expect(file('tests/sql/squeeze-price/assertions.sql').match(/NOTICE: {2}ok /g)).toHaveLength(7);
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
