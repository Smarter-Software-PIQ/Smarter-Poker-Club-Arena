-- Signup Offer Single Source of Truth, Verified Bonus Reconciliation, Auth-to-Profile
-- Email Sync, Anti-Abuse Shadow Telemetry, Daily Digest OTP Block Spike Alerting,
-- and One-Call Support Diagnostics (2026-12-31).
--
-- 1. smarter_private.fn_player_signup_offer_state(uuid): canonical read-only JSON
--    source of truth for signup offer eligibility and payout status across profiles,
--    auth.users, sp_real_humans, club_invite_promo_offers, club_invite_ticket_queue,
--    sp_signup_welcome_back_awards, vip_signup_promo_awards, ca_signup_bonus_reviews,
--    and ca_bonus_auto_denials. Refactors smarter_private.owed_signup_chips(uuid) to
--    delegate canonical offer_kind/payout_status gating to fn_player_signup_offer_state.
-- 2. smarter_private.fn_reconcile_verified_signup_bonuses(integer): reconciles verified
--    chips25 players who verified phone on World Hub and joined a club without yet
--    opening the Club Arena SPA, seeding anti_cheat_device_sightings from their real
--    browser auth.sessions IP/UA + club_invite_attributions.device_id or deterministic
--    account_sign_in_devices.device_key UUID (plus cross-account device_key mirrors)
--    before calling public.fn_ca_signup_bonus(uuid) so 100% of anti-cheat gates run.
-- 3. public.fn_sync_profile_email_verified_from_auth() + trg_sync_profile_email_verified
--    on auth.users + smarter_private.fn_backfill_confirmed_profile_emails(integer) so
--    confirmed auth.users emails always sync public.profiles.email_verified = true.
-- 4. smarter_private.ca_anti_abuse_shadow_hits + fn_record_anti_abuse_shadow_hit +
--    compound hw_fp + /24 shadow evaluation in fn_ca_free_signup_bonus_auto_deny +
--    shadow_* outcome support in public.sms_otp_send_log_outcome_check.
-- 5. Daily digest OTP block visibility (otp_blocked_total, otp_blocks_by_outcome in
--    fn_sp_daily_metrics_compute) and warning rule otp_non_voip_block_spike in
--    fn_sp_digest_attention when non-VoIP blocks reach >= 5 and > 20% of day attempts.
-- 6. smarter_private.fn_diagnose_player_signup(text): one-call service_role support RPC.
--
-- periodic-work: Settles free signup bonuses on a 30-minute staggered cadence for verified players who completed phone verification on World Hub and joined a club before opening the Club Arena SPA, executing all anti-abuse checks without a 48-hour delay.
-- @replaces-md5: smarter_private.owed_signup_chips(uuid)=d5b4fe0a0371404903771d1ef5ad15fc
-- @replaces-md5: smarter_private.fn_ca_find_linked_accounts_2hop(uuid)=59080978599c8da0720d9a87be03b5b5
-- @replaces-md5: smarter_private.fn_ca_free_bonus_circuit_breaker(uuid)=0b7e5a45b8fa2a633e676c4bc48b6f75
-- @replaces-md5: smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)=3898ef7ead93cc8348955ad637f2ad84
-- @replaces-md5: public.fn_sp_daily_metrics_compute(date)=db01136828a80cffde952818487cdf2c
-- @replaces-md5: public.fn_sp_digest_attention(date,jsonb)=7510b15dcbf3741e80d881dba3890669
-- @probe-exempt: public.fn_sp_daily_metrics_compute full-day cross-product digest rollup exceeds the 10s install budget; verified by preimage md5 pin, anchor readback, and isolated OTP-block query probe.
-- @live-proof: to_regprocedure('smarter_private.fn_player_signup_offer_state(uuid)') IS NOT NULL AND to_regprocedure('smarter_private.fn_reconcile_verified_signup_bonuses(integer)') IS NOT NULL AND to_regprocedure('smarter_private.fn_backfill_confirmed_profile_emails(integer)') IS NOT NULL AND to_regprocedure('smarter_private.fn_record_anti_abuse_shadow_hit(uuid,text,text,jsonb)') IS NOT NULL AND to_regprocedure('smarter_private.fn_diagnose_player_signup(text)') IS NOT NULL AND to_regclass('smarter_private.ca_anti_abuse_shadow_hits') IS NOT NULL
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'auth.users'::regclass AND tgname = 'trg_sync_profile_email_verified' AND NOT tgisinternal) AND position('fn_player_signup_offer_state' in pg_get_functiondef('smarter_private.owed_signup_chips(uuid)'::regprocedure)) > 0 AND position('otp_non_voip_block_spike' in pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0 AND position('otp_blocks_by_outcome' in pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) > 0 AND position('shadow_%' in pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'sms_otp_send_log_outcome_check'))) > 0
-- @live-proof: position('phone_line_type_cache' in pg_get_functiondef('smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)'::regprocedure)) > 0 AND position('same_ip_as_existing_account' in pg_get_functiondef('smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)'::regprocedure)) = 0 AND position('s2.ip = s1.ip' in pg_get_functiondef('smarter_private.fn_ca_find_linked_accounts_2hop(uuid)'::regprocedure)) = 0

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- =============================================================================
-- 1. Single Source of Truth for Signup Offer State & Refactored owed_signup_chips
-- =============================================================================

CREATE OR REPLACE FUNCTION smarter_private.fn_player_signup_offer_state(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_profile record;
  v_user record;
  v_is_real_human boolean := false;
  v_phone_verified boolean := false;
  v_email_verified boolean := false;
  v_signed_up_at timestamptz;
  v_in_free_window boolean := false;
  v_offer record;
  v_queue record;
  v_welcome record;
  v_vip record;
  v_review record;
  v_denial record;
  v_fb_email_unproven boolean := false;
  v_has_sighting boolean := false;
  v_offer_kind text := 'ineligible';
  v_payout_status text := 'not_applicable';
  v_awarded_at timestamptz := NULL;
  v_ticket_id uuid := NULL;
  v_transaction_id uuid := NULL;
  v_denial_reason text := NULL;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'is_real_human', false,
      'offer_kind', 'ineligible',
      'phone_verified', false,
      'email_verified', false,
      'payout_status', 'not_applicable',
      'awarded_at', NULL,
      'ticket_id', NULL,
      'transaction_id', NULL,
      'denial_reason', 'invalid_user'
    );
  END IF;

  SELECT p.id, p.created_at, p.phone_verified, p.email_verified, p.is_horse
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'is_real_human', false,
      'offer_kind', 'ineligible',
      'phone_verified', false,
      'email_verified', false,
      'payout_status', 'not_applicable',
      'awarded_at', NULL,
      'ticket_id', NULL,
      'transaction_id', NULL,
      'denial_reason', 'profile_not_found'
    );
  END IF;

  SELECT u.id, u.created_at, u.email, u.email_confirmed_at, u.is_anonymous, u.raw_app_meta_data
    INTO v_user
    FROM auth.users u
   WHERE u.id = p_user_id;

  v_is_real_human := EXISTS (
    SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p_user_id
  );
  v_phone_verified := COALESCE(v_profile.phone_verified, false);
  v_email_verified := (COALESCE(v_profile.email_verified, false) OR v_user.email_confirmed_at IS NOT NULL);
  v_fb_email_unproven := (
    COALESCE(v_user.raw_app_meta_data ->> 'provider', '') = 'facebook'
    AND v_profile.email_verified IS NOT TRUE
    AND (POSITION('@' IN COALESCE(v_user.email, '')) = 0 OR v_user.email_confirmed_at IS NULL)
  );
  v_signed_up_at := LEAST(v_profile.created_at, COALESCE(v_user.created_at, v_profile.created_at));
  v_in_free_window := (
    v_user.created_at IS NOT NULL
    AND v_signed_up_at >= '2026-12-23 06:00:00+00'::timestamptz
    AND v_signed_up_at < '2027-03-01 06:00:00+00'::timestamptz
  );

  SELECT o.offer_type, o.status, o.ticket_id, o.transaction_id, o.claimed_at, o.updated_at
    INTO v_offer
    FROM public.club_invite_promo_offers o
   WHERE o.user_id = p_user_id
   ORDER BY (o.offer_type = 'ticket35') DESC, o.created_at DESC
   LIMIT 1;

  SELECT q.offer_type, q.ticket_status, q.ticket_issued_at,
         q.auto_payout_status, q.auto_payout_ticket_id, q.auto_payout_transaction_id
    INTO v_queue
    FROM public.club_invite_ticket_queue q
   WHERE q.user_id = p_user_id
   ORDER BY (q.offer_type = 'ticket35') DESC, q.created_at DESC
   LIMIT 1;

  SELECT w.status, w.awarded_at, w.transaction_id
    INTO v_welcome
    FROM public.sp_signup_welcome_back_awards w
   WHERE w.user_id = p_user_id
   LIMIT 1;

  SELECT va.chips_status, va.chips_detail, va.paid_at, va.updated_at
    INTO v_vip
    FROM public.vip_signup_promo_awards va
   WHERE va.user_id = p_user_id
     AND va.amount_paid_cents = 100
     AND va.reversed_at IS NULL
   ORDER BY va.created_at DESC
   LIMIT 1;

  SELECT r.decision, r.reason_at_review, r.note
    INTO v_review
    FROM public.ca_signup_bonus_reviews r
   WHERE r.user_id = p_user_id
   LIMIT 1;

  SELECT d.reason_code, d.denied_at
    INTO v_denial
    FROM smarter_private.ca_bonus_auto_denials d
   WHERE d.user_id = p_user_id
   ORDER BY d.denied_at DESC
   LIMIT 1;

  IF v_review.decision = 'denied' THEN
    v_denial_reason := COALESCE(NULLIF(btrim(v_review.reason_at_review), ''), NULLIF(btrim(v_review.note), ''), v_denial.reason_code, 'review_denied');
  ELSIF v_denial.reason_code IS NOT NULL AND COALESCE(v_review.decision, '') <> 'approved' THEN
    v_denial_reason := v_denial.reason_code;
  END IF;

  -- Non-human / Horse / anonymous / synthetic fixture accounts
  IF COALESCE(v_profile.is_horse, false) OR COALESCE(v_user.is_anonymous, false) OR NOT v_is_real_human THEN
    RETURN jsonb_build_object(
      'is_real_human', v_is_real_human,
      'offer_kind', 'ineligible',
      'phone_verified', v_phone_verified,
      'email_verified', v_email_verified,
      'payout_status', CASE WHEN v_denial_reason IS NOT NULL THEN 'denied' ELSE 'not_applicable' END,
      'awarded_at', NULL,
      'ticket_id', NULL,
      'transaction_id', NULL,
      'denial_reason', v_denial_reason
    );
  END IF;

  -- 1. Ticket35 invite promo offer takes precedence over free chips25 (e.g. SONNY619)
  IF (v_offer.offer_type = 'ticket35' AND v_offer.status IN ('pending', 'auto_issued', 'manual_review'))
     OR v_queue.offer_type = 'ticket35' THEN
    v_offer_kind := 'ticket35';
    v_ticket_id := COALESCE(v_offer.ticket_id, v_queue.auto_payout_ticket_id);
    v_transaction_id := COALESCE(v_offer.transaction_id, v_queue.auto_payout_transaction_id);

    IF v_offer.status = 'auto_issued'
       OR v_queue.ticket_status = 'issued'
       OR v_queue.auto_payout_status = 'auto_issued'
       OR v_ticket_id IS NOT NULL THEN
      v_payout_status := 'awarded';
      v_awarded_at := COALESCE(v_offer.claimed_at, v_queue.ticket_issued_at, v_offer.updated_at);
    ELSIF v_denial_reason IS NOT NULL OR v_queue.ticket_status IN ('denied', 'rejected') THEN
      v_payout_status := 'denied';
      v_denial_reason := COALESCE(v_denial_reason, v_queue.ticket_status);
    ELSIF NOT v_phone_verified THEN
      v_payout_status := 'awaiting_phone';
    ELSIF v_fb_email_unproven THEN
      v_payout_status := 'not_applicable';
    ELSE
      v_payout_status := 'owed_ready';
    END IF;

  -- 2. Free 25-chip signup offer window (Dec 23 2026 - Mar 1 2027 Central)
  ELSIF v_in_free_window AND smarter_private.is_december_free_signup(p_user_id) THEN
    v_offer_kind := 'chips25';

    IF v_welcome.status = 'awarded' THEN
      v_payout_status := 'awarded';
      v_awarded_at := v_welcome.awarded_at;
      v_transaction_id := v_welcome.transaction_id;
    ELSIF v_queue.offer_type = 'chips25'
          AND (v_queue.auto_payout_status = 'auto_issued' OR v_queue.auto_payout_transaction_id IS NOT NULL) THEN
      v_payout_status := 'awarded';
      v_awarded_at := v_queue.ticket_issued_at;
      v_transaction_id := v_queue.auto_payout_transaction_id;
    ELSIF v_offer.offer_type = 'chips25'
          AND (v_offer.status = 'auto_issued' OR v_offer.transaction_id IS NOT NULL) THEN
      v_payout_status := 'awarded';
      v_awarded_at := COALESCE(v_offer.claimed_at, v_offer.updated_at);
      v_transaction_id := v_offer.transaction_id;
    ELSIF NOT smarter_private.december_signup_chips_unclaimed(p_user_id) THEN
      -- Owner hand-sent 25 promo chips within 24h of signup
      v_payout_status := 'awarded';
      v_awarded_at := v_signed_up_at;
    ELSIF v_denial_reason IS NOT NULL THEN
      v_payout_status := 'denied';
    ELSIF NOT v_phone_verified THEN
      v_payout_status := 'awaiting_phone';
    ELSIF v_fb_email_unproven THEN
      v_payout_status := 'not_applicable';
    ELSE
      v_has_sighting := EXISTS (
        SELECT 1
          FROM public.anti_cheat_device_sightings s
         WHERE s.user_id = p_user_id
           AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      );
      IF v_has_sighting THEN
        v_payout_status := 'owed_ready';
      ELSE
        v_payout_status := 'awaiting_device_sighting';
      END IF;
    END IF;

  -- 3. Paid 1 USD VIP intro signup promo outside free chips25 window
  ELSIF v_vip.chips_status IS NOT NULL THEN
    v_offer_kind := 'vip_promo';
    IF v_vip.chips_status = 'granted' OR v_welcome.status = 'awarded' THEN
      v_payout_status := 'awarded';
      v_awarded_at := COALESCE(v_welcome.awarded_at, v_vip.updated_at, v_vip.paid_at);
      IF COALESCE(v_vip.chips_detail ->> 'transaction_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_transaction_id := (v_vip.chips_detail ->> 'transaction_id')::uuid;
      ELSE
        v_transaction_id := v_welcome.transaction_id;
      END IF;
    ELSIF v_denial_reason IS NOT NULL THEN
      v_payout_status := 'denied';
    ELSE
      v_payout_status := 'owed_ready';
    END IF;

  -- 4. Outside free signup promo window
  ELSE
    v_offer_kind := 'outside_window';
    IF v_welcome.status = 'awarded' THEN
      v_payout_status := 'awarded';
      v_awarded_at := v_welcome.awarded_at;
      v_transaction_id := v_welcome.transaction_id;
    ELSIF v_denial_reason IS NOT NULL THEN
      v_payout_status := 'denied';
    ELSE
      v_payout_status := 'not_applicable';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'is_real_human', v_is_real_human,
    'offer_kind', v_offer_kind,
    'phone_verified', v_phone_verified,
    'email_verified', v_email_verified,
    'payout_status', v_payout_status,
    'awarded_at', v_awarded_at,
    'ticket_id', v_ticket_id,
    'transaction_id', v_transaction_id,
    'denial_reason', v_denial_reason
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_player_signup_offer_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_player_signup_offer_state(uuid) TO service_role;

-- Refactor smarter_private.owed_signup_chips(uuid) so canonical offer_kind and
-- payout_status come from smarter_private.fn_player_signup_offer_state(p.id),
-- keeping fast SQL index pre-filters so both functions can never drift apart.
CREATE OR REPLACE FUNCTION smarter_private.owed_signup_chips(p_club_id uuid)
 RETURNS TABLE(user_id uuid, username text, owed_since timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT p.id, COALESCE(NULLIF(btrim(p.username), ''), 'Player'),
         GREATEST(COALESCE((SELECT vp.verified_at FROM public.ca_signup_promo_verified_phones vp WHERE vp.user_id = p.id), p.created_at), p.created_at)
    FROM public.profiles p
    JOIN public.club_members cm ON cm.club_id = p_club_id AND cm.user_id = p.id AND cm.status IN ('active', 'approved')
    JOIN smarter_private.sp_real_humans h ON h.id = p.id
   WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz
     AND p.phone_verified IS TRUE
     AND smarter_private.is_december_free_signup(p.id)
     AND NOT EXISTS (
       SELECT 1 FROM public.club_invite_ticket_queue q
        WHERE q.user_id = p.id
          AND q.offer_type = 'ticket35'
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.ca_signup_bonus_reviews r
        WHERE r.user_id = p.id
          AND r.decision = 'denied'
     )
     AND NOT EXISTS (
       SELECT 1 FROM auth.users u
        WHERE u.id = p.id
          AND u.raw_app_meta_data ->> 'provider' = 'facebook'
          AND p.email_verified IS NOT TRUE
          AND (POSITION('@' IN COALESCE(u.email, '')) = 0 OR u.email_confirmed_at IS NULL)
     )
     AND smarter_private.december_signup_chips_unclaimed(p.id)
     AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'offer_kind') = 'chips25'
     AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'payout_status') IN ('owed_ready', 'awaiting_device_sighting');
