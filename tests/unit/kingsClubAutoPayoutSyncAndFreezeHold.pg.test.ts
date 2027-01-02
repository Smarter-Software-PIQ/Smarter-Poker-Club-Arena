import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * Runtime PostgreSQL 17 integration tests for the KINGS CLUB auto-payout sync,
 * freeze-window hold, stale-offer expiry, failed-award retry, and preflight RPCs
 * (migrations 20270102033000 & 20270102062000).
 */
const ROOT = resolve(__dirname, '../..');
const MIG_SYNC = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20270102033000_kings_club_auto_payout_sync_and_freeze_hold.sql'
  ),
  'utf8'
);
const MIG_HARDEN = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20270102062000_kings_club_payout_retry_expiry_and_preflight.sql'
  ),
  'utf8'
);
const MIG_AUDIT = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20270102081500_kings_club_preflight_tz_and_late_offer_guard.sql'
  ),
  'utf8'
);

// Extract the atomic triggers + hold_signup_chips_for_break from 20270102033000
function extractSqlChunk(source: string, startMarker: string, endMarker: string): string {
  const s = source.indexOf(startMarker);
  if (s < 0) throw new Error(`Missing start marker: ${startMarker}`);
  const e = source.indexOf(endMarker, s);
  if (e < 0) throw new Error(`Missing end marker: ${endMarker}`);
  return source.slice(s, e);
}

const TRIGGERS_AND_HOLD_SQL = extractSqlChunk(
  MIG_SYNC,
  'CREATE OR REPLACE FUNCTION smarter_private.hold_signup_chips_for_break',
  'CREATE OR REPLACE FUNCTION public.fn_claim_kings_club_ad_offer'
);

const U_AWARDED = '10000000-0000-0000-0000-000000000001';
const U_DENIED = '10000000-0000-0000-0000-000000000002';
const U_STALE_UNVERIFIED = '10000000-0000-0000-0000-000000000003';
const U_DUAL_PENDING = '10000000-0000-0000-0000-000000000004';
const U_PREWINDOW = '10000000-0000-0000-0000-000000000005';
const U_FAILED_RETRY = '10000000-0000-0000-0000-000000000006';
const U_TICKET_HELD = '10000000-0000-0000-0000-000000000007';
const TX_AWARD = '20000000-0000-0000-0000-000000000001';
const MIDWAY_UNION = 'fade0000-0000-0000-0000-000000000001';
const KINGS_CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';

