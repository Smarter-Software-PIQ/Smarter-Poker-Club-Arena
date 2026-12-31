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
 * A PAID CASH OUT DOES NOT KEEP A CLUB OPEN (2026-12-31), on real isolated
 * PostgreSQL: the installed count, then the migration as shipped over it.
 * 'approved' is a cash out's last status, so counting it as open meant an owner
 * who ever approved one could never retire the club.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const MIGRATION = read(
  'supabase/migrations/20261231173108_a_paid_cash_out_no_longer_keeps_a_club_open.sql'
);
const DOOR = read(
  'supabase/migrations/20261231041953_a_played_standalone_certification_club_retires.sql'
).match(/CREATE FUNCTION public\.fn_ca_retire_standalone_fixture[\s\S]*?\n\$function\$;/)![0];
const NEW_LINES =
  /\n +-- An approved cash out is finished[^\n]*\n[^\n]*\n +AND \(cr\.status = 'pending' OR \(cr\.status = 'approved' AND cr\.completed_at IS NULL\)\)\)/;
const CORE = MIGRATION.match(
  /CREATE OR REPLACE FUNCTION public\.fn_club_retirement_impact_core_20260906[\s\S]*?\$function\$;/
)![0];
const INSTALLED = CORE.replace(NEW_LINES, " AND cr.status IN ('pending', 'approved'))");
const CLUB = '10000000-0000-0000-0000-000000000001';
const OWNER = '10000000-0000-0000-0000-0000000000aa';
/** Every table the count reads, with only the columns it reads. */
const ESTATE: Record<string, string> = {
  clubs:
    "id uuid, name text, owner_id uuid, lifecycle_status text DEFAULT 'active', union_id uuid, is_union boolean, chip_treasury numeric, chip_pool numeric, promo_balance numeric, insurance_balance numeric",
  club_members:
    'club_id uuid, user_id uuid, chip_balance numeric, held_chips numeric, locked_chips numeric, promo_balance numeric, credit_used numeric, diamonds numeric',
  tables: 'id uuid, club_id uuid, tournament_id uuid, status text, is_deleted boolean',
  tournaments:
    'id uuid, club_id uuid, status text, prize_pool numeric, bounty_pool numeric, bounty_pool_paid numeric, total_rake numeric',
  unions: 'id uuid',
  union_clubs: 'club_id uuid, union_id uuid',
  agents:
    'id uuid, club_id uuid, agent_wallet_balance numeric, promo_wallet_balance numeric, credit_used numeric',
  club_wallets: 'club_id uuid, chip_balance numeric',
  bbj_pools: 'club_id uuid, main_balance numeric, backup_balance numeric, promo_balance numeric',
  spin_bonus_pools: 'club_id uuid, balance numeric',
  table_seats: 'table_id uuid, stack numeric, left_at timestamptz',
  chip_escrow_holds: 'club_id uuid, status text, amount numeric',
  chip_escrow: 'cashout_request_id uuid, amount numeric, released_at timestamptz',
  cashout_requests: 'id uuid, club_id uuid, status text, completed_at timestamptz',
  tournament_tickets: 'club_id uuid, status text, value numeric',
  tournament_escrow:
    'tournament_id uuid, prize_balance numeric, bounty_balance numeric, fee_balance numeric',
  club_opening_setups: 'club_id uuid, leaderboard_seed_remaining numeric',
  club_diamond_wallets: 'club_id uuid, balance numeric',
  promo_vault_inventory: 'club_id uuid, quantity numeric',
  chip_requests: 'club_id uuid, status text',
  settlement_periods: 'club_id uuid, status text',
  credit_invoices: 'agent_id uuid, status text',
  tournament_players: 'tournament_id uuid, status text',
};

it('counts only a cash out somebody still has to act on', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the paid cash out regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'paid-cash-out-'));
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
    sql(`CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text $$;
      ${Object.entries(ESTATE)
        .map(([table, columns]) => `CREATE TABLE public.${table} (${columns});`)
        .join('\n')}
      INSERT INTO public.clubs(id,name,owner_id) VALUES('${CLUB}','Cert RH 12345678','${OWNER}');
      CREATE TABLE smarter_private.reliability_alert_classes(priority int, source_pattern text,
        alertname_pattern text, severity_pattern text, incident_class text, default_severity text,
        escalate_immediately boolean, is_incident boolean, note text);
      SET check_function_bodies = off;
      ${INSTALLED}
      ${DOOR}`);
    const open = () =>
      Number(
        one(
          `SELECT set_config('request.jwt.claim.sub','${OWNER}',false); SELECT public.fn_club_retirement_impact_core_20260906('${CLUB}')->>'open_obligations'`
        )
          .split('\n')
          .pop()
      );
    const cashOut = (status: string, completed: boolean, inEscrow: boolean) =>
      sql(`DELETE FROM public.cashout_requests; DELETE FROM public.chip_escrow;
        INSERT INTO public.cashout_requests VALUES('${OWNER}','${CLUB}','${status}',${completed ? 'now()' : 'NULL'});
        INSERT INTO public.chip_escrow VALUES('${OWNER}',5,${inEscrow ? 'NULL' : 'now()'});`);

    cashOut('approved', true, false);
    expect(open(), 'the installed count held a paid cash out open for ever').toBe(1);

    // As shipped: the preimage checks, both replacements, the grants and the probe.
    sql(MIGRATION);

    expect(open(), 'a paid cash out is finished').toBe(0);
    cashOut('pending', false, true);
    expect(open(), 'a request still waiting is open, and so are its chips').toBe(2);
    cashOut('approved', false, false);
    expect(open(), 'approved without its completion is still open').toBe(1);
    cashOut('approved', true, true);
    expect(open(), 'chips left in escrow are counted by their own line').toBe(1);
    for (const status of ['rejected', 'cancelled', 'expired']) {
      cashOut(status, false, false);
      expect(open(), status).toBe(0);
    }
    expect(
      one(
        "SELECT string_agg(r||':'||has_function_privilege(r,'public.fn_club_retirement_impact_core_20260906(uuid)','EXECUTE'),',' ORDER BY r) FROM unnest(ARRAY['anon','authenticated','service_role']) r"
      )
    ).toBe('anon:false,authenticated:false,service_role:true');
    // Sent twice, it refuses instead of replacing something it did not review.
    expect(() => sql(MIGRATION)).toThrow(/is not the reviewed definition/);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