$function$;

REVOKE ALL ON FUNCTION smarter_private.owed_signup_chips(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- =============================================================================
-- 2. Automatic Payout Reconciliation for Verified Signups Without 48h Wait
-- =============================================================================

CREATE OR REPLACE FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses(p_limit integer DEFAULT 25)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_limit integer := GREATEST(0, LEAST(COALESCE(p_limit, 25), 100));
  v_cand record;
  v_has_sighting boolean;
  v_session record;
  v_attr_device text;
  v_signin_key text;
  v_seed_device_id text;
  v_other record;
  v_res jsonb;
  v_status text;
  v_processed integer := 0;
  v_seeded integer := 0;
  v_granted integer := 0;
  v_denied integer := 0;
  v_deferred integer := 0;
  v_items jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_reconcile_verified_signup_bonuses is service_role only' USING ERRCODE = '42501';
  END IF;

  IF v_limit = 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'completed',
      'processed', 0,
      'seeded_sightings', 0,
      'granted', 0,
      'denied', 0,
      'deferred', 0,
      'items', '[]'::jsonb
    );
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'frozen',
      'processed', 0,
      'seeded_sightings', 0,
      'granted', 0,
      'denied', 0,
      'deferred', 0,
      'items', '[]'::jsonb
    );
  END IF;

  FOR v_cand IN
    SELECT p.id AS user_id, p.username, p.created_at
      FROM public.profiles p
      JOIN auth.users u ON u.id = p.id
      JOIN smarter_private.sp_real_humans h ON h.id = p.id
     WHERE LEAST(p.created_at, u.created_at) >= '2026-12-23 06:00:00+00'::timestamptz
       AND LEAST(p.created_at, u.created_at) < '2027-03-01 06:00:00+00'::timestamptz
       AND p.phone_verified IS TRUE
       AND smarter_private.is_december_free_signup(p.id)
       AND smarter_private.december_signup_chips_unclaimed(p.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_signup_bonus_reviews r
          WHERE r.user_id = p.id
            AND r.decision = 'denied'
       )
       AND EXISTS (
         SELECT 1
           FROM public.club_members cm
          WHERE cm.user_id = p.id
            AND cm.role <> 'owner'
            AND COALESCE(cm.is_active, true)
            AND COALESCE(cm.status, 'active') IN ('active', 'approved')
            AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
       )
       AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'offer_kind') = 'chips25'
       AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'payout_status') IN ('owed_ready', 'awaiting_device_sighting')
     ORDER BY p.created_at ASC
     LIMIT v_limit
  LOOP
    v_has_sighting := EXISTS (
      SELECT 1
        FROM public.anti_cheat_device_sightings s
       WHERE s.user_id = v_cand.user_id
         AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    );

    IF NOT v_has_sighting THEN
      v_seed_device_id := NULL;
      v_attr_device := NULL;
      v_signin_key := NULL;

      SELECT host(ss.ip)::text AS ip_text,
             left(btrim(ss.user_agent), 300) AS ua_text,
             COALESCE(ss.updated_at, ss.created_at, clock_timestamp()) AS seen_at
        INTO v_session
        FROM auth.sessions ss
       WHERE ss.user_id = v_cand.user_id
         AND ss.ip IS NOT NULL
         AND ss.user_agent IS NOT NULL
         AND btrim(ss.user_agent) <> ''
         AND lower(btrim(ss.user_agent)) <> 'node'
         AND ss.user_agent NOT ILIKE '%bot%'
         AND ss.user_agent NOT ILIKE '%headless%'
         AND ss.user_agent NOT ILIKE '%playwright%'
       ORDER BY COALESCE(ss.updated_at, ss.created_at) DESC, ss.created_at DESC
       LIMIT 1;

      IF FOUND AND NULLIF(btrim(v_session.ip_text), '') IS NOT NULL THEN
        SELECT lower(btrim(a.device_id))
          INTO v_attr_device
          FROM public.club_invite_attributions a
         WHERE a.user_id = v_cand.user_id
           AND a.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         ORDER BY COALESCE(a.joined_at, a.verified_at, a.claimed_at) DESC NULLS LAST
         LIMIT 1;

        IF v_attr_device IS NOT NULL THEN
          v_seed_device_id := v_attr_device;
        ELSE
          SELECT lower(btrim(d.device_key))
            INTO v_signin_key
            FROM public.account_sign_in_devices d
           WHERE d.user_id = v_cand.user_id
             AND NULLIF(btrim(d.device_key), '') IS NOT NULL
           ORDER BY d.last_seen_at DESC
           LIMIT 1;

          IF v_signin_key IS NOT NULL THEN
            IF v_signin_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
              v_seed_device_id := v_signin_key;
            ELSE
              v_seed_device_id := md5('account-sign-in-device:' || v_signin_key)::uuid::text;
            END IF;

            -- Mirror any other account sharing the exact same account_sign_in_devices.device_key
            -- into anti_cheat_device_sightings under the same deterministic UUID so cross-account
            -- device collision checks inside fn_ca_free_signup_bonus_auto_deny catch shared browsers
            -- even across rotated IPs.
            FOR v_other IN
              SELECT DISTINCT d2.user_id,
                     COALESCE(
                       (SELECT host(s2.ip)::text
                          FROM auth.sessions s2
                         WHERE s2.user_id = d2.user_id
                           AND s2.ip IS NOT NULL
                           AND COALESCE(lower(btrim(s2.user_agent)), '') <> 'node'
                         ORDER BY COALESCE(s2.updated_at, s2.created_at) DESC
                         LIMIT 1),
                       ''
                     ) AS ip_text,
                     d2.first_seen_at,
                     d2.last_seen_at
                FROM public.account_sign_in_devices d2
                JOIN public.profiles op ON op.id = d2.user_id
               WHERE lower(btrim(d2.device_key)) = v_signin_key
                 AND d2.user_id <> v_cand.user_id
                 AND NOT COALESCE(op.is_horse, false)
            LOOP
              INSERT INTO public.anti_cheat_device_sightings
                (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
              VALUES
                (v_other.user_id, v_seed_device_id, COALESCE(v_other.ip_text, ''), 'account_sign_in_device_mirror',
                 COALESCE(v_other.first_seen_at, clock_timestamp()), COALESCE(v_other.last_seen_at, clock_timestamp()), 1)
              ON CONFLICT (user_id, device_id, ip) DO NOTHING;
            END LOOP;
          END IF;
        END IF;

        IF v_seed_device_id IS NOT NULL THEN
          INSERT INTO public.anti_cheat_device_sightings
            (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
          VALUES
            (v_cand.user_id, v_seed_device_id, v_session.ip_text, v_session.ua_text,
             v_session.seen_at, clock_timestamp(), 1)
          ON CONFLICT (user_id, device_id, ip) DO NOTHING;

          v_seeded := v_seeded + 1;
          v_has_sighting := true;
        END IF;
      END IF;
    END IF;

    IF NOT v_has_sighting THEN
      v_deferred := v_deferred + 1;
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'user_id', v_cand.user_id,
        'username', v_cand.username,
        'seeded', false,
        'status', 'awaiting_browser_session_or_device'
      ));
      CONTINUE;
    END IF;

    v_processed := v_processed + 1;
    v_res := public.fn_ca_signup_bonus(v_cand.user_id);
    v_status := COALESCE(v_res ->> 'status', 'unknown');

    IF COALESCE((v_res ->> 'success')::boolean, false) OR v_status IN ('granted', 'already_claimed') THEN
      v_granted := v_granted + 1;
    ELSIF v_status LIKE 'auto_denied%' OR v_status IN ('review_denied', 'existing_player', 'chip_dumping_disqualified') THEN
      v_denied := v_denied + 1;
    ELSE
      v_deferred := v_deferred + 1;
    END IF;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'user_id', v_cand.user_id,
      'username', v_cand.username,
      'status', v_status,
      'success', COALESCE((v_res ->> 'success')::boolean, false)
    ));
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'completed',
    'processed', v_processed,
    'seeded_sightings', v_seeded,
    'granted', v_granted,
    'denied', v_denied,
    'deferred', v_deferred,
    'items', v_items
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses(integer) TO service_role;

