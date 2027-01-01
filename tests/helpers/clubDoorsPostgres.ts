import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { postgresBin } from './postgresBin';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './scratchPostgres';

interface ScratchPostgres {
  /** Run a script; any error fails it. */
  sql: (text: string) => void;
  /** One unaligned answer. */
  one: (text: string) => string;
}

/** A throwaway PostgreSQL of its own, stopped and removed when the work is done. */
export function withScratchPostgres(name: string, work: (db: ScratchPostgres) => void): void {
  const bin = postgresBin();
  if (!bin) throw new Error('PostgreSQL binaries are required for this regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(__dirname, '../../node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, name));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const log = resolve(scratch, 'postgres.log');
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
  const run = (tool: string, args: string[], input?: string) => {
    const drop = asRoot && tool !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${tool}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${tool}`, ...args] : args,
      { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    );
  };
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    showServerLogWhenStartFails(log, () =>
      run('pg_ctl', [
        ...['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socket), '-w', 'start'],
      ])
    );
    started = true;
    work({
      sql: (text) => void run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text),
      one: (text) => run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim(),
    });
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}
