import { expect, it } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * A PAID JACKPOT SHARE CLOSES ITS ALERT (2026-12-25), on real isolated PostgreSQL.
 *
 * The 35.42 chips an alert said a player was owed on 2026-12-03 were paid 39
 * minutes later, and the alert stood for three weeks. The resolver installed in
 * production is loaded from its captured image, run once (it closes nothing),
 * then the migration is installed and the same rows are judged again.
 */
const FIX = 'tests/unit/fixtures/paid-jackpot-share';
const root = resolve(__dirname, '../..');
const MIGRATIONS = resolve(root, 'supabase/migrations');
const migration = readdirSync(MIGRATIONS).find((f) =>
  f.endsWith('_a_paid_jackpot_share_closes_its_alert.sql')
)!;

it('closes a parked-share alert only when every share it names was paid, and an echo only on proof', () => {
  const bin = [
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the paid jackpot share proof');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const serverUser = 'nobody';
  const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'paid-jackpot-share-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const log = resolve(scratch, 'postgres.log');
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
  const run = (cmd: string, args: string[], input?: string) => {
    const wrapped = asRoot && (cmd === 'initdb' || cmd === 'pg_ctl');
    return execFileSync(
      wrapped ? 'runuser' : `${bin}/${cmd}`,
      wrapped ? ['-u', serverUser, '--', `${bin}/${cmd}`, ...args] : args,
      {
        cwd: wrapped ? scratch : root,
        env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  const fixture = (name: string) => readFileSync(resolve(root, FIX, name), 'utf8');
  const judge = (apply: boolean) =>
    JSON.parse(one(`SELECT smarter_private.financial_alerts_proven_over(${apply}, 50)`));

  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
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
    sql(fixture('stub.sql'));
    sql(fixture('seed.sql'));
    sql(`${fixture('installed-financial-alerts-proven-over.sql')};`);

    // Before: the paid share and the disposed hand's echo both stay open.
    expect(judge(false)).toMatchObject({ proven_over: 0, echoes_closed: 0 });

    sql(readFileSync(resolve(MIGRATIONS, migration), 'utf8'));

    // Every other seeded row stays open: an unpaid share, a recipient row of
    // another amount, an empty or malformed list, a hand that was dealt or
    // committed, an open parent and an unrelated alert closed by hand.
    const after = judge(true);
    expect(after.proven_ids).toEqual([
      'a0000000-0000-4000-8000-000000000001',
      'a0000000-0000-4000-8000-000000000006',
    ]);
    expect(after.echo_ids).toEqual(['c0000000-0000-4000-8000-000000000001']);
    expect(after).toMatchObject({ proven_over: 2, echoes_closed: 1 });
    expect(
      one(`SELECT count(*) FROM public.financial_alerts
            WHERE context ? 'proven_over_v1' AND resolved AND resolution LIKE 'verified: %'`)
    ).toBe('3');
    expect(judge(true)).toMatchObject({ proven_over: 0, echoes_closed: 0 });

    // The share that was still owed closes when it is paid, and not before.
    sql(`UPDATE public.bbj_unclaimed_shares SET paid_at = now() WHERE paid_at IS NULL;`);
    expect(judge(true).proven_ids).toEqual([]);
    sql(`INSERT INTO public.bbj_payout_recipients VALUES
      ('10000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000002',35.42);`);
    expect(judge(true).proven_ids).toEqual([
      'a0000000-0000-4000-8000-000000000002',
      'a0000000-0000-4000-8000-000000000007',
    ]);
    expect(
      one(`SELECT has_function_privilege('service_role',
        'smarter_private.financial_alerts_proven_over(boolean,integer)', 'EXECUTE')`)
    ).toBe('f');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
