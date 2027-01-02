import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { withScratchPostgres, type ScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * AN ACCOUNT CLOSES ONCE NOTHING IS OPEN ON ITS AGENT RECORD (2027-01-02), on real isolated PostgreSQL
 * and production's own bodies: the faults are shown on them first, then the migration is installed.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const LIVE = readFileSync(
  resolve(__dirname, '../fixtures/close-account-agents/live-20270102.sql'),
  'utf8'
);
const MIGRATION = readFileSync(
  resolve(DIR, readdirSync(DIR).find((name) => name.startsWith('20270102132029'))!),
  'utf8'
);
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CLUB = id(900);
const [OWNER, FORMER, ANN, PAT, GONE] = [1, 2, 3, 4, 5].map(id);

// Every column the closing clears, as the closing itself names them.
const cleared = LIVE.match(/UPDATE public\.profiles SET([\s\S]*?)WHERE id = p_user_id;/)![1];
const typeOf = (c: string) =>
  /preferences$|^settings$|^app_settings$/.test(c)
    ? 'jsonb'
    : ({ player_tags: 'text[]', is_online: 'boolean', updated_at: 'timestamptz' }[c] ?? 'text');
const PROFILE = [...new Set([...cleared.matchAll(/(\w+)\s*=/g)].map((m) => m[1]))]
  .filter((c) => c !== 'status')
  .map((c) => `${c} ${typeOf(c)}`)
  .join(', ');
const personal = (
  'user_sessions user_mfa_factors account_sign_in_devices push_subscriptions ' +
  'user_notification_preferences user_avatars user_media user_albums ca_presence_location ca_presence_location_history'
)
  .split(' ')
  .map((t) => `CREATE TABLE public.${t}(user_id uuid);`)
  .join('\n');

const SCHEMA = `
  SET check_function_bodies = off;
  CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $$;
  CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
  CREATE FUNCTION public.fn_has_club_role(uuid, uuid, text) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
  CREATE TABLE public.ca_money_rpc_registry(proname text PRIMARY KEY, status text, notes text);
  CREATE TABLE public.ca_launch_accounting_boundaries(scope_kind text, scope_id uuid, cutoff_at timestamptz, undone_at timestamptz);
  CREATE TABLE public.profiles(id uuid PRIMARY KEY, status text, ${PROFILE});
  CREATE TABLE public.users(id uuid PRIMARY KEY, username text, email text, avatar_url text, updated_at timestamptz);
  CREATE TABLE public.gdpr_deletion_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, requested_by uuid,
    reason text, status text, anonymized_at timestamptz, summary jsonb, created_at timestamptz DEFAULT now());
  CREATE TABLE public.clubs(id uuid PRIMARY KEY, name text, owner_id uuid, lifecycle_status text DEFAULT 'active', asset text DEFAULT 'chips');
  CREATE TABLE public.unions(owner_id uuid);
  CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text DEFAULT 'player', status text DEFAULT 'active',
    chip_balance numeric, held_chips numeric, locked_chips numeric, promo_balance numeric, credit_used numeric, diamonds numeric,
    membership_lifecycle_status text DEFAULT 'active', agent_id uuid, parent_agent_id uuid, is_active boolean DEFAULT true,
    departed_at timestamptz, departed_by uuid, departure_reason text, display_name text, updated_at timestamptz, PRIMARY KEY (club_id, user_id));
  CREATE TABLE public.agents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, user_id uuid, role text DEFAULT 'agent',
    status text DEFAULT 'active', is_prepaid boolean DEFAULT true, credit_limit numeric DEFAULT 0, credit_used numeric DEFAULT 0,
    agent_wallet_balance numeric DEFAULT 0, promo_wallet_balance numeric DEFAULT 0, player_wallet_balance numeric DEFAULT 0, updated_at timestamptz);
  CREATE TABLE public.agent_commissions(club_id uuid, user_id uuid, amount numeric, created_at timestamptz, settled_at timestamptz);
  CREATE TABLE public.agent_commission_settlements(club_id uuid, user_id uuid, period_start timestamptz, period_end timestamptz);
  CREATE FUNCTION public.fn_agent_commission_paid_by_period(c uuid, u uuid, t timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM public.agent_commission_settlements s WHERE s.club_id = c AND s.user_id = u AND t >= s.period_start AND t < s.period_end) $$;
  CREATE TABLE public.tables(id uuid, club_id uuid);
  CREATE TABLE public.table_seats(table_id uuid, user_id uuid, stack numeric, left_at timestamptz);
  CREATE TABLE public.tournaments(id uuid, club_id uuid, status text);
  CREATE TABLE public.tournament_players(user_id uuid, tournament_id uuid, status text);
  CREATE TABLE public.cashout_requests(id uuid, club_id uuid, player_id uuid, agent_id uuid, status text, completed_at timestamptz);
  CREATE TABLE public.chip_escrow(cashout_request_id uuid, player_id uuid, released_at timestamptz);
  CREATE TABLE public.chip_escrow_holds(club_id uuid, user_id uuid, status text);
  CREATE TABLE public.chip_requests(club_id uuid, requester_id uuid, approver_id uuid, status text);
  CREATE TABLE public.wallets(user_id uuid, balance numeric, locked_balance numeric);
  CREATE TABLE public.tournament_tickets(id uuid, club_id uuid, holder_id uuid, status text, value numeric);
  CREATE TABLE public.rakeback_period_payouts(id uuid, user_id uuid, status text);
  CREATE TABLE public.audit_trail(actor_id uuid, actor_role text, action text, target_type text, target_id uuid, club_id uuid,
    before_state jsonb, after_state jsonb, reason text);
  CREATE TABLE public.friendships(user_id uuid, friend_id uuid);
  CREATE TABLE public.friend_requests(sender_id uuid, recipient_id uuid);
  CREATE TABLE public.notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
  CREATE TABLE public.accounting_invoice_deliveries(notification_id uuid);
  CREATE TABLE public.push_outbox(accounting_notification_id uuid);
  ${personal}`;
