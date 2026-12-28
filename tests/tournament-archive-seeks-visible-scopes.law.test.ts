import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

it('seeks only visible tournament histories before taking the latest 100', () => {
  const bin = [
    process.env.PG_BIN,
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/bin',
  ].find((d) => d && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${d}/${n}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the archive regression');
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
  const dir = mkdtempSync(join(tmpdir(), 'ca-archive-'));
  const socket = scratchPostgresSocket();
  const log = join(dir, 'pg.log');
  const data = join(dir, 'd');
  const run = (name: string, args: string[]) =>
    execFileSync(join(bin, name), args, { env, stdio: 'pipe' });
  try {
    run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--no-sync']);
    showServerLogWhenStartFails(log, () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        log,
        '-w',
        '-o',
        `${scratchPostgresListenOptions(socket)} -c fsync=off`,
        'start',
      ])
    );
    try {
      run('psql', [
        '-X',
        '-v',
        'ON_ERROR_STOP=1',
        '-h',
        socket,
        '-p',
        SCRATCH_POSTGRES_PORT,
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-v',
        'migration=supabase/migrations/20261227232029_tournament_archive_reads_visible_scopes.sql',
        '-v',
        'filters=supabase/migrations/20261228111721_tournament_archive_filtered_index_seeks.sql',
        '-f',
        'tests/fixtures/tournament-archive-scope.sql',
      ]);
    } finally {
      run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
    }
  } finally {
    for (const path of [dir, socket]) rmSync(path, { recursive: true, force: true });
  }
}, 120_000);
