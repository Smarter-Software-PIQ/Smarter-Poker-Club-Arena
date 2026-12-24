import { expect, it } from 'vitest';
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

const ROOT = resolve(__dirname, '../..');
const MIGRATION =
  'supabase/migrations/20261223012628_a_plinko_game_sends_one_promo_notice_at_the_end.sql';

/**
 * Owner request, December 22, 2026: "for plinko its one notification for all promo chips at the
 * end, even if they drop the balls one at a time". Runs the real migration over the live bodies it
 * replaces on a private PostgreSQL server, then plays whole games.
 */
it('sends one promo notice per Plinko game at each stage, however the balls are dropped', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the Plinko notice proof');

  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'plinko-notice-'));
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
    file('tests/sql/plinko-one-promo-notice-fixture.sql');
    file('tests/sql/plinko-one-promo-notice-preimage.sql');
    file(MIGRATION);
    expect(file('tests/sql/plinko-one-promo-notice.sql').match(/NOTICE: {2}ok /g)).toHaveLength(17);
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
});

it('keeps the new functions private and the release grant exactly as it was', () => {
  const sql = readFileSync(resolve(ROOT, MIGRATION), 'utf8');
  for (const fn of [
    'fn_ca_promo_plinko_award(uuid)',
    'fn_ca_promo_plinko_grants(uuid)',
    'fn_ca_promo_plinko_notice(uuid,text)',
  ])
    expect(sql).toContain(
      `REVOKE ALL ON FUNCTION public.${fn}\n  FROM PUBLIC, anon, authenticated, service_role;`
    );
  expect(sql).toContain(
    'GRANT EXECUTE ON FUNCTION public.fn_wheel_plinko_release(uuid,uuid,boolean) TO authenticated, service_role;'
  );
  expect(sql).not.toMatch(
    /(?:UPDATE|INSERT INTO|DELETE FROM)\s+public\.(?:ca_promo_play_through_grants|chip_ledger|club_members|union_wallets)/
  );
});
