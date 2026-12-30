import { promisify } from 'node:util';
import { execFile, execFileSync } from 'node:child_process';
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
const SOURCE = readFileSync(
  resolve(ROOT, 'supabase/migrations/20260829_weighted_contributed_rake.sql'),
  'utf8'
);
const ALLOCATOR = SOURCE.match(
  /CREATE OR REPLACE FUNCTION public\.fn_allocate_rake_credits\([\s\S]*?\$function\$;/i
)![0];
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261230173313_cash_rake_proves_each_player_allocation_before_banking.sql'
  ),
  'utf8'
);

const schema = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE clubs(id uuid PRIMARY KEY, name text);
CREATE TABLE tables(id uuid PRIMARY KEY, is_private boolean, union_id uuid);
CREATE TABLE hand_history(id uuid, table_id uuid,hand_number int,created_at timestamptz);
CREATE TABLE rake_records(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), hand_id uuid UNIQUE,table_id uuid,club_id uuid,rake_amount numeric,bbj_contribution numeric,pot_size numeric,num_players integer,player_contributions jsonb,is_tournament boolean,tournament_id uuid,source text,metadata jsonb,rake_method text,returned_uncalled jsonb,created_at timestamptz DEFAULT now());
CREATE TABLE rake_attributions(hand_id uuid,player_id uuid,rake_amount numeric,rake_record_id uuid,table_id uuid,club_id uuid,gross_contribution numeric,returned_uncalled numeric,eligible_contribution numeric,contribution_weight numeric,weighted_rake_credit numeric,bbj_attributed_contribution numeric,rake_method text,PRIMARY KEY(hand_id,player_id));
CREATE TABLE rake_distribution_legs(leg_key uuid,leg text,club_id uuid,union_id uuid,amount numeric,PRIMARY KEY(leg_key,leg));
CREATE TABLE club_table_rake_totals(club_id uuid,table_id uuid,rake_collected numeric,bbj_contribution numeric,hands integer,updated_at timestamptz,PRIMARY KEY(club_id,table_id));
CREATE TABLE club_wallets(club_id uuid PRIMARY KEY,chip_balance numeric);
CREATE TABLE club_wallet_transactions(club_id uuid,type text,amount numeric,balance_after numeric,related_id uuid,reason text);
CREATE TABLE union_wallets(union_id uuid PRIMARY KEY,chip_balance numeric,rake_wallet numeric,total_rake_collected numeric,updated_at timestamptz);
CREATE TABLE union_wallet_transactions(id uuid DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),union_id uuid,club_id uuid,amount numeric,tx_type text,wallet text,direction text,balance_after numeric,notes text);
CREATE TABLE accounting_cash_bank_receipts(rake_record_id uuid PRIMARY KEY,union_id uuid,club_id uuid,union_transaction_id uuid,club_ledger_id uuid,banked_at timestamptz,amount numeric);
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT NULL::uuid$$;
CREATE TABLE chip_ledger(id uuid DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(), performed_by uuid,from_type text,from_entity_id uuid,to_type text,to_entity_id uuid,amount numeric,category text,club_id uuid,table_id uuid,hand_id uuid,tournament_id uuid,description text);
CREATE FUNCTION fn_lock_cash_bank_accounting_week(uuid,uuid,timestamptz) RETURNS void LANGUAGE sql AS $$SELECT$$;
CREATE FUNCTION fn_cash_earning_club(uuid,uuid,uuid,uuid,uuid) RETURNS uuid LANGUAGE sql AS $$SELECT $4$$;
INSERT INTO tables VALUES ('00000000-0000-0000-0000-000000000011',false,gen_random_uuid());
`;
const hand = '00000000-0000-0000-0000-000000000001';
const alice = '00000000-0000-0000-0000-000000000002';
const bob = '00000000-0000-0000-0000-000000000003';
const split = JSON.stringify({ [alice]: 1, [bob]: 2 });
const call = `SELECT applied FROM atomic_distribute_rake('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000012','${hand}',1,0.10,0.02,3,2,'${split}',null,'{}','WEIGHTED_CONTRIBUTED');`;
describe('cash and tournament fee proof on isolated PostgreSQL', () => {
  it('checks concurrent cash deliveries and terminal tournament receipts', async () => {
    const bin = [
      '/opt/homebrew/opt/postgresql@17/bin',
      '/opt/homebrew/bin',
      '/usr/lib/postgresql/17/bin',
      '/usr/lib/postgresql/18/bin',
      '/usr/lib/postgresql/16/bin',
      '/usr/bin',
    ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
    if (!bin) throw new Error('PostgreSQL binaries are required for cash writer proof');

    const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
    mkdirSync(cache, { recursive: true });
    const scratch = mkdtempSync(resolve(cache, 'money-summary-dec29-'));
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
      execSql(schema + ALLOCATOR);
      execSql(MIGRATION);
      const concurrent = () =>
        promisify(execFile)(
          `${bin}/psql`,
          [
            '-q',
            '-X',
            '-v',
            'ON_ERROR_STOP=1',
            '-tA',
            '-c',
            `BEGIN; ${call} SELECT pg_sleep(0.1); COMMIT;`,
          ],
          { env }
        );
      const results = await Promise.all(Array.from({ length: 6 }, concurrent));
      expect(results.map((r) => r.stdout.trim()).sort()).toEqual(['f', 'f', 'f', 'f', 'f', 't']);
      expect(queryOne('SELECT rake_wallet FROM union_wallets')).toBe('0.10');
      expect(queryOne('SELECT hands FROM club_table_rake_totals')).toBe('1');
      expect(
        queryOne(
          'SELECT rake_amount*100::numeric = 3 AND bbj_attributed_contribution*100 = 1 FROM rake_attributions ORDER BY player_id LIMIT 1'
        )
      ).toBe('t');
      expect(() => execSql(call.replace('0.10', '0.11'))).toThrow(
        /cash_rake_retry_source_mismatch/
      );
      expect(() => execSql(call.replace(split, JSON.stringify({ [alice]: 2, [bob]: 1 })))).toThrow(
        /cash_rake_retry_source_mismatch/
      );
      const fresh = call.replace(hand, '00000000-0000-0000-0000-000000000004');
      expect(() => execSql(fresh.replace(split, '{}'))).toThrow(/cash_rake_posting_mismatch/);
      expect(() => execSql(fresh.replace(split, JSON.stringify({ [alice]: 1.001 })))).toThrow(
        /cash_rake_invalid_contributor/
      );
      expect(() =>
        execSql(`BEGIN; UPDATE accounting_cash_bank_receipts SET amount=0.09; ${call} ROLLBACK;`)
      ).toThrow(/cash_rake_bank_link_mismatch/);
      execSql('UPDATE tables SET is_private=true');
      expect(() => execSql(call)).toThrow(/cash_rake_retry_source_mismatch/);
      execSql(fresh);
      expect(queryOne(fresh)).toBe('f');
      expect(queryOne("SELECT count(*) FROM chip_ledger WHERE category='burn'")).toBe('1');
      // Swapping both rake columns together defeats a total and per-row equality check.
      execSql(
        `UPDATE rake_attributions SET rake_amount=.10-rake_amount,weighted_rake_credit=.10-weighted_rake_credit WHERE hand_id<>'${hand}'`
      );
      expect(() => execSql(fresh)).toThrow(/cash_rake_posting_mismatch/);
      execSql('UPDATE tables SET is_private=false');
      execSql(
        `UPDATE rake_attributions SET bbj_attributed_contribution=CASE WHEN player_id='${alice}' THEN 0 ELSE .02 END WHERE hand_id='${hand}'`
      );
      expect(() => execSql(call)).toThrow(/cash_rake_posting_mismatch/);
      execSql(`CREATE FUNCTION lose_row() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.player_id='${bob}' THEN RETURN NULL; END IF; RETURN NEW; END$$;
CREATE TRIGGER lose_row BEFORE INSERT ON rake_attributions FOR EACH ROW EXECUTE FUNCTION lose_row();`);
      expect(() => execSql(call.replace(`'${hand}'`, 'gen_random_uuid()'))).toThrow(
        /cash_rake_posting_mismatch/
      );
      expect(queryOne('SELECT count(*) FROM rake_records')).toBe('2');
      expect(queryOne('SELECT count(*) FROM accounting_cash_bank_receipts')).toBe('2');
      const tournamentMigration = readFileSync(
        resolve(
          ROOT,
          'supabase/migrations/20261230173650_tournament_check_matches_settled_amount_to_every_net_fee.sql'
        ),
        'utf8'
      );
      execSql(`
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
