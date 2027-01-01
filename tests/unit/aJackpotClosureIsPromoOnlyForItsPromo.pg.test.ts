import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { postgresBin } from '../helpers/postgresBin';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * Operational alerts 466928 and 466929 (2027-01-01), on real isolated PostgreSQL:
 * the promo bank check counted 158 returned jackpot openings as promo and reported
 * chips nobody was missing. The installed bodies come from the migrations that wrote
 * them, and the migration under test refuses to run over any other body.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const migration = (name: string) => read(`supabase/migrations/${name}`);
const FIX = migration('20270101040856_a_jackpot_closure_is_promo_only_for_its_promo.sql');
const DOOR = migration('20261231085204_an_abandoned_club_closes_itself_after_seven_days.sql');
const installed = (file: string, name: string) => {
  const src = migration(file);
  const from = src.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  const to = src.indexOf('$function$;', from);
  if (from < 0 || to < 0) throw new Error(`${name} is not in ${file}`);
  return src.slice(from, to + '$function$;'.length);
};
const CHECK = installed(
  '20261023123901_the_promo_bank_check_counts_chips_moved_into_promo_from_the_.sql',
  'fn_bbj_promo_bank_check'
);
const FACTS = installed(
  '20261217192351_jackpot_promo_facts_read_closed_hours_once.sql',
  'fn_bbj_promo_facts'
);
const CLUB = '10000000-0000-0000-0000-000000000001';

it('reads a jackpot closure by its promo part, and still reports chips nobody can explain', () => {
  const bin = postgresBin();
  if (!bin) throw new Error('PostgreSQL binaries are required for the jackpot closure regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'jackpot-closure-'));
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
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  const check = () => JSON.parse(one('SELECT public.fn_bbj_promo_bank_check()'));
  const swept = () =>
    Number(one('SELECT swept_all_time FROM public.fn_bbj_promo_facts((SELECT id FROM bbj_pools))'));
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
    sql(`CREATE SCHEMA smarter_private; CREATE SCHEMA auth;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.ca_money_rpc_registry(proname text PRIMARY KEY,status text,notes text);`);
    sql(read('tests/unit/fixtures/heads-up-retirement-estate.sql'));
    sql(`CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role'::text $$;
      CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_club(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE TABLE public.chip_ledger(club_id uuid,category text);
      CREATE TABLE public.unions(id uuid,owner_id uuid);
      CREATE TABLE public.ca_incident_recipients(user_id uuid,scope text,active boolean);
      ALTER TABLE public.clubs ADD created_at timestamptz, ADD is_platform boolean, ADD chip_pool numeric, ADD insurance_balance numeric;
      ALTER TABLE public.wheel_configs ADD host_kind text; ALTER TABLE public.diamond_game_configs ADD host_kind text;
      DELETE FROM public.hand_history; DELETE FROM public.tournament_players; DELETE FROM public.tournament_escrow;
      DELETE FROM public.tournaments WHERE status='COMPLETED';
      DELETE FROM public.chip_transactions; DELETE FROM public.bbj_contributions;
      UPDATE public.clubs SET name='Poker Club 3f4fcf8f', created_at=now()-interval '8 days', chip_treasury=99694.50;
      UPDATE public.club_members SET role='owner', chip_balance=5.50;
      UPDATE public.bbj_pools SET status='active', main_balance=90, backup_balance=3, promo_balance=7;
      INSERT INTO public.chip_ledger VALUES('${CLUB}','mint'),('${CLUB}','club_opening_allocation'),('${CLUB}','wheel_prize');
      CREATE OR REPLACE FUNCTION public.fn_club_retirement_impact(uuid) RETURNS jsonb LANGUAGE sql AS $$
        SELECT jsonb_build_object('wallet_chips', chip_treasury
          + (SELECT COALESCE(sum(chip_balance),0) FROM public.club_members WHERE club_id=$1)
          + (SELECT COALESCE(sum(main_balance+backup_balance+promo_balance),0) FROM public.bbj_pools WHERE club_id=$1)
          + (SELECT COALESCE(sum(balance),0) FROM public.spin_bonus_pools WHERE club_id=$1)) FROM public.clubs WHERE id=$1 $$;`);
    sql(DOOR);
    // What the two promo readers read.
    sql(`ALTER TABLE public.bbj_contributions ADD main_portion numeric, ADD backup_portion numeric,
        ADD promo_portion numeric, ADD created_at timestamptz DEFAULT now();
      CREATE TABLE public.ca_bbj_bucket_moves(from_bank text,to_bank text,amount numeric);
      CREATE TABLE public.union_wallet_transactions(union_id uuid,tx_type text,amount numeric);
      CREATE TABLE public.union_wallets(union_id uuid,promo_wallet numeric);
      CREATE TABLE public.bbj_pool_contribution_hours(pool_id uuid,hour_start timestamptz,promo_total numeric,promo_base numeric);
      CREATE FUNCTION public.fn_bbj_pool_hours_fill(uuid,timestamptz) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION public.fn_is_club_admin_uid(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.sub', true), ''), '${CLUB}')::uuid $$;
      INSERT INTO public.bbj_contributions(pool_id,amount,main_portion,backup_portion,promo_portion)
        SELECT id,20,10,3,7 FROM public.bbj_pools;`);
    sql(CHECK);
    sql(FACTS);
    expect(check()).toMatchObject({ reconciles: true, unexplained: 0, still_held: 7 });

    // A returned welcome opening read as 100 promo chips gone: the false alert.
    sql(`INSERT INTO public.chip_transactions(id,club_id,amount,transaction_type,metadata)
         VALUES(gen_random_uuid(),'${CLUB}',100,'bbj_promo_sweep','{"reason":"welcome_package_reset"}')`);
    expect(check()).toMatchObject({ reconciles: false, unexplained: 100 });
    expect(swept()).toBe(100);

    sql(FIX);
    expect(check()).toMatchObject({ reconciles: true, unexplained: 0, swept_to_club: 0 });
    expect(swept()).toBe(0);
    // Installed bodies are pinned, so a second run refuses instead of patching twice.
    expect(() => sql(FIX)).toThrow();

    // An abandoned club that closes while its jackpot holds promo says so, and it is counted.
    const closed = JSON.parse(one(`SELECT smarter_private.close_abandoned_club('${CLUB}')`));
    expect(closed).toMatchObject({ success: true, chips_retired: 100000 });
    expect(
      JSON.parse(
        one(
          `SELECT metadata FROM chip_transactions WHERE metadata->>'reason'='abandoned_club_closed'`
        )
      )
    ).toMatchObject({ bbj_main: 90, bbj_backup: 3, bbj_promo: 7 });
    expect(check()).toMatchObject({
      reconciles: true,
      unexplained: 0,
      swept_to_club: 7,
      still_held: 0,
    });

    // The alert keeps its teeth: an ordinary sweep, and a closure nobody listed, count in full.
    for (const metadata of ['NULL', `'{}'`, `'{"reason":"a_new_closure"}'`]) {
      sql(`INSERT INTO public.chip_transactions(id,club_id,amount,transaction_type,metadata)
           VALUES(gen_random_uuid(),'${CLUB}',5,'bbj_promo_sweep',${metadata})`);
      expect(check(), metadata).toMatchObject({ reconciles: false, unexplained: 5 });
      sql(`DELETE FROM public.chip_transactions WHERE amount=5`);
    }
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
