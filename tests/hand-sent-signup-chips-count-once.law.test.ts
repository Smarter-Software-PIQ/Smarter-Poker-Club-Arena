/**
 * LAW: HAND SENT SIGNUP CHIPS COUNT ONCE, AND A BREAK NEVER EATS THEM (2026-12-24).
 *
 * Dan, 2026-12-24, about one new player: find out why he did not get his 25 by itself
 * and fix it at the root.
 *
 * WHAT BROKE: fn_ca_signup_bonus never read the 25 promo chips the owner sends by
 * hand, so it paid the same signup again when the phone was verified (five
 * players). It also answered 'frozen' during an engine break and kept no record,
 * so nothing could finish that payment. And a December player who paid
 * the 1 USD VIP before verifying had the free 25 written down as the VIP 25.
 *
 * Runs production's own bodies on a real scratch PostgreSQL, shows each failure,
 * installs the shipped migration and shows each one gone.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadAwareTestTimeout } from '../scripts/ci/load-aware-test-timeout.mjs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const NEW = readFileSync(
  join(
    MIGRATIONS,
    readdirSync(MIGRATIONS).find((f) => f.includes('_hand_sent_signup_chips_count_once_'))!
  ),
  'utf8'
);
const SETTLE = readFileSync(
  join(
    MIGRATIONS,
    readdirSync(MIGRATIONS).find((f) => f.includes('_december_twenty_third_signup_chips_'))!
  ),
  'utf8'
);
const BEFORE = readFileSync(join(ROOT, 'tests/fixtures/signup-chips-20261224/before.sql'), 'utf8');

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

let scratch = '';
let socketDir = '';
let started = false;

function run(sql: string) {
  return spawnSync(
    `${PG_BIN}/psql`,
    [
      ...['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir],
      ...['-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    ],
    { input: sql, encoding: 'utf8', env }
  );
}
function psql(sql: string) {
  const r = run(sql);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const OWNER = '47965354-0e56-43ef-931c-ddaab82af765';
const AGENT = '00000000-0000-0000-0000-0000000000aa';
const KINGS = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const UNION = 'fade0000-0000-0000-0000-000000000001';
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

/** A member of KINGS CLUB who signed up at `at`. */
const player = (user: string, at = '2026-12-24 20:11:59+00', verified = false) => `
  INSERT INTO auth.users VALUES ('${user}', 'p@example.test', '${at}');
  INSERT INTO public.profiles (id, created_at, phone_verified) VALUES ('${user}', '${at}', ${verified});
  INSERT INTO public.club_members (club_id, user_id, role, status)
  VALUES ('${KINGS}', '${user}', 'player', 'active');`;
const send = (
  user: string,
  o: Partial<Record<'amount' | 'from' | 'type' | 'at' | 'reversed', string>> = {}
) => `
  INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, created_at, is_reversed)
  VALUES ('${KINGS}', '${o.from ?? OWNER}', '${user}', ${o.amount ?? '25'},
          '${o.type ?? 'promo_wallet_send'}', '${o.at ?? '2026-12-24 20:21:31+00'}', ${o.reversed ?? 'false'});`;
const vip = (user: string) => `
  INSERT INTO public.vip_signup_promo_awards (user_id, stripe_invoice_id, amount_paid_cents, diamonds_status, chips_status)
  VALUES ('${user}', 'in_${user.slice(-6)}', 100, 'granted', 'pending');`;
const verify = (user: string) =>
  psql(`UPDATE public.profiles SET phone_verified = true WHERE id = '${user}';`);
const freeze = (on: boolean) => psql(`UPDATE public.test_break SET frozen = ${on};`);
const bonus = (user: string) => psql(`SELECT public.fn_ca_signup_bonus('${user}') ->> 'status';`);
const claim = (user: string) =>
  psql(`SELECT public.fn_sp_vip_signup_promo_claim_chips('${user}') ->> 'status';`);
const finish = () => JSON.parse(psql('SELECT public.fn_ca_finish_break_held_signup_chips();'));
const paid = (user: string) =>
  Number(psql(`SELECT COALESCE(sum(amount), 0) FROM public.test_paid WHERE user_id = '${user}';`));
