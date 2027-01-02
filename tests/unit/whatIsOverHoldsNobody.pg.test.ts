import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * WHAT IS STILL OPEN HOLDS, NEVER WHAT IS ON RECORD (2027-01-02), on real isolated PostgreSQL and production's own bodies:
 * each fault is shown on the installed body first, then the migration is installed as shipped.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const MIGRATION = readFileSync(
  resolve(DIR, readdirSync(DIR).find((name) => name.startsWith('20270102135841'))!),
  'utf8'
);
const SHIPPED = [...MIGRATION.matchAll(/CREATE OR REPLACE FUNCTION [\s\S]*?\n\$function\$;/g)].map(
  (found) => found[0]
);
/** The installed bodies: the shipped ones without this migration's lines. Its own fence proves they are production's. */
const INSTALLED = SHIPPED.join('\n')
  .replace(
    /\n +-- An entry of an event that is over is a record[^\n]*\n +AND lower\(coalesce\(tr\.status::text, ''\)\) NOT IN \('completed', 'cancelled', 'canceled'\)/gi,
    ''
  )
  .replace(
    /WHERE club_id = p_club_id\n +-- An approved cash out is finished[^\n]*\n[^\n]*;/,
    "WHERE club_id = p_club_id AND status IN ('pending', 'approved');"
  );
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CLUB, UNION, EVENT] = [901, 902, 903].map(id);
const [OWNER, HOST, PLAYER] = [1, 2, 3].map(id);

const SCHEMA = `
  CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE TABLE public.clubs(id uuid, name text, owner_id uuid, lifecycle_status text DEFAULT 'active', union_id uuid, is_union boolean,
    chip_treasury numeric, chip_pool numeric, promo_balance numeric, insurance_balance numeric, total_rake numeric);
  CREATE TABLE public.unions(id uuid, owner_id uuid);
  CREATE TABLE public.union_clubs(club_id uuid, union_id uuid, joined_at timestamptz);
  CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, status text DEFAULT 'active', is_active boolean DEFAULT true,
    chip_balance numeric DEFAULT 0, held_chips numeric, locked_chips numeric, promo_balance numeric, credit_used numeric, diamonds numeric,
    agent_id uuid, parent_agent_id uuid, membership_lifecycle_status text DEFAULT 'active', joined_at timestamptz,
    departed_at timestamptz, departed_by uuid, departure_reason text, updated_at timestamptz);
  CREATE TABLE public.agents(id uuid, club_id uuid, user_id uuid, status text, business_balance numeric, agent_wallet_balance numeric, promo_wallet_balance numeric, credit_used numeric);
  CREATE TABLE public.audit_trail(actor_id uuid, actor_role text, action text, target_type text, target_id uuid, club_id uuid, before_state jsonb, after_state jsonb, reason text);
  CREATE TABLE public.tables(id uuid, club_id uuid, tournament_id uuid, status text, is_deleted boolean);
  CREATE TABLE public.table_seats(table_id uuid, user_id uuid, stack numeric, left_at timestamptz);
  CREATE TABLE public.tournaments(id uuid, club_id uuid, status text, prize_pool numeric, bounty_pool numeric, bounty_pool_paid numeric, total_rake numeric);
  CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text);
  CREATE TABLE public.tournament_escrow(tournament_id uuid, prize_balance numeric, bounty_balance numeric, fee_balance numeric);
  CREATE TABLE public.cashout_requests(id uuid, club_id uuid, amount numeric, status text, completed_at timestamptz);
  CREATE TABLE public.chip_escrow(cashout_request_id uuid, amount numeric, released_at timestamptz);
  CREATE TABLE public.chip_escrow_holds(club_id uuid, status text, amount numeric);
  CREATE TABLE public.chip_requests(club_id uuid, status text);
  CREATE TABLE public.tournament_tickets(club_id uuid, status text, value numeric);
  CREATE TABLE public.club_wallets(club_id uuid, chip_balance numeric);
  CREATE TABLE public.bbj_pools(club_id uuid, main_balance numeric, backup_balance numeric, promo_balance numeric);
  CREATE TABLE public.spin_bonus_pools(club_id uuid, balance numeric);
  CREATE TABLE public.club_opening_setups(club_id uuid, leaderboard_seed_remaining numeric);
  CREATE TABLE public.club_diamond_wallets(club_id uuid, balance numeric);
  CREATE TABLE public.promo_vault_inventory(club_id uuid, quantity numeric);
  CREATE TABLE public.settlement_periods(club_id uuid, status text);
  CREATE TABLE public.credit_invoices(agent_id uuid, status text);
  ${INSTALLED}
  CREATE TRIGGER leaves AFTER DELETE OR UPDATE ON public.union_clubs FOR EACH ROW EXECUTE FUNCTION smarter_private.union_owner_leaves_with_the_union();
  INSERT INTO public.clubs(id, name, owner_id) VALUES ('${CLUB}', 'Aces', '${HOST}');
  INSERT INTO public.unions VALUES ('${UNION}', '${OWNER}');
  INSERT INTO public.tournaments(id, club_id, status) VALUES ('${EVENT}', '${CLUB}', 'CANCELLED');`;