const PEOPLE = `
  INSERT INTO clubs(id, name, owner_id) VALUES ('${CLUB}', 'Aces', '${OWNER}');
  INSERT INTO profiles(id, status) SELECT u, 'active' FROM unnest(ARRAY['${[OWNER, FORMER, ANN, PAT, GONE].join("','")}']::uuid[]) u;
  INSERT INTO club_members(club_id, user_id, role, agent_id, membership_lifecycle_status, status) VALUES
    ('${CLUB}', '${OWNER}', 'owner', NULL, 'active', 'active'), ('${CLUB}', '${FORMER}', 'player', '${OWNER}', 'active', 'active'),
    ('${CLUB}', '${ANN}', 'agent', '${OWNER}', 'active', 'active'), ('${CLUB}', '${PAT}', 'player', '${ANN}', 'active', 'active'),
    -- In force by its lifecycle and suspended by staff: nobody can move this member to another agent.
    ('${CLUB}', '${GONE}', 'player', '${FORMER}', 'active', 'suspended');
  INSERT INTO agents(club_id, user_id, status) VALUES ('${CLUB}', '${FORMER}', 'suspended'), ('${CLUB}', '${ANN}', 'active');`;

const doors = ({ sql, one }: ScratchPostgres) => {
  sql(SCHEMA);
  sql(`SET check_function_bodies = off; ${LIVE}
    REVOKE ALL ON FUNCTION public.fn_close_account(uuid) FROM PUBLIC; GRANT EXECUTE ON FUNCTION public.fn_close_account(uuid) TO service_role;`);
  sql(PEOPLE);
  const as = (claims: object, call: string) =>
    one(
      `SELECT set_config('request.jwt.claims', '${JSON.stringify(claims)}', false); SELECT ${call}`
    )
      .split('\n')
      .at(-1)!;
  return {
    sql,
    one,
    close: (who: string) =>
      JSON.parse(as({ role: 'service_role' }, `public.fn_close_account('${who}')`)),
    remove: (who: string) =>
      JSON.parse(
        as(
          { sub: OWNER, role: 'authenticated' },
          `public.fn_remove_settled_club_member('${CLUB}', '${who}')`
        )
      ),
    owed: (who: string) =>
      as({ role: 'service_role' }, `public.fn_agent_unsettled_commission('${CLUB}', '${who}')`),
    record: (who: string, set: string) =>
      sql(`UPDATE agents SET ${set} WHERE club_id = '${CLUB}' AND user_id = '${who}';`),
  };
};
const run = (name: string, work: (d: ReturnType<typeof doors>) => void) =>
  withScratchPostgres(name, (db) => work(doors(db)));