-- Schedule staggered 30-minute reconciliation job on uncrowded minutes :11 and :41
-- (year-round peak 24 < 26/min ceiling, outside :50-:05 break, away from :27 spin_unpaid_check).
DO $schedule_signup_settle$
DECLARE
  v_existing bigint;
BEGIN
  FOR v_existing IN
    SELECT jobid FROM cron.job WHERE jobname = 'ca-verified-signup-bonus-settle-30m'
  LOOP
    PERFORM cron.unschedule(v_existing);
  END LOOP;
END $schedule_signup_settle$;

SELECT cron.schedule(
  'ca-verified-signup-bonus-settle-30m',
  '11,41 * * * *',
  $cron$SELECT smarter_private.fn_reconcile_verified_signup_bonuses(25);$cron$
);

-- =============================================================================
-- 3. Sync auth.users.email_confirmed_at -> public.profiles.email_verified
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fn_sync_profile_email_verified_from_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_prev_claims text;
BEGIN
  IF NEW.email_confirmed_at IS NULL THEN
    RETURN NEW;
  END IF;

  v_prev_claims := current_setting('request.jwt.claims', true);
  BEGIN
    IF v_prev_claims IS NOT NULL AND v_prev_claims <> '' THEN
      PERFORM set_config('request.jwt.claims', '', true);
    END IF;

    UPDATE public.profiles p
       SET email_verified = true
     WHERE p.id = NEW.id
       AND p.email_verified IS DISTINCT FROM true;

    IF v_prev_claims IS NOT NULL AND v_prev_claims <> '' THEN
      PERFORM set_config('request.jwt.claims', v_prev_claims, true);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF v_prev_claims IS NOT NULL AND v_prev_claims <> '' THEN
      PERFORM set_config('request.jwt.claims', v_prev_claims, true);
    END IF;
    RAISE;
  END;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_sync_profile_email_verified_from_auth() FROM PUBLIC, anon, authenticated;

DO $auth_email_sync_trigger$
BEGIN
  DROP TRIGGER IF EXISTS trg_sync_profile_email_verified ON auth.users;
  CREATE TRIGGER trg_sync_profile_email_verified
    AFTER INSERT OR UPDATE OF email_confirmed_at ON auth.users
    FOR EACH ROW
    WHEN (NEW.email_confirmed_at IS NOT NULL)
    EXECUTE FUNCTION public.fn_sync_profile_email_verified_from_auth();
END $auth_email_sync_trigger$;

CREATE OR REPLACE FUNCTION smarter_private.fn_backfill_confirmed_profile_emails(p_limit integer DEFAULT 2000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit integer := GREATEST(0, LEAST(COALESCE(p_limit, 2000), 5000));
  v_updated integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_backfill_confirmed_profile_emails is service_role only' USING ERRCODE = '42501';
  END IF;

  IF v_limit = 0 THEN
    RETURN 0;
  END IF;

  WITH batch AS (
    SELECT p.id
      FROM public.profiles p
      JOIN auth.users u ON u.id = p.id
     WHERE u.email_confirmed_at IS NOT NULL
       AND p.email_verified IS DISTINCT FROM true
     ORDER BY (EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p.id)) DESC,
              p.created_at DESC NULLS LAST
     LIMIT v_limit
     FOR NO KEY UPDATE OF p SKIP LOCKED
  )
  UPDATE public.profiles p
     SET email_verified = true
    FROM batch b
   WHERE p.id = b.id
     AND p.email_verified IS DISTINCT FROM true;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_backfill_confirmed_profile_emails(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_backfill_confirmed_profile_emails(integer) TO service_role;

-- Backfill recent 30-day real-human confirmed signups (~235 rows, <50ms) inside
-- the migration; remaining historical rows are drained via fn_backfill_confirmed_profile_emails.
UPDATE public.profiles p
   SET email_verified = true
  FROM smarter_private.sp_real_humans h
 WHERE p.id = h.id
   AND h.email_confirmed_at IS NOT NULL
   AND p.email_verified IS DISTINCT FROM true
   AND p.created_at >= now() - interval '30 days';

-- =============================================================================
-- 4. Shadow-Mode Anti-Abuse Telemetry + Compound hw_fp + /24 + shadow_* OTP Log
-- =============================================================================

CREATE TABLE IF NOT EXISTS smarter_private.ca_anti_abuse_shadow_hits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid,
  rule_name text NOT NULL,
  compound_hash text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ca_anti_abuse_shadow_hits_rule_name_chk CHECK (length(btrim(rule_name)) BETWEEN 1 AND 128)
);