const vipStatus = (user: string) =>
  psql(`SELECT chips_status FROM public.vip_signup_promo_awards WHERE user_id = '${user}';`);

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-hand-sent-signup-'));
  socketDir = scratchPostgresSocket();
  const data = join(scratch, 'd');
  const log = join(scratch, 'pg.log');
  execFileSync(
    `${PG_BIN}/initdb`,
    ['--no-sync', '-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale'],
    {
      env,
      stdio: 'pipe',
    }
  );
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      [
        '-D',
        data,
        '-l',
        log,
        '-o',
        `${scratchPostgresListenOptions(socketDir)} -F -c synchronous_commit=off -c full_page_writes=off`,
        '-w',
        'start',
      ],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA smarter_private; CREATE SCHEMA auth; CREATE SCHEMA extensions;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, created_at timestamptz, phone text,
      phone_verified boolean, email_verified boolean, referred_by uuid, is_horse boolean);
    CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text, owner_id uuid, requires_approval boolean);
    CREATE TABLE public.union_clubs (club_id uuid, union_id uuid);
    CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, status text, tier text,
      rank_level integer, orange_ball_status text, chip_balance numeric DEFAULT 0, promo_balance numeric DEFAULT 0,
      agent_id uuid, is_active boolean DEFAULT true, membership_lifecycle_status text DEFAULT 'active',
      departed_at timestamptz, departed_by uuid, departure_reason text, joined_at timestamptz DEFAULT now(),
      created_at timestamptz DEFAULT now(), updated_at timestamptz, PRIMARY KEY (club_id, user_id));
    CREATE TABLE public.club_invite_attributions (user_id uuid, club_id uuid, status text, joined_at timestamptz);
    CREATE TABLE public.club_invite_ticket_queue (user_id uuid, offer_type text, auto_payout_status text,
      auto_payout_transaction_id uuid);
    CREATE TABLE smarter_private.club_invite_join_notifications (club_id uuid, member_user_id uuid, state text);
    CREATE TABLE smarter_private.sp_real_humans (id uuid, created_at timestamptz);
    CREATE TABLE public.ca_signup_bonus_reviews (user_id uuid, decision text);
    CREATE TABLE public.ca_bankroll_challenge_entries (user_id uuid PRIMARY KEY, club_id uuid,
      started_at timestamptz, time_limit_days integer, status text, ended_reason text, ended_detail text,
      ended_at timestamptz, target_amount numeric DEFAULT 1000, updated_at timestamptz);
    CREATE TABLE public.chip_ledger (id uuid, to_entity_id uuid, to_type text, from_type text, amount numeric,
      category text, correlation_id uuid, metadata jsonb);
    CREATE TABLE public.chip_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid,
      from_user_id uuid, to_user_id uuid, amount numeric, transaction_type text, created_at timestamptz,
      is_reversed boolean, clawed_back boolean DEFAULT false);
    CREATE TABLE public.vip_signup_promo_awards (user_id uuid PRIMARY KEY, stripe_invoice_id text,
      amount_paid_cents integer, diamonds_status text, chips_status text, chips_detail jsonb,
      reversed_at timestamptz, updated_at timestamptz);
    CREATE TABLE public.sp_signup_welcome_back_awards (user_id uuid PRIMARY KEY, signed_up_at timestamptz NOT NULL,
      status text NOT NULL, amount numeric NOT NULL, union_id uuid NOT NULL, club_id uuid, op_id uuid NOT NULL,
      transaction_id uuid, awarded_at timestamptz, email text, phone text, last_error text, failed_at timestamptz,
      notification_at timestamptz, updated_at timestamptz DEFAULT now());
    CREATE TABLE public.financial_alerts (severity text, source text, message text, context jsonb,
      resolved boolean DEFAULT false, resolved_at timestamptz, resolution text);
    CREATE TABLE public.ca_money_rpc_registry (proname text, status text, notes text);

    CREATE TABLE public.test_break (frozen boolean);
    INSERT INTO public.test_break VALUES (false);
    CREATE TABLE public.test_paid (op uuid PRIMARY KEY, user_id uuid, amount numeric);
    CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT frozen FROM public.test_break';
    CREATE FUNCTION public.fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION public.fn_club_membership_lock(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION public.fn_club_invite_emit_joined(uuid, uuid) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION public.fn_raise_notification(uuid, text, text, text, text, jsonb) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION smarter_private.bankroll_challenge_earned_credit(text, text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION smarter_private.vip_resolve_paid_invoice_alert(text) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION smarter_private.vip_signup_promo_qualified(p uuid) RETURNS boolean LANGUAGE sql AS
      'SELECT EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a WHERE a.user_id = p AND a.reversed_at IS NULL)';
    -- The bank: one payment per key, as production's does.
    CREATE FUNCTION public.fn_promo_disburse(text, uuid, text, p_user uuid, p_amount numeric, text, uuid, p_op uuid)
    RETURNS jsonb LANGUAGE plpgsql AS $bank$
    BEGIN
      INSERT INTO public.test_paid VALUES (p_op, p_user, p_amount) ON CONFLICT DO NOTHING;
      RETURN jsonb_build_object('success', true, 'replayed', NOT FOUND, 'amount', p_amount,
        'transaction_id', gen_random_uuid(), 'recipient_after', p_amount);
    END $bank$;
    CREATE FUNCTION public.test_human() RETURNS trigger LANGUAGE plpgsql AS $h$
    BEGIN INSERT INTO smarter_private.sp_real_humans VALUES (NEW.id, NEW.created_at); RETURN NULL; END $h$;
    CREATE TRIGGER human AFTER INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.test_human();
    INSERT INTO public.clubs VALUES ('${KINGS}', 'KINGS CLUB', '${OWNER}', false);
    INSERT INTO public.union_clubs VALUES ('${KINGS}', '${UNION}');
    ${BEFORE}
    CREATE TRIGGER vip_note_welcome_chips AFTER INSERT OR UPDATE OF status ON public.sp_signup_welcome_back_awards
      FOR EACH ROW WHEN (NEW.status = 'awarded') EXECUTE FUNCTION smarter_private.vip_note_welcome_chips();
    REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) FROM PUBLIC;
  `);
}, loadAwareTestTimeout(180_000));

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
}, loadAwareTestTimeout(180_000));

describe('what the doors did before', () => {
  it('paid a player the owner had already paid by hand', () => {
    psql(player(id(1)) + send(id(1)));
    verify(id(1));
    expect(claim(id(1))).toBe('granted');
    expect(paid(id(1))).toBe(25);
  });

  it('kept the 25 a player who paid 1 USD before verifying was still owed', () => {
    psql(player(id(2)) + vip(id(2)));
    verify(id(2));
    expect(bonus(id(2))).toBe('granted');
    expect(vipStatus(id(2))).toBe('granted');
    expect(claim(id(2))).toBe('already_granted');
    expect(paid(id(2))).toBe(25);
  });
});

describe('what they do now', () => {
  const HAND_PAID = id(10);
  const ALREADY = id(11);

  it('installs on production bodies, with its pins, and records a hand payment already made', () => {
    psql(player(HAND_PAID) + send(HAND_PAID));
    // Refused by a break before the migration, sent an ordinary amount: not recorded.
    psql(player(ALREADY) + send(ALREADY, { amount: '35' }));
    const r = run(NEW);
    expect(r.status, r.stderr).toBe(0);
    expect(
      psql(`SELECT status, amount, last_error,
                   transaction_id = (SELECT id FROM public.chip_transactions WHERE to_user_id = '${HAND_PAID}')
              FROM public.sp_signup_welcome_back_awards WHERE user_id = '${HAND_PAID}';`)
    ).toBe('awarded|25|sent by the club owner by hand|t');
    expect(
      psql(
        `SELECT count(*) FROM public.sp_signup_welcome_back_awards WHERE user_id = '${ALREADY}';`
      )
    ).toBe('0');
  });

  it('never pays the hand paid player again, by any door', () => {
    verify(HAND_PAID);
    expect([bonus(HAND_PAID), claim(HAND_PAID), bonus(HAND_PAID)]).toEqual(
      Array(3).fill('already_claimed')
    );
    expect(paid(HAND_PAID)).toBe(0);
  });

  it('still pays him the separate 25 if he joins VIP for 1 USD', () => {
    psql(vip(HAND_PAID));
    expect(bonus(HAND_PAID)).toBe('already_claimed');
    expect(vipStatus(HAND_PAID)).toBe('pending');
    expect(claim(HAND_PAID)).toBe('granted');
    expect(claim(HAND_PAID)).toBe('already_granted');
    expect(paid(HAND_PAID)).toBe(25);
  });

  it('counts a send made after the migration too', () => {
    psql(player(id(12), undefined, true) + send(id(12)));
    expect(claim(id(12))).toBe('already_claimed');
    expect(paid(id(12))).toBe(0);
  });

  it.each([
    ['another amount', { amount: '20' }],
    ['a send from an agent', { from: AGENT }],
    ['an ordinary cashier send', { type: 'agent_wallet_send' }],
    ['a gift more than a day after signup', { at: '2026-12-25 20:12:00+00' }],
    ['a send that was reversed', { reversed: 'true' }],
  ])('never lets %s cancel the bonus', (_name, o) => {
    const user = psql('SELECT gen_random_uuid();');
    psql(player(user, undefined, true) + send(user, o));
    expect(claim(user)).toBe('granted');
    expect(paid(user)).toBe(25);
  });

  it('pays both 25s to a player who paid 1 USD before verifying', () => {
    psql(player(id(20)) + vip(id(20)));
    verify(id(20));
    expect(bonus(id(20))).toBe('granted');
    expect(vipStatus(id(20))).toBe('pending');
    expect(claim(id(20))).toBe('granted');
    expect(paid(id(20))).toBe(50);
  });

  it('leaves a signup outside December exactly as it was: one 25 with the 1 USD VIP', () => {
    const user = id(21);
    psql(
      player(user, '2026-12-10 12:00:00+00', true) + send(user, { at: '2026-12-10 13:00:00+00' })
    );
    expect(bonus(user)).toBe('vip_signup_required');
    psql(vip(user));
    expect(claim(user)).toBe('granted');
    expect([vipStatus(user), paid(user)]).toEqual(['granted', 25]);
  });

  it('finishes what a break refused when the break releases, once, with nobody reopening the app', () => {
    const [free, both, hand, unverified] = [id(30), id(31), id(32), id(33)];
    psql(player(free, undefined, true) + player(both, undefined, true) + vip(both));
    psql(player(hand, undefined, true) + send(hand) + player(unverified));
    freeze(true);
    expect([bonus(free), claim(both), bonus(hand), bonus(unverified)]).toEqual([
      'frozen',
      'frozen',
      'frozen',
      'phone_not_verified',
    ]);
    expect(finish()).toMatchObject({ ok: false, status: 'frozen' });
    expect([paid(free), paid(both), paid(hand)]).toEqual([0, 0, 0]);
    freeze(false);
    expect(finish()).toMatchObject({ ok: true, settled: 3, left: 0, more: false });
    expect([paid(free), paid(both), paid(hand), paid(unverified)]).toEqual([25, 50, 0, 0]);
    expect(finish()).toMatchObject({ ok: true, settled: 0 });
    expect(claim(free)).toBe('already_claimed');
    expect([paid(free), paid(both)]).toEqual([25, 50]);
    expect(
      psql(
        `SELECT count(*) FROM smarter_private.signup_chips_held_by_break WHERE settled_at IS NULL;`
      )
    ).toBe('0');
  });

  it('holds only a payment that was owed, and keeps one it could not settle', () => {
    const old = id(40);
    psql(player(old, '2026-12-10 12:00:00+00', true));
    freeze(true);
    expect(bonus(old)).toBe('frozen');
    expect(
      psql(
        `SELECT count(*) FROM smarter_private.signup_chips_held_by_break WHERE user_id = '${old}';`
      )
    ).toBe('0');
    const stuck = id(41);
    psql(player(stuck, undefined, true));
    bonus(stuck);
    freeze(false);
    psql(
      `ALTER FUNCTION public.fn_promo_disburse(text, uuid, text, uuid, numeric, text, uuid, uuid) RENAME TO bank_away;`
    );
    expect(finish()).toMatchObject({ settled: 0, left: 1, more: false });
    psql(
      `ALTER FUNCTION public.bank_away(text, uuid, text, uuid, numeric, text, uuid, uuid) RENAME TO fn_promo_disburse;`
    );
    expect(finish()).toMatchObject({ settled: 1, left: 0 });
    expect(paid(stuck)).toBe(25);
  });

  it('settles the players the ruling names once, and skips one already made whole', () => {
    const [owed, whole] = [
      'dd93a33f-1963-448f-b817-717d159f34fa',
      '4186ac36-c39f-4705-a429-44aea01cf758',
    ];
    const paidVip = '8e1eeea2-a5aa-4db2-8186-257f5b0059bc';
    const at = '2026-12-23 18:00:00+00';
    psql(
      player(owed, at, true) + player(whole, at, true) + player(paidVip, at, true) + vip(paidVip)
    );
    psql(send(whole, { from: AGENT, at: '2026-12-24 19:00:00+00' }));
    // One payment written on both receipts, as the doors did before Dec 23's install.
    psql(`INSERT INTO public.sp_signup_welcome_back_awards
            (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id)
          VALUES ('${paidVip}', '${at}', 'awarded', 25, '${UNION}', '${KINGS}',
                  md5('kingfish-signup-bonus:${paidVip}')::uuid, '${id(99)}');
          UPDATE public.vip_signup_promo_awards SET chips_status = 'granted',
                 chips_detail = jsonb_build_object('transaction_id', '${id(99)}') WHERE user_id = '${paidVip}';`);
    for (let i = 0; i < 2; i += 1) {
      const r = run(SETTLE);
      expect(r.status, r.stderr).toBe(0);
      expect([paid(owed), paid(whole), paid(paidVip)]).toEqual([25, 0, 25]);
    }
    expect(vipStatus(paidVip)).toBe('granted');
  });
});

describe('the paid VIP and phone offers are independent through February', () => {
  it('settles a held receipt and never repeats the payment', () => {
    psql(`ALTER TABLE vip_signup_promo_awards ADD COLUMN paid_at timestamptz;
      ALTER TABLE chip_ledger ADD COLUMN status text; ALTER TABLE profiles ADD COLUMN username text; CREATE TABLE ca_signup_promo_verified_phones(user_id uuid, verified_at timestamptz);
      CREATE TABLE public.club_invite_promo_offers(user_id uuid,offer_type text,status text);`);
    psql(
      readFileSync(join(ROOT, 'tests/fixtures/signup-chips-20261224/before-extension.sql'), 'utf8')
    );
    psql(player(id(501)) + vip(id(501)));
    expect(claim(id(501))).toBe('phone_not_verified');
    psql(
      `UPDATE vip_signup_promo_awards SET paid_at='2026-12-28 15:00Z' WHERE user_id='${id(501)}'`
    );
    psql(
      readFileSync(
        join(MIGRATIONS, '20261228150743_paid_vip_chips_independent_of_phone_welcome.sql'),
        'utf8'
      )
    );
    expect(paid(id(501))).toBe(25);
    expect(claim(id(501))).toBe('already_granted');
    verify(id(501));
    bonus(id(501));
    bonus(id(501));
    expect(paid(id(501))).toBe(50);
  });
  it('respects the Chicago cutoff, payment reversal, and both orders', () => {
    const last = '2027-03-01 05:59:59+00';
    psql(player(id(502), last, true) + player(id(503), '2027-03-01 06:00+00', true));
    bonus(id(502));
    bonus(id(503));
    expect([paid(id(502)), paid(id(503))]).toEqual([25, 0]);
    psql(vip(id(502)));
    claim(id(502));
    claim(id(502));
    expect(paid(id(502))).toBe(50);
    psql(
      player(id(504), last) +
        vip(id(504)) +
        `UPDATE vip_signup_promo_awards SET reversed_at=now() WHERE user_id='${id(504)}';`
    );
    expect(claim(id(504))).toBe('payment_reversed');
    expect(paid(id(504))).toBe(0);
  });
  it('admits the paid member without issuing free chips and keeps the paid plan after February', () => {
    psql(`CREATE FUNCTION public.fn_club_membership_count(uuid,uuid) RETURNS integer LANGUAGE sql AS 'SELECT 0';
      CREATE FUNCTION public.fn_club_membership_cap() RETURNS integer LANGUAGE sql AS 'SELECT 5';
      CREATE FUNCTION public.fn_ca_commerce_admit(text,uuid,text,text,uuid) RETURNS jsonb LANGUAGE sql AS 'SELECT jsonb_build_object(''allowed'',true)';
      CREATE FUNCTION public.fn_club_recorded_upline(uuid,uuid) RETURNS uuid LANGUAGE sql AS 'SELECT null::uuid';
      CREATE FUNCTION smarter_private.club_placement_referrer(uuid,uuid) RETURNS uuid LANGUAGE sql AS 'SELECT null::uuid';
      CREATE FUNCTION smarter_private.remember_club_referral(uuid,uuid,uuid,uuid) RETURNS void LANGUAGE sql AS 'SELECT';
      CREATE TRIGGER verified_claim AFTER INSERT ON public.ca_signup_promo_verified_phones FOR EACH ROW EXECUTE FUNCTION public.fn_ca_kingfish_signup_bonus_on_event();
      CREATE TRIGGER membership_claim AFTER INSERT ON public.club_members FOR EACH ROW EXECUTE FUNCTION public.fn_ca_signup_bonus_on_member();`);
    const before = id(506),
      after = id(507),
      ticket = id(508);
    psql(player(before) + vip(before) + `DELETE FROM club_members WHERE user_id='${before}';`);
    expect(claim(before)).toBe('granted');
    expect(paid(before)).toBe(25);
    verify(before);
    psql(`INSERT INTO ca_signup_promo_verified_phones VALUES ('${before}',now());`);
    expect(paid(before)).toBe(50);
    psql(player(after, '2027-03-01 06:00+00') + vip(after));
    claim(after);
    expect(paid(after)).toBe(25);
    verify(after);
    bonus(after);
    expect(paid(after)).toBe(25);
    psql(
      player(ticket) +
        vip(ticket) +
        `INSERT INTO club_invite_promo_offers VALUES ('${ticket}','ticket35','pending');`
    );
    verify(ticket);
    claim(ticket);
    expect(bonus(ticket)).toBe('ticket_reserved');
    expect(paid(ticket)).toBe(25);
  });
});
