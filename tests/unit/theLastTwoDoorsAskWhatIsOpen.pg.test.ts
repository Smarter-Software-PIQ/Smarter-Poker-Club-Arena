import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * THE LAST TWO DOORS ASK WHAT IS OPEN (2027-01-02), on real isolated PostgreSQL: a union's owner who was once an agent in the
 * club leaves with the union, and a launch is not refused for a cash out that was paid. Each fault is shown on production's
 * own body first.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const migration = (version: string) =>
  readFileSync(resolve(DIR, readdirSync(DIR).find((name) => name.startsWith(version))!), 'utf8');
const MIGRATION = migration('20270102141119');
const body = (sql: string, name: string) => {
  const from = sql.search(new RegExp(`CREATE (?:OR REPLACE )?FUNCTION ${name}\\(`));
  const open = sql.indexOf('$function$', from);
  return `${sql.slice(from, sql.indexOf('$function$', open + 1))}$function$;`;
};
const LEAVES = 'smarter_private\\.union_owner_leaves_with_the_union';
/** The installed check: the shipped one without its two lines. The migration's own fence proves it is production's. */
const DRAINED = body(MIGRATION, 'public\\.fn_ca_launch_cashier_assert_drained').replace(
  /\n +-- An approved cash out is finished[^\n]*\n[^\n]*\n/,
  " AND status IN('pending','approved','cancelling','completing'))\n"
);
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CLUB, UNION, LAUNCH] = [901, 902, 903].map(id);
const [OWNER, HOST] = [1, 2].map(id);

const SCHEMA = `
  CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
  CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
  CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
  CREATE TABLE public.clubs(id uuid, owner_id uuid);
  CREATE TABLE public.unions(id uuid, owner_id uuid);
  CREATE TABLE public.union_clubs(club_id uuid, union_id uuid, joined_at timestamptz);
  CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, status text DEFAULT 'active', is_active boolean DEFAULT true,
    chip_balance numeric, held_chips numeric, locked_chips numeric, promo_balance numeric, credit_used numeric, diamonds numeric,
    agent_id uuid, parent_agent_id uuid, membership_lifecycle_status text DEFAULT 'active', joined_at timestamptz,
    departed_at timestamptz, departed_by uuid, departure_reason text, updated_at timestamptz);
  CREATE TABLE public.agents(club_id uuid, user_id uuid, status text, is_prepaid boolean DEFAULT true, credit_limit numeric, credit_used numeric,
    agent_wallet_balance numeric, promo_wallet_balance numeric, updated_at timestamptz);
  CREATE TABLE public.audit_trail(actor_id uuid, actor_role text, action text, target_type text, target_id uuid, club_id uuid, before_state jsonb, after_state jsonb, reason text);
  CREATE TABLE public.tables(id uuid, club_id uuid); CREATE TABLE public.table_seats(table_id uuid, user_id uuid, left_at timestamptz);
  CREATE TABLE public.tournaments(id uuid, club_id uuid, status text); CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text);
  CREATE TABLE public.ca_launch_reset_operations(operation_id uuid, state text, scoped_club_ids uuid[]);
  CREATE TABLE public.cashout_requests(id uuid, club_id uuid, status text, completed_at timestamptz);
  CREATE TABLE public.chip_requests(club_id uuid, status text); CREATE TABLE public.credit_requests(club_id uuid, status text);
  CREATE TABLE public.cashier_rpc_operation_intents(club_id uuid, receipt jsonb);
  CREATE TABLE public.chip_escrow(cashout_request_id uuid, released_at timestamptz);
  -- What the club still owes an agent; its own proof is anAccountClosesOnceNothingIsOpen.pg.test.ts.
  CREATE TABLE public.owed(amount numeric);
  CREATE FUNCTION smarter_private.agent_commission_open(uuid, uuid) RETURNS numeric LANGUAGE sql STABLE AS 'SELECT coalesce(sum(amount), 0) FROM public.owed';
  ${body(migration('20270102132029'), 'smarter_private\\.agent_record_open')}
  ${body(migration('20270102135841'), LEAVES)}
  ${DRAINED}
  CREATE TRIGGER leaves AFTER DELETE OR UPDATE ON public.union_clubs FOR EACH ROW EXECUTE FUNCTION smarter_private.union_owner_leaves_with_the_union();
  INSERT INTO public.clubs VALUES ('${CLUB}', '${HOST}');
  INSERT INTO public.unions VALUES ('${UNION}', '${OWNER}');
  INSERT INTO public.ca_launch_reset_operations VALUES ('${LAUNCH}', 'captured', ARRAY['${CLUB}']::uuid[]);`;

it('a record holds nobody, and what is open on it still does', () => {
  withScratchPostgres('last-two-doors-', ({ sql, one }) => {
    sql(SCHEMA);
    /** The union's owner, once an agent here, when the club leaves: his membership and his agent record. */
    const leaves = (record: string | null, owed = 0) => {
      sql(`DELETE FROM public.club_members; DELETE FROM public.agents; DELETE FROM public.owed; DELETE FROM public.union_clubs;
        INSERT INTO public.owed VALUES (${owed});
        INSERT INTO public.club_members(club_id, user_id, role, joined_at) VALUES ('${CLUB}', '${OWNER}', 'player', '2026-10-21');
        INSERT INTO public.union_clubs VALUES ('${CLUB}', '${UNION}', '2026-10-21');
        ${record === null ? '' : `INSERT INTO public.agents(club_id, user_id, status) VALUES ('${CLUB}', '${OWNER}', 'active'); UPDATE public.agents SET ${record};`}
        DELETE FROM public.union_clubs;`);
      return one(
        `SELECT concat_ws(' ', m.membership_lifecycle_status, a.status) FROM public.club_members m LEFT JOIN public.agents a ON a.user_id = m.user_id`
      );
    };
    const drained = (status: string, completed: boolean) => {
      sql(
        `DELETE FROM public.cashout_requests; INSERT INTO public.cashout_requests VALUES ('${id(7)}', '${CLUB}', '${status}', ${completed ? 'now()' : 'NULL'});`
      );
      return () => sql(`SELECT public.fn_ca_launch_cashier_assert_drained('${LAUNCH}');`);
    };
    const WAITS = /LAUNCH_CASHIER_ORIGINAL_REQUEST_DRAIN_REQUIRED/;

    // The faults, on the bodies in front of this one.
    expect(leaves('agent_wallet_balance = 0'), 'an empty record kept him').toBe('active active');
    expect(drained('approved', true), 'a paid cash out refused a launch').toThrow(WAITS);

    sql(MIGRATION);

    expect(leaves(null), 'never an agent').toBe('departed');
    expect(leaves("status = 'suspended'"), 'an agent once').toBe('departed suspended');
    expect(leaves('agent_wallet_balance = 0'), 'nothing open').toBe('departed suspended');
    for (const open of [
      'agent_wallet_balance = 5',
      'promo_wallet_balance = 5',
      'credit_used = 5',
      'is_prepaid = false, credit_limit = 5',
    ])
      expect(leaves(open), open).toBe('active active');
    expect(leaves('agent_wallet_balance = 0', 5), 'commission unpaid').toBe('active active');

    expect(drained('approved', true)).not.toThrow();
    expect(drained('rejected', false)).not.toThrow();
    for (const status of ['pending', 'cancelling', 'completing', 'approved'])
      expect(drained(status, false), status).toThrow(WAITS);
    expect(() => sql(MIGRATION)).toThrow(/FENCE_PREIMAGE_MISMATCH/);
  });
}, 120_000);
