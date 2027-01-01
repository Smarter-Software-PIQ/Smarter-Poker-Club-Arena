/**
 * LAW: THE FREE 25 SIGNUP CHIPS HAVE ONE START, ONE END AND ONE PLACE THAT SAYS SO
 * (Dan, 2026-12-26).
 *
 * "THE $1 OFFER NEVER ENDS, EVERY PLAYER GETS IT ONE TIME. WE ARE ENDING THE FREE
 * 25 CHIPS ... BUT ACTUALLY I DON'T WANT TO... EXTEND IT UNTIL FEBURARY 1ST"
 *
 * WHAT WAS WRONG: the end of the offer was typed into thirteen function bodies, with
 * two different ends. An extension that missed one would pay a player and hide him
 * from his owner, or promise him chips and refuse them.
 *
 * Installs the shipped migration over production's own bodies on a scratch
 * PostgreSQL and asks every door with accounts made in December, in January, in the
 * last second of January and on February 1. No real player is touched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';
import {
  BANKROLL_CHALLENGE_RULES,
  KINGFISH_SIGNUP_BONUS_RULES,
} from '../src/config/bankrollChallengeRules';
import {
  FREE_SIGNUP_CHIPS_FROM,
  FREE_SIGNUP_CHIPS_LAST_DAY,
  FREE_SIGNUP_CHIPS_UNTIL,
} from '../src/config/freeSignupChips';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const FILES = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const SHIPPED = FILES.find((f) => f.includes('_the_free_signup_chips_window_has_one_source'))!;
const NEW = readFileSync(join(MIGRATIONS, SHIPPED), 'utf8');
const BEFORE = readFileSync(
  join(ROOT, 'tests/fixtures/free-signup-window-20261226/before.sql'),
  'utf8'
);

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
const KINGS = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const UNION = 'fade0000-0000-0000-0000-000000000001';
const DECEMBER = '2026-12-28 18:00 America/Chicago';
const JANUARY = '2027-01-15 12:00 America/Chicago';
const LAST_SECOND = '2027-01-31 23:59:59 America/Chicago';
const END = '2027-02-01 00:00 America/Chicago';

let n = 0;
/** A new account made at `at`, as the signup writes it. Nothing verified, no club. */
function account(at: string, authAt = at) {
  n += 1;
  const user = `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  psql(`INSERT INTO auth.users (id, email, created_at) VALUES ('${user}', 'p${n}@example.test', '${authAt}');
        INSERT INTO public.profiles (id, username, created_at, phone_verified)
        VALUES ('${user}', 'player${n}', '${at}', false);`);
  return user;
}
/** Club Arena is opened on a phone of the player's own (20261229173000 asks for it). */
const arrive = (user: string, device = user) =>
  psql(`INSERT INTO public.anti_cheat_device_sightings (user_id, device_id, ip)
        VALUES ('${user}', '${device}', '20.${n % 250}.${Math.floor(n / 250)}.9');`);
/** The phone is verified after the app was opened: production's own triggers do the rest. */
const verify = (user: string) => {
  arrive(user);
  phone(user);
};
const phone = (user: string) =>
  psql(`UPDATE public.profiles SET phone_verified = true WHERE id = '${user}';
        INSERT INTO public.ca_signup_promo_verified_phones (user_id) VALUES ('${user}');`);
const join25 = (user: string) =>
  psql(`INSERT INTO public.club_members (club_id, user_id, role, status)
        VALUES ('${KINGS}', '${user}', 'player', 'active') ON CONFLICT DO NOTHING;`);
const payDollar = (user: string) =>
  run(`INSERT INTO public.vip_signup_promo_awards (user_id, stripe_invoice_id, amount_paid_cents, diamonds_status, chips_status)
       VALUES ('${user}', 'in_' || md5(random()::text), 100, 'granted', 'pending');`);
const bonus = (user: string) => psql(`SELECT public.fn_ca_signup_bonus('${user}') ->> 'status';`);
const claim = (user: string) =>
  psql(`SELECT public.fn_sp_vip_signup_promo_claim_chips('${user}') ->> 'status';`);
const paid = (user: string) =>
  Number(psql(`SELECT COALESCE(sum(amount), 0) FROM public.test_paid WHERE user_id = '${user}';`));
const notes = (user: string) =>
  psql(`SELECT string_agg(note, ' | ' ORDER BY at) FROM public.test_paid WHERE user_id = '${user}';`);
const as = (user: string, sql: string) =>
  psql(`SELECT set_config('request.jwt.claim.sub', '${user}', false) \\g /dev/null
        ${sql}`);

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries are required for this law');
  scratch = mkdtempSync(join(tmpdir(), 'ca-free-signup-window-'));
  socketDir = scratchPostgresSocket();
  const data = join(scratch, 'd');
  const log = join(scratch, 'pg.log');
  execFileSync(
    `${PG_BIN}/initdb`,
    ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'],
    { env, stdio: 'pipe' }
  );
  showServerLogWhenStartFails(log, () =>
    execFileSync(
      `${PG_BIN}/pg_ctl`,
      ['-D', data, '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'],
      { env, stdio: 'pipe' }
    )
  );
  started = true;
  psql(`
    SET client_min_messages = warning;
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA smarter_private; CREATE SCHEMA auth; CREATE SCHEMA extensions;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz, last_sign_in_at timestamptz,
      deleted_at timestamptz, banned_until timestamptz, email_confirmed_at timestamptz, raw_app_meta_data jsonb,
      raw_user_meta_data jsonb, is_anonymous boolean);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $u$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $u$;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text, alias text, display_name text, last_seen timestamptz,
      created_at timestamptz, phone text, phone_verified boolean, email_verified boolean, referred_by uuid, full_name text,
      email text, is_horse boolean, player_number bigint);
    CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text, owner_id uuid, requires_approval boolean);
    CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
    CREATE TABLE public.union_clubs (club_id uuid, union_id uuid);
    CREATE TABLE public.union_wallets (union_id uuid, promo_wallet numeric);
    CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, status text, tier text,
      rank_level integer, orange_ball_status text, chip_balance numeric DEFAULT 0, promo_balance numeric DEFAULT 0,
      agent_id uuid, invited_by uuid, is_active boolean DEFAULT true, membership_lifecycle_status text DEFAULT 'active',
      departed_at timestamptz, departed_by uuid, departure_reason text, joined_at timestamptz DEFAULT now(),
      created_at timestamptz DEFAULT now(), updated_at timestamptz, PRIMARY KEY (club_id, user_id));
    CREATE TABLE public.club_invite_attributions (user_id uuid, club_id uuid, status text, joined_at timestamptz,
      verified_at timestamptz, claimed_at timestamptz, first_clicked_at timestamptz);
    CREATE TABLE public.club_invite_ticket_queue (user_id uuid, offer_type text, auto_payout_status text,
      auto_payout_transaction_id uuid, auto_payout_ticket_id uuid, ticket_status text,
      ticket_issued_at timestamptz, created_at timestamptz DEFAULT now());
    CREATE TABLE public.club_invite_promo_offers (user_id uuid, offer_type text, status text, carrier_type text,
      ticket_id uuid, transaction_id uuid, claimed_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz);
    CREATE TABLE public.phone_line_type_cache (phone_hash text, line_type text, carrier_name text, is_voip boolean);
    CREATE TABLE public.anti_cheat_device_sightings (user_id uuid, device_id text, ip text, last_seen timestamptz DEFAULT now(),
      user_agent text, first_seen timestamptz, hits integer);
    CREATE TABLE public.anti_cheat_shared_ip_ranges (cidr inet);
    CREATE TABLE public.ca_signup_promo_identity_claims (user_id uuid, identity_kind text, identity_hash text,
      operation_id uuid, UNIQUE (identity_kind, identity_hash));
    CREATE TABLE public.vip_subscriptions (user_id uuid, status text);
    CREATE TABLE public.messenger_send_requests (request_id uuid);
    CREATE TABLE smarter_private.ca_anti_abuse_shadow_hits (id bigint GENERATED ALWAYS AS IDENTITY, user_id uuid,
      rule_name text, compound_hash text, detail jsonb, created_at timestamptz DEFAULT clock_timestamp());
    CREATE TABLE smarter_private.ca_bonus_auto_denials (user_id uuid, reason_code text, detail jsonb, matched_user_ids uuid[],
      denied_at timestamptz DEFAULT clock_timestamp());
    CREATE EXTENSION pgcrypto SCHEMA extensions;
    CREATE TABLE smarter_private.club_invite_join_notifications (club_id uuid, member_user_id uuid, state text);
    CREATE TABLE smarter_private.sp_real_humans (id uuid, created_at timestamptz);
    CREATE TABLE public.ca_signup_promo_verified_phones (user_id uuid PRIMARY KEY, verified_at timestamptz DEFAULT now());
    CREATE TABLE public.ca_signup_bonus_reviews (user_id uuid PRIMARY KEY, decision text, reason_at_review text NOT NULL,
      decided_by uuid NOT NULL, decided_at timestamptz, note text);
    CREATE TABLE public.ca_bankroll_challenge_entries (user_id uuid PRIMARY KEY, club_id uuid,
      started_at timestamptz, time_limit_days integer, status text, ended_reason text, ended_detail text,
      ended_at timestamptz, completed_at timestamptz, start_amount numeric DEFAULT 25, target_amount numeric DEFAULT 1000,
      bonus_amount numeric DEFAULT 2500, bonus_transaction_id uuid, last_error text, peak_balance numeric DEFAULT 25,
      updated_at timestamptz);
    CREATE TABLE public.chip_ledger (id uuid, to_entity_id uuid, to_type text, from_type text, amount numeric,
      category text, correlation_id uuid, metadata jsonb, status text);
    CREATE TABLE public.chip_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid,
      from_user_id uuid, to_user_id uuid, amount numeric, transaction_type text, created_at timestamptz,
      is_reversed boolean, clawed_back boolean DEFAULT false);
    -- One row per player, as production's primary key has it.
    CREATE TABLE public.vip_signup_promo_awards (user_id uuid PRIMARY KEY, stripe_invoice_id text UNIQUE,
      amount_paid_cents integer, diamonds_status text, chips_status text, chips_detail jsonb,
      reversed_at timestamptz, updated_at timestamptz, paid_at timestamptz,
      created_at timestamptz DEFAULT now());
    CREATE TABLE public.sp_signup_welcome_back_awards (user_id uuid PRIMARY KEY, signed_up_at timestamptz NOT NULL,
      status text NOT NULL, amount numeric NOT NULL, union_id uuid NOT NULL, club_id uuid, op_id uuid NOT NULL,
      transaction_id uuid, awarded_at timestamptz, email text, phone text, last_error text, failed_at timestamptz,
      notification_at timestamptz, updated_at timestamptz DEFAULT now());
    CREATE TABLE public.table_seats (user_id uuid, stack numeric, left_at timestamptz);
    CREATE TABLE public.tournament_players (user_id uuid, tournament_id uuid, status text);
    CREATE TABLE public.tournaments (id uuid, status text);
    CREATE TABLE public.ca_club_rake_daily_user (club_id uuid, user_id uuid, day date, hands integer, rake_cents bigint);
    CREATE TABLE public.club_referral_agent_requests (club_id uuid, user_id uuid, status text, reviewed_at timestamptz);
    CREATE TABLE public.agents (club_id uuid, user_id uuid, status text, commission_rate numeric);
    CREATE TABLE public.notifications (user_id uuid, type text, title text, message text, data jsonb);
    CREATE TABLE public.arena_onboarding_preferences (user_id uuid, reminders_enabled boolean, timezone text);
    CREATE TABLE public.notification_preferences (user_id uuid, mute_all boolean, social_alerts boolean,
      marketing_enabled boolean, push_enabled boolean, quiet_hours_tz text, quiet_hours_start integer, quiet_hours_end integer);
    CREATE TABLE public.arena_onboarding_deliveries (user_id uuid, kind text, variant text, status text, reason text,
      message_id uuid, created_at timestamptz, due_at timestamptz, decided_at timestamptz, attempts integer DEFAULT 0);
    CREATE TABLE smarter_private.kings_phone_offer_deliveries (user_id uuid, status text, reason text, login_number integer,
      sender_user_id uuid, conversation_id uuid, message_id uuid, push_outbox_id uuid, push_status text, decided_at timestamptz);
    CREATE TABLE public.social_messages (id uuid DEFAULT gen_random_uuid(), conversation_id uuid, sender_id uuid,
      content text, message_type text, media_metadata jsonb, is_deleted boolean);
    CREATE TABLE public.push_outbox (id uuid DEFAULT gen_random_uuid(), recipient_user_id uuid, title text, body text,
      url text, tag text, event text, status text, related_entity_id uuid);

    CREATE TABLE public.test_paid (op uuid PRIMARY KEY, user_id uuid, amount numeric, note text, at timestamptz DEFAULT clock_timestamp());
    CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION public.fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION public.fn_club_membership_lock(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION public.fn_club_invite_emit_joined(uuid, uuid) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION public.fn_raise_notification(u uuid, t text, a text, b text, c text, d jsonb) RETURNS void LANGUAGE sql AS
      'INSERT INTO public.notifications VALUES (u, t, a, b, d)';
    CREATE FUNCTION public.fn_ca_signup_bonus_existing_player(uuid) RETURNS text LANGUAGE sql AS $r$ SELECT 'shared_device' $r$;
    CREATE FUNCTION public.fn_ca_signup_bonus_same_network(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION smarter_private.bankroll_challenge_earned_credit(text, text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION smarter_private.vip_resolve_paid_invoice_alert(text) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION smarter_private.hold_signup_chips_for_break(uuid) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION smarter_private.record_hand_sent_signup_chips(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION smarter_private.vip_signup_promo_note_chips(p uuid, r jsonb) RETURNS void LANGUAGE sql AS
      $r$ UPDATE public.vip_signup_promo_awards SET chips_status = CASE WHEN (r ->> 'success')::boolean THEN 'granted'
            ELSE r ->> 'status' END, chips_detail = r WHERE user_id = p $r$;
    CREATE FUNCTION smarter_private.vip_signup_promo_qualified(p uuid) RETURNS boolean LANGUAGE sql AS
      'SELECT EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a WHERE a.user_id = p AND a.reversed_at IS NULL AND a.amount_paid_cents = 100)';
    CREATE FUNCTION smarter_private.user_email_and_phone_verified(p uuid)
      RETURNS TABLE (phone_verified boolean, email_verified boolean, fully_verified boolean) LANGUAGE sql AS 'SELECT true, true, true';
    CREATE FUNCTION smarter_private.kings_phone_offer_refusal(uuid) RETURNS text LANGUAGE sql AS 'SELECT NULL::text';
    CREATE FUNCTION smarter_private.arena_message_club(uuid) RETURNS uuid LANGUAGE sql AS $r$ SELECT '${KINGS}'::uuid $r$;
    CREATE FUNCTION smarter_private.arena_message_thread(uuid, uuid) RETURNS uuid LANGUAGE sql AS 'SELECT $2';
    CREATE FUNCTION smarter_private.arena_message_locale(uuid) RETURNS text LANGUAGE sql AS $r$ SELECT 'en' $r$;
    CREATE FUNCTION smarter_private.arena_copy(text, text, text, text, boolean, boolean, uuid) RETURNS text LANGUAGE sql AS
      $r$ SELECT 'Verify your phone number.' $r$;
    CREATE FUNCTION public.fn_club_membership_count(uuid, uuid) RETURNS integer LANGUAGE sql AS 'SELECT 0';
    CREATE FUNCTION public.fn_club_membership_cap() RETURNS integer LANGUAGE sql AS 'SELECT 10';
    CREATE FUNCTION public.fn_ca_commerce_admit(text, uuid, text, text, uuid) RETURNS jsonb LANGUAGE sql AS
      $r$ SELECT '{"allowed": true}'::jsonb $r$;
    CREATE FUNCTION public.fn_club_recorded_upline(uuid, uuid) RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE FUNCTION smarter_private.club_placement_referrer(uuid, uuid) RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE FUNCTION smarter_private.remember_club_referral(uuid, uuid, uuid, uuid) RETURNS void LANGUAGE sql AS 'SELECT';
    CREATE FUNCTION smarter_private.arena_phone_paid(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION smarter_private.arena_welcome_spin(uuid, uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    -- The bank: one payment per key, as production's does.
    CREATE FUNCTION public.fn_promo_disburse(text, uuid, text, p_user uuid, p_amount numeric, p_note text, uuid, p_op uuid)
    RETURNS jsonb LANGUAGE plpgsql AS $bank$
    BEGIN
      INSERT INTO public.test_paid VALUES (p_op, p_user, p_amount, p_note) ON CONFLICT DO NOTHING;
      RETURN jsonb_build_object('success', true, 'replayed', NOT FOUND, 'amount', p_amount,
        'transaction_id', gen_random_uuid(), 'recipient_after', p_amount);
    END $bank$;
    CREATE FUNCTION public.test_human() RETURNS trigger LANGUAGE plpgsql AS $h$
    BEGIN INSERT INTO smarter_private.sp_real_humans VALUES (NEW.id, NEW.created_at); RETURN NULL; END $h$;
    CREATE TRIGGER human AFTER INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.test_human();
    INSERT INTO public.clubs VALUES ('${KINGS}', 'KINGS CLUB', '${OWNER}', false);
    INSERT INTO public.unions VALUES ('${UNION}', '${OWNER}');
    INSERT INTO public.union_clubs VALUES ('${KINGS}', '${UNION}');
    INSERT INTO public.union_wallets VALUES ('${UNION}', 100000);
  `);
  psql(BEFORE);
  psql(`
    CREATE TRIGGER zz_kingfish_signup_bonus_on_phone_verified AFTER INSERT ON public.ca_signup_promo_verified_phones
      FOR EACH ROW EXECUTE FUNCTION public.fn_ca_kingfish_signup_bonus_on_event();
    CREATE TRIGGER zz_signup_bonus_on_member AFTER INSERT ON public.club_members
      FOR EACH ROW WHEN (NEW.role <> 'owner') EXECUTE FUNCTION public.fn_ca_signup_bonus_on_member();
    CREATE TRIGGER zz_signup_bonus_on_device_sighting AFTER INSERT ON public.anti_cheat_device_sightings
      FOR EACH ROW EXECUTE FUNCTION public.fn_ca_signup_bonus_on_device_sighting();
  `);
}, 120_000);

afterAll(() => {
  if (started) {
    spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socketDir) rmSync(socketDir, { recursive: true, force: true });
});

describe('before: production as it stood on January 1', () => {
  it('paid a January signup and left it off the owner board', () => {
    const january = account(JANUARY);
    verify(january);
    expect(paid(january)).toBe(25);
    const board = JSON.parse(as(OWNER, 'SELECT public.fn_bankroll_challenge_board();'));
    expect(
      board.signups.some((s: { user_id: string }) => s.user_id === january)
    ).toBe(false);
  });
});

describe('after: the shipped migration', () => {
  it('installs over production bodies, with its pins and probes', () => {
    const r = run(NEW);
    expect(r.status, r.stderr).toBe(0);
  });

  it.each([
    ['in December', DECEMBER],
    ['in January', JANUARY],
    ['in the last second of the last day, Chicago', LAST_SECOND],
  ])('pays a new account made %s its 25, by the phone and again by nothing', (_when, at) => {
    const user = account(at);
    expect(bonus(user)).toBe('phone_not_verified');
    expect(paid(user)).toBe(0);
    verify(user); // the phone trigger pays and places the player in KINGS CLUB
    expect(paid(user)).toBe(25);
    expect(notes(user)).toBe(
      'New Player Signup - 25 free chips from the Midway Union promo fund in KINGS CLUB'
    );
    join25(user);
    expect([bonus(user), claim(user), paid(user)]).toEqual([
      'already_claimed',
      'already_claimed',
      25,
    ]);
  });

  it('pays a January player whose club join comes after the phone', () => {
    const user = account(JANUARY);
    psql(`INSERT INTO public.club_invite_attributions (user_id, club_id, status)
          VALUES ('${user}', '${KINGS}', 'verified');`);
    verify(user);
    expect(paid(user)).toBe(0);
    join25(user);
    expect(paid(user)).toBe(25);
  });

  it('waits for the app to be opened, then pays, once per device', () => {
    const [user, second] = [account(JANUARY), account(JANUARY)];
    phone(user);
    expect([bonus(user), paid(user)]).toEqual(['device_sighting_required', 0]);
    arrive(user);
    expect(paid(user)).toBe(25);
    phone(second);
    arrive(second, user);
    expect(paid(second)).toBe(0);
  });

  it('pays an account made on the last day that verifies after it', () => {
    const user = account(LAST_SECOND);
    verify(user);
    expect(paid(user)).toBe(25);
  });

  it('does not pay an account made after the last day, or an older one, without the 1 USD VIP', () => {
    for (const at of [END, '2026-12-22 23:59:59 America/Chicago']) {
      const user = account(at);
      verify(user);
      join25(user);
      expect(bonus(user)).toBe('vip_signup_required');
      expect(paid(user)).toBe(0);
    }
    // An old account whose profile was remade in January is still an old account.
    const old = account(JANUARY, '2026-10-01 12:00+00');
    verify(old);
    expect([bonus(old), paid(old)]).toEqual(['vip_signup_required', 0]);
  });

  it('keeps a player holding a 35 ticket offer out, exactly as before', () => {
    const user = account(JANUARY);
    psql(`INSERT INTO public.club_invite_promo_offers (user_id, offer_type, status) VALUES ('${user}', 'ticket35', 'pending');`);
    verify(user);
    join25(user);
    expect(paid(user)).toBe(0);
  });

  it('the 1 USD VIP 25 has no end date and is paid once per player', () => {
    for (const [at, total] of [
      ['2026-06-01 12:00+00', 25],
      [JANUARY, 50],
      [END, 25],
      ['2029-07-04 12:00+00', 25],
    ] as const) {
      const user = account(at);
      verify(user);
      expect(payDollar(user).status).toBe(0);
      expect(claim(user)).toBe('granted');
      expect(paid(user)).toBe(total);
      expect(claim(user)).toBe('already_granted');
      expect(payDollar(user).stderr).toMatch(/duplicate key/);
      expect(paid(user)).toBe(total);
    }
  });

  it('shows the owner every signup it pays, and rules on one held in January', () => {
    const january = account(JANUARY);
    verify(january);
    const older = account('2026-06-01 12:00+00');
    const owed = account(JANUARY); // held: an older account has the same verified number
    psql(`UPDATE public.profiles SET phone_verified = true, phone = '15125550100' WHERE id IN ('${older}', '${owed}');
          ALTER TABLE public.club_members DISABLE TRIGGER zz_signup_bonus_on_member;
          INSERT INTO public.club_members (club_id, user_id, role, status) VALUES ('${KINGS}', '${owed}', 'player', 'active');
          ALTER TABLE public.club_members ENABLE TRIGGER zz_signup_bonus_on_member;`);
    const all = Number(
      psql(`SELECT count(*) FROM public.profiles p JOIN public.club_members m ON m.user_id = p.id
             WHERE p.created_at >= '2026-12-23 00:00 America/Chicago' AND p.created_at < '${END}';`)
    );
    const summary = JSON.parse(psql(`SELECT smarter_private.signup_promo_summary('${KINGS}');`));
    expect(summary.december_signups).toBe(all);
    expect(psql(`SELECT user_id FROM smarter_private.owed_signup_chips('${KINGS}');`)).toContain(
      owed
    );
    const growth = JSON.parse(
      as(OWNER, `SELECT public.fn_club_growth_overview('${KINGS}');`)
    );
    expect(growth.funnel.signed_up).toBe(all);
    const board = JSON.parse(as(OWNER, 'SELECT public.fn_bankroll_challenge_board();'));
    expect(
      board.signups.find((s: { user_id: string }) => s.user_id === january)
    ).toMatchObject({ law: 'open_signup', bonus: 'paid' });
    expect(
      as(OWNER, `SELECT public.fn_bankroll_challenge_review('${owed}', 'approved') ->> 'status';`)
    ).toBe('approved');
    expect(paid(owed)).toBe(25);
  });

  it('pays a January player who opens the challenge page', () => {
    const user = account(JANUARY);
    arrive(user);
    psql(`UPDATE public.profiles SET phone_verified = true WHERE id = '${user}';`);
    expect(
      as(user, `SELECT public.fn_bankroll_challenge_my_status() ->> 'enrolled';`)
    ).toBe('true');
    expect(paid(user)).toBe(25);
  });

  it('tells a January player about the chips without calling them a December signup', () => {
    const [january, late] = [account(JANUARY), account(END)];
    for (const user of [january, late]) {
      expect(
        psql(`SELECT smarter_private.deliver_arena_message(ROW('${user}', 'kings_phone_offer', 'B', 'pending', NULL, NULL, now(), now(), NULL, 0)::public.arena_onboarding_deliveries);`)
      ).toBe('sent');
    }
    const said = (user: string) =>
      psql(`SELECT content FROM public.social_messages WHERE conversation_id = '${user}';`);
    expect(said(january)).toContain('Your new account also earns 25 Free Chips when you verify');
    expect(said(late)).not.toContain('25 Free Chips');
    expect(psql(`SELECT prosrc FROM pg_proc WHERE proname = 'deliver_arena_message';`)).not.toMatch(
      /December signup|diciembre|dezembro|décembre/
    );
  });

  it('leaves no copy of either date in any function but its own', () => {
    expect(
      psql(`SELECT string_agg(proname, ',' ORDER BY proname) FROM pg_proc
             WHERE pronamespace IN ('public'::regnamespace, 'smarter_private'::regnamespace)
               AND prosrc ~ '(2026-12-23 06:00:00|2027-0[1-3]-0[12] 0[56]:)';`)
    ).toBe('free_signup_chips_from,free_signup_chips_until');
  });
});

describe('the pages say the same dates', () => {
  it('src/config/freeSignupChips.ts holds the database window', () => {
    const window = JSON.parse(psql('SELECT public.fn_free_signup_chips_window();'));
    expect(Date.parse(window.from)).toBe(FREE_SIGNUP_CHIPS_FROM);
    expect(Date.parse(window.until)).toBe(FREE_SIGNUP_CHIPS_UNTIL);
    // The last day a page names is the day before the end, in Chicago.
    expect(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', dateStyle: 'long' }).format(
        FREE_SIGNUP_CHIPS_UNTIL - 1
      )
    ).toBe(FREE_SIGNUP_CHIPS_LAST_DAY);
  });

  it('the written rules carry every signup rule the page prints', () => {
    const doc = readFileSync(join(ROOT, 'docs/BANKROLL-CHALLENGE-RULES.md'), 'utf8').replace(/\\\$/g, '$');
    for (const rule of [...KINGFISH_SIGNUP_BONUS_RULES, ...BANKROLL_CHALLENGE_RULES]) {
      // The price carries an invisible mark for the display layer (vipUsd).
      expect(doc).toContain(`**${rule.title.replaceAll('\u2060', '')}.**`);
    }
  });

  it('no later migration types the date into a function again', () => {
    const later = FILES.filter((f) => f > SHIPPED).filter((f) =>
      /2026-12-23 06:00:00\+00|2027-01-01 06:00:00\+00|2027-02-01 06:00:00\+00|2027-03-01 06:00:00\+00/.test(
        readFileSync(join(MIGRATIONS, f), 'utf8').replace(/^\s*--.*$/gm, '')
      )
    );
    // A new end replaces smarter_private.free_signup_chips_until() and says so here.
    expect(later).toEqual([]);
  });
});
