import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
 * A FAVORITED TOURNAMENT PUSHES THREE MINUTES BEFORE IT STARTS (owner order,
 * Dan, 2026-12-31), on real isolated PostgreSQL: the migration as shipped, over
 * the smallest estate its functions read. The cases are SQL
 * (fixtures/favorite-tournament-reminders-cases.sql) and each one raises
 * `CASE FAILED: <what>` when it does not hold, so a failure names the rule.
 * Removing any one of the membership, multi-day, device, active-star,
 * grouping, duplicate 2 minute and retention rules from the migration was
 * tried on 2026-12-31 and each turned a case red.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const ESTATE = read('tests/unit/fixtures/favorite-tournament-reminders-estate.sql');
const MIGRATION = read(
  'supabase/migrations/20261231184727_a_favorited_tournament_pushes_three_minutes_before_it_starts.sql'
);
const CASES = read('tests/unit/fixtures/favorite-tournament-reminders-cases.sql');

it('tells every player who starred a tournament, once, three minutes before it starts', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin)
    throw new Error('PostgreSQL binaries are required for the favorite reminder regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'favorite-reminder-'));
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
  const sql = (text: string) => run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'postgres.log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    sql(ESTATE);
    sql(MIGRATION);
    // A failed case stops psql with its own sentence; the last line is the verdict.
    expect(sql(CASES).trim().split('\n').pop()).toBe('ALL CASES PASS');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
