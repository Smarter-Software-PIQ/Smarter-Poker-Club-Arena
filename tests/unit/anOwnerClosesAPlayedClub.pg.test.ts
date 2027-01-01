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
 * AN OWNER CLOSES A CLUB THAT HAS PLAYED (2026-12-31), on real isolated
 * PostgreSQL: the migration as shipped, with production's own journal on every
 * balance it moves. One hand in a welcome game used to keep a club open for good.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const DOOR = read('supabase/migrations/20270101040905_an_owner_closes_a_club_that_has_played.sql');
/** One function as the named migration installs it. */
const installed = (file: string, name: string) => {
  const source = read(`supabase/migrations/${file}`);
  const from = source.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${name}\\(`));
  const quote = source.slice(from).match(/AS\s+(\$\w*\$)/)![1];
  const body = source.indexOf(quote, from) + quote.length;
  const close = source.indexOf(quote, body) + quote.length;
  return `${source.slice(from, close).replace(/^CREATE FUNCTION/, 'CREATE OR REPLACE FUNCTION')};`;
};
const JOURNAL = [
  installed(
    '20261015141043_the_autoledger_never_journals_an_account_to_itself.sql',
    'fn_ca_autoledger'
  ),
  installed('20260901011443_ca_hr2_phase5_declare_ledger_primitive.sql', 'fn_ca_declare_ledger'),
  ...['fn_ca_ledger_declaration_save', 'fn_ca_ledger_declaration_restore'].map((name) =>
    installed('20261002140203_every_money_path_declares_its_counterparty.sql', name)
  ),
].join('\n');

const CLUB = '10000000-0000-0000-0000-000000000001';

it('closes a played club once nobody else holds anything in it, to the cent', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the abandoned club regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'abandoned-club-'));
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
  const OWNER = () => one(`SELECT owner_id FROM public.clubs WHERE id='${CLUB}'`);
  /** What the signed-in person gets from a call. */
  const asked = (who: string, call: string) =>
    JSON.parse(
      run(
        'psql',
        ['-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1'],
        `SELECT set_config('request.jwt.claim.sub','${who}',false) \\g /dev/null
         SELECT ${call};`
      ).trim()
    );
  const close = (who: string, name = 'River Club') =>
    asked(who, `public.fn_close_played_club('${CLUB}','${name}',NULL)`);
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
    sql(`CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'authenticated'::text $$;
      CREATE TABLE public.frozen(on_ boolean); INSERT INTO public.frozen VALUES(false);
      CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT on_ FROM public.frozen $$;
      CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION public.fn_ca_lock_settlement_lane_for_club(uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE TABLE public.unions(id uuid,owner_id uuid);
      CREATE TABLE public.cashout_requests(id uuid,club_id uuid,status text,completed_at timestamptz);
      CREATE TABLE public.chip_requests(id uuid,club_id uuid,status text);
      CREATE TABLE public.chip_escrow(cashout_request_id uuid,amount numeric,released_at timestamptz);
      CREATE TABLE public.chip_escrow_holds(club_id uuid,amount numeric,status text);
      CREATE TABLE public.tournament_tickets(club_id uuid,status text);
      CREATE TABLE public.credit_invoices(agent_id uuid,status text);
      CREATE TABLE public.club_diamond_wallets(club_id uuid,balance numeric);
      CREATE TABLE public.promo_vault_inventory(club_id uuid,quantity integer);
      CREATE TABLE public.club_opening_setups(club_id uuid,leaderboard_seed_remaining numeric);
      CREATE TABLE public.settlement_periods(club_id uuid,status text);
      CREATE TABLE public.club_wallets(id uuid,club_id uuid,chip_balance numeric,insurance_balance numeric);
      CREATE TABLE public.hand_bank_obligation_pending(table_id uuid);
      CREATE TABLE public.cash_rake_pending(table_id uuid);
      CREATE TABLE public.hand_wallet_return_pending(club_id uuid);
      ALTER TABLE public.clubs ADD is_platform boolean, ADD chip_pool numeric, ADD insurance_balance numeric;
      ALTER TABLE public.agents ADD agent_wallet_balance numeric, ADD promo_wallet_balance numeric;
      ALTER TABLE public.wheel_configs ADD host_kind text; ALTER TABLE public.diamond_game_configs ADD host_kind text;
      CREATE TABLE public.chip_ledger(id uuid DEFAULT gen_random_uuid(),performed_by uuid,
        from_type text CONSTRAINT chip_ledger_from_type_check CHECK (from_type IN ('chip_retirement','club_treasury','club_wallet','promo_wallet','insurance_bank','bbj_pool','spin_reserve','settlement_suspense')),
        from_entity_id uuid,from_label text,to_type text,to_entity_id uuid,to_label text,amount numeric,
        category text CONSTRAINT chip_ledger_category_check CHECK (category IN ('burn','treasury_transfer','adjustment')),
        club_id uuid,union_id uuid,description text,pre_from_balance numeric,post_from_balance numeric,
        pre_to_balance numeric,post_to_balance numeric);
      DROP FUNCTION public.fn_ca_declare_ledger(text,text,uuid,text,text,text[]);
      DROP FUNCTION public.fn_ca_ledger_declaration_save(text[]);
      DROP FUNCTION public.fn_ca_ledger_declaration_restore(jsonb);`);
    sql(JOURNAL);
    sql(`CREATE OR REPLACE FUNCTION public.fn_spin_deactivate(uuid,uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
      BEGIN
        -- The seed goes back; what Spins earned stays in the pool, as installed.
        UPDATE public.spin_bonus_pools SET balance=balance-seeded_amount, seeded_amount=0 WHERE club_id=$1;
        UPDATE public.clubs SET chip_treasury=chip_treasury+200 WHERE id=$1;
        RETURN '{}'::jsonb;
      END $$;
      CREATE OR REPLACE FUNCTION public.fn_club_retirement_impact(uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE r jsonb;
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM public.clubs WHERE id=$1 AND owner_id=auth.uid()) THEN
          RAISE EXCEPTION 'Only the club owner can inspect retirement impact'; END IF;
        SELECT jsonb_build_object('wallet_chips', COALESCE(chip_treasury,0)+COALESCE(chip_pool,0)+COALESCE(promo_balance,0)+COALESCE(insurance_balance,0)
          + (SELECT COALESCE(sum(chip_balance+promo_balance),0) FROM public.club_members WHERE club_id=$1)
          + (SELECT COALESCE(sum(chip_balance),0) FROM public.club_wallets WHERE club_id=$1)
          + (SELECT COALESCE(sum(main_balance+COALESCE(backup_balance,0)+COALESCE(promo_balance,0)),0) FROM public.bbj_pools WHERE club_id=$1)
          + (SELECT COALESCE(sum(balance),0) FROM public.spin_bonus_pools WHERE club_id=$1),
          'already_retired', lifecycle_status='retired', 'union_affiliated', union_id IS NOT NULL,
          'pristine_welcome_retire_available', false) INTO r FROM public.clubs WHERE id=$1;
        RETURN r;
      END $$;
      CREATE OR REPLACE FUNCTION public.fn_retire_settled_club(uuid,text,text) RETURNS jsonb LANGUAGE plpgsql AS $$
      BEGIN
        IF (public.fn_club_retirement_impact($1)->>'wallet_chips')::numeric <> 0
           OR EXISTS (SELECT 1 FROM public.tables WHERE club_id=$1 AND status<>'closed')
           OR EXISTS (SELECT 1 FROM public.tournaments WHERE club_id=$1 AND status NOT IN ('COMPLETED','CANCELLED'))
           OR NOT EXISTS (SELECT 1 FROM public.club_welcome_reset_receipts WHERE club_id=$1 AND (result->>'ok')::boolean) THEN
          RETURN jsonb_build_object('success',false,'error','not settled'); END IF;
        UPDATE public.clubs SET lifecycle_status='retired', retired_at=now() WHERE id=$1;
        RETURN jsonb_build_object('success',true,'club_id',$1);
      END $$;
      -- A club that has played: rake burned, a jackpot that grew, Spins that earned,
      -- a promo wallet, an old club wallet; two players who hold nothing now.
      UPDATE public.clubs SET name='River Club', chip_treasury=99100.17, promo_balance=12.50, chip_pool=0, insurance_balance=0;
      UPDATE public.club_members SET role='owner', diamonds=0;
      INSERT INTO public.club_members(club_id,user_id,role,chip_balance,held_chips,locked_chips,credit_used,promo_balance,diamonds)
        SELECT '${CLUB}',gen_random_uuid(),'player',0,0,0,0,0,0 FROM generate_series(1,2);
      INSERT INTO public.agents(id,user_id,club_id,role,status,credit_used,agent_wallet_balance,promo_wallet_balance)
        SELECT gen_random_uuid(),owner_id,id,'super_agent','active',0,0,0 FROM public.clubs;
      UPDATE public.bbj_pools SET main_balance=140.25, backup_balance=20.10, promo_balance=0, status='active';
      UPDATE public.spin_bonus_pools SET balance=230.40, is_active=true;
      INSERT INTO public.club_wallets VALUES(gen_random_uuid(),'${CLUB}',3.03,0);
      INSERT INTO public.tables(id,club_id,name,status) VALUES('20000000-0000-0000-0000-000000000001','${CLUB}','NLH 1/2','waiting');
      INSERT INTO public.hand_history(id,table_id,ended_at) VALUES(gen_random_uuid(),'20000000-0000-0000-0000-000000000001',now());
      INSERT INTO public.cash_games(id,club_id,enabled,state) VALUES(gen_random_uuid(),'${CLUB}',true,'live');
      CREATE TRIGGER trg_ca_autoledger AFTER UPDATE OF chip_treasury, chip_pool, promo_balance, insurance_balance ON public.clubs
        FOR EACH ROW EXECUTE FUNCTION public.fn_ca_autoledger('chip_treasury=club_treasury','chip_pool=club_treasury','promo_balance=promo_wallet','insurance_balance=insurance_bank');
      CREATE TRIGGER trg_ca_autoledger AFTER UPDATE OF main_balance, backup_balance, promo_balance ON public.bbj_pools
        FOR EACH ROW EXECUTE FUNCTION public.fn_ca_autoledger('main_balance=bbj_pool','backup_balance=bbj_pool','promo_balance=bbj_pool');
      CREATE TRIGGER trg_ca_autoledger AFTER UPDATE OF balance ON public.spin_bonus_pools
        FOR EACH ROW EXECUTE FUNCTION public.fn_ca_autoledger('balance=spin_reserve');
      CREATE TRIGGER trg_ca_autoledger AFTER UPDATE OF chip_balance, insurance_balance ON public.club_wallets
        FOR EACH ROW EXECUTE FUNCTION public.fn_ca_autoledger('chip_balance=club_wallet','insurance_balance=insurance_bank');`);
    sql(`ALTER TABLE public.club_members ADD membership_lifecycle_status text;
      CREATE OR REPLACE FUNCTION public.fn_club_membership_count(p_user_id uuid, p_excluding_club uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT count(*)::integer
    FROM public.club_members cm
   WHERE cm.user_id = p_user_id
     AND cm.status::text IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     AND (p_excluding_club IS NULL OR cm.club_id <> p_excluding_club)
$function$;
      UPDATE public.club_members SET status='active';`);
    const places = () =>
      one(
        `SELECT public.fn_club_membership_count(user_id, NULL) FROM club_members WHERE role='player' LIMIT 1`
      );
    sql("UPDATE clubs SET lifecycle_status='retired'");
    expect(places()).toBe('1'); // before: a closed club kept a player's place
    sql("UPDATE clubs SET lifecycle_status='active'");
    sql(DOOR);
    expect(places()).toBe('1');
    const owner = OWNER();
    const player = one(`SELECT user_id FROM club_members WHERE role='player' LIMIT 1`);
    const OWN = 99506.45;
    const state = () =>
      one(`SELECT lifecycle_status||'|'||chip_treasury||'|'||promo_balance||'|'||(SELECT balance FROM spin_bonus_pools)||'|'||
        (SELECT main_balance FROM bbj_pools)||'|'||(SELECT count(*) FROM tournaments WHERE status='REGISTERING')||'|'||
        (SELECT count(*) FROM chip_ledger) FROM clubs`);
    const before = state();

    // Only its owner, by its exact name, and never while the platform is paused.
    expect(close(player)).toMatchObject({
      success: false,
      error: 'Only The Club Owner Can Close This Club',
    });
    expect(close(owner, 'River')).toMatchObject({
      success: false,
      error: 'The Club Name Confirmation Does Not Match',
    });
    sql('UPDATE frozen SET on_=true');
    expect(close(owner).error).toMatch(/Short Break/);
    sql('UPDATE frozen SET on_=false');
    expect(() => asked(player, `public.fn_played_club_closing_state('${CLUB}')`)).toThrow(
      /Only the club owner/
    );

    // Anything anybody else has in the club keeps it open, and is named.
    const TABLE = '20000000-0000-0000-0000-000000000001';
    const waits: Array<[string, string, RegExp]> = [
      [
        `INSERT INTO table_seats(table_id) VALUES('${TABLE}')`,
        'DELETE FROM table_seats',
        /^1 Player Is Still Seated/,
      ],
      [
        `INSERT INTO tournament_players(id,tournament_id) SELECT gen_random_uuid(),id FROM tournaments WHERE status='REGISTERING' LIMIT 1`,
        `DELETE FROM tournament_players p USING tournaments t WHERE t.id=p.tournament_id AND t.status='REGISTERING'`,
        /^1 Tournament Has Players In/,
      ],
      [
        `INSERT INTO cash_rake_pending VALUES('${TABLE}')`,
        'DELETE FROM cash_rake_pending',
        /Still Being Settled/,
      ],
      [
        `INSERT INTO cashout_requests VALUES(gen_random_uuid(),'${CLUB}','pending',NULL)`,
        'DELETE FROM cashout_requests',
        /^1 Cash Out Is Waiting/,
      ],
      [
        `INSERT INTO chip_requests VALUES(gen_random_uuid(),'${CLUB}','pending')`,
        'DELETE FROM chip_requests',
        /^1 Chip Request Is Waiting/,
      ],
      [
        `UPDATE club_members SET credit_used=1 WHERE user_id='${player}'`,
        'UPDATE club_members SET credit_used=0',
        /Credit Line/,
      ],
      [
        `UPDATE club_members SET chip_balance=1250.05 WHERE user_id='${player}'`,
        'UPDATE club_members SET chip_balance=0',
        /Still Hold 1,250\.05 Chips/,
      ],
      [
        `UPDATE club_members SET promo_balance=0.01 WHERE user_id='${owner}'`,
        'UPDATE club_members SET promo_balance=0',
        /Still Hold 0\.01 Chips/,
      ],
      [
        'UPDATE agents SET agent_wallet_balance=5',
        'UPDATE agents SET agent_wallet_balance=0',
        /Still Hold 5\.00 Chips/,
      ],
      [
        `INSERT INTO tournament_tickets VALUES('${CLUB}','issued')`,
        'DELETE FROM tournament_tickets',
        /^1 Tournament Ticket Is Still Unused/,
      ],
      [
        `INSERT INTO club_diamond_wallets VALUES('${CLUB}',3)`,
        'DELETE FROM club_diamond_wallets',
        /Diamonds/,
      ],
      [
        `INSERT INTO promo_vault_inventory VALUES('${CLUB}',1)`,
        'DELETE FROM promo_vault_inventory',
        /Promo Vault/,
      ],
      [
        `INSERT INTO settlement_periods VALUES('${CLUB}','processing')`,
        'DELETE FROM settlement_periods',
        /Accounting/,
      ],
      [
        `UPDATE clubs SET union_id=gen_random_uuid()`,
        'UPDATE clubs SET union_id=NULL',
        /Leave The Union/,
      ],
    ];
    for (const [change, undo, why] of waits) {
      sql(change);
      expect(close(owner), change).toMatchObject({
        success: false,
        error: expect.stringMatching(why),
      });
      sql(undo);
    }
    expect(state()).toBe(before);

    // The screen's question, then a door below that refuses: all of it comes back.
    expect(asked(owner, `public.fn_played_club_closing_state('${CLUB}')`)).toEqual({
      applies: true,
      ready: true,
      reason: null,
      club_chips: OWN,
    });
    sql(`ALTER FUNCTION public.fn_retire_settled_club(uuid,text,text) RENAME TO kept;
      CREATE FUNCTION public.fn_retire_settled_club(uuid,text,text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"success":false}'::jsonb $$;`);
    expect(() => close(owner)).toThrow(/the club door refused/);
    sql(`DROP FUNCTION public.fn_retire_settled_club(uuid,text,text);
      ALTER FUNCTION public.kept(uuid,text,text) RENAME TO fn_retire_settled_club;`);
    expect(state()).toBe(before);

    // It closes: every chip it held is journaled out of circulation, once.
    expect(close(owner)).toMatchObject({ success: true, chips_retired: OWN, events_cancelled: 2 });
    expect(
      one(`SELECT sum(amount) FROM chip_ledger WHERE category='burn' AND to_type='chip_retirement'`)
    ).toBe(String(OWN));
    expect(one(`SELECT lifecycle_status||chip_treasury||promo_balance FROM clubs`)).toBe(
      'retired00'
    );
    expect(
      one(
        `SELECT (SELECT sum(balance) FROM spin_bonus_pools)||'|'||(SELECT sum(main_balance+backup_balance) FROM bbj_pools)||'|'||(SELECT sum(chip_balance) FROM club_wallets)`
      )
    ).toBe('0|0|0');
    expect(one(`SELECT count(*) FROM tournaments WHERE status='COMPLETED'`)).toBe('1');
    expect(one(`SELECT count(*) FROM cash_games WHERE enabled`)).toBe('0');
    // And its players have their place back.
    expect(places()).toBe('0');
    // Asked again after a lost answer, it says so and takes nothing more.
    expect(close(owner)).toMatchObject({ success: true, already_retired: true });
    expect(one(`SELECT sum(amount) FROM chip_ledger WHERE category='burn'`)).toBe(String(OWN));
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
