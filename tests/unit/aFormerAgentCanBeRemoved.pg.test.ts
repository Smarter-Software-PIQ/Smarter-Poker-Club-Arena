import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { isSafePlainMessage } from '../../src/utils/safeErrorMessage';
import { withScratchPostgres, type ScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * A FORMER AGENT CAN BE REMOVED AND COMES BACK AS HE WAS (2027-01-02), on real isolated PostgreSQL and
 * production's own bodies: the two faults are shown on them first, then the migration is installed.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
const LIVE = readFileSync(resolve(__dirname, '../fixtures/former-agent/live-20270102.sql'), 'utf8');
const MIGRATION = readFileSync(
  resolve(DIR, readdirSync(DIR).find((name) => name.startsWith('20270102105450'))!),
  'utf8'
);
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CLUB = id(900);
const [OWNER, ANN, FORMER, PAT, GONE, BEN, CAL] = [1, 2, 3, 4, 5, 6, 7].map(id);

const SCHEMA = String.raw`
  SET check_function_bodies = off;
  CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA smarter_private;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
  CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
  CREATE TABLE public.clubs(id uuid PRIMARY KEY, name text, owner_id uuid, requires_approval boolean, lifecycle_status text DEFAULT 'active');
  CREATE TABLE public.profiles(id uuid PRIMARY KEY, status text, is_admin boolean, is_horse boolean);
  CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text DEFAULT 'player', status text DEFAULT 'active',
    is_active boolean DEFAULT true, is_bot boolean, agent_id uuid, parent_agent_id uuid, nickname text,
    chip_balance numeric DEFAULT 0, held_chips numeric DEFAULT 0, locked_chips integer DEFAULT 0, promo_balance numeric DEFAULT 0,
    credit_used numeric DEFAULT 0, diamonds integer DEFAULT 0, player_rakeback_pct numeric, rakeback_rate numeric, commission_rate numeric,
    membership_lifecycle_status text DEFAULT 'active', departed_at timestamptz, departed_by uuid, departure_reason text,
    updated_at timestamptz, PRIMARY KEY (club_id, user_id));
  CREATE TABLE public.agents(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, user_id uuid, role text, status text,
    parent_agent_id uuid, commission_rate numeric, player_rakeback_rate numeric, is_prepaid boolean, credit_limit numeric DEFAULT 0,
    credit_used numeric DEFAULT 0, agent_wallet_balance numeric DEFAULT 0, promo_wallet_balance numeric DEFAULT 0, updated_at timestamptz);
  CREATE TABLE public.agent_commissions(club_id uuid, user_id uuid, amount numeric, created_at timestamptz DEFAULT now(), settled_at timestamptz);
  CREATE TABLE public.agent_commission_settlements(club_id uuid, user_id uuid, period_start timestamptz, period_end timestamptz);
  CREATE TABLE public.ca_money_rpc_registry(proname text PRIMARY KEY, status text, notes text);
  CREATE TABLE public.audit_trail(actor_id uuid, actor_role text, action text, target_type text, target_id uuid,
    club_id uuid, before_state jsonb, after_state jsonb, reason text, created_at timestamptz DEFAULT clock_timestamp());
  -- What else a removal reads; nobody here has any of it.
  CREATE TABLE public.tables(id uuid, club_id uuid); CREATE TABLE public.table_seats(table_id uuid, user_id uuid, left_at timestamptz);
  CREATE TABLE public.tournaments(id uuid, club_id uuid); CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text);
  CREATE TABLE public.cashout_requests(id uuid, club_id uuid, player_id uuid, agent_id uuid, status text);
  CREATE TABLE public.chip_escrow(cashout_request_id uuid, player_id uuid, released_at timestamptz);
  CREATE TABLE public.chip_escrow_holds(club_id uuid, user_id uuid, status text);
  CREATE TABLE public.tournament_tickets(club_id uuid, holder_id uuid, status text);
  CREATE TABLE public.chip_requests(club_id uuid, requester_id uuid, approver_id uuid, status text);
  CREATE FUNCTION public.is_club_admin(c uuid, u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM public.clubs WHERE id = c AND owner_id = u) $$;
  CREATE FUNCTION public.fn_audit_actor_role(c uuid, u uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'owner' $$;
  CREATE FUNCTION public.fn_club_membership_lock(u uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
  CREATE FUNCTION public.fn_club_membership_cap() RETURNS integer LANGUAGE sql AS $$ SELECT 10 $$;
  CREATE FUNCTION public.fn_club_membership_count(u uuid, c uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
  CREATE FUNCTION public.fn_ca_commerce_admit(k text, c uuid, action text, door text, u uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"allowed":true}'::jsonb $$;
  CREATE FUNCTION public.fn_join_club_membership_impl(c uuid) RETURNS jsonb LANGUAGE sql AS $$
    SELECT to_jsonb(m) FROM public.club_members m WHERE m.club_id = c AND m.user_id = auth.uid() $$;
  CREATE FUNCTION public.fn_raise_notification(uuid, text, text, text, text, jsonb) RETURNS void LANGUAGE sql AS $$ SELECT $$;
  CREATE FUNCTION public.fn_agent_unsettled_commission(c uuid, u uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
    SELECT coalesce(sum(amount), 0) FROM public.agent_commissions WHERE club_id = c AND user_id = u AND settled_at IS NULL $$;
  CREATE FUNCTION public.fn_cashier_member_is_active(p_club uuid, p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id=p_club AND m.user_id=p_user
      AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=m.user_id AND p.status='deleted')
      AND coalesce(m.status,'active') IN ('active','approved')
      AND (coalesce(m.role,'player') NOT IN ('super_agent','agent','sub_agent')
        OR EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id=m.club_id AND a.user_id=m.user_id AND a.status='active'))) $$;`;
const TRIGGERS = `
  CREATE TRIGGER trg_club_members_guard_lifecycle_write BEFORE UPDATE ON public.club_members FOR EACH ROW EXECUTE FUNCTION public.fn_guard_membership_lifecycle_write();
  CREATE TRIGGER trg_club_members_no_agent_cycle_upd BEFORE UPDATE OF agent_id ON public.club_members FOR EACH ROW
    WHEN (new.agent_id IS NOT NULL AND new.agent_id IS DISTINCT FROM old.agent_id) EXECUTE FUNCTION public.fn_club_members_no_agent_cycle();
  CREATE TRIGGER zz_guard_agent_agreement BEFORE INSERT OR UPDATE OF id, user_id, club_id, parent_agent_id, role, commission_rate, player_rakeback_rate, credit_limit
    ON public.agents FOR EACH ROW EXECUTE FUNCTION public.fn_guard_agent_agreement();
  INSERT INTO clubs VALUES ('${CLUB}', 'Aces', '${OWNER}', false);
  INSERT INTO profiles SELECT user_id, 'active' FROM unnest(ARRAY['${[OWNER, ANN, FORMER, PAT, GONE, BEN, CAL].join("','")}']::uuid[]) user_id;
  INSERT INTO club_members(club_id, user_id, role, agent_id, nickname) VALUES
    ('${CLUB}', '${OWNER}', 'owner', NULL, NULL), ('${CLUB}', '${ANN}', 'agent', '${OWNER}', 'Annie'),
    -- An agent for an hour, a player since; the club keeps his record.
    ('${CLUB}', '${FORMER}', 'player', '${OWNER}', NULL), ('${CLUB}', '${PAT}', 'player', '${ANN}', NULL),
    ('${CLUB}', '${GONE}', 'player', '${ANN}', NULL), ('${CLUB}', '${BEN}', 'sub_agent', '${ANN}', NULL), ('${CLUB}', '${CAL}', 'player', '${BEN}', NULL);
  INSERT INTO agents(id, club_id, user_id, role, status, commission_rate, player_rakeback_rate, is_prepaid) VALUES
    ('${id(52)}', '${CLUB}', '${ANN}', 'agent', 'active', 0.3, 0.1, true), ('${id(53)}', '${CLUB}', '${FORMER}', 'agent', 'suspended', 0.2, 0, true);
  INSERT INTO agents(id, club_id, user_id, role, status, parent_agent_id, commission_rate, player_rakeback_rate, is_prepaid) VALUES
    ('${id(56)}', '${CLUB}', '${BEN}', 'sub_agent', 'active', '${id(52)}', 0.1, 0, true);`;

const doors = ({ sql, one }: ScratchPostgres) => {
  sql(SCHEMA);
  sql(`SET check_function_bodies = off; ${LIVE}`);
  sql(TRIGGERS);
  const as = (who: string, call: string) =>
    JSON.parse(
      one(`SELECT set_config('request.jwt.claims', '{"sub":"${who}"}', false); SELECT ${call}`)
        .split('\n')
        .at(-1)!
    );
  return {
    sql,
    one,
    remove: (who: string) => as(OWNER, `public.fn_remove_settled_club_member('${CLUB}', '${who}')`),
    back: (who: string) => as(OWNER, `public.fn_bring_back_club_member('${CLUB}', '${who}')`),
    joins: (who: string) => as(who, `public.fn_join_club('${CLUB}')`),
    toPlayer: (who: string) =>
      as(
        OWNER,
        `smarter_private.apply_club_role(false, '${CLUB}', '${who}', 'player', '${OWNER}')`
      ),
    agent: (who: string, set: string) =>
      sql(`UPDATE agents SET ${set} WHERE club_id = '${CLUB}' AND user_id = '${who}';`),
    is: (who: string) =>
      JSON.parse(
        one(`SELECT jsonb_build_object('role', m.role, 'status', m.status, 'here', m.membership_lifecycle_status = 'active',
               'under', m.agent_id, 'nickname', m.nickname, 'record', to_jsonb(a) - 'updated_at')
               FROM club_members m LEFT JOIN agents a USING (club_id, user_id) WHERE m.user_id = '${who}'`)
      ),
  };
};
const run = (name: string, work: (d: ReturnType<typeof doors>) => void) =>
  withScratchPostgres(name, (db) => work(doors(db)));

it(
  'BEFORE: a former agent can never be removed, and a removed player holds his agent for good',
  () =>
    run('former-agent-before-', (d) => {
      expect(d.remove(FORMER)).toMatchObject({
        success: false,
        error: expect.stringContaining('Agent Wallet'),
      });
      d.sql(
        `UPDATE club_members SET agent_id = '${OWNER}' WHERE user_id IN ('${PAT}', '${CAL}', '${BEN}')`
      );
      expect(d.remove(GONE).success).toBe(true);
      expect(d.toPlayer(ANN)).toMatchObject({ success: false, downline_count: 1 });
    }),
  120_000
);

it(
  'removes who has nothing open, names what is open, and brings an agent back on his terms',
  () =>
    run('former-agent-after-', (d) => {
      d.sql(MIGRATION);
      const was = d.is(FORMER);
      expect(d.remove(FORMER)).toMatchObject({ success: true });
      expect(d.is(FORMER)).toMatchObject({ here: false, record: was.record });
      expect(d.back(FORMER)).toMatchObject({ success: true, role: 'player' });
      expect(d.is(FORMER)).toEqual(was);

      // Everything still open is named, in words the screen shows.
      const refused = (words: string) => {
        const answer = d.remove(BEN);
        expect(answer).toEqual({ success: false, error: `Settle First: ${words}.` });
        expect(isSafePlainMessage(answer.error)).toBe(true);
        expect(d.is(BEN).here).toBe(true);
      };
      refused('1 Player Under Them');
      d.agent(BEN, 'agent_wallet_balance = 1250.5, promo_wallet_balance = 3');
      refused('1,250.50 Chips In Their Agent Wallet, 3.00 Promo Chips, 1 Player Under Them');
      d.agent(BEN, 'agent_wallet_balance = 0, promo_wallet_balance = 0, credit_used = 40');
      d.sql(`INSERT INTO agent_commissions VALUES ('${CLUB}', '${BEN}', 7)`);
      refused('40.00 Credit Owed, 7.00 Commission Unpaid, 1 Player Under Them');
      // All of it at once, in large figures, still fits what the screen lets through.
      d.agent(
        BEN,
        'agent_wallet_balance = 7654321.5, promo_wallet_balance = 54321.25, credit_used = 987654.5'
      );
      refused(
        '7,654,321.50 Chips In Their Agent Wallet, 54,321.25 Promo Chips, 987,654.50 Credit Owed, 7.00 Commission Unpaid, 1 Player Under Them'
      );
      d.agent(BEN, 'agent_wallet_balance = 0, promo_wallet_balance = 0, credit_used = 0');
      d.sql(`UPDATE agent_commissions SET settled_at = now()`);

      // His player left: nobody in force is under him, so he may go, and is an agent again when he returns.
      expect(d.remove(CAL).success).toBe(true);
      const agent = d.is(BEN);
      expect(d.remove(BEN).success).toBe(true);
      expect(d.is(BEN)).toMatchObject({
        here: false,
        role: 'sub_agent',
        record: { status: 'suspended' },
      });
      expect(d.back(BEN).success).toBe(true);
      expect(d.is(BEN)).toEqual(agent);
      expect(d.back(CAL).success).toBe(true);
      expect(d.is(CAL).under).toBe(BEN);
    }),
  120_000
);

it(
  'makes an agent a player once nobody in force is under him, and strands nobody who returns',
  () =>
    run('former-agent-role-', (d) => {
      d.sql(MIGRATION);
      expect(d.toPlayer(ANN)).toMatchObject({ success: false, downline_count: 3 });
      expect(d.remove(CAL).success && d.remove(BEN).success && d.remove(GONE).success).toBe(true);
      expect(d.toPlayer(ANN)).toMatchObject({ success: false, downline_count: 1 });
      expect(d.remove(PAT).success).toBe(true);

      d.agent(ANN, 'promo_wallet_balance = 2');
      expect(d.toPlayer(ANN)).toMatchObject({
        success: false,
        error: expect.stringContaining('promo wallet still holds 2.00'),
      });
      d.agent(ANN, 'promo_wallet_balance = 0, agent_wallet_balance = 9');
      expect(d.toPlayer(ANN)).toMatchObject({
        success: false,
        error: expect.stringContaining('agent wallet still holds 9.00'),
      });
      d.agent(ANN, 'agent_wallet_balance = 0, credit_used = 5');
      expect(d.toPlayer(ANN)).toMatchObject({
        success: false,
        error: expect.stringContaining('they still owe 5.00'),
      });
      d.agent(ANN, 'credit_used = 0');
      // Commission does not refuse it: he stays a member, and it is paid to him.
      d.sql(`INSERT INTO agent_commissions VALUES ('${CLUB}', '${ANN}', 7)`);
      expect(d.toPlayer(ANN)).toMatchObject({ success: true, unclaimed_commission: 7 });

      // Ann leads nobody now, so whoever returns stands under the owner, a sub agent without a parent.
      expect(d.back(GONE).success).toBe(true);
      expect(d.is(GONE)).toMatchObject({ here: true, under: OWNER });
      expect(d.back(BEN).success).toBe(true);
      expect(d.is(BEN)).toMatchObject({
        role: 'sub_agent',
        under: OWNER,
        record: { status: 'active', parent_agent_id: null, commission_rate: 0.1 },
      });
      // The same through the other doors: joining again, and being let back in after a suspension.
      expect(d.joins(PAT)).toMatchObject({ role: 'player', agent_id: OWNER });
      d.sql(`UPDATE club_members SET status = 'suspended', agent_id = '${ANN}' WHERE user_id = '${PAT}';
           UPDATE club_members SET status = 'active' WHERE user_id = '${PAT}';`);
      expect(d.is(PAT).under).toBe(OWNER);
    }),
  120_000
);

it(
  'a removed agent who joins again by himself is a player',
  () =>
    run('former-agent-joins-', (d) => {
      d.sql(MIGRATION);
      expect(d.remove(CAL).success && d.remove(BEN).success).toBe(true);
      expect(d.joins(BEN)).toMatchObject({ role: 'player', membership_lifecycle_status: 'active' });
      expect(d.is(BEN)).toMatchObject({
        under: ANN,
        record: { status: 'suspended', commission_rate: 0.1 },
      });
    }),
  120_000
);
