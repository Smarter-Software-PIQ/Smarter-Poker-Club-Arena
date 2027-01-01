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
 * Operational alert 467003 (2027-01-01), on real isolated PostgreSQL: the promo runway
 * read went back to the ledger for every leg, and the critical pager timed out. The new
 * read answers exactly as the old one did, and takes the week from the index alone.
 */
const ROOT = resolve(__dirname, '../..');
const migration = (name: string) =>
  readFileSync(resolve(ROOT, 'supabase/migrations', name), 'utf8');
const BEFORE = migration(
  '20261231092424_a_one_time_promo_return_is_not_counted_as_weekly_income.sql'
);
const FIX = migration(
  '20270101042503_the_critical_pager_reads_its_promo_runway_from_the_index.sql'
);
const INDEX = migration('20261107203405_the_critical_pager_scan_reads_promo_runway_by_index.sql');
const watch = (sql: string) => {
  const from = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_sp_midway_free_buy_watch(');
  return sql.slice(from, sql.indexOf('$function$;', from) + '$function$;'.length);
};
const UNION = 'fade0000-0000-0000-0000-000000000001';
const WALLET = '059bb325-6eeb-4bbd-957d-3a82e755bb0c';
const PW = "'union_wallets.promo_wallet'";

it('answers as before and reads the week from the index alone', () => {
  const bin = postgresBin();
  if (!bin) throw new Error('PostgreSQL binaries are required for the promo runway regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'promo-runway-'));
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
    run('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  const NOW = "'2027-01-01T04:25:00Z'::timestamptz";
  const runway = () =>
    JSON.parse(one(`SELECT public.fn_sp_midway_free_buy_watch(${NOW})`))[0].detail;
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
    sql(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE public.chip_ledger(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), amount numeric, category text,
        from_label text, to_label text, from_type text, to_type text, from_entity_id uuid, to_entity_id uuid,
        status text DEFAULT 'posted', idempotency_key text, created_at timestamptz);
      CREATE INDEX idx_chip_ledger_to_entity_created ON public.chip_ledger(to_entity_id, created_at DESC);
      CREATE TABLE public.union_wallets(id uuid, union_id uuid, promo_wallet numeric);
      INSERT INTO public.union_wallets VALUES('${WALLET}','${UNION}',500);
      CREATE TABLE public.ca_promo_principal_return_receipts(id uuid PRIMARY KEY, ledger_id uuid UNIQUE, grant_id uuid,
        amount numeric, funded_from_type text, funded_from_id uuid);
      CREATE TABLE public.ca_promo_play_through_grants(id uuid PRIMARY KEY, source_ledger_id uuid, funded_from_type text, funded_from_id uuid);
      CREATE TABLE public.tournament_schedules(name text, config jsonb, time_zone text, days_of_week int[], start_times_utc text[], union_id uuid, active boolean);
      CREATE TABLE public.tournaments(id uuid, name text, union_id uuid, start_time timestamptz, status text, guaranteed_prize numeric,
        add_on_available boolean, is_rebuy boolean, rebuy_cost numeric, buy_in_fee numeric, created_at timestamptz);
      CREATE TABLE public.tournament_players(tournament_id uuid);
      CREATE FUNCTION public.fn_ca_midway_free_buy_format(uuid) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
      CREATE FUNCTION public.fn_ca_midway_free_buy_format_key(text) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;`);
    sql(
      INDEX.slice(INDEX.indexOf('CREATE INDEX CONCURRENTLY'), INDEX.indexOf('BEGIN;')).replace(
        'CONCURRENTLY ',
        ''
      )
    );
    // Every kind of leg the runway knows, two credits in one instant, and ones it must leave out.
    sql(`INSERT INTO public.chip_ledger(amount,category,from_label,from_type,from_entity_id,to_label,to_type,to_entity_id,created_at)
        SELECT 1, CASE WHEN g % 50 = 0 THEN 'promo' ELSE 'free_buy' END, ${PW},'union_wallet',
               CASE WHEN g % 2 = 0 THEN '${UNION}'::uuid ELSE '${WALLET}'::uuid END,
               CASE WHEN g % 70 = 0 THEN 'clubs.promo_balance' END, 'x', gen_random_uuid(), ${NOW} - g * interval '40 seconds'
          FROM generate_series(1, 14000) g;
      INSERT INTO public.chip_ledger(amount,category,from_type,to_type,to_entity_id,created_at)
        SELECT 0.5,'bbj_promo','bbj_pool','union_wallet','${WALLET}', ${NOW} - g * interval '6 minutes' FROM generate_series(1,1600) g;
      INSERT INTO public.chip_ledger(id,amount,category,from_label,from_type,from_entity_id,to_label,to_type,to_entity_id,created_at) VALUES
        ('a0000000-0000-0000-0000-000000000001',40,'promo',${PW},'union_wallet','${WALLET}',NULL,'player_wallet',gen_random_uuid(),'2026-11-01'),
        ('a0000000-0000-0000-0000-000000000002',60,'free_buy',${PW},'union_wallet','${WALLET}',NULL,'player_wallet',gen_random_uuid(),'2026-11-01');
      INSERT INTO public.ca_promo_play_through_grants VALUES
        ('b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001','union_wallet','${WALLET}'),
        ('b0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000002','union_wallet','${WALLET}');
      INSERT INTO public.ca_promo_principal_return_receipts VALUES
        ('c0000000-0000-0000-0000-000000000001','d0000000-0000-0000-0000-000000000001','b0000000-0000-0000-0000-000000000001',11,'union_wallet','${WALLET}'),
        ('c0000000-0000-0000-0000-000000000002','d0000000-0000-0000-0000-000000000002','b0000000-0000-0000-0000-000000000002',13,'union_wallet','${WALLET}');
      INSERT INTO public.chip_ledger(id,amount,category,from_label,from_type,to_label,to_type,to_entity_id,idempotency_key,created_at) VALUES
        ('d0000000-0000-0000-0000-000000000001',11,'reversal',NULL,'player_wallet',${PW},'union_wallet','${WALLET}','promo_principal_return:c0000000-0000-0000-0000-000000000001','2026-12-30'),
        ('d0000000-0000-0000-0000-000000000002',13,'reversal','x','player_wallet',${PW},'union_wallet','${WALLET}','promo_principal_return:c0000000-0000-0000-0000-000000000002','2026-12-30'),
        ('d0000000-0000-0000-0000-000000000003',17,'reversal',NULL,'player_wallet',${PW},'union_wallet','${UNION}','promo_principal_return:unknown','2026-12-30'),
        ('d0000000-0000-0000-0000-000000000004',19,'reversal',NULL,'player_wallet',${PW},'union_wallet','${UNION}','promo_reverse:op','2026-12-29'),
        ('d0000000-0000-0000-0000-000000000005',23,'reversal',NULL,'player_wallet',${PW},'union_wallet','${UNION}',NULL,'2026-12-29'),
        ('d0000000-0000-0000-0000-000000000006',29,NULL,NULL,'player_wallet',${PW},'union_wallet','${UNION}',NULL,'2026-12-29'),
        ('d0000000-0000-0000-0000-000000000007',31,'reversal',${PW},'union_wallet',NULL,'player_wallet',gen_random_uuid(),'promo_reverse:spend','2026-12-29'),
        ('d0000000-0000-0000-0000-000000000008',1000,'reversal',NULL,'player_wallet','union_wallets.balance','union_wallet','${UNION}','promo_reverse:other','2026-12-29'),
        ('d0000000-0000-0000-0000-000000000009',1000,'reversal',NULL,'player_wallet',${PW},'union_wallet','${UNION}','promo_reverse:old','2026-12-20');`);
    sql('VACUUM ANALYZE public.chip_ledger');
    sql(watch(BEFORE));
    const before = runway();
    expect(before).toMatchObject({
      promo_disbursement_reversals_7d: 19,
      discretionary_principal_returns_7d: 11,
      unclassified_principal_returns_7d: 17,
      income_7d: 800 + 13 + 23 + 29,
    });

    sql(FIX);
    expect(runway()).toEqual(before);
    expect(() => sql(FIX)).toThrow(/MIDWAY_WATCH_PREIMAGE_DRIFT/);

    // Can the index answer alone? (So small a table would be read whole.) One more column and it cannot.
    const plan = (text: string) =>
      one(
        `SET enable_seqscan = off; SET enable_bitmapscan = off; EXPLAIN ${text.replaceAll('v_wallet_id', `'${WALLET}'::uuid`).replaceAll('p_now', NOW)}`
      );
    const body = watch(FIX);
    const legs = /WITH legs AS MATERIALIZED \(([\s\S]*?)\n {2}\), returned AS/.exec(body)![1];
    expect(plan(legs)).toMatch(/Index Only Scan using idx_chip_ledger_union_promo_runway_legs/);
    expect(plan(legs.replace('SELECT l.amount', 'SELECT l.idempotency_key, l.amount'))).not.toMatch(
      /Index Only Scan/
    );
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
