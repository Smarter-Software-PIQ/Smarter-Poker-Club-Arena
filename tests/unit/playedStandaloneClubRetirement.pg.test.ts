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
 * A PLAYED STANDALONE CERTIFICATION CLUB RETIRES (2026-12-31), on real isolated
 * PostgreSQL: the migration as shipped, over the installed private unwind.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const DOOR = read(
  'supabase/migrations/20261231041953_a_played_standalone_certification_club_retires.sql'
);
// 20261231173108 replaces the door in place: the owner's own empty wallet row,
// which approving a cash out creates, no longer stops it.
const PAID_CASH_OUT = read(
  'supabase/migrations/20261231173108_a_paid_cash_out_no_longer_keeps_a_club_open.sql'
);
const CURRENT_DOOR = PAID_CASH_OUT.match(
  /CREATE OR REPLACE FUNCTION public\.fn_ca_retire_standalone_fixture[\s\S]*?\n\$function\$;/
)![0];
const CLUB = '10000000-0000-0000-0000-000000000001';

it('retires only the reserved fixture, and only when every chip is accounted for', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin)
    throw new Error('PostgreSQL binaries are required for the standalone fixture regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'standalone-retirement-'));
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
  const retire = (club = CLUB) =>
    JSON.parse(one(`SELECT public.fn_ca_retire_standalone_fixture('${club}','test')`));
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
    sql(read('tests/unit/fixtures/heads-up-fixture-unwind.sql'));
    sql(read('supabase/migrations/20261114200423_retire_played_heads_up_certification_clubs.sql'));
    // The played standalone club: an owner-created freezeout paid out, one cash
    // hand, a Heads Up, 0.40 of fees and 0.03 of rake already retired.
    sql(`CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role'::text $$;
      CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_club(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE TABLE public.chip_ledger(club_id uuid,status text,category text,to_type text,amount numeric);
      CREATE TABLE public.hand_bank_obligation_pending(table_id uuid);
      CREATE TABLE public.cash_rake_pending(table_id uuid);
      CREATE TABLE public.hand_wallet_return_pending(club_id uuid,table_id uuid);
      CREATE TABLE smarter_private.tournament_create_receipts(tournament_id uuid,club_id uuid,actor_id uuid);
      UPDATE public.clubs SET name='Cert RH 12345678', chip_treasury=99699.57,
        description='Standalone club certification (reserved certification accounts only)';
      UPDATE public.club_members SET role='owner';
      UPDATE public.tournaments SET name='Cert RH Freezeout',tournament_type='MTT',variant='freezeout',
        buy_in_amount=0.90,buy_in_fee=0.10,max_players=NULL,min_players=3,table_size=9
        WHERE status='COMPLETED';
      INSERT INTO smarter_private.tournament_create_receipts
        SELECT t.id,c.id,c.owner_id FROM public.tournaments t JOIN public.clubs c ON c.id=t.club_id
         WHERE t.status='COMPLETED';
      -- The owner's Heads Up, played and paid, and a Spin closed unplayed.
      INSERT INTO public.tournaments(id,name,club_id,status,tournament_type,variant,game_type,
        buy_in_amount,buy_in_fee,min_players,max_players,table_size,starting_chips,ended_at) VALUES
        ('30000000-0000-0000-0000-000000000001','Cert RH Heads Up','${CLUB}','COMPLETED','SNG','sng','NLH',0.95,0.05,2,2,2,300,now()),
        ('30000000-0000-0000-0000-000000000002','Cert RH Spin','${CLUB}','CANCELLED','SPIN','spin','NLH',1,0,3,3,3,300,now());
      INSERT INTO public.tournament_escrow(tournament_id,prize_balance,bounty_balance,fee_balance)
        VALUES('30000000-0000-0000-0000-000000000001',0,0,0);
      INSERT INTO smarter_private.tournament_create_receipts
        SELECT '30000000-0000-0000-0000-000000000001'::uuid,id,owner_id FROM public.clubs WHERE id='${CLUB}';
      INSERT INTO public.tables(id,club_id,tournament_id,name,status) VALUES
        (gen_random_uuid(),'${CLUB}','30000000-0000-0000-0000-000000000001','Cert RH Heads Up','closed'),
        (gen_random_uuid(),'${CLUB}','30000000-0000-0000-0000-000000000002','Cert RH Spin','closed');
      INSERT INTO public.tables(id,club_id,name,status) VALUES('20000000-0000-0000-0000-000000000001','${CLUB}','Cert RH','closed');
      INSERT INTO public.hand_history(id,table_id,ended_at) VALUES(gen_random_uuid(),'20000000-0000-0000-0000-000000000001',now());
      INSERT INTO public.chip_ledger VALUES('${CLUB}','posted','burn','chip_retirement',0.30),
        ('${CLUB}','posted','burn','chip_retirement',0.10),
        ('${CLUB}','posted','burn','chip_retirement',0.03),
        (gen_random_uuid(),'posted','burn','chip_retirement',5);
      INSERT INTO public.clubs(id,name) VALUES('11111111-1111-1111-1111-111111111111','Ordinary club');`);
    sql(DOOR);
    sql(
      `ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS agent_wallet_balance numeric DEFAULT 0;
       ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS promo_wallet_balance numeric DEFAULT 0;`
    );
    const wallet = (owner: string, balance: number) =>
      sql(`DELETE FROM public.agents; INSERT INTO public.agents(id,user_id,club_id,role,status,credit_used,agent_wallet_balance)
        VALUES(gen_random_uuid(),${owner},'${CLUB}','super_agent','active',0,${balance})`);
    const ownerId = `(SELECT owner_id FROM public.clubs WHERE id='${CLUB}')`;
    wallet(ownerId, 0);
    // The first door refused every wallet row, so an approved cash out stranded the club.
    expect(() => retire()).toThrow(/membership or balance is unsettled/);
    sql(CURRENT_DOOR);
    wallet(ownerId, 0.01);
    expect(() => retire()).toThrow(/membership or balance is unsettled/);
    wallet('gen_random_uuid()', 0);
    expect(() => retire()).toThrow(/membership or balance is unsettled/);
    wallet(ownerId, 0);

    expect(
      one(
        "SELECT string_agg(r||':'||has_function_privilege(r,'public.fn_ca_retire_standalone_fixture(uuid,text)','EXECUTE'),',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r"
      )
    ).toBe('anon:false,authenticated:false,service_role:true');
    expect(() => retire('11111111-1111-1111-1111-111111111111')).toThrow(
      /Not a reserved standalone fixture/
    );

    const refuses = (change: string, undo: string, why: RegExp) => {
      sql(change);
      expect(() => retire(), change).toThrow(why);
      sql(undo);
    };
    refuses(
      "UPDATE clubs SET union_id=gen_random_uuid() WHERE name LIKE 'Cert RH%'",
      'UPDATE clubs SET union_id=NULL',
      /Not a reserved standalone fixture/
    );
    refuses(
      "UPDATE auth.users SET email='player@example.com'",
      "UPDATE auth.users SET email='ca-customization-cert-postdeploy-owner@example.invalid'",
      /membership or balance is unsettled/
    );
    refuses(
      'UPDATE club_members SET chip_balance=0.01',
      'UPDATE club_members SET chip_balance=0',
      /membership or balance is unsettled/
    );
    refuses(
      'UPDATE tournament_escrow SET prize_balance=0.01',
      'UPDATE tournament_escrow SET prize_balance=0',
      /settlement is unfinished/
    );
    refuses(
      'ALTER TABLE smarter_private.tournament_create_receipts RENAME actor_id TO gone; ALTER TABLE smarter_private.tournament_create_receipts ADD actor_id uuid',
      'ALTER TABLE smarter_private.tournament_create_receipts DROP actor_id; ALTER TABLE smarter_private.tournament_create_receipts RENAME gone TO actor_id',
      /settlement is unfinished/
    );
    refuses(
      "INSERT INTO table_seats(table_id) VALUES('20000000-0000-0000-0000-000000000001')",
      'DELETE FROM table_seats',
      /settlement is unfinished/
    );
    refuses(
      "INSERT INTO cash_rake_pending VALUES('20000000-0000-0000-0000-000000000001')",
      'DELETE FROM cash_rake_pending',
      /settlement is unfinished/
    );
    // One cent more or less than the grant explains stops it.
    refuses(
      `UPDATE clubs SET chip_treasury=99699.58 WHERE id='${CLUB}'`,
      `UPDATE clubs SET chip_treasury=99699.57 WHERE id='${CLUB}'`,
      /do not reconcile/
    );
    // Every refusal left the club exactly as it was.
    expect(one('SELECT count(*) FROM club_welcome_reset_receipts')).toBe('0');
    expect(one(`SELECT lifecycle_status||chip_treasury FROM clubs WHERE id='${CLUB}'`)).toBe(
      'active99699.57'
    );

    expect(retire()).toMatchObject({
      success: true,
      club_id: CLUB,
      treasury_retired: 99999.57,
      rake_and_fees_retired: 0.43,
    });
    expect(retire().already_retired).toBe(true);
    expect(one('SELECT count(*) FROM club_welcome_reset_receipts')).toBe('1');
    expect(one("SELECT count(*) FROM tournaments WHERE status='COMPLETED'")).toBe('2');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