it('an event that is over and a cash out that was paid hold nobody; what is open still does', () => {
  withScratchPostgres('what-is-over-', ({ sql, one }) => {
    sql(SCHEMA);
    const last = (text: string) => one(text).split('\n').at(-1);
    const open = () =>
      last(`SELECT set_config('request.jwt.claim.sub', '${HOST}', false);
        SELECT public.fn_club_retirement_impact_core_20260906('${CLUB}') ->> 'open_obligations'`);
    const entry = (event: string, as: string, user = PLAYER) =>
      sql(`DELETE FROM public.tournament_players; UPDATE public.tournaments SET status = '${event}';
        INSERT INTO public.tournament_players VALUES ('${EVENT}', '${user}', '${as}');`);
    /** The club leaves the union, and its owner's membership is read. */
    const leaves = () => {
      sql(`DELETE FROM public.club_members; DELETE FROM public.union_clubs;
        INSERT INTO public.club_members(club_id, user_id, role, joined_at) VALUES ('${CLUB}', '${OWNER}', 'player', '2026-10-21');
        INSERT INTO public.union_clubs VALUES ('${CLUB}', '${UNION}', '2026-10-21');
        DELETE FROM public.union_clubs;`);
      return one('SELECT membership_lifecycle_status FROM public.club_members');
    };
    const waiting = () =>
      one(
        `SELECT (s ->> 'pending_cashouts')::int || ' ' || (s ->> 'chips_in_circulation')::int FROM public.get_club_financial_summary('${CLUB}') s`
      );
    sql(`INSERT INTO public.cashout_requests(club_id, amount, status, completed_at) VALUES
      ('${CLUB}', 100, 'approved', now()), ('${CLUB}', 30, 'rejected', NULL), ('${CLUB}', 7, 'pending', NULL);`);

    // The faults, on the bodies production holds.
    entry('CANCELLED', 'registered');
    expect(open(), 'a cancelled event kept the club open').toBe('2');
    entry('CANCELLED', 'playing', OWNER);
    expect(leaves(), 'a cancelled event kept the union owner inside').toBe('active');
    expect(waiting(), 'a paid cash out was still waiting').toBe('107 107');

    sql(MIGRATION);

    for (const event of ['CANCELLED', 'COMPLETED'])
      for (const as of ['registered', 'playing']) {
        entry(event, as);
        expect(open(), `${event} ${as}: only the pending cash out is open`).toBe('1');
        entry(event, as, OWNER);
        expect(leaves(), `${event} ${as}`).toBe('departed');
      }
    // What is open still holds: the event itself and the entry in it.
    for (const event of ['REGISTERING', 'RUNNING']) {
      entry(event, 'registered');
      expect(open(), event).toBe('3');
      entry(event, 'registered', OWNER);
      expect(leaves(), event).toBe('active');
    }
    expect(waiting()).toBe('7 7');
    sql(
      `INSERT INTO public.cashout_requests(club_id, amount, status) VALUES ('${CLUB}', 5, 'approved');`
    );
    expect(waiting(), 'approved without its completion is still waiting').toBe('12 12');

    const may = (who: string, fn: string) =>
      one(`SELECT has_function_privilege('${who}', '${fn}', 'EXECUTE')`);
    expect(may('authenticated', 'public.get_club_financial_summary(uuid)')).toBe('t');
    expect(may('anon', 'public.get_club_financial_summary(uuid)')).toBe('f');
    expect(
      may('authenticated', 'public.fn_club_retirement_impact_core_20260906(uuid)'),
      'only the door in front of it is called'
    ).toBe('f');
    expect(() => sql(MIGRATION)).toThrow(/FENCE_PREIMAGE_MISMATCH/);
  });
}, 120_000);
