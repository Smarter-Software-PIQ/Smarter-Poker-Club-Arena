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
 * A FAVORITE REMINDER REACHES THE BELL AND OBEYS THE PLAYER'S OPTIONS (owner
 * order, Dan, 2026-12-31), on real isolated PostgreSQL: both migrations as
 * shipped, in order. The cases are SQL
 * (fixtures/favorite-reminder-options-cases.sql); each raises
 * `CASE FAILED: <what>` when it does not hold.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const STEPS = [
  'tests/unit/fixtures/favorite-tournament-reminders-estate.sql',
  'supabase/migrations/20261231184727_a_favorited_tournament_pushes_three_minutes_before_it_starts.sql',
  'tests/unit/fixtures/favorite-reminder-options-estate.sql',
  'supabase/migrations/20261231213144_the_favorite_reminder_reaches_the_bell_and_obeys_the_players.sql',
].map(read);
// The type map is its own migration and refuses any map but the one it was
// written against, so install that one first: the body of 20261231210611.
const PRIOR_MAP = read(
  'supabase/migrations/20261231210611_the_bell_knows_the_invoice_payment_notices.sql'
);
const priorStart = PRIOR_MAP.indexOf(
  'CREATE OR REPLACE FUNCTION public.fn_notification_type_pref_key('
);
const priorEnd = PRIOR_MAP.indexOf('$function$;', priorStart);
if (priorStart < 0 || priorEnd < 0) throw new Error('the prior type map was not found');
STEPS.push(
  PRIOR_MAP.slice(priorStart, priorEnd + '$function$;'.length),
  read('supabase/migrations/20261231222015_the_bell_knows_the_favorite_tournament_reminders.sql')
);
const CASES = read('tests/unit/fixtures/favorite-reminder-options-cases.sql');

it('writes the bell row, keeps the player options, skips Not Today and tells of a change once', () => {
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
  const scratch = mkdtempSync(resolve(cache, 'favorite-bell-'));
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
    for (const step of STEPS) sql(step);
    expect(sql(CASES).trim().split('\n').pop()).toBe('ALL CASES PASS');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
