import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const migration = resolve(
  __dirname,
  '../../supabase/migrations/20261216160236_scope_mtt_artwork_to_tournament_and_schedule.sql'
);
const script = resolve(__dirname, '../sql/mtt-artwork.psql');

it('uses the engine schedule format allowlist without admitting fixed boards', () => {
  const source = readFileSync(
    resolve(__dirname, '../../server/src/tournament/tournamentEntryCapacity.ts'),
    'utf8'
  );
  const engine = source.split('const MTT_TYPES = new Set([')[1].split(']);')[0];
  const sql = readFileSync(migration, 'utf8')
    .split('CREATE FUNCTION smarter_private.mtt_schedule_artwork_allowed')[1]
    .split(' IN (')[1]
    .split(')')[0];
  const labels = (raw: string) => [...raw.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
  expect(labels(sql)).toEqual(labels(engine));
});

it('installs the exact migration and proves financial isolation, permissions, version rollback and lifecycle locks', () => {
  const bin = [
    process.env.PG_BIN,
    process.env.PG17_BINDIR,
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((file) => existsSync(join(dir, file))));
  if (!bin) throw new Error('PostgreSQL is required to test MTT artwork.');
  const socket = scratchPostgresSocket();
  const data = join(socket, 'data');
  const log = join(socket, 'postgres.log');
  const env = {
    ...process.env,
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGHOSTADDR: '',
    PGSERVICE: undefined,
    PGDATABASE: 'postgres',
    PGUSER: 'mtt_test',
    PGOPTIONS: '-c plpgsql.check_asserts=on',
  };
  const run = (cmd: string, args: string[]) => {
    const asRoot = process.getuid?.() === 0 && cmd !== 'psql';
    return execFileSync(
      asRoot ? 'runuser' : join(bin, cmd),
      asRoot ? ['-u', 'nobody', '--', join(bin, cmd), ...args] : args,
      { cwd: socket, env, encoding: 'utf8', stdio: 'pipe' }
    );
  };
  let started = false;
  try {
    run('initdb', ['-D', data, '-U', 'mtt_test', '-E', 'UTF8', '--no-locale', '-A', 'trust']);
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
    const options = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
    run('psql', [...options, '-f', script]);
    run('psql', [...options, '-f', resolve(__dirname, '../sql/mtt-branding-policy.psql')]);
    run('psql', [...options, '-f', resolve(__dirname, '../sql/mtt-week.psql')]);
    const sources = [
      resolve(
        __dirname,
        '../../supabase/migrations/20261216175850_duplicate_reviewed_mtt_weekly_schedules_as_paused_copies.sql'
      ),
      resolve(
        __dirname,
        '../../supabase/migrations/20261216175525_lock_scoped_mtt_branding_defaults.sql'
      ),
      migration,
      resolve(
        __dirname,
        '../../supabase/migrations/20261216174519_scoped_mtt_private_entry_access.sql'
      ),
    ];
    const proofs = [
      ...sources
        .map((path) => readFileSync(path, 'utf8'))
        .join('\n')
        .matchAll(/^-- @live-proof: (.+)$/gm),
    ];
    expect(proofs.length).toBeGreaterThan(0);
    for (const [, proof] of proofs)
      expect(run('psql', [...options, '-c', 'SELECT ' + proof]).trim()).toBe('t');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
    rmSync(socket, { recursive: true, force: true });
  }
}, 60000);
