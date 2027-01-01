import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = resolve(__dirname, '../..');
const alice = '00000000-0000-0000-0000-000000000002';
const bob = '00000000-0000-0000-0000-000000000003';
describe('tournament fee proof on isolated PostgreSQL', () => {
  it('checks terminal tournament receipts against net fees and original totals', () => {
    const bin = [
      '/opt/homebrew/opt/postgresql@17/bin',
      '/opt/homebrew/bin',
      '/usr/lib/postgresql/17/bin',
      '/usr/lib/postgresql/18/bin',
      '/usr/lib/postgresql/16/bin',
      '/usr/bin',
    ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
    if (!bin) throw new Error('PostgreSQL binaries are required for tournament detector proof');

    const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
    mkdirSync(cache, { recursive: true });
    const scratch = mkdtempSync(resolve(cache, 'terminal-tournament-fee-'));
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
        drop ? 'su' : `${bin}/${cmd}`,
        drop
          ? [
              '-s',
              '/bin/sh',
              'nobody',
              '-c',
              `"${bin}/${cmd}" ${args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ')}`,
            ]
          : args,
        { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
      );
    };
    const execSql = (q: string) => run('psql', ['-q', '-X', '-v', 'ON_ERROR_STOP=1'], q);
    const queryOne = (q: string) =>
      run('psql', ['-q', '-X', '-v', 'ON_ERROR_STOP=1', '-tA'], q).trim();

    let started = false;
    try {
      run('initdb', ['-D', data, '--auth=trust', '--encoding=UTF8', '--locale=C']);
      const log = resolve(scratch, 'pg.log');
      showServerLogWhenStartFails(log, () =>
        run('pg_ctl', ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socket), 'start'])
      );
      started = true;
      const tournamentMigration = readFileSync(
        resolve(
          ROOT,
          'supabase/migrations/20261230173650_tournament_check_matches_settled_amount_to_every_net_fee.sql'
        ),
        'utf8'
      );
      execSql(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE rake_records(tournament_id uuid,rake_amount numeric,is_tournament boolean);
CREATE TABLE tournaments(id uuid PRIMARY KEY, total_rake numeric,status text,ended_at timestamptz DEFAULT now()-interval '2 hours');
CREATE TABLE tournament_rake_settlements(tournament_id uuid PRIMARY KEY, amount numeric, settled_at timestamptz DEFAULT now());
CREATE TABLE tournament_cancellation_receipts(tournament_id uuid,total_rake_before numeric,total_rake_after numeric,fees_reversed numeric);
CREATE TABLE accounting_tournament_fee_recognitions(tournament_id uuid,net_rake numeric,status text);
CREATE TABLE financial_alerts(severity text,source text,message text,context jsonb,resolved boolean);
CREATE FUNCTION fn_poker_diamond_tournament(uuid) RETURNS boolean LANGUAGE sql AS $$SELECT $1='00000000-0000-0000-0000-000000000008'$$;
CREATE FUNCTION fn_accounting_tournament_terminal_fee_receipt(uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT '{"bank_receipt_kind":"none"}'::jsonb$$;
INSERT INTO tournaments(id,total_rake,status)
SELECT ('00000000-0000-0000-0000-00000000000'||n)::uuid, CASE WHEN n=7 THEN 0 ELSE 1 END, CASE WHEN n=7 THEN 'CANCELLED' ELSE 'COMPLETED' END FROM generate_series(1,8) n;
INSERT INTO rake_records(tournament_id,rake_amount,is_tournament) SELECT id,1,true FROM tournaments WHERE right(id::text,1) NOT IN ('6','8');
INSERT INTO rake_records(tournament_id,rake_amount,is_tournament) SELECT id,-1,true FROM tournaments WHERE total_rake=0;
INSERT INTO tournament_rake_settlements(tournament_id,amount) SELECT id,total_rake FROM tournaments WHERE total_rake>0;
INSERT INTO tournament_cancellation_receipts SELECT id,1,0,1 FROM tournaments WHERE total_rake=0;
INSERT INTO accounting_tournament_fee_recognitions SELECT id,0,'cancelled' FROM tournaments WHERE total_rake=0;
`);
      execSql(tournamentMigration);
      const audit = () => JSON.parse(queryOne('SELECT fn_tournament_rake_settlement_check();'));
      expect(audit()).toMatchObject({
        missing_count: 1,
        receipt_mismatch_count: 1,
        verdict: 'rake_settlement_mismatch',
      });
      execSql(
        `INSERT INTO rake_records(tournament_id,rake_amount,is_tournament) SELECT id,1,true FROM tournaments WHERE right(id::text,1)='6';`
      );
      expect(audit()).toMatchObject({ missing_count: 0, verdict: 'pass' });
      execSql(
        `UPDATE tournament_rake_settlements SET amount=CASE WHEN tournament_id='${alice}' THEN 1.01 ELSE 0.99 END WHERE tournament_id IN ('${alice}','${bob}');`
      );
      expect(audit()).toMatchObject({
        missing_count: 2,
        receipt_mismatch_count: 2,
        rake_unpaid: 0.01,
        rake_excess: 0.01,
      });
      execSql(
        `UPDATE tournament_rake_settlements SET amount=1; DELETE FROM tournament_rake_settlements WHERE tournament_id='${alice}';`
      );
      expect(audit()).toMatchObject({
        missing_count: 1,
        receipt_mismatch_count: 0,
        rake_unpaid: 1,
        verdict: 'rake_never_settled',
      });
    } finally {
      if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      rmSync(scratch, { recursive: true, force: true });
      rmSync(socket, { recursive: true, force: true });
    }
  }, 90000);
});