it(
  'BEFORE: whoever was an agent once can never close the account, with nothing open at all',
  () =>
    run('close-before-', (d) => {
      expect(d.close(FORMER)).toMatchObject({ ok: false, reason: 'club_agent' });
      // Without the record, a member nobody can move refuses it next.
      d.sql(`DELETE FROM agents WHERE user_id = '${FORMER}'`);
      expect(d.close(FORMER)).toMatchObject({ ok: false, reason: 'downline' });
    }),
  120_000
);

it(
  'closes a former agent and an agent in office; the record is kept, suspended, and the books say how it stood',
  () =>
    run('close-after-', (d) => {
      d.sql(MIGRATION);
      expect(d.close(FORMER)).toMatchObject({ ok: true, departed_memberships: 1 });
      expect(d.close(ANN)).toMatchObject({ ok: false, reason: 'downline' });
      d.sql(`UPDATE club_members SET agent_id = '${OWNER}' WHERE user_id = '${PAT}'`);
      expect(d.close(ANN)).toMatchObject({ ok: true, departed_memberships: 1 });
      expect(
        d.one(`SELECT string_agg(a.status || ' ' || m.membership_lifecycle_status || ' ' || p.status || ' ' || (t.before_state ->> 'agent_status'), ', ' ORDER BY a.user_id)
               FROM agents a JOIN club_members m USING (club_id, user_id) JOIN profiles p ON p.id = a.user_id
               JOIN audit_trail t ON t.target_id = a.user_id`)
      ).toBe('suspended departed deleted suspended, suspended departed deleted active');
    }),
  120_000
);

it(
  'refuses for each thing still open, names it and the club, and writes nothing',
  () =>
    run('close-open-', (d) => {
      d.sql(MIGRATION);
      const was = d.one(
        `SELECT md5(string_agg(x::text, '')) FROM (SELECT to_jsonb(p) x FROM profiles p UNION ALL SELECT to_jsonb(m) FROM club_members m) s`
      );
      for (const [set, undo, words] of [
        [
          'agent_wallet_balance = 1250.5',
          'agent_wallet_balance = 0',
          '1,250.50 Chips In Your Agent Wallet',
        ],
        ['promo_wallet_balance = 3', 'promo_wallet_balance = 0', '3.00 Promo Chips'],
        ['credit_used = 40', 'credit_used = 0', '40.00 Credit Owed'],
        [
          'is_prepaid = false, credit_limit = 75',
          'is_prepaid = true, credit_limit = 0',
          '75.00 Credit Owed',
        ],
      ]) {
        d.record(FORMER, set);
        expect(d.close(FORMER)).toEqual({
          ok: false,
          reason: 'club_agent',
          open: words,
          club: 'Aces',
        });
        expect(d.remove(FORMER).error).toContain(words.replace('Your', 'Their'));
        d.record(FORMER, undo);
      }
      d.sql(`INSERT INTO agent_commissions VALUES ('${CLUB}', '${FORMER}', 7, now(), NULL)`);
      expect(d.close(FORMER)).toEqual({
        ok: false,
        reason: 'club_agent',
        open: '7.00 Commission Unpaid',
        club: 'Aces',
      });
      expect(d.remove(FORMER)).toEqual({
        success: false,
        error: 'Settle First: 7.00 Commission Unpaid.',
      });
      expect(
        d.one(
          `SELECT md5(string_agg(x::text, '')) FROM (SELECT to_jsonb(p) x FROM profiles p UNION ALL SELECT to_jsonb(m) FROM club_members m) s`
        )
      ).toBe(was);
    }),
  120_000
);

