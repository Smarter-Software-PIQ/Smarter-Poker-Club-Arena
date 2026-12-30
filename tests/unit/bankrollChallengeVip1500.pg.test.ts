/**
 * Native PostgreSQL 17 proof for 20261221163822_bankroll_challenge_vip_promo_1500_and_bubbaflex.sql
 * (Owner direction: Dan, 2026-12-21):
 *
 *   1. Passes handPathGuardSQL (scripts/ci/hand-path-shared-writes.mjs) with ZERO
 *      new shared-row writes on the hand path.
 *   2. A player active in the 25-1000 Bankroll Challenge (via club_invite_promo_offers
 *      chips25 OR sp_signup_welcome_back_awards) who accepts the $1 First Month of VIP
 *      receives 500 Diamonds + 25 more chips WITHOUT ending their challenge, and their
 *      payout target increases from 1,000 to 1,500 chips.
 *   3. At 1,200 chips (>= 1,000 but < 1,500), the VIP-upgraded entry stays 'active'
 *      and does NOT complete early. At 1,500 chips, proven_balance verifies 1,500,
 *      marks 'completed', and fn_bankroll_challenge_my_status() pays the 2,500 bonus.
 *   4. Non-VIP diamond purchases/mints and non-VIP chip transfers STILL end an active
 *      challenge immediately.
 *   5. Reinstates bubbaflex (f975e08f-63f9-471a-802a-1ca1011df4a2) from ended
 *      ('diamond_transfer') to 'active' with target_amount = 1,500 and peak_balance = 58.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { handPathGuardSQL } from '../../scripts/ci/hand-path-shared-writes.mjs';

const ROOT = resolve(__dirname, '../..');
const MIGRATION_REL =
  'supabase/migrations/20261221163822_bankroll_challenge_vip_promo_1500_and_bubbaflex.sql';
const MIGRATION_SQL = readFileSync(resolve(ROOT, MIGRATION_REL), 'utf8');

function findPgBin(): string | null {
  for (const dir of [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/bin',
  ]) {
    try {
      execFileSync(join(dir, 'initdb'), ['--version'], { stdio: 'ignore' });
      return dir;
    } catch {
      // try next
    }
  }
  return null;
}

const PG_BIN = findPgBin();
const maybeDescribe = PG_BIN ? describe : describe.skip;

maybeDescribe(
  '20261221163822 Bankroll Challenge VIP 1,500 target & bubbaflex reinstatement (PG17)',
  () => {
    let tmpDir = '';
    let sockDir = '';
    let dataDir = '';
    let qSeq = 0;

    const psql = (sqlText: string, expectFail = false): string => {
      const sqlFile = join(tmpDir, `q-${++qSeq}.sql`);
      writeFileSync(sqlFile, sqlText, 'utf8');
      try {
        return execFileSync(
          join(PG_BIN!, 'psql'),
          [
            '-q',
            '-h',
            sockDir,
            '-p',
            '5432',
            '-d',
            'postgres',
            '-v',
            'ON_ERROR_STOP=1',
            '-At',
            '-f',
            sqlFile,
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
        );
      } catch (err: any) {
        if (expectFail) return String(err?.stderr ?? err?.message ?? err);
        throw new Error(`psql failed:\n${err?.stderr ?? err?.message ?? err}`);
      }
    };

    beforeAll(() => {
      const rawBase =
        process.env.PG_SCRATCH_PARENT ||
        process.env.RUNNER_TEMP ||
        (existsSync('/Volumes/SmarterWork/agent-work/extreme-capacity')
          ? '/Volumes/SmarterWork/agent-work/extreme-capacity'
          : tmpdir());
      // macOS sockaddr_un.sun_path maxes out at 104 bytes including "/.s.PGSQL.5432",
      // so fall back to the SSD2 root if PG_SCRATCH_PARENT is too long for a Unix socket.
      const sockBase =
        rawBase.length > 65 && existsSync('/Volumes/SmarterWork/agent-work/extreme-capacity')
          ? '/Volumes/SmarterWork/agent-work/extreme-capacity'
          : rawBase.length > 65
            ? tmpdir()
            : rawBase;
      tmpDir = mkdtempSync(join(sockBase, 'pgv-'));
      sockDir = join(tmpDir, 's');
      dataDir = join(tmpDir, 'd');
      execFileSync('mkdir', ['-p', sockDir]);
      execFileSync(
        join(PG_BIN!, 'initdb'),
        ['-D', dataDir, '-A', 'trust', '--no-locale', '--encoding=UTF8'],
        { stdio: 'ignore' }
      );
      execFileSync(
        join(PG_BIN!, 'pg_ctl'),
        [
          '-D',
          dataDir,
          '-o',
          `-k '${sockDir}' -c listen_addresses='' -F`,
          '-l',
          join(tmpDir, 'pg.log'),
          'start',
        ],
        { stdio: 'ignore' }
      );

      // Bootstrap production-shaped catalog before applying 20261221163822.
      psql(`
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE SCHEMA IF NOT EXISTS smarter_private;
      GRANT USAGE ON SCHEMA smarter_private TO anon, authenticated, service_role;

      CREATE TABLE auth.users (
        id uuid PRIMARY KEY,
        email text,
        email_confirmed_at timestamptz DEFAULT now(),
        raw_app_meta_data jsonb DEFAULT '{"provider":"email"}'::jsonb,
        created_at timestamptz DEFAULT now()
      );

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '');
      $$;
      CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT current_setting('request.jwt.claim.role', true) = 'service_role'
            OR (COALESCE(current_setting('request.jwt.claim.role', true), '') = '' AND current_user = 'postgres');
      $$;
      CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
      CREATE OR REPLACE FUNCTION public.fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
      CREATE OR REPLACE FUNCTION public.fn_club_membership_lock(p_user uuid) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
      CREATE OR REPLACE FUNCTION public.fn_club_membership_count(p_user uuid, p_club uuid) RETURNS int LANGUAGE sql STABLE AS $$ SELECT 1; $$;
      CREATE OR REPLACE FUNCTION public.fn_club_membership_cap() RETURNS int LANGUAGE sql STABLE AS $$ SELECT 10; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_commerce_admit(a text, b uuid, c text, d text, e uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"allowed":true}'::jsonb; $$;
      CREATE OR REPLACE FUNCTION public.fn_club_recorded_upline(p_club uuid, p_user uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid; $$;
      CREATE OR REPLACE FUNCTION smarter_private.club_placement_referrer(p_club uuid, p_user uuid) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid; $$;
      CREATE OR REPLACE FUNCTION smarter_private.remember_club_referral(p_club uuid, p_user uuid, p_ref uuid, p_up uuid) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
      CREATE OR REPLACE FUNCTION public.fn_club_invite_emit_joined(p_club uuid, p_user uuid) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_existing_player(p_user uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULL::text; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_same_network(p_user uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false; $$;
      CREATE OR REPLACE FUNCTION public.fn_sp_grant_promo_signup_chips(p_user uuid, p_code text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"success":false}'::jsonb; $$;

      CREATE TABLE smarter_private.club_invite_join_notifications (
        club_id uuid NOT NULL,
        member_user_id uuid NOT NULL,
        state text NOT NULL DEFAULT 'sent',
        PRIMARY KEY (club_id, member_user_id)
      );

      CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
      CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text NOT NULL, owner_id uuid, requires_approval boolean DEFAULT false);
      CREATE TABLE public.union_clubs (union_id uuid NOT NULL, club_id uuid NOT NULL, PRIMARY KEY (union_id, club_id));
      CREATE TABLE public.union_wallets (union_id uuid PRIMARY KEY, promo_wallet numeric NOT NULL DEFAULT 100000);
      CREATE TABLE public.club_members (
        club_id uuid NOT NULL,
        user_id uuid NOT NULL,
        role text NOT NULL DEFAULT 'player',
        status text NOT NULL DEFAULT 'active',
        is_active boolean NOT NULL DEFAULT true,
        membership_lifecycle_status text NOT NULL DEFAULT 'active',
        tier text DEFAULT 'bronze',
        rank_level int DEFAULT 0,
        orange_ball_status text DEFAULT 'cold',
        agent_id uuid,
        chip_balance numeric NOT NULL DEFAULT 0,
        promo_balance numeric NOT NULL DEFAULT 0,
        departed_at timestamptz,
        departed_by uuid,
        departure_reason text,
        joined_at timestamptz DEFAULT now(),
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now(),
        PRIMARY KEY (club_id, user_id)
      );
      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        username text,
        alias text,
        phone text DEFAULT '+15550001111',
        phone_verified boolean DEFAULT true,
        email_verified boolean DEFAULT true,
        is_horse boolean DEFAULT false,
        referred_by uuid,
        created_at timestamptz DEFAULT now()
      );
      CREATE VIEW smarter_private.sp_real_humans AS
        SELECT id, created_at FROM public.profiles WHERE NOT COALESCE(is_horse, false);

      CREATE TABLE public.club_invite_attributions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        club_id uuid NOT NULL,
        status text NOT NULL DEFAULT 'joined',
        joined_at timestamptz DEFAULT now(),
        verified_at timestamptz,
        claimed_at timestamptz,
        first_clicked_at timestamptz
      );
      CREATE TABLE public.ca_signup_bonus_reviews (
        user_id uuid PRIMARY KEY,
        decision text NOT NULL,
        decided_at timestamptz DEFAULT now()
      );

      CREATE TABLE public.tables (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid);
      CREATE TABLE public.table_seats (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid,
        club_id uuid,
        user_id uuid NOT NULL,
        stack numeric NOT NULL DEFAULT 0,
        joined_at timestamptz DEFAULT now(),
        left_at timestamptz,
        terminal_closed_at timestamptz
      );
      CREATE TABLE public.tournaments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, ended_at timestamptz);
      CREATE TABLE public.tournament_players (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tournament_id uuid,
        club_id uuid,
        user_id uuid NOT NULL,
        status text NOT NULL,
        registered_at timestamptz DEFAULT now(),
        eliminated_at timestamptz,
        terminal_closed_at timestamptz
      );

      CREATE TABLE public.chip_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        club_id uuid,
        to_user_id uuid,
        amount numeric NOT NULL,
        transaction_type text NOT NULL,
        metadata jsonb DEFAULT '{}'::jsonb,
        is_reversed boolean DEFAULT false,
        clawed_back boolean DEFAULT false,
        created_at timestamptz DEFAULT now()
      );

      CREATE SEQUENCE public.chip_ledger_seq START 1;
      CREATE TABLE public.chip_ledger (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        chain_seq bigint NOT NULL DEFAULT nextval('public.chip_ledger_seq'),
        status text NOT NULL DEFAULT 'posted',
        from_type text,
        from_entity_id uuid,
        from_label text,
        to_type text,
        to_entity_id uuid,
        amount numeric NOT NULL,
        pre_to_balance numeric,
        post_to_balance numeric,
        category text,
        club_id uuid,
        correlation_id uuid,
        metadata jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );

      CREATE TABLE public.diamond_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        amount integer NOT NULL,
        transaction_type text NOT NULL,
        description text,
        reference_id text,
        metadata jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );

      CREATE TABLE public.sp_signup_welcome_back_awards (
        user_id uuid PRIMARY KEY,
        signed_up_at timestamptz DEFAULT now(),
        status text NOT NULL,
        amount numeric NOT NULL DEFAULT 25,
        union_id uuid,
        club_id uuid,
        op_id uuid,
        transaction_id uuid,
        awarded_at timestamptz,
        notification_at timestamptz,
        email text,
        phone text,
        last_error text,
        failed_at timestamptz,
        updated_at timestamptz DEFAULT now()
      );

      CREATE TABLE public.club_invite_promo_offers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL UNIQUE,
        club_id uuid NOT NULL,
        union_id uuid NOT NULL,
        offer_type text NOT NULL,
        amount numeric NOT NULL DEFAULT 25,
        status text NOT NULL,
        op_id uuid NOT NULL DEFAULT gen_random_uuid(),
        transaction_id uuid,
        claimed_at timestamptz DEFAULT now()
      );

      CREATE TABLE public.vip_signup_promo_awards (
        user_id uuid PRIMARY KEY,
        stripe_subscription_id text NOT NULL,
        stripe_invoice_id text NOT NULL UNIQUE,
        amount_paid_cents integer NOT NULL,
        paid_at timestamptz NOT NULL,
        diamonds_status text NOT NULL DEFAULT 'pending',
        diamonds_detail jsonb,
        chips_status text NOT NULL DEFAULT 'pending',
        chips_detail jsonb,
        reversed_at timestamptz,
        updated_at timestamptz DEFAULT now()
      );

      CREATE TABLE public.ca_bankroll_challenge_entries (
        user_id uuid PRIMARY KEY,
        club_id uuid NOT NULL,
        started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        time_limit_days integer NOT NULL DEFAULT 45,
        status text NOT NULL DEFAULT 'active',
        start_amount numeric NOT NULL DEFAULT 25,
        target_amount numeric NOT NULL DEFAULT 1000,
        bonus_amount numeric NOT NULL DEFAULT 2500,
        peak_balance numeric NOT NULL DEFAULT 25,
        ended_reason text,
        ended_detail text,
        ended_at timestamptz,
        completed_at timestamptz,
        qualifying_ledger_id uuid,
        bonus_transaction_id uuid,
        last_error text,
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT bankroll_challenge_fixed_terms CHECK (start_amount = 25 AND target_amount = 1000 AND bonus_amount = 2500)
      );

      CREATE TABLE public.notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        kind text NOT NULL,
        title text,
        body text,
        meta jsonb
      );

      CREATE OR REPLACE FUNCTION public.fn_raise_notification(
        p_user_id uuid, p_kind text, p_title text, p_body text, p_link text, p_meta jsonb
      ) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO public.notifications(user_id, kind, title, body, meta)
        VALUES (p_user_id, p_kind, p_title, p_body, p_meta);
      END;
      $$;

      CREATE OR REPLACE FUNCTION smarter_private.vip_signup_promo_qualified(p_user_id uuid)
      RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public' AS $$
        SELECT EXISTS (
          SELECT 1 FROM public.vip_signup_promo_awards a
           WHERE a.user_id = p_user_id AND a.reversed_at IS NULL AND a.amount_paid_cents = 100
        );
      $$;

      CREATE OR REPLACE FUNCTION smarter_private.vip_signup_promo_note_chips(p_user_id uuid, p_result jsonb)
      RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE public.vip_signup_promo_awards
           SET chips_status = CASE WHEN COALESCE((p_result ->> 'success')::boolean, false) THEN 'granted' ELSE 'pending' END,
               chips_detail = p_result,
               updated_at = clock_timestamp()
         WHERE user_id = p_user_id;
      END;
      $$;

      CREATE OR REPLACE FUNCTION smarter_private.vip_resolve_paid_invoice_alert(p_invoice_id text)
      RETURNS void LANGUAGE sql AS $$ SELECT; $$;

      CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_earned_credit(p_from text, p_category text)
      RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO 'pg_catalog' AS $$
        SELECT COALESCE(p_from || ':' || p_category = ANY(ARRAY[
          'table_stack:table_cashout', 'table_stack:player_funding', 'table_stack:bbj_payout',
          'prize_liability:tournament_prize', 'prize_liability:bounty', 'prize_liability:refund',
          'union_wallet:wheel_prize', 'union_wallet:plinko_prize', 'union_wallet:crossing_prize',
          'union_wallet:mines_prize', 'union_wallet:crash_prize', 'leaderboard_round:leaderboard_payout',
          'agent_wallet:rakeback', 'club_treasury:rakeback']), false)
      $$;

      CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(p_user uuid)
      RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
        SELECT EXISTS (
          SELECT 1 FROM public.ca_bankroll_challenge_entries e
           WHERE e.user_id = p_user AND e.status = 'ended' AND e.ended_reason = 'chip_dumping'
        );
      $$;

      CREATE OR REPLACE FUNCTION public.fn_promo_disburse(
        p_from_kind text, p_from_id uuid, p_to_kind text, p_to_id uuid,
        p_amount numeric, p_note text, p_club_id uuid, p_op_id uuid
      ) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE
        v_tx uuid;
        v_pre numeric;
        v_post numeric;
      BEGIN
        SELECT id INTO v_tx FROM public.chip_transactions
         WHERE transaction_type = 'promo_disbursement' AND metadata ->> 'op_id' = p_op_id::text
         LIMIT 1;
        IF FOUND THEN
          RETURN jsonb_build_object('success', true, 'replayed', true, 'amount', p_amount, 'transaction_id', v_tx::text);
        END IF;

        PERFORM 1 FROM public.clubs WHERE id = p_club_id FOR UPDATE;
        UPDATE public.union_wallets SET promo_wallet = promo_wallet - p_amount WHERE union_id = p_from_id;

        SELECT chip_balance INTO v_pre FROM public.club_members
         WHERE club_id = p_club_id AND user_id = p_to_id FOR UPDATE;
        v_pre := COALESCE(v_pre, 0);
        v_post := v_pre + p_amount;

        UPDATE public.club_members
           SET chip_balance = v_post, updated_at = clock_timestamp()
         WHERE club_id = p_club_id AND user_id = p_to_id;

        INSERT INTO public.chip_transactions(club_id, to_user_id, amount, transaction_type, metadata)
        VALUES (p_club_id, p_to_id, p_amount, 'promo_disbursement', jsonb_build_object('op_id', p_op_id::text))
        RETURNING id INTO v_tx;

        INSERT INTO public.chip_ledger(
          from_type, from_entity_id, from_label, to_type, to_entity_id,
          amount, pre_to_balance, post_to_balance, category, club_id, correlation_id, metadata
        ) VALUES (
          'union_wallet', p_from_id, 'union_wallets.promo_wallet', 'player_wallet', p_to_id,
          p_amount, v_pre, v_post, 'promo', p_club_id, p_op_id, jsonb_build_object('op_id', p_op_id::text)
        );

        RETURN jsonb_build_object(
          'success', true,
          'replayed', false,
          'amount', p_amount,
          'recipient_after', v_post,
          'transaction_id', v_tx::text
        );
      END;
      $$;

      -- Hand path doors for handPathGuardSQL:
      CREATE OR REPLACE FUNCTION public.fn_ca_commit_hand_settlement() RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_commit_hand_submission() RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE OR REPLACE FUNCTION public.promo_apply_playthrough(p_club_id uuid, p_user_id uuid, p_wagered numeric) RETURNS jsonb LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO public.chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id)
        VALUES ('promo_wallet', p_user_id, 'player_wallet', p_user_id, p_wagered, 'promo_release', p_club_id);
        RETURN jsonb_build_object('applied', true);
      END;
      $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_process_hand_post_commit_obligations(p_club_id uuid, p_user_id uuid) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM public.promo_apply_playthrough(p_club_id, p_user_id, 1);
      END;
      $$;

      -- Pre-existing placeholder trigger functions & triggers matching production:
      CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_ledger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_diamonds() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END; $$;

      CREATE TRIGGER zz_bankroll_challenge_on_ledger
        AFTER INSERT ON public.chip_ledger
        FOR EACH ROW
        WHEN (NEW.to_type IN ('player_wallet', 'promo_wallet') OR NEW.from_type = 'player_wallet')
        EXECUTE FUNCTION public.fn_ca_bankroll_challenge_on_ledger();

      CREATE TRIGGER zz_bankroll_challenge_on_diamonds
        AFTER INSERT ON public.diamond_transactions
        FOR EACH ROW
        WHEN (NEW.amount > 0 AND NOT (NEW.transaction_type IN ('daily_reward', 'challenge_reward')))
        EXECUTE FUNCTION public.fn_ca_bankroll_challenge_on_diamonds();

      -- Seed Midway Union, KINGS CLUB, and bubbaflex in his exact pre-migration state:
      INSERT INTO public.unions(id, owner_id) VALUES ('fade0000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000099');
      INSERT INTO public.clubs(id, name, owner_id) VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 'Club JAQK', '00000000-0000-0000-0000-000000000099');
      INSERT INTO public.union_clubs(union_id, club_id) VALUES ('fade0000-0000-0000-0000-000000000001', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4');
      INSERT INTO public.union_wallets(union_id, promo_wallet) VALUES ('fade0000-0000-0000-0000-000000000001', 100000);

      INSERT INTO auth.users(id, email) VALUES ('f975e08f-63f9-471a-802a-1ca1011df4a2', 'bubbaflex@example.com');
      INSERT INTO public.profiles(id, username, phone_verified) VALUES ('f975e08f-63f9-471a-802a-1ca1011df4a2', 'bubbaflex', true);
      INSERT INTO public.club_members(club_id, user_id, chip_balance) VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 'f975e08f-63f9-471a-802a-1ca1011df4a2', 58);
      INSERT INTO public.vip_signup_promo_awards(user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at, diamonds_status, chips_status)
      VALUES ('f975e08f-63f9-471a-802a-1ca1011df4a2', 'sub_1Up9HDQMAlYoh8I4NwicrZmU', 'in_1Up9HDQMAlYoh8I47v9gkKX7', 100, '2026-12-21T16:17:35Z', 'granted', 'granted');
      INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, started_at, status, target_amount, peak_balance, ended_reason, ended_detail, ended_at)
      VALUES ('f975e08f-63f9-471a-802a-1ca1011df4a2', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '2026-12-21T08:16:21Z', 'ended', 1000, 38, 'diamond_transfer', 'mint', '2026-12-21T16:17:39Z');
    `);
    });

    afterAll(() => {
      if (PG_BIN && dataDir) {
        try {
          execFileSync(join(PG_BIN, 'pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
            stdio: 'ignore',
          });
        } catch {
          // best effort
        }
      }
      if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    });

    it('installs through handPathGuardSQL, reinstates bubbaflex at 1,500, and enforces the 1,500 VIP payout target end to end', () => {
      const guarded = handPathGuardSQL(MIGRATION_REL, MIGRATION_SQL, MIGRATION_SQL);
      psql(guarded);
      psql(`
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS phone text, ADD COLUMN IF NOT EXISTS is_horse boolean DEFAULT false;
ALTER TABLE public.sp_signup_welcome_back_awards ADD COLUMN IF NOT EXISTS phone text;
CREATE TABLE public.ca_promo_play_through_settings(id boolean primary key default true, enforced_from timestamptz);
INSERT INTO public.ca_promo_play_through_settings(id, enforced_from) VALUES (true, now() - interval '1 day');
CREATE TABLE public.ca_signup_promo_verified_phones(user_id uuid primary key, phone_hash text not null, verified_at timestamptz not null default now());
CREATE TABLE public.ca_signup_promo_identity_claims(identity_kind text not null, identity_hash text not null, user_id uuid not null, operation_id uuid not null, claimed_at timestamptz not null default now(), PRIMARY KEY (identity_kind, identity_hash));
CREATE TABLE public.anti_cheat_device_sightings(user_id uuid not null, device_id text not null);
CREATE TABLE public.ca_money_rpc_registry(proname text primary key,status text,notes text);
ALTER TABLE public.chip_ledger ADD COLUMN idempotency_key text UNIQUE, ADD COLUMN performed_by uuid, ADD COLUMN to_label text, ADD COLUMN description text;
ALTER TABLE public.chip_transactions ADD COLUMN from_user_id uuid, ADD COLUMN notes text, ADD COLUMN balance_after numeric;
ALTER TABLE public.union_wallets ADD COLUMN updated_at timestamptz;
CREATE TABLE public.union_wallet_transactions(union_id uuid,club_id uuid,wallet text,direction text,amount numeric,balance_after numeric,tx_type text,notes text);
CREATE TABLE public.ca_promo_principal_custody(kind text,entity_id uuid,amount numeric);
CREATE TABLE public.ca_promo_profit_custody(LIKE public.ca_promo_principal_custody);
CREATE TABLE public.ca_promo_integrity_custody(LIKE public.ca_promo_principal_custody);
CREATE FUNCTION public.fn_ca_ledger_declaration_save(text[]) RETURNS jsonb LANGUAGE sql AS $f$ SELECT '{}'::jsonb $f$;
CREATE FUNCTION public.fn_ca_ledger_declaration_restore(jsonb) RETURNS void LANGUAGE sql AS $f$ SELECT $f$;
CREATE FUNCTION public.fn_ca_declare_ledger(text,text,uuid,uuid,text,text[]) RETURNS void LANGUAGE sql AS $f$ SELECT $f$;
CREATE FUNCTION public.fn_ca_signup_promo_claim_identity(p_user_id uuid, p_operation_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE v_phone text; v_dev text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'service only'; END IF;
  SELECT phone_hash INTO v_phone FROM public.ca_signup_promo_verified_phones WHERE user_id = p_user_id;
  IF v_phone IS NULL THEN RETURN jsonb_build_object('success',false,'enforced',true,'error_code','signup_promo_phone_required'); END IF;
  SELECT encode(extensions.digest('signup-device:'||lower(device_id),'sha256'),'hex') INTO v_dev
    FROM public.anti_cheat_device_sightings WHERE user_id = p_user_id LIMIT 1;
  IF v_dev IS NULL THEN RETURN jsonb_build_object('success',false,'enforced',true,'error_code','signup_promo_device_required'); END IF;
  IF EXISTS (SELECT 1 FROM public.ca_signup_promo_identity_claims WHERE user_id IS DISTINCT FROM p_user_id AND ((identity_kind='phone' AND identity_hash=v_phone) OR (identity_kind='device' AND identity_hash=v_dev))) THEN
    RETURN jsonb_build_object('success',false,'enforced',true,'error_code','signup_promo_identity_used');
  END IF;
  INSERT INTO public.ca_signup_promo_identity_claims(identity_kind,identity_hash,user_id,operation_id)
  VALUES ('phone',v_phone,p_user_id,p_operation_id),('device',v_dev,p_user_id,p_operation_id)
  ON CONFLICT (identity_kind,identity_hash) DO NOTHING;
  RETURN jsonb_build_object('success',true,'enforced',true);
END $fn$;
-- Pre-existing phone-verified player missing ca_signup_promo_verified_phones (pre-2026-11-16 regression case):
INSERT INTO public.profiles(id, username, phone_verified, phone, is_horse)
VALUES ('55555555-6666-7777-8888-999999999999', 'legacy_verified', true, '+1 (555) 234-5678', false);
INSERT INTO public.club_members(club_id, user_id, chip_balance)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '55555555-6666-7777-8888-999999999999', 15);
INSERT INTO public.anti_cheat_device_sightings(user_id, device_id)
VALUES ('55555555-6666-7777-8888-999999999999', '11111111-2222-3333-4444-555555555555');
`);
      const manualPath = 'supabase/migrations/20261229133751_bankroll_challenge_manual_entry.sql';
      const manualSql = readFileSync(resolve(ROOT, manualPath), 'utf8');
      psql(handPathGuardSQL(manualPath, manualSql, manualSql));
      const hardeningPath =
        'supabase/migrations/20261230022000_bankroll_challenge_activation_hardening.sql';
      const hardeningSql = readFileSync(resolve(ROOT, hardeningPath), 'utf8');
      psql(handPathGuardSQL(hardeningPath, hardeningSql, hardeningSql));

      // 1. Verify bubbaflex is reinstated to active with target_amount = 1500 and peak_balance = 58.
      const bubba = JSON.parse(
        psql(`
        SELECT row_to_json(q)::text
        FROM (
          SELECT status, target_amount, peak_balance, ended_reason, ended_detail, ended_at
          FROM public.ca_bankroll_challenge_entries
          WHERE user_id = 'f975e08f-63f9-471a-802a-1ca1011df4a2'
        ) q;
      `).trim()
      );
      expect(bubba).toEqual({
        status: 'active',
        target_amount: 1500,
        peak_balance: 58,
        ended_reason: null,
        ended_detail: null,
        ended_at: null,
      });

      // 2. Verify prospective chips25 -> $1 VIP signup -> 1,200 stays active -> 1,500 completes & pays 2,500!
      const e2e = psql(`
      DO $$
      DECLARE
        v_union uuid := 'fade0000-0000-0000-0000-000000000001';
        v_club  uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
        v_user  uuid := '22222222-3333-4444-5555-666666666666';
        v_offer_op uuid := 'c4ccfef0-8227-4a9c-9ed0-f505eb3972d7';
        v_seed_pay jsonb;
        v_claim jsonb;
        v_entry record;
        v_status jsonb;
      BEGIN
        INSERT INTO auth.users(id, email) VALUES (v_user, 'prospect@example.com');
        INSERT INTO public.profiles(id, username, phone_verified) VALUES (v_user, 'prospect', true);
        INSERT INTO public.club_members(club_id, user_id, chip_balance) VALUES (v_club, v_user, 0);

        -- Starter 0 -> 25 via chips25 Ad Offer:
        v_seed_pay := public.fn_promo_disburse('union', v_union, 'player', v_user, 25, 'Ad Offer 25', v_club, v_offer_op);
        INSERT INTO public.club_invite_promo_offers(user_id, club_id, union_id, offer_type, amount, status, op_id, transaction_id)
        VALUES (v_user, v_club, v_union, 'chips25', 25, 'auto_issued', v_offer_op, (v_seed_pay ->> 'transaction_id')::uuid);
        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, started_at, status, target_amount, peak_balance)
        VALUES (v_user, v_club, clock_timestamp() - interval '2 hours', 'active', 1000, 25);

        -- Player signs up for $1 First Month of VIP:
        INSERT INTO public.vip_signup_promo_awards(user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at, diamonds_status)
        VALUES (v_user, 'sub_test1500', 'in_test1500', 100, clock_timestamp(), 'granted');

        -- 500 Diamonds minted for $1 VIP signup: MUST NOT end challenge, MUST raise target to 1500!
        INSERT INTO public.diamond_transactions(user_id, amount, transaction_type, reference_id, metadata)
        VALUES (v_user, 500, 'mint', 'vip-signup:' || v_user::text, jsonb_build_object('op_id', 'vip-signup:' || v_user::text));

        SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_user;
        IF v_entry.status <> 'active' OR v_entry.target_amount <> 1500 THEN
          RAISE EXCEPTION 'expected active/1500 after VIP 500 Diamonds, got % / %', v_entry.status, v_entry.target_amount;
        END IF;

        -- 25 VIP signup chips disbursed: MUST NOT end challenge, wallet becomes 50!
        v_claim := public.fn_sp_vip_signup_promo_claim_chips(v_user);
        IF COALESCE((v_claim ->> 'success')::boolean, false) IS NOT TRUE THEN
          RAISE EXCEPTION 'VIP chip claim failed: %', v_claim;
        END IF;

        SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_user;
        IF v_entry.status <> 'active' OR v_entry.target_amount <> 1500 OR v_entry.peak_balance <> 50 THEN
          RAISE EXCEPTION 'expected active/1500/peak=50 after VIP 25 chips, got % / % / %', v_entry.status, v_entry.target_amount, v_entry.peak_balance;
        END IF;

        -- Organic table cashout brings wallet from 50 to 1,200 (>= 1000, < 1500): MUST stay active!
        UPDATE public.club_members SET chip_balance = 1200 WHERE club_id = v_club AND user_id = v_user;
        INSERT INTO public.chip_ledger(from_type, to_type, to_entity_id, amount, pre_to_balance, post_to_balance, category, club_id)
        VALUES ('table_stack', 'player_wallet', v_user, 1150, 50, 1200, 'table_cashout', v_club);

        SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_user;
        IF v_entry.status <> 'active' THEN
          RAISE EXCEPTION 'expected still active at 1200 (< 1500), got %', v_entry.status;
        END IF;

        -- Organic table cashout brings wallet from 1,200 to 1,500: MUST complete!
        UPDATE public.club_members SET chip_balance = 1500 WHERE club_id = v_club AND user_id = v_user;
        INSERT INTO public.chip_ledger(from_type, to_type, to_entity_id, amount, pre_to_balance, post_to_balance, category, club_id)
        VALUES ('table_stack', 'player_wallet', v_user, 300, 1200, 1500, 'table_cashout', v_club);

        SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_user;
        IF v_entry.status <> 'completed' OR v_entry.bonus_transaction_id IS NOT NULL THEN
          RAISE EXCEPTION 'expected completed+unpaid at 1500, got % / %', v_entry.status, v_entry.bonus_transaction_id;
        END IF;

        -- Status read pays the 2,500 bonus off-hand-path -> wallet = 4,000!
        PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
        v_status := public.fn_bankroll_challenge_my_status();
        IF (v_status ->> 'status') <> 'completed'
           OR (v_status ->> 'bonus_paid')::boolean IS NOT TRUE
           OR (v_status ->> 'target_amount')::numeric <> 1500
           OR (v_status ->> 'vip_target_upgraded')::boolean IS NOT TRUE
           OR (v_status ->> 'wallet_balance')::numeric <> 4000 THEN
          RAISE EXCEPTION 'unexpected status after 1500 bonus payout: %', v_status;
        END IF;
      END $$;
      SELECT 'OK';
    `);
      expect(e2e.trim()).toBe('OK');
      psql(`
DO $test$
DECLARE
  u uuid := gen_random_uuid();
  u_legacy uuid := '55555555-6666-7777-8888-999999999999';
  u_dup uuid := gen_random_uuid();
  u_hold uuid := gen_random_uuid();
  c uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  start_fund numeric;
  result jsonb;
BEGIN
  -- 1. Legacy pre-Nov-16 phone-verified player was backfilled and can preview + activate!
  IF NOT EXISTS (SELECT 1 FROM public.ca_signup_promo_verified_phones WHERE user_id = u_legacy) THEN
    RAISE EXCEPTION 'legacy verified phone backfill missing';
  END IF;
  PERFORM set_config('request.jwt.claim.role','authenticated',true);
  PERFORM set_config('request.jwt.claim.sub',u_legacy::text,true);
  result := public.fn_bankroll_challenge_entry();
  IF result->>'mode' IS DISTINCT FROM 'activate' THEN RAISE EXCEPTION 'legacy preview %', result; END IF;
  IF public.fn_bankroll_challenge_entry('activate',c,15,(result->>'seq')::bigint)->>'mode' IS DISTINCT FROM 'entered' THEN
    RAISE EXCEPTION 'legacy activate failed';
  END IF;

  -- 2. Duplicate device/phone is blocked AT PREVIEW (never told to deposit 25 chips)!
  INSERT INTO public.profiles(id,username,phone_verified,phone) VALUES (u_dup,'dup_dev',true,'+15559990001');
  INSERT INTO public.ca_signup_promo_verified_phones(user_id,phone_hash)
  VALUES (u_dup, encode(extensions.digest('signup-phone:15559990001','sha256'),'hex'));
  INSERT INTO public.anti_cheat_device_sightings(user_id,device_id)
  VALUES (u_dup, '11111111-2222-3333-4444-555555555555');
  INSERT INTO public.club_members(club_id,user_id,chip_balance) VALUES(c,u_dup,0);
  PERFORM set_config('request.jwt.claim.sub',u_dup::text,true);
  result := public.fn_bankroll_challenge_entry();
  IF result->>'mode' IS DISTINCT FROM 'blocked' THEN RAISE EXCEPTION 'dup device should block at preview %', result; END IF;

  -- 3. Promo custody hold is blocked AT PREVIEW (never shown surrender confirmation)!
  INSERT INTO public.profiles(id,username,phone_verified,phone) VALUES (u_hold,'held',true,'+15559990002');
  INSERT INTO public.ca_signup_promo_verified_phones(user_id,phone_hash)
  VALUES (u_hold, encode(extensions.digest('signup-phone:15559990002','sha256'),'hex'));
  INSERT INTO public.anti_cheat_device_sightings(user_id,device_id)
  VALUES (u_hold, gen_random_uuid()::text);
  INSERT INTO public.club_members(club_id,user_id,chip_balance) VALUES(c,u_hold,50);
  INSERT INTO public.ca_promo_principal_custody(kind,entity_id,amount) VALUES('player_wallet',u_hold,25);
  PERFORM set_config('request.jwt.claim.sub',u_hold::text,true);
  result := public.fn_bankroll_challenge_entry();
  IF result->>'mode' IS DISTINCT FROM 'blocked' OR position('Promo Hold' IN COALESCE(result->>'message','')) = 0 THEN
    RAISE EXCEPTION 'promo hold should block at preview %', result;
  END IF;

  -- 4. First-time user: missing device sighting blocks at preview, then succeeds once sighted.
  INSERT INTO public.profiles(id,username,phone_verified,phone) VALUES (u,'first',true,'+15559990003');
  INSERT INTO public.ca_signup_promo_verified_phones(user_id,phone_hash)
  VALUES (u, encode(extensions.digest('signup-phone:15559990003','sha256'),'hex'));
  INSERT INTO public.club_members(club_id,user_id,chip_balance) VALUES(c,u,0);
  PERFORM set_config('request.jwt.claim.sub',u::text,true);
  IF public.fn_bankroll_challenge_entry()->>'mode' IS DISTINCT FROM 'blocked' THEN RAISE EXCEPTION 'missing device should block preview'; END IF;
  INSERT INTO public.anti_cheat_device_sightings(user_id,device_id) VALUES (u, gen_random_uuid()::text);
  IF public.fn_bankroll_challenge_entry('activate',c,0,0)->>'mode' IS DISTINCT FROM 'changed' THEN RAISE EXCEPTION 'zero'; END IF;
  INSERT INTO public.ca_bankroll_challenge_entries(user_id,club_id,status,target_amount,ended_reason,ended_detail,ended_at)
  VALUES(u,c,'ended',1500,'transfer','chips_before_signup_bonus',now());
  UPDATE public.club_members SET chip_balance=24.99 WHERE user_id=u;
  IF public.fn_bankroll_challenge_entry('activate',c,24.99,0)->>'mode' IS DISTINCT FROM 'entered' THEN RAISE EXCEPTION 'small'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_bankroll_challenge_entries WHERE user_id=u AND target_amount=1000 AND prior_signup_refusal->>'ended_detail'='chips_before_signup_bonus') THEN RAISE EXCEPTION 'lost history or stale target'; END IF;
  PERFORM public.fn_bankroll_challenge_entry('activate',c,24.99,0);
  IF (SELECT start_amount FROM public.ca_bankroll_challenge_entries WHERE user_id=u) IS DISTINCT FROM 24.99 THEN RAISE EXCEPTION 'top up'; END IF;
  UPDATE public.club_members SET chip_balance=1000 WHERE user_id=u;
  -- Also test clock_timestamp vs now() race: finish.created_at slightly before started_at with chain_seq > manual_start_seq!
  INSERT INTO public.chip_ledger(from_type,to_type,to_entity_id,amount,pre_to_balance,post_to_balance,category,club_id,created_at)
  VALUES ('table_stack','player_wallet',u,975.01,24.99,1000,'table_cashout',c,clock_timestamp() - interval '1 second');
  result := public.fn_bankroll_challenge_my_status();
  IF result->>'bonus_paid' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'earned milestone %',result; END IF;

  -- 5. Surrender flow + non-empty post-surrender deposit_required message + single 25-chip deposit from zero.
  u := gen_random_uuid();
  INSERT INTO public.profiles(id,username,phone_verified,phone) VALUES (u,'second',true,'+15559990004');
  INSERT INTO public.ca_signup_promo_verified_phones(user_id,phone_hash)
  VALUES (u, encode(extensions.digest('signup-phone:15559990004','sha256'),'hex'));
  INSERT INTO public.anti_cheat_device_sightings(user_id,device_id) VALUES (u, gen_random_uuid()::text);
  INSERT INTO public.club_members(club_id,user_id,chip_balance) VALUES(c,u,55);
  PERFORM set_config('request.jwt.claim.sub',u::text,true);
  SELECT promo_wallet INTO start_fund FROM public.union_wallets;
  PERFORM public.fn_bankroll_challenge_entry('surrender',c,54,0);
  IF (SELECT chip_balance FROM public.club_members WHERE user_id=u)<>55 THEN RAISE EXCEPTION 'stale'; END IF;
  PERFORM public.fn_bankroll_challenge_entry('surrender',c,55,0);
  PERFORM public.fn_bankroll_challenge_entry('surrender',c,55,0);
  IF (SELECT promo_wallet FROM public.union_wallets)<>start_fund+55 OR (SELECT chip_balance FROM public.club_members WHERE user_id=u)<>0 THEN RAISE EXCEPTION 'surrender'; END IF;
  -- Non-zero non-25 balance after surrender returns accurate non-empty message:
  UPDATE public.club_members SET chip_balance=10 WHERE user_id=u;
  result := public.fn_bankroll_challenge_entry();
  IF result->>'mode' IS DISTINCT FROM 'deposit_required' OR position('Currently Holds 10 Chips' IN COALESCE(result->>'message','')) = 0 THEN
    RAISE EXCEPTION 'non-empty post-surrender message %', result;
  END IF;
  UPDATE public.club_members SET chip_balance=25 WHERE user_id=u;
  INSERT INTO public.chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,pre_to_balance,post_to_balance,category,club_id)
  VALUES ('agent_wallet',gen_random_uuid(),'player_wallet',u,25,0,25,'agent_send',c);
  result := public.fn_bankroll_challenge_entry();
  IF public.fn_bankroll_challenge_entry('activate',c,25,(result->>'seq')::bigint)->>'mode' IS DISTINCT FROM 'entered' THEN RAISE EXCEPTION 'deposit %',result; END IF;
  INSERT INTO public.chip_ledger(from_type,to_type,to_entity_id,amount,category,club_id)
  VALUES ('agent_wallet','player_wallet',u,1,'agent_send',c);
  IF (SELECT status FROM public.ca_bankroll_challenge_entries WHERE user_id=u) IS DISTINCT FROM 'ended' THEN RAISE EXCEPTION 'extra funds'; END IF;
  PERFORM public.fn_bankroll_challenge_entry('activate',c,25,(result->>'seq')::bigint);
  IF (SELECT status FROM public.ca_bankroll_challenge_entries WHERE user_id=u) IS DISTINCT FROM 'ended' THEN RAISE EXCEPTION 'restart'; END IF;
END;
$test$;`);

      // 3. Negative controls: non-VIP diamond purchase & non-VIP chip transfer still end active entries!
      const negatives = psql(`
      DO $$
      DECLARE
        v_club uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
        v_u1   uuid := '33333333-4444-5555-6666-777777777777';
        v_u2   uuid := '44444444-5555-6666-7777-888888888888';
        v_r1   text;
        v_r2   text;
      BEGIN
        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, status, target_amount) VALUES (v_u1, v_club, 'active', 1000);
        INSERT INTO public.diamond_transactions(user_id, amount, transaction_type, reference_id) VALUES (v_u1, 500, 'purchase', 'cs_buy_500');
        SELECT ended_reason INTO v_r1 FROM public.ca_bankroll_challenge_entries WHERE user_id = v_u1;
        IF v_r1 IS DISTINCT FROM 'diamond_purchase' THEN
          RAISE EXCEPTION 'expected diamond_purchase, got %', v_r1;
        END IF;

        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, status, target_amount) VALUES (v_u2, v_club, 'active', 1000);
        INSERT INTO public.chip_ledger(from_type, to_type, to_entity_id, amount, category, club_id)
        VALUES ('agent_wallet', 'player_wallet', v_u2, 25, 'agent_send', v_club);
        SELECT ended_reason INTO v_r2 FROM public.ca_bankroll_challenge_entries WHERE user_id = v_u2;
        IF v_r2 IS DISTINCT FROM 'transfer' THEN
          RAISE EXCEPTION 'expected transfer, got %', v_r2;
        END IF;
      END $$;
      SELECT 'OK';
    `);
      expect(negatives.trim()).toBe('OK');
    });
  }
);