CREATE INDEX IF NOT EXISTS idx_ca_anti_abuse_shadow_hits_user_created
  ON smarter_private.ca_anti_abuse_shadow_hits (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ca_anti_abuse_shadow_hits_rule_created
  ON smarter_private.ca_anti_abuse_shadow_hits (rule_name, created_at DESC);

ALTER TABLE smarter_private.ca_anti_abuse_shadow_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_anti_abuse_shadow_hits FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_record_anti_abuse_shadow_hit(
  p_user_id uuid,
  p_rule_name text,
  p_compound_hash text,
  p_detail jsonb DEFAULT '{}'::jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id bigint;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_record_anti_abuse_shadow_hit is service_role only' USING ERRCODE = '42501';
  END IF;
  IF NULLIF(btrim(COALESCE(p_rule_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'rule_name is required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO smarter_private.ca_anti_abuse_shadow_hits (user_id, rule_name, compound_hash, detail)
  VALUES (p_user_id, left(btrim(p_rule_name), 128), NULLIF(btrim(p_compound_hash), ''), COALESCE(p_detail, '{}'::jsonb))
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_record_anti_abuse_shadow_hit(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_record_anti_abuse_shadow_hit(uuid, text, text, jsonb) TO service_role;

-- Update 2-hop linked-account ring detection (owner order 2026-12-31): link accounts
-- ONLY via verified unique identifiers (shared UUID device_id and phone/email/device
-- identity claims), never shared household IP or non-unique hw_fp.
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_find_linked_accounts_2hop(p_user_id uuid)
RETURNS uuid[]
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_hop1 uuid[];
  v_hop2 uuid[];
BEGIN
  IF p_user_id IS NULL THEN
    RETURN '{}'::uuid[];
  END IF;

  -- Hop 1: direct links via verified unique identifiers (device_id or phone/email/device identity_claims).
  SELECT COALESCE(array_agg(DISTINCT linked_id), '{}'::uuid[])
    INTO v_hop1
    FROM (
      SELECT s2.user_id AS linked_id
        FROM public.anti_cheat_device_sightings s1
        JOIN public.anti_cheat_device_sightings s2
          ON lower(s2.device_id) = lower(s1.device_id)
         AND s2.user_id <> p_user_id
       WHERE s1.user_id = p_user_id
         AND s1.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      UNION
      SELECT c2.user_id AS linked_id
        FROM public.ca_signup_promo_identity_claims c1
        JOIN public.ca_signup_promo_identity_claims c2
          ON c2.identity_kind = c1.identity_kind
         AND c2.identity_hash = c1.identity_hash
         AND c2.user_id <> p_user_id
       WHERE c1.user_id = p_user_id
         AND c1.identity_kind IN ('phone', 'email', 'device')
    ) h1
    JOIN public.profiles p ON p.id = h1.linked_id
   WHERE NOT COALESCE(p.is_horse, false);

  IF COALESCE(cardinality(v_hop1), 0) = 0 THEN
    RETURN '{}'::uuid[];
  END IF;

  -- Hop 2: accounts linked to any Hop-1 node via verified unique identifiers.
  SELECT COALESCE(array_agg(DISTINCT linked_id), '{}'::uuid[])
    INTO v_hop2
    FROM (
      SELECT unnest(v_hop1) AS linked_id
      UNION
      SELECT s2.user_id AS linked_id
        FROM public.anti_cheat_device_sightings s1
        JOIN public.anti_cheat_device_sightings s2
          ON lower(s2.device_id) = lower(s1.device_id)
         AND s2.user_id <> p_user_id
       WHERE s1.user_id = ANY(v_hop1)
         AND s1.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      UNION
      SELECT c2.user_id AS linked_id
        FROM public.ca_signup_promo_identity_claims c1
        JOIN public.ca_signup_promo_identity_claims c2
          ON c2.identity_kind = c1.identity_kind
         AND c2.identity_hash = c1.identity_hash
         AND c2.user_id <> p_user_id
       WHERE c1.user_id = ANY(v_hop1)
         AND c1.identity_kind IN ('phone', 'email', 'device')
    ) h2
    JOIN public.profiles p ON p.id = h2.linked_id
   WHERE NOT COALESCE(p.is_horse, false);

  RETURN COALESCE(v_hop2, '{}'::uuid[]);
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_find_linked_accounts_2hop(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_find_linked_accounts_2hop(uuid) TO service_role;

-- Update /24 subnet 24h circuit-breaker threshold from >= 3 to >= 8 so households,
-- roommates, and poker room Wi-Fi with distinct devices + real carrier mobile numbers
-- are never throttled while mass subnet bot farms (>= 8) still trip the breaker.
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_bonus_circuit_breaker(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_global_15m integer := 0;
  v_subnet_24h integer := 0;
  v_raw_ips text[];
  v_subnets text[];
BEGIN
  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
    RETURN jsonb_build_object('tripped', false, 'global_15m', 0, 'subnet_24h', 0);
  END IF;

  -- Global free-signup velocity cap: >= 20 free bonuses in 15 minutes trips breaker.
  SELECT count(*)::integer INTO v_global_15m
    FROM public.sp_signup_welcome_back_awards a
    JOIN public.profiles p ON p.id = a.user_id
   WHERE a.status = 'awarded'
     AND a.awarded_at >= clock_timestamp() - interval '15 minutes'
     AND NOT COALESCE(p.is_horse, false)
     AND NOT EXISTS (
       SELECT 1 FROM public.vip_subscriptions vs
        WHERE vs.user_id = a.user_id
          AND vs.status IN ('active', 'trialing', 'past_due')
     );

  IF v_global_15m >= 20 THEN
    RETURN jsonb_build_object(
      'tripped', true,
      'reason', 'circuit_breaker_global_15m',
      'count', v_global_15m
    );
  END IF;

  -- /24 IPv4 subnet velocity cap: >= 8 free bonuses from same /24 in 24 hours trips breaker.
  SELECT array_agg(DISTINCT s.ip)
    INTO v_raw_ips
    FROM public.anti_cheat_device_sightings s
   WHERE s.user_id = p_user_id
     AND COALESCE(s.ip, '') ~ '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$';

  IF COALESCE(cardinality(v_raw_ips), 0) > 0 THEN
    SELECT array_agg(DISTINCT regexp_replace(ip_val, '\.[0-9]+$', ''))
      INTO v_subnets
      FROM unnest(v_raw_ips) AS ip_val
     WHERE NOT EXISTS (
       SELECT 1 FROM public.anti_cheat_shared_ip_ranges sr
        WHERE ip_val::inet << sr.cidr
     );
  END IF;

  IF COALESCE(cardinality(v_subnets), 0) > 0 THEN
    SELECT count(DISTINCT a.user_id)::integer INTO v_subnet_24h
      FROM public.sp_signup_welcome_back_awards a
      JOIN public.anti_cheat_device_sightings d ON d.user_id = a.user_id
      JOIN public.profiles p ON p.id = a.user_id
     WHERE a.status = 'awarded'
       AND a.user_id <> p_user_id
       AND a.awarded_at >= clock_timestamp() - interval '24 hours'
       AND NOT COALESCE(p.is_horse, false)
       AND NOT EXISTS (
         SELECT 1 FROM public.vip_subscriptions vs
          WHERE vs.user_id = a.user_id
            AND vs.status IN ('active', 'trialing', 'past_due')
       )
       AND regexp_replace(COALESCE(d.ip, ''), '\.[0-9]+$', '') = ANY(v_subnets);

    IF v_subnet_24h >= 8 THEN
      RETURN jsonb_build_object(
        'tripped', true,
        'reason', 'circuit_breaker_subnet_24h',
        'count', v_subnet_24h
      );
    END IF;
  END IF;

  RETURN jsonb_build_object('tripped', false, 'global_15m', v_global_15m, 'subnet_24h', v_subnet_24h);
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_free_bonus_circuit_breaker(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_free_bonus_circuit_breaker(uuid) TO service_role;

-- Wire non-blocking compound hw_fp + /24 subnet shadow telemetry, phone_line_type_cache
-- non-VoIP verification, and distinct-device + verifiable-number household IP allowance
-- (owner order 2026-12-31) into smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid).
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- HWFP_SUBNET24_SHADOW_EVALUATION_20261231
  -- PHASE4_HWFP_EARNOUT_AND_QA_HYGIENE_20261230
  -- PHASE3_ANTI_ABUSE_RING_BREAKER_IMMUTABLE_20261230
  -- FREE_SIGNUP_BONUS_ZERO_HUMAN_AUTO_DENY_20261229
  v_profile record;
  v_user record;
  v_created timestamptz;
  v_digits text;
  v_phone_variants text[];
  v_phone_hash text;
  v_email_hash text;
  v_hw_fp text;
  v_prefix7 text;
  v_email text;
  v_local text;
  v_domain text;
  v_gmail_canon text;
  v_stem text;
  v_norm_name text;
  v_city text;
  v_state text;
  v_birth_year text;
  v_ref_code text;
  v_referrer_id uuid;
  v_devices text[];
  v_device_hashes text[];
  v_raw_ips text[];
  v_ips text[];
  v_subnets text[];
  v_matched uuid[];
  v_shadow_matched uuid[];
  v_shadow_subnet text;
  v_ring_2hop uuid[];
  v_ring_flagged uuid[];
  v_breaker jsonb;
  v_reason text := NULL;
  v_detail jsonb := '{}'::jsonb;
  v_claim record;
  v_owner uuid;
  v_op uuid;
  v_dm_body text := 'Official Account & Promotional Integrity Notice from Smarter.Poker:' || E'\n\n'
    || 'Your free signup bonus request could not be approved under our Promotional Integrity Policy.' || E'\n\n'
    || 'Smarter.Poker strictly permits ONE account per person and ONE free signup bonus per person, device, phone number, email, and household. '
    || 'You can still unlock Club Arena immediately with the 1 USD VIP intro offer.';
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_free_signup_bonus_auto_deny is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('allow', false, 'status', 'invalid_user', 'permanent_deny', false);
  END IF;

  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.full_name, p.email, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('allow', false, 'status', 'invalid_user', 'permanent_deny', false);
  END IF;

  SELECT u.created_at, u.email, u.raw_user_meta_data, u.raw_app_meta_data
    INTO v_user
    FROM auth.users u
   WHERE u.id = p_user_id;

  v_created := LEAST(v_profile.created_at, COALESCE(v_user.created_at, v_profile.created_at));
  v_digits := regexp_replace(COALESCE(v_profile.phone, ''), '[^0-9]', '', 'g');
  v_email := lower(btrim(COALESCE(v_user.email, v_profile.email, '')));
  v_email_hash := smarter_private.fn_ca_canonical_email_hash(v_email);
  v_hw_fp := NULLIF(lower(btrim(COALESCE(v_user.raw_app_meta_data ->> 'hw_fp', ''))), '');
  IF v_hw_fp IS NOT NULL AND v_hw_fp !~ '^[0-9a-f]{64}$' THEN
    v_hw_fp := NULL;
  END IF;
  v_norm_name := lower(regexp_replace(btrim(COALESCE(v_profile.full_name, v_user.raw_user_meta_data ->> 'full_name', v_user.raw_user_meta_data ->> 'name', '')), '\s+', ' ', 'g'));
  v_city := lower(btrim(COALESCE(v_user.raw_user_meta_data ->> 'city', '')));
  v_state := lower(btrim(COALESCE(v_user.raw_user_meta_data ->> 'state', '')));
  v_birth_year := btrim(COALESCE(v_user.raw_user_meta_data ->> 'birth_year', ''));
  v_ref_code := NULLIF(btrim(COALESCE(
    v_user.raw_app_meta_data -> 'signup_referral' ->> 'playerNumber',
    v_user.raw_app_meta_data -> 'signup_referral' ->> 'code',
    v_user.raw_user_meta_data ->> 'referral_player_number',
    v_user.raw_user_meta_data ->> 'acquisition_ref_code',
    ''
  )), '');

  v_referrer_id := v_profile.referred_by;
  IF v_referrer_id IS NULL AND v_ref_code IS NOT NULL AND v_ref_code ~ '^[0-9]+$' THEN
    SELECT p.id INTO v_referrer_id
      FROM public.profiles p
     WHERE p.player_number::text = v_ref_code
     LIMIT 1;
  END IF;

  SELECT array_agg(DISTINCT lower(s.device_id))
    INTO v_devices
    FROM public.anti_cheat_device_sightings s
   WHERE s.user_id = p_user_id
     AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

  SELECT array_agg(DISTINCT s.ip)
    INTO v_raw_ips
    FROM public.anti_cheat_device_sightings s
   WHERE s.user_id = p_user_id
     AND COALESCE(s.ip, '') ~ '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$';

  IF COALESCE(cardinality(v_raw_ips), 0) > 0 THEN
    SELECT array_agg(DISTINCT ip_val)
      INTO v_ips
      FROM unnest(v_raw_ips) AS ip_val
     WHERE NOT EXISTS (
       SELECT 1 FROM public.anti_cheat_shared_ip_ranges sr
        WHERE ip_val::inet << sr.cidr
     );
  END IF;

  SELECT array_agg(DISTINCT regexp_replace(ip_val, '\.[0-9]+$', ''))
    INTO v_subnets
    FROM unnest(COALESCE(v_ips, ARRAY[]::text[])) AS ip_val;

  -- 1. Phone duplicate check
  IF length(v_digits) >= 10 THEN
    v_phone_variants := ARRAY[
      v_digits,
      '1' || v_digits,
      CASE WHEN length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN substr(v_digits, 2) ELSE v_digits END
    ];
    v_phone_hash := encode(extensions.digest('signup-phone:' || v_digits, 'sha256'), 'hex');

    SELECT array_agg(DISTINCT o.id) INTO v_matched
      FROM public.profiles o
      JOIN auth.users ou ON ou.id = o.id
     WHERE o.id <> p_user_id
       AND NOT COALESCE(o.is_horse, false)
       AND NOT COALESCE(ou.is_anonymous, false)
       AND o.phone IS NOT NULL
       AND o.phone_verified IS TRUE
       AND regexp_replace(o.phone, '[^0-9]', '', 'g') = ANY(v_phone_variants);

    IF COALESCE(cardinality(v_matched), 0) > 0 THEN
      v_reason := 'same_phone_as_existing_account';
      v_detail := jsonb_build_object('rule', 'verified_phone_collision');
    ELSE
      SELECT array_agg(DISTINCT c.user_id) INTO v_matched
        FROM public.ca_signup_promo_identity_claims c
       WHERE c.identity_kind = 'phone'
         AND c.identity_hash = v_phone_hash
         AND c.user_id <> p_user_id;
      IF COALESCE(cardinality(v_matched), 0) > 0 THEN
        v_reason := 'same_phone_as_existing_account';
        v_detail := jsonb_build_object('rule', 'phone_identity_claim_collision');
      END IF;
    END IF;
  END IF;

  -- 1b. [2026-12-31] Never hard-deny on hw_fp alone: identical consumer models
  -- in the same timezone (especially iPhones on iOS Safari) produce identical
  -- hw_fp hashes across unrelated players and IPs. Evaluate compound hw_fp + /24
  -- subnet collisions strictly in shadow mode (telemetry only, zero hard-deny).
  IF v_hw_fp IS NOT NULL AND COALESCE(cardinality(v_subnets), 0) > 0 THEN
    BEGIN
      SELECT array_agg(DISTINCT o.id), min(regexp_replace(COALESCE(ds.ip, ''), '\.[0-9]+$', ''))
        INTO v_shadow_matched, v_shadow_subnet
        FROM public.profiles o
        JOIN auth.users ou ON ou.id = o.id
        JOIN public.anti_cheat_device_sightings ds ON ds.user_id = o.id
       WHERE o.id <> p_user_id
         AND NOT COALESCE(o.is_horse, false)
         AND NOT COALESCE(ou.is_anonymous, false)
         AND lower(btrim(COALESCE(ou.raw_app_meta_data ->> 'hw_fp', ''))) = v_hw_fp
         AND regexp_replace(COALESCE(ds.ip, ''), '\.[0-9]+$', '') = ANY(v_subnets);

      IF COALESCE(cardinality(v_shadow_matched), 0) > 0 THEN
        PERFORM smarter_private.fn_record_anti_abuse_shadow_hit(
          p_user_id,
          'hw_fp_plus_subnet24_shadow',
          encode(extensions.digest('hwfp-subnet24:' || v_hw_fp || ':' || COALESCE(v_shadow_subnet, ''), 'sha256'), 'hex'),
          jsonb_build_object(
            'matched_user_ids', v_shadow_matched,
            'subnet24', v_shadow_subnet,
            'matched_count', cardinality(v_shadow_matched)
          )
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40001', '40P01', '55P03', '57014') THEN RAISE; END IF;
      NULL;
    END;
  END IF;

  -- 2. VoIP / virtual carrier (promo offers + phone_line_type_cache) OR NPA-NXX 7-digit burner prefix burst
  IF v_reason IS NULL AND EXISTS (
    SELECT 1 FROM public.club_invite_promo_offers o
     WHERE o.user_id = p_user_id
       AND lower(COALESCE(o.carrier_type, '')) IN ('voip', 'nonfixedvoip', 'fixedvoip', 'virtual', 'landline_voip')
  ) THEN
    v_reason := 'voip_or_burner_phone';
    v_detail := jsonb_build_object('rule', 'carrier_type_voip');
  END IF;

  IF v_reason IS NULL AND length(v_digits) >= 10 AND EXISTS (
    SELECT 1
      FROM public.phone_line_type_cache lc
     WHERE lc.phone_hash IN (
             encode(extensions.digest(btrim(COALESCE(v_profile.phone, '')), 'sha256'), 'hex'),
             encode(extensions.digest('+' || CASE WHEN length(v_digits) = 10 THEN '1' || v_digits ELSE v_digits END, 'sha256'), 'hex')
           )
       AND (
         lc.is_voip IS TRUE
         OR lower(COALESCE(lc.line_type, '')) IN ('voip', 'nonfixedvoip', 'fixedvoip', 'virtual', 'landline_voip')
       )
  ) THEN
    v_reason := 'voip_or_burner_phone';
    v_detail := jsonb_build_object('rule', 'phone_line_type_cache_voip');
  END IF;

  IF v_reason IS NULL AND length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN
    v_prefix7 := left(v_digits, 7);
    SELECT array_agg(DISTINCT a.user_id) INTO v_matched
      FROM public.sp_signup_welcome_back_awards a
      JOIN public.profiles o ON o.id = a.user_id
     WHERE a.status = 'awarded'
       AND a.user_id <> p_user_id
       AND a.awarded_at >= clock_timestamp() - interval '14 days'
       AND NOT COALESCE(o.is_horse, false)
       AND left(regexp_replace(COALESCE(o.phone, a.phone, ''), '[^0-9]', '', 'g'), 7) = v_prefix7;
    IF COALESCE(cardinality(v_matched), 0) >= 2 THEN
      v_reason := 'voip_or_burner_phone';
      v_detail := jsonb_build_object('rule', 'phone_prefix_burst_14d', 'prefix7', v_prefix7, 'prior_count', cardinality(v_matched));
    END IF;
  END IF;

  -- 3. Disposable email domain, immutable canonical email claim, Gmail dot/plus alias, or numbered stem
  IF v_reason IS NULL AND position('@' IN v_email) > 1 THEN
    v_local := split_part(v_email, '@', 1);
    v_domain := split_part(v_email, '@', 2);

    IF v_domain = ANY(ARRAY[
      'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org',
      'guerrillamail.biz', 'guerrillamail.de', 'guerrillamailblock.com', 'sharklasers.com',
      'grr.la', 'yopmail.com', 'yopmail.fr', 'yopmail.net', '10minutemail.com',
      '10minutemail.net', 'tempmail.com', 'tempmail.net', 'tempmail.org', 'temp-mail.org',
      'temp-mail.io', 'tmpmail.org', 'tmpmail.net', 'throwaway.email', 'trashmail.com',
      'trashmail.net', 'trashmail.org', 'dispostable.com', 'maildrop.cc', 'getnada.com',
      'mohmal.com', 'burnermail.io', 'fakemail.net', 'dropmail.me', 'emailondeck.com',
      'mailnesia.com', 'mytemp.email', 'spamgourmet.com', 'tempr.email', 'mailcatch.com'
    ]) THEN
      v_reason := 'disposable_email_domain';
      v_detail := jsonb_build_object('rule', 'disposable_email_domain', 'domain', v_domain);
    END IF;

    IF v_reason IS NULL AND v_email_hash IS NOT NULL THEN
      SELECT array_agg(DISTINCT c.user_id) INTO v_matched
        FROM public.ca_signup_promo_identity_claims c
       WHERE c.identity_kind = 'email'
         AND c.identity_hash = v_email_hash
         AND c.user_id <> p_user_id;
      IF COALESCE(cardinality(v_matched), 0) > 0 THEN
        v_reason := 'duplicate_canonical_email';
        v_detail := jsonb_build_object('rule', 'email_identity_claim_collision');
      END IF;
    END IF;

    IF v_reason IS NULL AND v_domain IN ('gmail.com', 'googlemail.com') THEN
      v_gmail_canon := replace(split_part(v_local, '+', 1), '.', '');
      SELECT array_agg(DISTINCT o.id) INTO v_matched
        FROM public.profiles o
        JOIN auth.users ou ON ou.id = o.id
       WHERE o.id <> p_user_id
         AND NOT COALESCE(o.is_horse, false)
         AND NOT COALESCE(ou.is_anonymous, false)
         AND lower(split_part(COALESCE(ou.email, o.email, ''), '@', 2)) IN ('gmail.com', 'googlemail.com')
         AND replace(split_part(lower(split_part(COALESCE(ou.email, o.email, ''), '@', 1)), '+', 1), '.', '') = v_gmail_canon;
      IF COALESCE(cardinality(v_matched), 0) > 0 THEN
        v_reason := 'email_pattern_farm';
        v_detail := jsonb_build_object('rule', 'gmail_canonical_duplicate');
      END IF;
    END IF;

    IF v_reason IS NULL AND v_local ~ '[0-9]+$' THEN
      v_stem := regexp_replace(v_local, '[0-9]+$', '');
      IF length(v_stem) >= 4 THEN
        SELECT array_agg(DISTINCT o.id) INTO v_matched
          FROM public.profiles o
          JOIN auth.users ou ON ou.id = o.id
         WHERE o.id <> p_user_id
           AND NOT COALESCE(o.is_horse, false)
           AND NOT COALESCE(ou.is_anonymous, false)
           AND LEAST(o.created_at, ou.created_at) >= clock_timestamp() - interval '30 days'
           AND lower(split_part(COALESCE(ou.email, o.email, ''), '@', 2)) = v_domain
           AND lower(split_part(COALESCE(ou.email, o.email, ''), '@', 1)) ~ ('^' || regexp_replace(v_stem, '([.^$*+?()\[\]{}|\\])', '\\\1', 'g') || '[0-9]+$');
        IF COALESCE(cardinality(v_matched), 0) >= 2 THEN
          v_reason := 'email_pattern_farm';
          v_detail := jsonb_build_object('rule', 'sequential_email_stem_30d', 'stem', v_stem, 'prior_count', cardinality(v_matched));
        END IF;
      END IF;
    END IF;
  END IF;

  -- 4. Duplicate normalized full_name (>=2 words) + secondary signal
  IF v_reason IS NULL AND length(v_norm_name) >= 5 AND position(' ' IN v_norm_name) > 0
     AND v_norm_name NOT IN ('post-deploy certification', 'home games qa host', 'home games qa player') THEN
    SELECT array_agg(DISTINCT o.id) INTO v_matched
      FROM public.profiles o
      JOIN auth.users ou ON ou.id = o.id
     WHERE o.id <> p_user_id
       AND NOT COALESCE(o.is_horse, false)
       AND NOT COALESCE(ou.is_anonymous, false)
       AND lower(regexp_replace(btrim(COALESCE(o.full_name, ou.raw_user_meta_data ->> 'full_name', '')), '\s+', ' ', 'g')) = v_norm_name
       AND (
         (v_state <> '' AND lower(btrim(COALESCE(ou.raw_user_meta_data ->> 'state', ''))) = v_state)
         OR (v_city <> '' AND lower(btrim(COALESCE(ou.raw_user_meta_data ->> 'city', ''))) = v_city)
         OR (v_birth_year <> '' AND btrim(COALESCE(ou.raw_user_meta_data ->> 'birth_year', '')) = v_birth_year)
         OR (v_referrer_id IS NOT NULL AND o.id = v_referrer_id)
         OR (
           COALESCE(cardinality(v_subnets), 0) > 0
           AND EXISTS (
             SELECT 1 FROM public.anti_cheat_device_sightings ds
              WHERE ds.user_id = o.id
                AND regexp_replace(COALESCE(ds.ip, ''), '\.[0-9]+$', '') = ANY(v_subnets)
           )
         )
       );
    IF COALESCE(cardinality(v_matched), 0) > 0 THEN
      v_reason := 'duplicate_full_name_identity';
      v_detail := jsonb_build_object('rule', 'full_name_plus_secondary_match', 'full_name', v_norm_name);
    END IF;
  END IF;

  -- 5. Self-referral (referrer shares normalized full_name or physical device_id;
  -- shared household/venue Wi-Fi IP with distinct devices and verified numbers is permitted)
  IF v_reason IS NULL AND v_referrer_id IS NOT NULL AND v_referrer_id <> p_user_id THEN
    IF (
      length(v_norm_name) >= 5 AND position(' ' IN v_norm_name) > 0
      AND EXISTS (
        SELECT 1 FROM public.profiles rp
         WHERE rp.id = v_referrer_id
           AND lower(regexp_replace(btrim(COALESCE(rp.full_name, '')), '\s+', ' ', 'g')) = v_norm_name
      )
    ) OR (
      COALESCE(cardinality(v_devices), 0) > 0
      AND EXISTS (
        SELECT 1 FROM public.anti_cheat_device_sightings rd
         WHERE rd.user_id = v_referrer_id
           AND lower(rd.device_id) = ANY(v_devices)
      )
    ) THEN
      v_matched := ARRAY[v_referrer_id];
      v_reason := 'self_referral_suspected';
      v_detail := jsonb_build_object('rule', 'referrer_shared_identity', 'referrer_id', v_referrer_id);
    END IF;
  END IF;

  -- Early permanent auto-deny
  IF v_reason IS NOT NULL THEN
    INSERT INTO smarter_private.ca_bonus_auto_denials (user_id, reason_code, detail, matched_user_ids)
    VALUES (p_user_id, v_reason, v_detail, COALESCE(v_matched, '{}'));

    INSERT INTO public.ca_signup_bonus_reviews (user_id, decision, reason_at_review, decided_by, decided_at, note)
    VALUES (p_user_id, 'denied', v_reason, NULL, clock_timestamp(), 'auto_denied: ' || v_reason)
    ON CONFLICT (user_id) DO UPDATE
      SET decision = 'denied',
          reason_at_review = EXCLUDED.reason_at_review,
          decided_at = EXCLUDED.decided_at,
          note = EXCLUDED.note;

    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM public.messenger_send_requests msr
         WHERE msr.request_id = md5('auto-deny-official-notice:' || p_user_id::text)::uuid
      ) THEN
        PERFORM public.fn_send_message_once(
          (public.fn_get_or_create_conversation('2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid, p_user_id) ->> 'conversation_id')::uuid,
          '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid,
          md5('auto-deny-official-notice:' || p_user_id::text)::uuid,
          v_dm_body,
          'text',
          jsonb_build_object('official_notice', true, 'category', 'bonus_abuse_auto_deny')
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40001', '40P01', '55P03', '57014') THEN RAISE; END IF;
      NULL;
    END;

    RETURN jsonb_build_object('allow', false, 'status', 'auto_denied_' || v_reason, 'reason', v_reason, 'permanent_deny', true);
  END IF;

  -- 6. Require a real Club Arena device sighting BEFORE paying free chips
  IF COALESCE(cardinality(v_devices), 0) = 0 THEN
    RETURN jsonb_build_object('allow', false, 'status', 'device_sighting_required', 'permanent_deny', false);
  END IF;

  SELECT array_agg(encode(extensions.digest('signup-device:' || d_id, 'sha256'), 'hex'))
    INTO v_device_hashes
    FROM unnest(v_devices) AS d_id;

  -- 7. Device ID already seen on another human account OR immutable identity claim
  SELECT array_agg(DISTINCT other.user_id) INTO v_matched
    FROM public.anti_cheat_device_sightings other
    JOIN public.profiles o ON o.id = other.user_id
    JOIN auth.users ou ON ou.id = o.id
   WHERE other.user_id <> p_user_id
     AND NOT COALESCE(o.is_horse, false)
     AND NOT COALESCE(ou.is_anonymous, false)
     AND lower(other.device_id) = ANY(v_devices);

  IF COALESCE(cardinality(v_matched), 0) > 0 THEN
    v_reason := 'same_device_as_existing_account';
    v_detail := jsonb_build_object('rule', 'device_sighting_collision');
  ELSE
    SELECT array_agg(DISTINCT c.user_id) INTO v_matched
      FROM public.ca_signup_promo_identity_claims c
     WHERE c.identity_kind = 'device'
       AND c.identity_hash = ANY(v_device_hashes)
       AND c.user_id <> p_user_id;
    IF COALESCE(cardinality(v_matched), 0) > 0 THEN
      v_reason := 'same_device_as_existing_account';
      v_detail := jsonb_build_object('rule', 'device_identity_claim_collision');
    END IF;
  END IF;

  -- 8. IPv4 /24 mass subnet bot-farm guard (>= 8 in 14d; owner order 2026-12-31:
  -- distinct physical devices with verified non-VoIP carrier phones on the same
  -- household/venue Wi-Fi IP are allowed without a 1-bonus-per-IP block).
  IF v_reason IS NULL AND COALESCE(cardinality(v_subnets), 0) > 0 THEN
    SELECT array_agg(DISTINCT a.user_id) INTO v_matched
      FROM public.sp_signup_welcome_back_awards a
      JOIN public.anti_cheat_device_sightings d ON d.user_id = a.user_id
      JOIN public.profiles o ON o.id = a.user_id
     WHERE a.status = 'awarded'
       AND a.user_id <> p_user_id
       AND a.awarded_at >= clock_timestamp() - interval '14 days'
       AND NOT COALESCE(o.is_horse, false)
       AND regexp_replace(COALESCE(d.ip, ''), '\.[0-9]+$', '') = ANY(v_subnets);
    IF COALESCE(cardinality(v_matched), 0) >= 8 THEN
      v_reason := 'subnet_24_bonus_farm';
      v_detail := jsonb_build_object('rule', 'subnet_24_velocity_14d', 'prior_count', cardinality(v_matched));
    END IF;
  END IF;

  -- 9. 2-hop transitive ring closure
  IF v_reason IS NULL THEN
    v_ring_2hop := smarter_private.fn_ca_find_linked_accounts_2hop(p_user_id);
    IF COALESCE(cardinality(v_ring_2hop), 0) > 0 THEN
      SELECT array_agg(DISTINCT uid) INTO v_ring_flagged
        FROM unnest(v_ring_2hop) AS uid
       WHERE NOT smarter_private.fn_ca_account_promo_eligible(uid)
          OR EXISTS (
            SELECT 1 FROM public.sp_signup_welcome_back_awards a
             WHERE a.user_id = uid AND a.status = 'awarded'
          );
      IF COALESCE(cardinality(v_ring_flagged), 0) > 0 THEN
        v_matched := v_ring_flagged;
        v_reason := 'linked_account_2hop_ring';
        v_detail := jsonb_build_object('rule', 'transitive_2hop_ring', 'ring_size', cardinality(v_ring_2hop));
      END IF;
    END IF;
  END IF;

  -- 10. Automatic global (15m) & /24 subnet (24h) free-bonus circuit breaker
  IF v_reason IS NULL THEN
    v_breaker := smarter_private.fn_ca_free_bonus_circuit_breaker(p_user_id);
    IF COALESCE((v_breaker ->> 'tripped')::boolean, false) THEN
      v_reason := COALESCE(v_breaker ->> 'reason', 'circuit_breaker_throttled');
      v_detail := v_breaker;
    END IF;
  END IF;

  IF v_reason IS NOT NULL THEN
    INSERT INTO smarter_private.ca_bonus_auto_denials (user_id, reason_code, detail, matched_user_ids)
    VALUES (p_user_id, v_reason, v_detail, COALESCE(v_matched, '{}'));

    INSERT INTO public.ca_signup_bonus_reviews (user_id, decision, reason_at_review, decided_by, decided_at, note)
    VALUES (p_user_id, 'denied', v_reason, NULL, clock_timestamp(), 'auto_denied: ' || v_reason)
    ON CONFLICT (user_id) DO UPDATE
      SET decision = 'denied',
          reason_at_review = EXCLUDED.reason_at_review,
          decided_at = EXCLUDED.decided_at,
          note = EXCLUDED.note;

    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM public.messenger_send_requests msr
         WHERE msr.request_id = md5('auto-deny-official-notice:' || p_user_id::text)::uuid
      ) THEN
        PERFORM public.fn_send_message_once(
          (public.fn_get_or_create_conversation('2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid, p_user_id) ->> 'conversation_id')::uuid,
          '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid,
          md5('auto-deny-official-notice:' || p_user_id::text)::uuid,
          v_dm_body,
          'text',
          jsonb_build_object('official_notice', true, 'category', 'bonus_abuse_auto_deny')
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40001', '40P01', '55P03', '57014') THEN RAISE; END IF;
      NULL;
    END;

    RETURN jsonb_build_object('allow', false, 'status', 'auto_denied_' || v_reason, 'reason', v_reason, 'permanent_deny', true);
  END IF;

  -- Atomically reserve phone + email + device identity keys in deterministic order (hw_fp excluded: non-unique on iOS)
  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;
  BEGIN
    FOR v_claim IN
      SELECT kind, identity_hash FROM (
        SELECT 'phone'::text AS kind, v_phone_hash AS identity_hash
         WHERE v_phone_hash IS NOT NULL
        UNION ALL
        SELECT 'email'::text AS kind, v_email_hash AS identity_hash
         WHERE v_email_hash IS NOT NULL
        UNION ALL
        SELECT 'device'::text AS kind, unnest(v_device_hashes) AS identity_hash
      ) k ORDER BY kind, identity_hash
    LOOP
      INSERT INTO public.ca_signup_promo_identity_claims (identity_kind, identity_hash, user_id, operation_id)
      VALUES (v_claim.kind, v_claim.identity_hash, p_user_id, v_op)
      ON CONFLICT (identity_kind, identity_hash) DO NOTHING;

      SELECT c.user_id INTO v_owner
        FROM public.ca_signup_promo_identity_claims c
       WHERE c.identity_kind = v_claim.kind
         AND c.identity_hash = v_claim.identity_hash;

      IF v_owner IS DISTINCT FROM p_user_id THEN
        RAISE EXCEPTION 'free_signup_identity_race' USING ERRCODE = 'PPT01';
      END IF;
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'PPT01' THEN
    INSERT INTO smarter_private.ca_bonus_auto_denials (user_id, reason_code, detail, matched_user_ids)
    VALUES (p_user_id, 'identity_claim_collision', jsonb_build_object('rule', 'atomic_identity_race'), ARRAY[v_owner]);

    INSERT INTO public.ca_signup_bonus_reviews (user_id, decision, reason_at_review, decided_by, decided_at, note)
    VALUES (p_user_id, 'denied', 'identity_claim_collision', NULL, clock_timestamp(), 'auto_denied: identity_claim_collision')
    ON CONFLICT (user_id) DO UPDATE
      SET decision = 'denied',
          reason_at_review = EXCLUDED.reason_at_review,
          decided_at = EXCLUDED.decided_at,
          note = EXCLUDED.note;

    RETURN jsonb_build_object('allow', false, 'status', 'auto_denied_identity_claim_collision', 'reason', 'identity_claim_collision', 'permanent_deny', true);
  END;

  RETURN jsonb_build_object('allow', true, 'status', 'clear');
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid) TO service_role;

-- Expand public.sms_otp_send_log_outcome_check to allow bounded shadow_* outcomes
ALTER TABLE public.sms_otp_send_log
  DROP CONSTRAINT IF EXISTS sms_otp_send_log_outcome_check;

ALTER TABLE public.sms_otp_send_log
  ADD CONSTRAINT sms_otp_send_log_outcome_check
  CHECK (
    outcome = ANY (ARRAY[
      'sent'::text,
      'failed'::text,
      'rate_limited'::text,
      'voip_blocked'::text,
      'abuse_denied'::text,
      'disposable_email'::text,
      'duplicate_canonical_email'::text,
      'duplicate_email'::text,
      'duplicate_phone'::text,
      'bot_velocity'::text,
      'headless_bot_ua'::text,
      'bot_signup_velocity'::text,
      'datacenter_vpn_asn'::text,
      'geo_blocked'::text,
      'geo_country_mismatch'::text,
      'review_denied'::text
    ])
    OR (outcome LIKE 'shadow_%' AND length(outcome) BETWEEN 8 AND 64)
  ) NOT VALID;

ALTER TABLE public.sms_otp_send_log
  VALIDATE CONSTRAINT sms_otp_send_log_outcome_check;

-- =============================================================================
-- 5. Daily Digest OTP-Block Breakdown & Spike Attention Warning
-- =============================================================================

DO $update_daily_metrics$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
  v_anchor constant text := $old$'otp_send_failures', (SELECT count(*) FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome = 'failed' AND created_at >= s AND created_at < e),$old$;
  v_replacement constant text := $new$'otp_send_failures', (SELECT count(*) FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome = 'failed' AND created_at >= s AND created_at < e),
    'otp_blocked_total', (SELECT count(*) FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome NOT IN ('sent', 'failed') AND outcome NOT LIKE 'shadow_%' AND created_at >= s AND created_at < e),
    'otp_blocks_by_outcome', COALESCE((SELECT jsonb_object_agg(outcome, n) FROM (SELECT outcome, count(*) AS n FROM public.sms_otp_send_log WHERE purpose = 'phone_verify' AND outcome NOT IN ('sent', 'failed') AND created_at >= s AND created_at < e GROUP BY 1 ORDER BY 2 DESC, 1) x), '{}'::jsonb),$new$;
  v_after text;
BEGIN
  IF position(v_anchor in v_def) = 0 THEN
    RAISE EXCEPTION 'fn_sp_daily_metrics_compute anchor missing';
  END IF;
  v_def := replace(v_def, v_anchor, v_replacement);
  EXECUTE v_def;

  v_after := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
  IF position('otp_blocked_total' in v_after) = 0
     OR position('otp_blocks_by_outcome' in v_after) = 0
     OR position('max_degraded_run' in v_after) = 0
     OR position('diamond_spin_days' in v_after) = 0
     OR position('vip_active_breakdown' in v_after) = 0 THEN
    RAISE EXCEPTION 'fn_sp_daily_metrics_compute post-update verification failed';
  END IF;
END $update_daily_metrics$;

DO $update_digest_attention$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  v_anchor constant text := $old$  IF COALESCE((p_metrics#>>'{growth,otp_send_failures}')::numeric, 0) > 0 THEN
    a := a || jsonb_build_object('rule','phone_otp_send_failed','severity','warning',
      'title', format('%s phone verification codes failed to send', (p_metrics#>>'{growth,otp_send_failures}')::numeric),
      'detail', jsonb_build_object('failed', (p_metrics#>>'{growth,otp_send_failures}')::numeric,
                                   'sent', (p_metrics#>>'{growth,otp_codes_sent}')::numeric));
  END IF;$old$;
  v_replacement constant text := $new$  IF COALESCE((p_metrics#>>'{growth,otp_send_failures}')::numeric, 0) > 0 THEN
    a := a || jsonb_build_object('rule','phone_otp_send_failed','severity','warning',
      'title', format('%s phone verification codes failed to send', (p_metrics#>>'{growth,otp_send_failures}')::numeric),
      'detail', jsonb_build_object('failed', (p_metrics#>>'{growth,otp_send_failures}')::numeric,
                                   'sent', (p_metrics#>>'{growth,otp_codes_sent}')::numeric));
  END IF;

  -- Non-VoIP OTP block spike (OTP_NON_VOIP_BLOCK_SPIKE_20261231): surface false-positive
  -- anti-abuse / geo / velocity blocks whenever non-VoIP blocks reach >= 5 and exceed 20%
  -- of real OTP attempts in the day. Shadow outcomes (shadow_*) never count as blocks.
  DECLARE
    v_otp_total numeric := 0;
    v_otp_non_voip_blocks numeric := 0;
    v_otp_by_outcome jsonb := '{}'::jsonb;
  BEGIN
    WITH otp_day AS (
      SELECT outcome
        FROM public.sms_otp_send_log
       WHERE purpose = 'phone_verify'
         AND created_at >= s
         AND created_at < e
         AND outcome NOT LIKE 'shadow_%'
    )
    SELECT
      count(*)::numeric,
      (count(*) FILTER (WHERE outcome NOT IN ('sent', 'voip_blocked')))::numeric,
      COALESCE((
        SELECT jsonb_object_agg(b.outcome, b.n)
          FROM (
            SELECT outcome, count(*) AS n
              FROM otp_day
             WHERE outcome NOT IN ('sent', 'voip_blocked')
             GROUP BY outcome
             ORDER BY n DESC, outcome
          ) b
      ), '{}'::jsonb)
      INTO v_otp_total, v_otp_non_voip_blocks, v_otp_by_outcome
      FROM otp_day;

    IF COALESCE(v_otp_non_voip_blocks, 0) >= 5
       AND COALESCE(v_otp_total, 0) > 0
       AND (v_otp_non_voip_blocks / v_otp_total) > 0.20 THEN
      a := a || jsonb_build_object(
        'rule', 'otp_non_voip_block_spike',
        'severity', 'warning',
        'title', format('%s non-VoIP phone verification requests were blocked (%s%% of %s attempts)',
                        v_otp_non_voip_blocks, round(100.0 * v_otp_non_voip_blocks / v_otp_total, 1), v_otp_total),
        'detail', jsonb_build_object(
          'non_voip_blocked', v_otp_non_voip_blocks,
          'total_attempts', v_otp_total,
          'blocked_ratio', round(v_otp_non_voip_blocks / v_otp_total, 4),
          'by_outcome', v_otp_by_outcome
        )
      );
    END IF;
  END;$new$;
  v_after text;
BEGIN
  IF position(v_anchor in v_def) = 0 THEN
    RAISE EXCEPTION 'fn_sp_digest_attention anchor missing';
  END IF;
  v_def := replace(v_def, v_anchor, v_replacement);
  EXECUTE v_def;

  v_after := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  IF position('otp_non_voip_block_spike' in v_after) = 0
     OR position('fn_sp_digest_tournament_scorecard' in v_after) = 0
     OR position('drift_incident:|financial_alerts:' in v_after) = 0
     OR position('max_degraded_run' in v_after) = 0
     OR position('ONE_PERSON_ONE_FAULT_20261225' in v_after) = 0
     OR position('TOURNAMENT_DAY_HELD_20261225' in v_after) = 0 THEN
    RAISE EXCEPTION 'fn_sp_digest_attention post-update verification failed';
  END IF;
END $update_digest_attention$;

REVOKE ALL ON FUNCTION public.fn_sp_digest_attention(date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_attention(date, jsonb) TO service_role;

INSERT INTO smarter_private.reliability_alert_classes (
  priority, source_pattern, alertname_pattern, severity_pattern,
  incident_class, default_severity, escalate_immediately, is_incident,
  quiet_window_seconds, job_pattern, note
)
SELECT
  150, 'sp-daily-digest', 'DailyDigest.otp_non_voip_block_spike', '%',
  'product_health', 'warning', false, true,
  1800, '%', 'fn_sp_digest_attention: non-VoIP OTP block spike >=5 and >20% (20270101010500)'
WHERE NOT EXISTS (
  SELECT 1
    FROM smarter_private.reliability_alert_classes c
   WHERE c.source_pattern = 'sp-daily-digest'
     AND c.alertname_pattern = 'DailyDigest.otp_non_voip_block_spike'
);

-- =============================================================================
-- 6. One-Call Admin/Support Diagnostic RPC (smarter_private.fn_diagnose_player_signup)
-- =============================================================================

CREATE OR REPLACE FUNCTION smarter_private.fn_diagnose_player_signup(p_query text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_raw text := btrim(COALESCE(p_query, ''));
  v_handle text;
  v_is_uuid boolean := false;
  v_digits text;
  v_phone_variants text[] := ARRAY[]::text[];
  v_acct record;
  v_norm_name text;
  v_acct_digits text;
  v_acct_phone_variants text[];
  v_acct_phone_hashes text[];
  v_acct_devices text[];
  v_acct_signin_keys text[];
  v_acct_ips text[];
  v_providers jsonb;
  v_linked jsonb;
  v_accounts jsonb := '[]'::jsonb;
  v_count integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_diagnose_player_signup is service_role only' USING ERRCODE = '42501';
  END IF;

  IF v_raw = '' THEN
    RETURN jsonb_build_object(
      'query', v_raw,
      'match_count', 0,
      'accounts', '[]'::jsonb
    );
  END IF;

  v_handle := regexp_replace(v_raw, '^@+', '');
  v_is_uuid := (v_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
  v_digits := regexp_replace(v_raw, '[^0-9]', '', 'g');

  IF NOT v_is_uuid AND length(v_digits) >= 10 THEN
    v_phone_variants := ARRAY[
      v_digits,
      '1' || v_digits,
      CASE WHEN length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN substr(v_digits, 2) ELSE v_digits END
    ];
  END IF;

  FOR v_acct IN
    SELECT p.id, p.username, p.full_name, p.email, p.email_verified, p.phone, p.phone_verified,
           p.status, p.is_horse, p.diamonds, p.created_at, p.last_seen,
           u.email AS auth_email, u.email_confirmed_at, u.created_at AS auth_created_at,
           u.raw_user_meta_data, u.raw_app_meta_data
      FROM public.profiles p
      LEFT JOIN auth.users u ON u.id = p.id
     WHERE (v_is_uuid AND p.id = v_raw::uuid)
        OR lower(COALESCE(p.username, '')) = lower(v_handle)
        OR (position('@' IN v_raw) > 1 AND (
              lower(COALESCE(p.email, '')) = lower(v_raw)
              OR lower(COALESCE(u.email, '')) = lower(v_raw)
           ))
        OR (cardinality(v_phone_variants) > 0
            AND p.phone IS NOT NULL
            AND regexp_replace(p.phone, '[^0-9]', '', 'g') = ANY(v_phone_variants))
     ORDER BY (lower(COALESCE(p.username, '')) = lower(v_handle)) DESC,
              p.created_at DESC NULLS LAST
     LIMIT 10
  LOOP
    v_count := v_count + 1;

    v_norm_name := lower(regexp_replace(btrim(COALESCE(
      v_acct.full_name,
      v_acct.raw_user_meta_data ->> 'full_name',
      v_acct.raw_user_meta_data ->> 'name',
      ''
    )), '\s+', ' ', 'g'));

    v_acct_digits := regexp_replace(COALESCE(v_acct.phone, ''), '[^0-9]', '', 'g');
    IF length(v_acct_digits) >= 10 THEN
      v_acct_phone_variants := ARRAY[
        v_acct_digits,
        '1' || v_acct_digits,
        CASE WHEN length(v_acct_digits) = 11 AND left(v_acct_digits, 1) = '1' THEN substr(v_acct_digits, 2) ELSE v_acct_digits END
      ];
    ELSE
      v_acct_phone_variants := ARRAY[]::text[];
    END IF;

    SELECT COALESCE(array_agg(DISTINCT vp.phone_hash), ARRAY[]::text[])
      INTO v_acct_phone_hashes
      FROM public.ca_signup_promo_verified_phones vp
     WHERE vp.user_id = v_acct.id;

    SELECT COALESCE(array_agg(DISTINCT dev_id), ARRAY[]::text[])
      INTO v_acct_devices
      FROM (
        SELECT lower(btrim(ds.device_id)) AS dev_id
          FROM public.anti_cheat_device_sightings ds
         WHERE ds.user_id = v_acct.id
           AND NULLIF(btrim(ds.device_id), '') IS NOT NULL
        UNION
        SELECT lower(btrim(a.device_id)) AS dev_id
          FROM public.club_invite_attributions a
         WHERE a.user_id = v_acct.id
           AND NULLIF(btrim(a.device_id), '') IS NOT NULL
      ) d;

    SELECT COALESCE(array_agg(DISTINCT lower(btrim(sd.device_key))), ARRAY[]::text[])
      INTO v_acct_signin_keys
      FROM public.account_sign_in_devices sd
     WHERE sd.user_id = v_acct.id
       AND NULLIF(btrim(sd.device_key), '') IS NOT NULL;

    SELECT COALESCE(array_agg(DISTINCT ip_val), ARRAY[]::text[])
      INTO v_acct_ips
      FROM (
        SELECT host(ss.ip)::text AS ip_val
          FROM auth.sessions ss
         WHERE ss.user_id = v_acct.id
           AND ss.ip IS NOT NULL
           AND lower(btrim(COALESCE(ss.user_agent, ''))) <> 'node'
           AND COALESCE(ss.user_agent, '') NOT ILIKE '%bot%'
        UNION
        SELECT btrim(ds.ip) AS ip_val
          FROM public.anti_cheat_device_sightings ds
         WHERE ds.user_id = v_acct.id
           AND NULLIF(btrim(ds.ip), '') IS NOT NULL
      ) ips
     WHERE NULLIF(btrim(ip_val), '') IS NOT NULL;

    WITH matches AS (
      SELECT o.id AS other_id, 'full_name'::text AS signal
        FROM public.profiles o
        LEFT JOIN auth.users ou ON ou.id = o.id
       WHERE length(v_norm_name) >= 5
         AND position(' ' IN v_norm_name) > 0
         AND o.id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
         AND lower(regexp_replace(btrim(COALESCE(o.full_name, ou.raw_user_meta_data ->> 'full_name', '')), '\s+', ' ', 'g')) = v_norm_name
      UNION
      SELECT vp2.user_id AS other_id, 'verified_phone_hash'::text AS signal
        FROM public.ca_signup_promo_verified_phones vp2
        JOIN public.profiles o ON o.id = vp2.user_id
       WHERE cardinality(v_acct_phone_hashes) > 0
         AND vp2.phone_hash = ANY(v_acct_phone_hashes)
         AND vp2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
      UNION
      SELECT o.id AS other_id, 'verified_phone_hash'::text AS signal
        FROM public.profiles o
       WHERE cardinality(v_acct_phone_variants) > 0
         AND o.id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
         AND o.phone_verified IS TRUE
         AND o.phone IS NOT NULL
         AND regexp_replace(o.phone, '[^0-9]', '', 'g') = ANY(v_acct_phone_variants)
      UNION
      SELECT ds2.user_id AS other_id, 'device_id'::text AS signal
        FROM public.anti_cheat_device_sightings ds2
        JOIN public.profiles o ON o.id = ds2.user_id
       WHERE cardinality(v_acct_devices) > 0
         AND lower(btrim(ds2.device_id)) = ANY(v_acct_devices)
         AND ds2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
      UNION
      SELECT a2.user_id AS other_id, 'device_id'::text AS signal
        FROM public.club_invite_attributions a2
        JOIN public.profiles o ON o.id = a2.user_id
       WHERE cardinality(v_acct_devices) > 0
         AND lower(btrim(COALESCE(a2.device_id, ''))) = ANY(v_acct_devices)
         AND a2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
      UNION
      SELECT sd2.user_id AS other_id, 'device_id'::text AS signal
        FROM public.account_sign_in_devices sd2
        JOIN public.profiles o ON o.id = sd2.user_id
       WHERE cardinality(v_acct_signin_keys) > 0
         AND lower(btrim(sd2.device_key)) = ANY(v_acct_signin_keys)
         AND sd2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
      UNION
      SELECT ss2.user_id AS other_id, 'browser_ip'::text AS signal
        FROM auth.sessions ss2
        JOIN public.profiles o ON o.id = ss2.user_id
       WHERE cardinality(v_acct_ips) > 0
         AND ss2.ip IS NOT NULL
         AND lower(btrim(COALESCE(ss2.user_agent, ''))) <> 'node'
         AND COALESCE(ss2.user_agent, '') NOT ILIKE '%bot%'
         AND host(ss2.ip)::text = ANY(v_acct_ips)
         AND ss2.user_id <> v_acct.id
         AND NOT COALESCE(o.is_horse, false)
    )
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'user_id', op.id,
        'username', op.username,
        'full_name', op.full_name,
        'email', COALESCE(NULLIF(ou.email, ''), op.email),
        'phone_verified', COALESCE(op.phone_verified, false),
        'status', op.status,
        'created_at', op.created_at,
        'shared_signals', agg.signals
      )
      ORDER BY jsonb_array_length(agg.signals) DESC, op.created_at DESC NULLS LAST
    ), '[]'::jsonb)
      INTO v_linked
      FROM (
        SELECT other_id, jsonb_agg(DISTINCT signal ORDER BY signal) AS signals
          FROM matches
         GROUP BY other_id
         LIMIT 20
      ) agg
      JOIN public.profiles op ON op.id = agg.other_id
      LEFT JOIN auth.users ou ON ou.id = op.id;

    SELECT COALESCE(jsonb_agg(DISTINCT val ORDER BY val), '[]'::jsonb)
      INTO v_providers
      FROM jsonb_array_elements_text(
        CASE
          WHEN jsonb_typeof(v_acct.raw_app_meta_data -> 'providers') = 'array'
            THEN v_acct.raw_app_meta_data -> 'providers'
          WHEN NULLIF(btrim(COALESCE(v_acct.raw_app_meta_data ->> 'provider', '')), '') IS NOT NULL
            THEN jsonb_build_array(v_acct.raw_app_meta_data ->> 'provider')
          ELSE '[]'::jsonb
        END
      ) AS val
     WHERE NULLIF(btrim(val), '') IS NOT NULL;

    v_accounts := v_accounts || jsonb_build_array(jsonb_build_object(
      'profile_and_auth', jsonb_build_object(
        'user_id', v_acct.id,
        'username', v_acct.username,
        'full_name', v_acct.full_name,
        'email', v_acct.email,
        'auth_email', v_acct.auth_email,
        'email_confirmed_at', v_acct.email_confirmed_at,
        'profile_email_verified', COALESCE(v_acct.email_verified, false),
        'phone', v_acct.phone,
        'phone_verified', COALESCE(v_acct.phone_verified, false),
        'status', v_acct.status,
        'providers', COALESCE(v_providers, '[]'::jsonb),
        'created_at', v_acct.created_at,
        'auth_created_at', v_acct.auth_created_at,
        'last_seen', v_acct.last_seen
      ),
      'offer_state', smarter_private.fn_player_signup_offer_state(v_acct.id),
      'clubs_and_balances', jsonb_build_object(
        'diamonds', v_acct.diamonds,
        'memberships', COALESCE((
          SELECT jsonb_agg(
            jsonb_build_object(
              'club_id', cm.club_id,
              'club_name', c.name,
              'role', cm.role,
              'status', cm.status,
              'lifecycle_status', cm.membership_lifecycle_status,
              'chip_balance', cm.chip_balance,
              'promo_balance', COALESCE(cm.promo_balance, 0)
            )
            ORDER BY COALESCE(cm.joined_at, cm.created_at) DESC NULLS LAST
          )
          FROM public.club_members cm
          LEFT JOIN public.clubs c ON c.id = cm.club_id
         WHERE cm.user_id = v_acct.id
        ), '[]'::jsonb)
      ),
      'anti_abuse_trail', jsonb_build_object(
        'bonus_review', (
          SELECT to_jsonb(r) FROM public.ca_signup_bonus_reviews r WHERE r.user_id = v_acct.id
        ),
        'auto_denials', COALESCE((
          SELECT jsonb_agg(to_jsonb(d) ORDER BY d.denied_at DESC)
            FROM smarter_private.ca_bonus_auto_denials d
           WHERE d.user_id = v_acct.id
        ), '[]'::jsonb),
        'shadow_hits', COALESCE((
          SELECT jsonb_agg(to_jsonb(sh) ORDER BY sh.created_at DESC)
            FROM smarter_private.ca_anti_abuse_shadow_hits sh
           WHERE sh.user_id = v_acct.id
        ), '[]'::jsonb),
        'device_sightings_count', (
          SELECT count(*) FROM public.anti_cheat_device_sightings ds WHERE ds.user_id = v_acct.id
        ),
        'device_sighting_ips', COALESCE((
          SELECT jsonb_agg(DISTINCT ds.ip ORDER BY ds.ip)
            FROM public.anti_cheat_device_sightings ds
           WHERE ds.user_id = v_acct.id
             AND NULLIF(btrim(ds.ip), '') IS NOT NULL
        ), '[]'::jsonb),
        'browser_session_ips', to_jsonb(v_acct_ips)
      ),
      'linked_accounts', v_linked
    ));
  END LOOP;

  RETURN jsonb_build_object(
    'query', v_raw,
    'match_count', v_count,
    'accounts', v_accounts
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_diagnose_player_signup(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_diagnose_player_signup(text) TO service_role;

-- =============================================================================
-- Pre-Commit Subtransaction Probes (unwinding via probe-unwind sentinel)
-- =============================================================================

-- @probe-for: smarter_private.fn_player_signup_offer_state
-- @probe-for: smarter_private.owed_signup_chips
-- @probe-for: smarter_private.fn_reconcile_verified_signup_bonuses
-- @probe-for: smarter_private.fn_backfill_confirmed_profile_emails
-- @probe-for: smarter_private.fn_record_anti_abuse_shadow_hit
-- @probe-for: smarter_private.fn_ca_find_linked_accounts_2hop
-- @probe-for: smarter_private.fn_ca_free_bonus_circuit_breaker
-- @probe-for: smarter_private.fn_ca_free_signup_bonus_auto_deny
-- @probe-for: public.fn_sp_digest_attention
-- @probe-for: smarter_private.fn_diagnose_player_signup
DO $probe$
DECLARE
  v_nil uuid := '00000000-0000-0000-0000-000000000000'::uuid;
  v_offer jsonb;
  v_owed_cnt integer;
  v_reconcile jsonb;
  v_backfilled integer;
  v_shadow_id bigint;
  v_ring uuid[];
  v_breaker jsonb;
  v_deny jsonb;
  v_att jsonb;
  v_diag jsonb;
BEGIN
  -- 1. Probe fn_player_signup_offer_state & owed_signup_chips
  v_offer := smarter_private.fn_player_signup_offer_state(v_nil);
  IF COALESCE(v_offer ->> 'offer_kind', '') <> 'ineligible'
     OR COALESCE(v_offer ->> 'payout_status', '') <> 'not_applicable' THEN
    RAISE EXCEPTION 'probe failed: unexpected offer_state for nil user: %', v_offer;
  END IF;

  SELECT count(*) INTO v_owed_cnt FROM smarter_private.owed_signup_chips(v_nil);
  IF v_owed_cnt <> 0 THEN
    RAISE EXCEPTION 'probe failed: owed_signup_chips returned % for nil club', v_owed_cnt;
  END IF;

  -- 2. Probe fn_reconcile_verified_signup_bonuses (unwound below)
  v_reconcile := smarter_private.fn_reconcile_verified_signup_bonuses(0);
  IF COALESCE((v_reconcile ->> 'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'probe failed: fn_reconcile_verified_signup_bonuses returned %', v_reconcile;
  END IF;

  -- 3. Probe fn_backfill_confirmed_profile_emails
  v_backfilled := smarter_private.fn_backfill_confirmed_profile_emails(0);
  IF v_backfilled < 0 THEN
    RAISE EXCEPTION 'probe failed: negative backfill count %', v_backfilled;
  END IF;

  -- 4. Probe fn_record_anti_abuse_shadow_hit, shadow_* OTP log outcome, and fn_ca_free_signup_bonus_auto_deny
  v_shadow_id := smarter_private.fn_record_anti_abuse_shadow_hit(
    v_nil,
    'hw_fp_plus_subnet24_shadow',
    'probe_hash',
    jsonb_build_object('probe', true)
  );
  IF v_shadow_id IS NULL THEN
    RAISE EXCEPTION 'probe failed: fn_record_anti_abuse_shadow_hit returned NULL';
  END IF;

  INSERT INTO public.sms_otp_send_log (purpose, outcome, created_at)
  VALUES ('phone_verify', 'shadow_hw_fp_subnet24', '2020-01-06 15:00:00+00'::timestamptz);

  v_ring := smarter_private.fn_ca_find_linked_accounts_2hop(v_nil);
  IF v_ring IS NULL OR cardinality(v_ring) <> 0 THEN
    RAISE EXCEPTION 'probe failed: fn_ca_find_linked_accounts_2hop nil result %', v_ring;
  END IF;

  v_breaker := smarter_private.fn_ca_free_bonus_circuit_breaker(v_nil);
  IF v_breaker IS NULL OR COALESCE((v_breaker ->> 'tripped')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'probe failed: fn_ca_free_bonus_circuit_breaker nil result %', v_breaker;
  END IF;

  v_deny := smarter_private.fn_ca_free_signup_bonus_auto_deny(v_nil);
  IF COALESCE(v_deny ->> 'status', '') <> 'invalid_user' THEN
    RAISE EXCEPTION 'probe failed: fn_ca_free_signup_bonus_auto_deny nil status %', v_deny;
  END IF;

  -- 5. Probe fn_sp_digest_attention and verify otp_non_voip_block_spike fires on >=5 and >20% non-VoIP blocks
  INSERT INTO public.sms_otp_send_log (purpose, outcome, created_at)
  VALUES
    ('phone_verify', 'sent', '2020-01-06 15:01:00+00'::timestamptz),
    ('phone_verify', 'sent', '2020-01-06 15:02:00+00'::timestamptz),
    ('phone_verify', 'abuse_denied', '2020-01-06 15:03:00+00'::timestamptz),
    ('phone_verify', 'abuse_denied', '2020-01-06 15:04:00+00'::timestamptz),
    ('phone_verify', 'datacenter_vpn_asn', '2020-01-06 15:05:00+00'::timestamptz),
    ('phone_verify', 'bot_velocity', '2020-01-06 15:06:00+00'::timestamptz),
    ('phone_verify', 'duplicate_phone', '2020-01-06 15:07:00+00'::timestamptz);

  v_att := public.fn_sp_digest_attention('2020-01-06'::date, '{}'::jsonb);
  IF NOT EXISTS (
    SELECT 1
      FROM jsonb_array_elements(v_att) elem
     WHERE elem ->> 'rule' = 'otp_non_voip_block_spike'
  ) THEN
    RAISE EXCEPTION 'probe failed: fn_sp_digest_attention did not emit otp_non_voip_block_spike';
  END IF;

  -- 6. Probe fn_diagnose_player_signup
  v_diag := smarter_private.fn_diagnose_player_signup(v_nil::text);
  IF COALESCE((v_diag ->> 'match_count')::integer, -1) <> 0 THEN
    RAISE EXCEPTION 'probe failed: fn_diagnose_player_signup nil match_count %', v_diag;
  END IF;

  -- Assert least-privilege ACLs on every new/replaced routine and table
  IF has_function_privilege('anon', 'smarter_private.fn_player_signup_offer_state(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.fn_player_signup_offer_state(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.fn_reconcile_verified_signup_bonuses(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.fn_reconcile_verified_signup_bonuses(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.fn_backfill_confirmed_profile_emails(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.fn_backfill_confirmed_profile_emails(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.fn_record_anti_abuse_shadow_hit(uuid,text,text,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.fn_record_anti_abuse_shadow_hit(uuid,text,text,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.fn_ca_find_linked_accounts_2hop(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.fn_ca_find_linked_accounts_2hop(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.fn_ca_free_bonus_circuit_breaker(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.fn_ca_free_bonus_circuit_breaker(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.fn_diagnose_player_signup(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.fn_diagnose_player_signup(text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'smarter_private.owed_signup_chips(uuid)', 'EXECUTE')
     OR has_table_privilege('service_role', 'smarter_private.ca_anti_abuse_shadow_hits', 'SELECT')
     OR has_table_privilege('authenticated', 'smarter_private.ca_anti_abuse_shadow_hits', 'SELECT')
     OR has_table_privilege('anon', 'smarter_private.ca_anti_abuse_shadow_hits', 'SELECT') THEN
    RAISE EXCEPTION 'probe failed: least-privilege ACL violation detected';
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