it(
  'commission unpaid is the same figure as before, for every edge of a paid week and of a launch',
  () =>
    run('close-commission-', (d) => {
      const week = (n: number) => `'2026-12-07 08:00+00'::timestamptz + interval '${n} days'`;
      d.sql(`INSERT INTO ca_launch_accounting_boundaries VALUES ('club', '${CLUB}', ${week(-14)}, NULL);
      INSERT INTO agent_commission_settlements SELECT '${CLUB}', '${FORMER}', ${week(0)} + k * interval '7 days', ${week(7)} + k * interval '7 days' FROM unnest(ARRAY[0, 1, 3]) k;
      -- One chip more at each step, on and a microsecond either side of every edge.
      INSERT INTO agent_commissions SELECT '${CLUB}', '${FORMER}', power(2, row_number() OVER (ORDER BY e, s))::numeric, ${week(0)} + e * interval '7 days' + s * interval '1 microsecond', NULL
        FROM generate_series(-3, 5) e, generate_series(-1, 1) s;
      INSERT INTO agent_commissions VALUES ('${CLUB}', '${FORMER}', 999, ${week(16)}, now());`);
      const before = d.owed(FORMER);
      expect(Number(before)).toBeGreaterThan(0);
      d.sql(MIGRATION);
      expect(d.owed(FORMER)).toBe(before);
      d.sql(`UPDATE ca_launch_accounting_boundaries SET undone_at = now()`);
      expect(Number(d.owed(FORMER))).toBeGreaterThan(Number(before));
      d.sql(`DELETE FROM agent_commission_settlements`);
      expect(Number(d.owed(FORMER))).toBe(
        Number(d.one(`SELECT sum(amount) FROM agent_commissions WHERE settled_at IS NULL`))
      );
    }),
  120_000
);

it(
  'commission from before a launch, which nobody can be paid, no longer keeps an account open',
  () =>
    run('close-launch-', (d) => {
      d.sql(`INSERT INTO ca_launch_accounting_boundaries VALUES ('club', '${CLUB}', '2026-09-01', NULL);
      INSERT INTO agent_commissions VALUES ('${CLUB}', '${FORMER}', 5, '2026-08-01', NULL);`);
      const check = `SELECT public.fn_ca_gdpr_financial_precheck('${FORMER}') ->> 'clear'`;
      expect(d.one(check)).toBe('false');
      d.sql(MIGRATION);
      expect(d.one(check)).toBe('true');
      expect(d.close(FORMER).ok).toBe(true);
    }),
  120_000
);

it(
  'removes a member whose cash out is finished, and the agent who approved it; an open one refuses both',
  () =>
    run('remove-cash-out-', (d) => {
      const refused = {
        success: false,
        error: "Resolve This Member's Cashout Requests First",
      };
      // Nobody is under the agent, so the cash out is the only thing in question for either of them.
      d.sql(`UPDATE club_members SET agent_id = '${OWNER}' WHERE user_id = '${PAT}';
        INSERT INTO cashout_requests VALUES ('${id(700)}', '${CLUB}', '${PAT}', '${ANN}', 'approved', now());`);
      // The fault, on production's own body: finished, and refused all the same.
      expect(d.remove(PAT)).toEqual(refused);
      d.sql(MIGRATION);
      for (const open of [
        `status = 'pending', completed_at = NULL`,
        `status = 'approved', completed_at = NULL`,
        `status = 'cancelling', completed_at = NULL`,
        `status = 'completing', completed_at = NULL`,
      ]) {
        d.sql(`UPDATE cashout_requests SET ${open}`);
        expect([open, d.remove(PAT)]).toEqual([open, refused]);
        expect([open, d.remove(ANN)]).toEqual([open, refused]);
      }
      d.sql(`UPDATE cashout_requests SET status = 'approved', completed_at = now()`);
      expect(d.remove(PAT)).toMatchObject({ success: true });
      expect(d.remove(ANN)).toMatchObject({ success: true });
    }),
  120_000
);

it(
  'an entry of a cancelled or finished event refuses nobody; one of a running event does',
  () =>
    run('remove-entry-', (d) => {
      const refused = {
        success: false,
        error: "Settle This Member's Tournament Entry First",
      };
      d.sql(`INSERT INTO tournaments VALUES ('${id(800)}', '${CLUB}', 'CANCELLED');
        INSERT INTO tournament_players VALUES ('${PAT}', '${id(800)}', 'registered');`);
      expect(d.remove(PAT)).toEqual(refused);
      d.sql(MIGRATION);
      for (const status of ['REGISTERING', 'RUNNING']) {
        d.sql(`UPDATE tournaments SET status = '${status}'`);
        expect([status, d.remove(PAT)]).toEqual([status, refused]);
      }
      d.sql(`UPDATE tournaments SET status = 'CANCELLED'`);
      expect(d.remove(PAT)).toMatchObject({ success: true });
      d.sql(
        `UPDATE tournaments SET status = 'COMPLETED'; UPDATE tournament_players SET user_id = '${FORMER}'`
      );
      expect(d.remove(FORMER)).toMatchObject({ success: true });
    }),
  120_000
);