it('mirrors award/deny triggers, holds ticket35 on break, expires stale unverified offers, retries failed awards, and reports preflight health', () => {
  withScratchPostgres('kings-payout-hardening-', ({ sql, one }) => {
    sql(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA IF NOT EXISTS smarter_private;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS extensions;

      CREATE TABLE auth.users (id uuid PRIMARY KEY, created_at timestamptz DEFAULT now());
      CREATE TABLE auth.sessions (user_id uuid, ip inet, user_agent text, created_at timestamptz, updated_at timestamptz);

      CREATE TABLE public.profiles (
        id uuid PRIMARY KEY,
        username text,
        phone_verified boolean DEFAULT false,
        email_verified boolean DEFAULT false,
        is_horse boolean DEFAULT false,
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE smarter_private.sp_real_humans (id uuid PRIMARY KEY);
      CREATE TABLE public.club_members (
        club_id uuid, user_id uuid, role text DEFAULT 'member',
        is_active boolean DEFAULT true, status text DEFAULT 'active',
        membership_lifecycle_status text DEFAULT 'active'
      );
      CREATE TABLE public.vip_signup_promo_awards (
        user_id uuid, reversed_at timestamptz, amount_paid_cents integer, chips_status text
      );
      CREATE TABLE smarter_private.signup_chips_held_by_break (
        user_id uuid PRIMARY KEY,
        held_at timestamptz DEFAULT clock_timestamp(),
        settled_at timestamptz,
        outcome text
      );
      CREATE TABLE public.sp_signup_welcome_back_awards (
        user_id uuid PRIMARY KEY,
        status text,
        transaction_id uuid,
        awarded_at timestamptz,
        failed_at timestamptz,
        updated_at timestamptz DEFAULT clock_timestamp()
      );
      CREATE TABLE public.ca_signup_bonus_reviews (
        user_id uuid PRIMARY KEY,
        decision text
      );
      CREATE TABLE public.club_invite_promo_offers (
        user_id uuid PRIMARY KEY,
        club_id uuid DEFAULT '${KINGS_CLUB}',
        union_id uuid DEFAULT '${MIDWAY_UNION}',
        offer_type text NOT NULL CHECK (offer_type IN ('chips25', 'ticket35')),
        amount numeric NOT NULL,
        status text NOT NULL CHECK (status IN ('pending', 'auto_issued', 'manual_review', 'expired', 'declined', 'already_claimed')),
        hold_reason text,
        transaction_id uuid,
        claimed_at timestamptz,
        expired_at timestamptz,
        created_at timestamptz DEFAULT clock_timestamp(),
        updated_at timestamptz DEFAULT clock_timestamp()
      );
      CREATE TABLE public.club_invite_ticket_queue (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL,
        offer_type text,
        ticket_status text NOT NULL CHECK (ticket_status IN ('pending', 'issued', 'declined', 'duplicate')),
        ticket_issued_at timestamptz,
        auto_payout_status text,
        auto_payout_transaction_id uuid,
        updated_at timestamptz DEFAULT clock_timestamp()
      );
      CREATE TABLE public.union_wallets (
        union_id uuid PRIMARY KEY,
        promo_wallet numeric
      );
      CREATE TABLE public.sp_digest_settings (
        key text PRIMARY KEY,
        value numeric
      );
      CREATE TABLE public.anti_cheat_device_sightings (
        user_id uuid, device_id text, ip text, user_agent text,
        first_seen timestamptz, last_seen timestamptz, hits integer,
        PRIMARY KEY (user_id, device_id, ip)
      );
      CREATE TABLE public.club_invite_attributions (
        user_id uuid, device_id text, joined_at timestamptz, verified_at timestamptz, claimed_at timestamptz
      );
      CREATE TABLE public.account_sign_in_devices (
        user_id uuid, device_key text, first_seen_at timestamptz, last_seen_at timestamptz
      );

      CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION smarter_private.free_signup_chips_from() RETURNS timestamptz LANGUAGE sql AS $$ SELECT '2026-12-23 00:00:00+00'::timestamptz $$;
      CREATE FUNCTION smarter_private.free_signup_chips_until() RETURNS timestamptz LANGUAGE sql AS $$ SELECT '2027-12-31 00:00:00+00'::timestamptz $$;
      CREATE FUNCTION smarter_private.is_december_free_signup(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION smarter_private.december_signup_chips_unclaimed(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
      CREATE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE FUNCTION smarter_private.fn_player_signup_offer_state(uuid) RETURNS jsonb LANGUAGE sql AS $$
        SELECT jsonb_build_object('offer_kind', 'chips25', 'payout_status', 'waiting_verification')
      $$;
      CREATE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE public.sp_signup_welcome_back_awards
           SET status = 'awarded',
               transaction_id = '${TX_AWARD}',
               awarded_at = clock_timestamp(),
               updated_at = clock_timestamp()
         WHERE user_id = p_user_id;
        RETURN jsonb_build_object('success', true, 'status', 'granted');
      END;
      $$;

      ${TRIGGERS_AND_HOLD_SQL}

      INSERT INTO public.union_wallets(union_id, promo_wallet) VALUES ('${MIDWAY_UNION}', 55453.04);
      INSERT INTO public.sp_digest_settings(key, value) VALUES
        ('kings_club_ad_offer_daily_cap', 100),
        ('kings_club_ad_offer_min_promo_wallet', 5000),
        ('kings_club_ad_offer_paused_all', 0),
        ('kings_club_ad_offer_paused_chips25', 0),
        ('kings_club_ad_offer_paused_ticket35', 0);

      -- Seed test users & offers
      INSERT INTO public.profiles(id, username, phone_verified, email_verified, created_at) VALUES
        ('${U_AWARDED}', 'awarded_u', true, true, now() - interval '1 hour'),
        ('${U_DENIED}', 'denied_u', true, true, now() - interval '1 hour'),
        ('${U_STALE_UNVERIFIED}', 'stale_u', true, false, now() - interval '20 days'),
        ('${U_DUAL_PENDING}', 'dual_u', true, true, now() - interval '20 days'),
        ('${U_PREWINDOW}', 'prewin_u', true, false, '2026-12-22 12:00:00+00'),
        ('${U_FAILED_RETRY}', 'failed_u', true, true, now() - interval '2 hours'),
        ('${U_TICKET_HELD}', 'ticket_u', true, true, now() - interval '1 hour');

      INSERT INTO public.club_invite_promo_offers(user_id, offer_type, amount, status, created_at) VALUES
        ('${U_AWARDED}', 'chips25', 25, 'pending', now() - interval '1 hour'),
        ('${U_DENIED}', 'chips25', 25, 'pending', now() - interval '1 hour'),
        ('${U_STALE_UNVERIFIED}', 'chips25', 25, 'pending', now() - interval '20 days'),
        ('${U_DUAL_PENDING}', 'chips25', 25, 'pending', now() - interval '20 days'),
        ('${U_PREWINDOW}', 'chips25', 25, 'pending', now() - interval '3 days'),
        ('${U_FAILED_RETRY}', 'chips25', 25, 'pending', now() - interval '2 hours'),
        ('${U_TICKET_HELD}', 'ticket35', 35, 'pending', now() - interval '1 hour');

      INSERT INTO public.club_invite_ticket_queue(user_id, offer_type, ticket_status) VALUES
        ('${U_AWARDED}', 'chips25', 'pending'),
        ('${U_DENIED}', 'chips25', 'pending'),
        ('${U_STALE_UNVERIFIED}', 'chips25', 'pending'),
        ('${U_DUAL_PENDING}', 'chips25', 'pending'),
        ('${U_PREWINDOW}', 'chips25', 'pending'),
        ('${U_FAILED_RETRY}', 'chips25', 'pending');

      INSERT INTO public.sp_signup_welcome_back_awards(user_id, status, failed_at, updated_at) VALUES
        ('${U_FAILED_RETRY}', 'failed', now() - interval '45 minutes', now() - interval '45 minutes');
    `);

    // 1. Atomic award trigger mirrors immediately into offer & queue
    sql(`
      INSERT INTO public.sp_signup_welcome_back_awards(user_id, status, transaction_id, awarded_at)
      VALUES ('${U_AWARDED}', 'awarded', '${TX_AWARD}', now());
    `);
    expect(
      one(
        `SELECT status || '|' || hold_reason FROM public.club_invite_promo_offers WHERE user_id = '${U_AWARDED}'`
      )
    ).toBe('already_claimed|prior_signup_promo_claimed');
    expect(
      one(
        `SELECT ticket_status || '|' || auto_payout_status FROM public.club_invite_ticket_queue WHERE user_id = '${U_AWARDED}'`
      )
    ).toBe('issued|already_claimed');

    // 2. Atomic review-deny trigger mirrors immediately into offer & queue
    sql(
      `INSERT INTO public.ca_signup_bonus_reviews(user_id, decision) VALUES ('${U_DENIED}', 'denied');`
    );
    expect(
      one(
        `SELECT status || '|' || hold_reason FROM public.club_invite_promo_offers WHERE user_id = '${U_DENIED}'`
      )
    ).toBe('declined|review_denied');
    expect(
      one(
        `SELECT ticket_status || '|' || auto_payout_status FROM public.club_invite_ticket_queue WHERE user_id = '${U_DENIED}'`
      )
    ).toBe('declined|declined');

    // 3. hold_signup_chips_for_break admits pending ticket35 offer
    sql(`SELECT smarter_private.hold_signup_chips_for_break('${U_TICKET_HELD}');`);
    expect(
      one(
        `SELECT count(*) FROM smarter_private.signup_chips_held_by_break WHERE user_id = '${U_TICKET_HELD}' AND settled_at IS NULL`
      )
    ).toBe('1');

    // 4. Apply migration 20270102062000 (initial sweep expires stale unverified + pre-window)
    sql(MIG_HARDEN);

    expect(
      one(
        `SELECT status || '|' || hold_reason FROM public.club_invite_promo_offers WHERE user_id = '${U_STALE_UNVERIFIED}'`
      )
    ).toBe('expired|stale_unverified_expired');
    expect(
      one(
        `SELECT ticket_status || '|' || auto_payout_status FROM public.club_invite_ticket_queue WHERE user_id = '${U_STALE_UNVERIFIED}'`
      )
    ).toBe('declined|expired');
    expect(
      one(`SELECT status FROM public.club_invite_promo_offers WHERE user_id = '${U_PREWINDOW}'`)
    ).toBe('expired');
    // Dual-verified pending offer must NOT be expired by stale unverified sweep
    expect(
      one(`SELECT status FROM public.club_invite_promo_offers WHERE user_id = '${U_DUAL_PENDING}'`)
    ).toBe('pending');

    // 5. Preflight reports accurate live counts before reconcile retry
    const preflightBefore = JSON.parse(one(`SELECT public.fn_kings_club_payout_preflight()::text`));
    expect(preflightBefore.ok).toBe(true);
    expect(preflightBefore.promo_wallet_chips).toBe(55453);
    expect(preflightBefore.break_held_unsettled).toBe(1);
    expect(preflightBefore.failed_awards_24h).toBe(1);
    expect(preflightBefore.daily_cap).toBe(100);
    expect(preflightBefore.paused_all).toBe(false);

    // 6. fn_reconcile_verified_signup_bonuses retries transient failed award -> trigger flips offer + queue
    const recRes = JSON.parse(
      one(`SELECT smarter_private.fn_reconcile_verified_signup_bonuses(25)::text`)
    );
    expect(recRes.ok).toBe(true);
    expect(recRes.retried_failed).toBe(1);
    expect(recRes.granted).toBe(1);
    expect(
      one(
        `SELECT status FROM public.sp_signup_welcome_back_awards WHERE user_id = '${U_FAILED_RETRY}'`
      )
    ).toBe('awarded');
    expect(
      one(`SELECT status FROM public.club_invite_promo_offers WHERE user_id = '${U_FAILED_RETRY}'`)
    ).toBe('already_claimed');
    expect(
      one(
        `SELECT ticket_status FROM public.club_invite_ticket_queue WHERE user_id = '${U_FAILED_RETRY}'`
      )
    ).toBe('issued');

    const preflightAfter = JSON.parse(one(`SELECT public.fn_kings_club_payout_preflight()::text`));
    expect(preflightAfter.failed_awards_24h).toBe(0);

    // 7. Apply migration 20270102081500: late-inserted pending offers for already-awarded
    //    or already-denied players are settled immediately on insert; preflight uses America/Chicago.
    sql(MIG_AUDIT);
    const U_LATE_AWARD = '10000000-0000-0000-0000-000000000008';
    const U_LATE_DENY = '10000000-0000-0000-0000-000000000009';
    sql(`
      INSERT INTO public.profiles(id, username, phone_verified, email_verified) VALUES
        ('${U_LATE_AWARD}', 'late_aw', true, true),
        ('${U_LATE_DENY}', 'late_dn', true, true);
      INSERT INTO public.sp_signup_welcome_back_awards(user_id, status, transaction_id, awarded_at)
        VALUES ('${U_LATE_AWARD}', 'awarded', '${TX_AWARD}', now());
      INSERT INTO public.ca_signup_bonus_reviews(user_id, decision)
        VALUES ('${U_LATE_DENY}', 'denied');
      INSERT INTO public.club_invite_promo_offers(user_id, offer_type, amount, status) VALUES
        ('${U_LATE_AWARD}', 'chips25', 25, 'pending'),
        ('${U_LATE_DENY}', 'chips25', 25, 'pending');
    `);
    expect(
      one(
        `SELECT status || '|' || hold_reason || '|' || transaction_id::text FROM public.club_invite_promo_offers WHERE user_id = '${U_LATE_AWARD}'`
      )
    ).toBe(`already_claimed|prior_signup_promo_claimed|${TX_AWARD}`);
    expect(
      one(
        `SELECT status || '|' || hold_reason FROM public.club_invite_promo_offers WHERE user_id = '${U_LATE_DENY}'`
      )
    ).toBe('declined|review_denied');
    const preflightChicago = JSON.parse(
      one(`SELECT public.fn_kings_club_payout_preflight()::text`)
    );
    expect(preflightChicago.ok).toBe(true);
  });
});
