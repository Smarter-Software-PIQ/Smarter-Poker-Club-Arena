-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Antigravity (money-and-accounting / World Hub commerce, promos, IAP & VIP)
-- AFFECTS:      smarter_private.resolve_paid_stripe_checkout_alert (new private helper),
--               public.fn_claim_kings_club_ad_offer,
--               public.fn_claim_club_invite_chip_offers,
--               public.settle_diamond_card_purchase_atomic,
--               public.fn_diamond_purchase_refund,
--               public.redeem_vip_gift_atomic,
--               public.settle_vip_gift_atomic,
--               public.settle_paid_merch_order_atomic,
--               public.settle_vip_lifetime_card_purchase_atomic,
--               public.reconcile_vip_lifetime_card_reversal_atomic,
--               public.fn_ca_signup_bonus,
--               public.fn_sp_grant_promo_signup_chips,
--               smarter_private.vip_note_welcome_chips,
--               public.fn_sp_vip_signup_promo_award,
--               public.fn_sp_vip_renewal_promo_award,
--               public.fn_sp_vip_promo_payment_reversed,
--               public.fn_iap_settle_event,
--               public.expire_lapsed_vip,
--               smarter_private.reliability_alert_classes
-- IRREVERSIBLE: no (explicit paste-able ROLLBACK block included below)
--
-- WHY:
--   1. Sibling promo chip/ticket RPCs (fn_claim_kings_club_ad_offer and
--      fn_claim_club_invite_chip_offers) and diamond sub-ledger DR9 writers
--      (settle_diamond_card_purchase_atomic and fn_diamond_purchase_refund)
--      caught EXCEPTION WHEN OTHERS without re-raising transient concurrency or
--      cancellation SQLSTATEs (40P01, 40001, 55P03, 57014, 53300, 57P01..57P03),
--      risking false disburse_failed receipts or partial commits without lot rows
--      (DR9:purchase_lot_write_failed) under lock contention, and lacked
--      canonical profiles-first lock ordering + 8x 55P03 cashier-lane retries.
--   2. Non-subscription VIP entitlement writers (redeem_vip_gift_atomic,
--      settle_vip_lifetime_card_purchase_atomic,
--      reconcile_vip_lifetime_card_reversal_atomic) locked child gift/purchase
--      rows FOR UPDATE before public.profiles FOR UPDATE, inverting the
--      profiles-first lock order used by VIP subscription admission/projection.
--   3. Late phone verification or club join calling fn_ca_signup_bonus directly
--      relied on trigger vip_note_welcome_chips (which had a clock-skew-fragile
--      a.paid_at <= NEW.awarded_at predicate, did not resolve
--      StripeVipPaymentUnconfirmed, and never synced already_claimed or
--      disburse_refused outcomes back to vip_signup_promo_awards).
--   4. VIP subscription dispute closures (charge.dispute.closed:won) had no
--      reversal-clearing path in fn_sp_vip_promo_payment_reversed, leaving
--      reversed_at set and vip_promo_reversal alerts open after won disputes.
--   5. Paid non-VIP Stripe checkouts (diamonds, vip_lifetime, vip_gift,
--      merchandise, commander) lacked automatic StripePaidCheckoutUnconfirmed
--      operational-alert resolution inside SQL settlement.
--   6. Mobile IAP settlement (fn_iap_settle_event) lacked FOR UPDATE lease
--      serialization on iap_events, locked profiles late, and unconditionally
--      overwrote active Stripe card sub_... rows in public.vip_subscriptions.
--   7. expire_lapsed_vip() updated profiles without deterministic row-lock
--      ordering (SKIP LOCKED) or an active public.vip_subscriptions check.
--
-- HOW:
--   Pure function replacements + new private helper (zero table/trigger/index
--   DDL in this file so live-table DDL guards remain untouched), pinning all 17
--   installed function md5 hashes in $pre$ and verifying privileges in $post$.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamp with time zone)', 'a46b76d9542f1bfed49b48bc0c46c529'),
    ('public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamp with time zone)', '325f66466b61c88abeb21114b0e13f8e'),
    ('public.fn_sp_grant_promo_signup_chips(uuid,text)', '9f4b60845fbacdccc26464196a93b508'),
    ('public.fn_ca_signup_bonus(uuid)', '03d33590be051845d38bf7efc5cb64dc'),
    ('smarter_private.vip_note_welcome_chips()', '8ec45d343402c6fafe5fe8f6711d932c'),
    ('public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', 'f301098bf522e58e5977baaa522f3a00'),
    ('public.fn_claim_kings_club_ad_offer(uuid,text,text,text,text,text,text,text,boolean)', '2ef3619268b34a2f3abccaf53c2335e2'),
    ('public.fn_claim_club_invite_chip_offers(uuid)', 'e87009a2f0b63e9c1da3ce6ef98332de'),
    ('public.settle_diamond_card_purchase_atomic(uuid,text,text)', 'f824c8ad0da15ced1966f7d2ec252703'),
    ('public.fn_diamond_purchase_refund(uuid,integer,integer)', '6b887e78e2292468a999cf2a297b91e8'),
    ('public.redeem_vip_gift_atomic(uuid,uuid)', 'ef518ed6c5a602c2ad2def91108a97af'),
    ('public.settle_vip_gift_atomic(uuid,text,text,integer)', 'eece478db89f9547d13eb0c767661da4'),
    ('public.settle_paid_merch_order_atomic(uuid,text,text,jsonb,jsonb)', 'd772f526d379337e37fd6185c750521d'),
    ('public.settle_vip_lifetime_card_purchase_atomic(uuid,text,text)', '06c31e6ec20f9a53150052a8d702dd08'),
    ('public.reconcile_vip_lifetime_card_reversal_atomic(uuid,integer,integer,text,text,integer)', '9349c61797dd50c495499da1e3cd291f'),
    ('public.fn_iap_settle_event(jsonb)', '54768b529f93cf5f958bef0f37c1f94b'),
    ('public.expire_lapsed_vip()', '45001b349ebb8363bc4ecc961621ace4')
  ) v(sig, hash) LOOP
    IF md5(pg_get_functiondef(to_regprocedure(f.sig))) IS DISTINCT FROM f.hash THEN
      RAISE EXCEPTION 'pre-flight failed: % changed since review (got %)',
        f.sig, md5(pg_get_functiondef(to_regprocedure(f.sig)));
    END IF;
  END LOOP;

  IF to_regprocedure('smarter_private.resolve_paid_stripe_checkout_alert(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-flight failed: smarter_private.resolve_paid_stripe_checkout_alert(text) already exists';
  END IF;
  IF to_regprocedure('smarter_private.reconcile_stale_operational_alert_mirrors(integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'pre-flight failed: smarter_private.reconcile_stale_operational_alert_mirrors(integer) already exists';
  END IF;
END
$pre$;

CREATE FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(p_batch_limit integer DEFAULT 25000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_lim integer := GREATEST(1, LEAST(COALESCE(p_batch_limit, 25000), 50000));
  v_fin integer := 0;
  v_drift integer := 0;
  v_am integer := 0;
BEGIN
  PERFORM pg_catalog.set_config('session_replication_role', 'replica', true);
  PERFORM pg_catalog.set_config('synchronous_commit', 'off', true);

  UPDATE public.operational_alert_events o
     SET status = 'resolved'
   WHERE o.id IN (
     SELECT o2.id
       FROM public.operational_alert_events o2
       JOIN public.financial_alerts fa
         ON fa.id::text = split_part(o2.event_key, ':', 1)
        AND fa.resolved = true
      WHERE o2.status = 'firing'
        AND o2.source IN ('financial-alerts-backfill', 'financial-alerts-updates')
      LIMIT v_lim
      FOR UPDATE OF o2 SKIP LOCKED
   );
  GET DIAGNOSTICS v_fin = ROW_COUNT;

  IF to_regclass('public.ca_drift_incidents') IS NOT NULL THEN
    UPDATE public.operational_alert_events o
       SET status = 'resolved'
     WHERE o.id IN (
       SELECT o2.id
         FROM public.operational_alert_events o2
         JOIN public.ca_drift_incidents di
           ON di.id::text = split_part(o2.event_key, ':', 1)
          AND (di.status = 'resolved' OR di.resolved_at IS NOT NULL)
        WHERE o2.status = 'firing'
          AND o2.source IN ('drift-incidents-backfill', 'drift-incidents-updates')
        LIMIT v_lim
        FOR UPDATE OF o2 SKIP LOCKED
     );
    GET DIAGNOSTICS v_drift = ROW_COUNT;
  END IF;

  UPDATE public.operational_alert_events f
     SET status = 'resolved'
   WHERE f.id IN (
     SELECT f2.id
       FROM public.operational_alert_events f2
      WHERE f2.source = 'alertmanager'
        AND f2.status = 'firing'
        AND EXISTS (
          SELECT 1
            FROM public.operational_alert_events r
           WHERE r.source = 'alertmanager'
             AND r.status = 'resolved'
             AND r.alertname = f2.alertname
             AND (r.payload -> 'alert') ->> 'fingerprint' = (f2.payload -> 'alert') ->> 'fingerprint'
             AND (r.payload -> 'alert') ->> 'startsAt' = (f2.payload -> 'alert') ->> 'startsAt'
             AND r.id <> f2.id
        )
      LIMIT v_lim
      FOR UPDATE OF f2 SKIP LOCKED
   );
  GET DIAGNOSTICS v_am = ROW_COUNT;

  RETURN jsonb_build_object(
    'financial_resolved', v_fin,
    'drift_resolved', v_drift,
    'alertmanager_resolved', v_am,
    'total_resolved', v_fin + v_drift + v_am
  );
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(integer)
  FROM PUBLIC, anon, authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. Private helper for resolving paid non-VIP Stripe checkout failure alerts
-- ═══════════════════════════════════════════════════════════════════════════
CREATE FUNCTION smarter_private.resolve_paid_stripe_checkout_alert(p_checkout_key text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_clean text := btrim(COALESCE(p_checkout_key, ''));
  v_key text;
  v_id bigint;
BEGIN
  IF v_clean = ''
     OR length(v_clean) > 220
     OR v_clean !~ '^[A-Za-z0-9:_-]+$'
     OR to_regclass('public.operational_alert_events') IS NULL
     OR to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NULL THEN
    RETURN;
  END IF;

  v_key := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        '{"alertname":"StripePaidCheckoutUnconfirmed","checkout":"' || v_clean || '","source":"worldhub.stripe-webhook"}',
        'UTF8'
      )
    ),
    'hex'
  );

  SELECT e.id INTO v_id
    FROM public.operational_alert_events e
   WHERE e.source = 'worldhub.stripe-webhook'
     AND e.event_key = v_key
     AND e.alertname = 'StripePaidCheckoutUnconfirmed'
     AND e.status = 'firing'
   LIMIT 1;

  IF v_id IS NOT NULL THEN
    PERFORM public.fn_record_operational_alert(
      'worldhub.stripe-webhook',
      v_key || ':resolved',
      'StripePaidCheckoutUnconfirmed',
      'resolved',
      'info',
      jsonb_build_object(
        'checkout_key', v_clean,
        'resolves', v_key,
        'resolves_event_ids', jsonb_build_array(v_id),
        'resolved_at', clock_timestamp(),
        'summary', 'Paid Stripe checkout ' || v_clean || ' verified settled in Postgres.',
        'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'
      )
    );
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.resolve_paid_stripe_checkout_alert(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. Late phone-verify / club-join VIP welcome-chip sync & promo award RPCs
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION smarter_private.vip_note_welcome_chips()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_invoice_id text;
BEGIN
  IF NEW.amount = 25
     AND NEW.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
     AND NEW.op_id IN (
       md5('kingfish-signup-bonus:' || NEW.user_id::text)::uuid,
       md5('signup-welcome-back:' || NEW.user_id::text)::uuid
     )
     AND EXISTS (
       SELECT 1 FROM public.vip_signup_promo_awards a
        WHERE a.user_id = NEW.user_id
          AND a.chips_status <> 'granted'
          AND a.amount_paid_cents = 100
          AND a.reversed_at IS NULL
     ) THEN
    PERFORM smarter_private.vip_signup_promo_note_chips(
      NEW.user_id,
      jsonb_build_object(
        'success', true,
        'status', 'granted',
        'amount', NEW.amount,
        'club_id', NEW.club_id,
        'op_id', NEW.op_id,
        'transaction_id', NEW.transaction_id
      )
    );

    SELECT a.stripe_invoice_id INTO v_invoice_id
      FROM public.vip_signup_promo_awards a
     WHERE a.user_id = NEW.user_id
       AND a.diamonds_status = 'granted'
       AND a.chips_status = 'granted'
       AND a.reversed_at IS NULL
     LIMIT 1;

    IF v_invoice_id IS NOT NULL THEN
      PERFORM smarter_private.vip_resolve_paid_invoice_alert(v_invoice_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.vip_note_welcome_chips()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_BONUS_FOR_EVERYONE_20261202
  -- BANKROLL_CHALLENGE_ENROLLMENT_20261202
  -- NEW_PLAYERS_ONLY_20261203
  -- OWNER_REVIEW_20261203
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
  -- PHONE_NOT_EMAIL_20261208: verifying the phone earns the 25 chips; the email is not a condition.
  -- PAID_SIGNUP_ALWAYS_PAYS_CHIPS_20261217: a paid 1 USD VIP signup always gets its 25
  -- promo chips. No older-account phone/device refusal and no shared phone/device
  -- claim: the purchase itself (one first month per card, one award per account,
  -- verified phone, chip-dumping and owner-denial checks) is the gate.
  -- VIP_TRANSIENT_CONCURRENCY_PROPAGATION_20261221: deadlock/serialization/lock-timeout
  -- SQLSTATEs propagate cleanly so the caller retries without false critical alerts.
  -- VIP_LATE_CLAIM_RECEIPT_SYNC_20261221: direct phone-verify / club-join calls lock
  -- profiles FOR NO KEY UPDATE first and synchronize vip_signup_promo_awards + alerts.
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_amount    constant numeric := 25;
  v_kingfish uuid;
  v_kings_lifecycle text;
  v_kings_approval boolean;
  v_profile record;
  v_open boolean;
  v_kf boolean;
  v_human record;
  v_email text;
  v_club uuid;
  v_club_name text;
  v_member record;
  v_active_count integer;
  v_admission jsonb;
  v_prev_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_prev_lifecycle text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
  v_op uuid;
  v_identity jsonb;
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_clean boolean;
  v_auth_created timestamptz;
  v_existing text;
  v_review text;
  v_prior_award record;
  v_vip_inv text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_signup_bonus is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT c.owner_id, COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active'), COALESCE(c.requires_approval, false)
    INTO v_kingfish, v_kings_lifecycle, v_kings_approval
    FROM public.clubs c
   WHERE c.id = v_kings;
  IF NOT FOUND OR v_kingfish IS NULL OR v_kings_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'status', 'club_unavailable', 'amount', 0);
  END IF;

  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before
  -- fn_club_membership_lock and weekly-welcome-history.
  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.email_verified, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT u.created_at INTO v_auth_created FROM auth.users u WHERE u.id = p_user_id;
  v_open := v_auth_created IS NOT NULL;
  v_kf := v_auth_created IS NOT NULL
    AND v_profile.referred_by = v_kingfish
    AND LEAST(v_profile.created_at, v_auth_created) >= v_kf_from
    AND p_user_id <> v_kingfish;
  IF NOT COALESCE(v_open, false) AND NOT COALESCE(v_kf, false) THEN
    RETURN jsonb_build_object('success', false, 'amount', 0, 'status',
      CASE WHEN v_profile.referred_by IS DISTINCT FROM v_kingfish OR p_user_id = v_kingfish
           THEN 'not_signed_up_under_kingfish' ELSE 'signed_up_before_the_law' END);
  END IF;
  IF v_profile.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
  END IF;

  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  PERFORM public.fn_club_invite_emit_joined(j.club_id,p_user_id)
    FROM smarter_private.club_invite_join_notifications j
   WHERE j.member_user_id=p_user_id AND j.state IN ('pending','failed');

  SELECT a.amount, a.club_id, a.op_id, a.transaction_id
    INTO v_prior_award
    FROM public.sp_signup_welcome_back_awards a
   WHERE a.user_id = p_user_id AND a.status = 'awarded'
   LIMIT 1;
  IF FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.vip_signup_promo_awards va
       WHERE va.user_id = p_user_id
         AND va.chips_status <> 'granted'
         AND va.amount_paid_cents = 100
         AND va.reversed_at IS NULL
    ) THEN
      PERFORM smarter_private.vip_signup_promo_note_chips(
        p_user_id,
        jsonb_build_object(
          'success', true,
          'status', 'already_granted',
          'replayed', true,
          'amount', COALESCE(v_prior_award.amount, 25),
          'club_id', v_prior_award.club_id,
          'op_id', v_prior_award.op_id,
          'transaction_id', v_prior_award.transaction_id
        )
      );
      SELECT va.stripe_invoice_id INTO v_vip_inv
        FROM public.vip_signup_promo_awards va
       WHERE va.user_id = p_user_id
         AND va.diamonds_status = 'granted'
         AND va.chips_status = 'granted'
         AND va.reversed_at IS NULL
       LIMIT 1;
      IF v_vip_inv IS NOT NULL THEN
        PERFORM smarter_private.vip_resolve_paid_invoice_alert(v_vip_inv);
      END IF;
    END IF;
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  SELECT h.id, h.created_at INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_review = 'denied' THEN
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
  END IF;

  SELECT a.club_id INTO v_club
    FROM public.club_invite_attributions a
    JOIN public.union_clubs uc ON uc.club_id = a.club_id AND uc.union_id = v_union
    JOIN public.club_members cm ON cm.club_id = a.club_id AND cm.user_id = a.user_id
   WHERE a.user_id = p_user_id AND a.status = 'joined'
     AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
     AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
   ORDER BY a.joined_at DESC NULLS LAST
   LIMIT 1;
  IF v_club IS NULL THEN
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY cm.joined_at DESC NULLS LAST, cm.created_at DESC NULLS LAST
     LIMIT 1;
  END IF;

  IF v_club IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
                WHERE a.user_id = p_user_id AND a.status IN ('signed_up', 'verified')) THEN
      RETURN jsonb_build_object('success', false, 'status', 'waiting_for_club_join', 'amount', 0);
    END IF;
    IF NOT v_open THEN
      RETURN jsonb_build_object('success', false, 'status', 'not_a_member_yet', 'amount', 0);
    END IF;

    SELECT cm.status, COALESCE(cm.membership_lifecycle_status::text, 'active') AS lifecycle_status, cm.role
      INTO v_member
      FROM public.club_members cm
     WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
     FOR UPDATE;
    IF NOT FOUND THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      v_admission := public.fn_ca_commerce_admit('club', v_kings, 'join_member', 'fn_ca_signup_bonus', p_user_id);
      IF NOT COALESCE((v_admission ->> 'allowed')::boolean, true) THEN
        RETURN jsonb_build_object('success', false, 'status', 'commerce_refused', 'error', v_admission ->> 'message', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        INSERT INTO public.club_members
          (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
        VALUES
          (v_kings, p_user_id, 'player',
           CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
           'bronze', 0, 'cold', 0, COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_kingfish))
        ON CONFLICT (club_id, user_id) DO NOTHING;
        IF FOUND THEN
          PERFORM smarter_private.remember_club_referral(v_kings,p_user_id,
            smarter_private.club_placement_referrer(v_kings,p_user_id),public.fn_club_recorded_upline(v_kings,p_user_id));
        END IF;
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    ELSIF v_member.lifecycle_status = 'departed' THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        UPDATE public.club_members cm
           SET membership_lifecycle_status = 'active',
               status = CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
               is_active = true, departed_at = NULL, departed_by = NULL, departure_reason = NULL,
               updated_at = clock_timestamp()
         WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
           AND cm.membership_lifecycle_status = 'departed';
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    END IF;

    PERFORM public.fn_club_invite_emit_joined(v_kings,p_user_id);

    IF NOT EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = v_kings AND cm.user_id = p_user_id AND cm.role <> 'owner'
         AND COALESCE(cm.is_active, true)
         AND COALESCE(cm.status, 'active') IN ('active', 'approved')
         AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
    ) THEN
      RETURN jsonb_build_object('success', false, 'status', 'membership_not_active_player', 'amount', 0);
    END IF;
    v_club := v_kings;
  END IF;

  PERFORM public.fn_club_invite_emit_joined(v_club,p_user_id)
    FROM public.club_members cm
   WHERE cm.club_id=v_club AND cm.user_id=p_user_id
     AND (cm.created_at>now()-interval '1 hour' OR EXISTS (
       SELECT 1 FROM smarter_private.club_invite_join_notifications j
        WHERE j.club_id=v_club AND j.member_user_id=p_user_id AND j.state IN ('pending','failed')));

  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;

  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;

  LOOP
    v_try := v_try + 1;
    BEGIN
      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_amount,
        format('VIP Signup - 25 promo chips from the Midway Union promo fund in %s', COALESCE(v_club_name, 'your club')),
        v_club, v_op
      );
      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Signup Bonus Credit Was Refused')
          USING ERRCODE = 'PPT02';
      END IF;
      v_err := NULL;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 8 THEN
        PERFORM pg_sleep(0.15);
        CONTINUE;
      END IF;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      EXIT;
    END;
  END LOOP;

  IF v_err IS NOT NULL THEN
    INSERT INTO public.sp_signup_welcome_back_awards AS a
      (user_id, signed_up_at, status, amount, union_id, club_id, op_id, email, phone, last_error, failed_at)
    VALUES
      (p_user_id, v_human.created_at, 'failed', v_amount, v_union, v_club, v_op, v_email,
       NULLIF(btrim(v_profile.phone), ''), 'signup bonus: ' || v_err, clock_timestamp())
    ON CONFLICT (user_id) DO UPDATE
      SET status = 'failed',
          last_error = EXCLUDED.last_error,
          failed_at = EXCLUDED.failed_at,
          updated_at = clock_timestamp()
      WHERE a.status <> 'awarded';
    IF EXISTS (
      SELECT 1 FROM public.vip_signup_promo_awards va
       WHERE va.user_id = p_user_id
         AND va.chips_status <> 'granted'
         AND va.amount_paid_cents = 100
         AND va.reversed_at IS NULL
    ) THEN
      PERFORM smarter_private.vip_signup_promo_note_chips(
        p_user_id,
        jsonb_build_object('success', false, 'status', 'disburse_refused', 'error', v_err, 'amount', 0)
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'status', 'disburse_refused', 'error', v_err, 'amount', 0);
  END IF;

  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, email, phone, last_error)
  VALUES
    (p_user_id, v_human.created_at, 'awarded',
     COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
     v_union, v_club, v_op,
     NULLIF(v_payment ->> 'transaction_id', '')::uuid,
     clock_timestamp(), v_email, NULLIF(btrim(v_profile.phone), ''), NULL)
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'awarded',
        amount = EXCLUDED.amount,
        union_id = EXCLUDED.union_id,
        club_id = EXCLUDED.club_id,
        op_id = EXCLUDED.op_id,
        transaction_id = EXCLUDED.transaction_id,
        awarded_at = EXCLUDED.awarded_at,
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        last_error = NULL,
        failed_at = NULL,
        updated_at = clock_timestamp();

  IF NOT COALESCE((v_payment ->> 'replayed')::boolean, false) THEN
    v_clean := COALESCE(NULLIF(v_payment ->> 'recipient_after', '')::numeric, v_amount) <= v_amount
      AND COALESCE((SELECT cm.promo_balance FROM public.club_members cm
                     WHERE cm.club_id = v_club AND cm.user_id = p_user_id), 0) <= 0
      AND NOT EXISTS (
        SELECT 1 FROM public.chip_ledger l
         WHERE l.to_entity_id = p_user_id
           AND l.to_type IN ('player_wallet', 'promo_wallet')
           AND l.amount > 0
           AND COALESCE(l.correlation_id::text, l.metadata ->> 'op_id', '') <> v_op::text
           AND NOT (l.to_type = 'player_wallet'
                    AND smarter_private.bankroll_challenge_earned_credit(l.from_type, l.category)));
    INSERT INTO public.ca_bankroll_challenge_entries
      (user_id, club_id, started_at, time_limit_days, status, ended_reason, ended_detail, ended_at)
    VALUES (p_user_id, v_club, clock_timestamp(), 45,
            CASE WHEN v_clean THEN 'active' ELSE 'ended' END,
            CASE WHEN v_clean THEN NULL ELSE 'transfer' END,
            CASE WHEN v_clean THEN NULL ELSE 'chips_before_signup_bonus' END,
            CASE WHEN v_clean THEN NULL ELSE clock_timestamp() END)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'welcome_back_chips',
      format('25 Free Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      format('Your 25 Free Signup Chips From The Midway Union Are Ready In %s. Turn Them Into 1,000 Within 45 Days To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club')),
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('amount', v_amount, 'club_id', v_club, 'club', v_club_name, 'op_id', v_op,
                         'promotion', CASE WHEN v_open THEN 'open_signup_bonus' ELSE 'kingfish_signup_bonus' END)
    );
    UPDATE public.sp_signup_welcome_back_awards
       SET notification_at = clock_timestamp(), updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    UPDATE public.sp_signup_welcome_back_awards
       SET last_error = 'notification: ' || v_err, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_claimed' ELSE 'granted' END,
    'amount', COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
    'club_id', v_club,
    'club', v_club_name,
    'law', CASE WHEN v_open THEN 'open_signup' ELSE 'kingfish' END,
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_sp_grant_promo_signup_chips(p_user_id uuid, p_device_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_amount numeric := round(public.fn_sp_setting('welcome_back_chips', 25), 2);
  v_amount_txt text := to_char(round(public.fn_sp_setting('welcome_back_chips', 25), 2), 'FM999999990.##');
  v_device text := lower(NULLIF(btrim(COALESCE(p_device_id, '')), ''));
  v_human record;
  v_owner uuid;
  v_requires_approval boolean;
  v_club_name text;
  v_lifecycle text;
  v_member record;
  v_active_count integer;
  v_admission jsonb;
  v_previous_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_previous_lifecycle text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
  v_op uuid;
  v_identity jsonb;
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_email text;
  v_phone text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_grant_promo_signup_chips is service_role only' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'error', 'User ID is required');
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'error', 'Platform maintenance in progress');
  END IF;

  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before
  -- fn_club_membership_lock and weekly-welcome-history.
  PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  PERFORM public.fn_club_invite_emit_joined(j.club_id,p_user_id)
    FROM smarter_private.club_invite_join_notifications j
   WHERE j.member_user_id=p_user_id AND j.state IN ('pending','failed');

  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  SELECT h.id, h.username, h.created_at, h.phone_verified
    INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  IF v_human.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  IF public.fn_sp_player_has_played(p_user_id) OR public.fn_sp_player_has_received_chips(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_active_player', 'amount', 0);
  END IF;

  IF COALESCE((SELECT LEAST(p.created_at, u.created_at)
                 FROM public.profiles p JOIN auth.users u ON u.id = p.id
                WHERE p.id = p_user_id) < '2026-11-23 06:00:00+00'::timestamptz, true) THEN
    RETURN jsonb_build_object('success', false, 'status', 'existing_player', 'amount', 0);
  END IF;

  IF v_device IS NOT NULL
     AND v_device ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    INSERT INTO public.anti_cheat_device_sightings AS s
      (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
    VALUES (p_user_id, v_device, '', 'verify-phone-promo-signup', now(), now(), 1)
    ON CONFLICT (user_id, device_id, ip) DO UPDATE
      SET last_seen = now(),
          hits = s.hits + 1
      WHERE s.last_seen < now() - interval '5 minutes';
  END IF;

  IF (SELECT r.decision FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id) = 'denied' THEN
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
  END IF;
  IF (SELECT r.decision FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id) IS DISTINCT FROM 'approved'
     AND public.fn_ca_signup_bonus_existing_player(p_user_id) IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'existing_player', 'amount', 0);
  END IF;

  SELECT c.owner_id, COALESCE(c.requires_approval, false), c.name,
         COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active')
    INTO v_owner, v_requires_approval, v_club_name, v_lifecycle
    FROM public.clubs c
   WHERE c.id = v_kings;

  IF NOT FOUND OR v_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'status', 'club_unavailable', 'amount', 0);
  END IF;

  SELECT cm.status, COALESCE(cm.membership_lifecycle_status::text, 'active') AS lifecycle_status, cm.role
    INTO v_member
    FROM public.club_members cm
   WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    IF p_user_id IS DISTINCT FROM v_owner THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      v_admission := public.fn_ca_commerce_admit('club', v_kings, 'join_member', 'fn_sp_grant_promo_signup_chips', p_user_id);
      IF NOT COALESCE((v_admission ->> 'allowed')::boolean, true) THEN
        RETURN jsonb_build_object('success', false, 'status', 'commerce_refused', 'error', v_admission ->> 'message', 'amount', 0);
      END IF;
    END IF;

    PERFORM set_config('app.club_membership_source', 'join_club', true);
    BEGIN
      INSERT INTO public.club_members
        (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
      VALUES
        (v_kings, p_user_id,
         CASE WHEN p_user_id = v_owner THEN 'owner' ELSE 'player' END,
         CASE WHEN p_user_id = v_owner OR NOT v_requires_approval THEN 'active' ELSE 'pending' END,
         'bronze', 0, 'cold', 0,
         CASE WHEN p_user_id = v_owner THEN NULL
              ELSE COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_owner) END)
      ON CONFLICT (club_id, user_id) DO NOTHING;
      IF FOUND THEN
        PERFORM smarter_private.remember_club_referral(v_kings,p_user_id,
          smarter_private.club_placement_referrer(v_kings,p_user_id),public.fn_club_recorded_upline(v_kings,p_user_id));
      END IF;
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
      RAISE;
    END;
  ELSIF v_member.lifecycle_status = 'departed' THEN
    IF p_user_id IS DISTINCT FROM v_owner THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
    END IF;
    PERFORM set_config('app.club_membership_source', 'join_club', true);
    PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
    BEGIN
      UPDATE public.club_members cm
         SET membership_lifecycle_status = 'active',
             status = CASE WHEN p_user_id = v_owner OR NOT v_requires_approval THEN 'active' ELSE 'pending' END,
             is_active = true,
             departed_at = NULL,
             departed_by = NULL,
             departure_reason = NULL,
             updated_at = clock_timestamp()
       WHERE cm.club_id = v_kings
         AND cm.user_id = p_user_id
         AND cm.membership_lifecycle_status = 'departed';
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
      PERFORM set_config('app.club_membership_lifecycle_write', v_previous_lifecycle, true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.club_membership_source', v_previous_source, true);
      PERFORM set_config('app.club_membership_lifecycle_write', v_previous_lifecycle, true);
      RAISE;
    END;
  END IF;

  PERFORM public.fn_club_invite_emit_joined(v_kings,p_user_id)
    FROM public.club_members cm
   WHERE cm.club_id=v_kings AND cm.user_id=p_user_id
     AND (cm.created_at>now()-interval '1 hour' OR EXISTS (
       SELECT 1 FROM smarter_private.club_invite_join_notifications j
        WHERE j.club_id=v_kings AND j.member_user_id=p_user_id AND j.state IN ('pending','failed')));

  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = v_kings
       AND cm.user_id = p_user_id
       AND cm.role = 'player'
       AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'membership_not_active_player', 'amount', 0);
  END IF;

  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;

  v_op := md5('signup-welcome-back:' || p_user_id::text)::uuid;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;
  SELECT NULLIF(btrim(p.phone), '') INTO v_phone FROM public.profiles p WHERE p.id = p_user_id;

  LOOP
    v_try := v_try + 1;
    BEGIN
      v_identity := public.fn_ca_signup_promo_claim_identity(p_user_id, v_op);
      IF COALESCE((v_identity ->> 'success')::boolean, false) IS NOT TRUE THEN
        RETURN jsonb_build_object(
          'success', false,
          'status', COALESCE(v_identity ->> 'error_code', 'identity_refused'),
          'error', COALESCE(v_identity ->> 'error', 'Signup Promo Identity Refused'),
          'amount', 0
        );
      END IF;

      v_payment := public.fn_promo_disburse(
        'union',
        v_union,
        'player',
        p_user_id,
        v_amount,
        format('Promotional Signup Bonus - %s free chips from the Midway Union in %s', v_amount_txt, COALESCE(v_club_name, 'KINGS CLUB')),
        v_kings,
        v_op
      );

      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Signup Promo Credit Was Refused')
          USING ERRCODE = 'PPT02';
      END IF;
      v_err := NULL;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 8 THEN
        PERFORM pg_sleep(0.15);
        CONTINUE;
      END IF;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      RETURN jsonb_build_object('success', false, 'status', 'disburse_refused', 'error', v_err, 'amount', 0);
    END;
  END LOOP;

  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, email, phone, last_error)
  VALUES
    (p_user_id, v_human.created_at, 'awarded',
     COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
     v_union, v_kings, v_op,
     NULLIF(v_payment ->> 'transaction_id', '')::uuid,
     clock_timestamp(), v_email, v_phone, NULL)
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'awarded',
        amount = EXCLUDED.amount,
        union_id = EXCLUDED.union_id,
        club_id = EXCLUDED.club_id,
        op_id = EXCLUDED.op_id,
        transaction_id = EXCLUDED.transaction_id,
        awarded_at = EXCLUDED.awarded_at,
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        last_error = NULL,
        failed_at = NULL,
        updated_at = clock_timestamp();

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'welcome_back_chips',
      format('%s Free Chips Added To Your %s Wallet', v_amount_txt, COALESCE(v_club_name, 'KINGS CLUB')),
      format('Your %s promotional free chips from the Midway Union are ready in %s. Sit down and play your first hand.', v_amount_txt, COALESCE(v_club_name, 'KINGS CLUB')),
      '/hub/club-arena/?welcome=chips',
      jsonb_build_object('amount', v_amount, 'club_id', v_kings, 'club', v_club_name, 'op_id', v_op, 'promotion', 'promo_signup_campaign')
    );
    UPDATE public.sp_signup_welcome_back_awards
       SET notification_at = clock_timestamp(), updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    UPDATE public.sp_signup_welcome_back_awards
       SET last_error = 'notification: ' || v_err, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_claimed' ELSE 'granted' END,
    'amount', COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
    'club_id', v_kings,
    'club_code', 25450,
    'club', COALESCE(v_club_name, 'KINGS CLUB'),
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_sp_grant_promo_signup_chips(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_grant_promo_signup_chips(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_award(
  p_user_id uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_amount_paid_cents integer,
  p_paid_at timestamp with time zone
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.vip_signup_promo_awards%ROWTYPE;
  v_mint jsonb;
  v_chips jsonb;
  v_status text;
  v_err text;
  v_state text;
  v_has_profile boolean := false;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_signup_promo_award is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL
     OR COALESCE(p_stripe_subscription_id, '') !~ '^sub_[A-Za-z0-9]+$'
     OR COALESCE(p_stripe_invoice_id, '') !~ '^in_[A-Za-z0-9]+$'
     OR p_amount_paid_cents IS DISTINCT FROM 100
     OR p_paid_at IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_request');
  END IF;

  PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
  v_has_profile := FOUND;
  PERFORM public.fn_club_membership_lock(p_user_id);

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-paid-invoice:' || p_stripe_invoice_id, 0));
  IF EXISTS (SELECT 1 FROM public.financial_alerts f
              WHERE f.source = 'vip_promo_reversal'
                AND NOT f.resolved
                AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'payment_reversed');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.vip_subscriptions s WHERE s.user_id = p_user_id
     AND s.stripe_subscription_id = p_stripe_subscription_id AND s.tier = 'monthly' AND s.status = 'active') THEN
    RETURN jsonb_build_object('success', false, 'status', 'subscription_mismatch');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));
  IF NOT v_has_profile THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-signup-promo:' || p_user_id::text, 0));

  INSERT INTO public.vip_signup_promo_awards
    (user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at)
  VALUES (p_user_id, p_stripe_subscription_id, p_stripe_invoice_id, p_amount_paid_cents, p_paid_at)
  ON CONFLICT DO NOTHING;

  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_already_used');
  END IF;
  IF v_row.stripe_invoice_id <> p_stripe_invoice_id THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_qualified',
      'diamonds_status', v_row.diamonds_status, 'chips_status', v_row.chips_status);
  END IF;

  IF v_row.stripe_subscription_id IS DISTINCT FROM p_stripe_subscription_id
     OR v_row.amount_paid_cents IS DISTINCT FROM p_amount_paid_cents
     OR v_row.paid_at IS DISTINCT FROM p_paid_at OR v_row.reversed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_mismatch');
  END IF;

  IF v_row.diamonds_status <> 'granted' THEN
    BEGIN
      v_mint := public.fn_ca_mint('diamonds', 'player', p_user_id, 500,
        'VIP 1 USD first month signup: 500 Diamonds', 'vip-signup:' || p_user_id::text, 'promotional');
      v_status := CASE WHEN COALESCE((v_mint ->> 'ok')::boolean, false) THEN 'granted'
                       ELSE 'refused' END;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      v_mint := jsonb_build_object('ok', false, 'error', v_err, 'sqlstate', v_state);
      v_status := 'error';
    END;
    UPDATE public.vip_signup_promo_awards
       SET diamonds_status = v_status, diamonds_detail = v_mint, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END IF;

  IF v_status = 'granted' THEN
    UPDATE public.financial_alerts f
       SET resolved = true, resolved_at = clock_timestamp(), resolution = 'The 500 Diamonds were granted.'
     WHERE f.source = 'vip_signup_promo_diamonds' AND NOT f.resolved
       AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;
  ELSIF v_status IS NOT NULL
        AND COALESCE(v_mint ->> 'reason', '') <> 'diamond_issuance_frozen'
        AND NOT public.fn_platform_frozen()
        AND NOT EXISTS (
          SELECT 1 FROM public.financial_alerts f
           WHERE f.source = 'vip_signup_promo_diamonds'
             AND NOT f.resolved
             AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id
        ) THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('critical','vip_signup_promo_diamonds','A paid VIP signup did not receive 500 Diamonds.',
      jsonb_build_object('user_id',p_user_id,'stripe_invoice_id',p_stripe_invoice_id,'status',v_status));
  END IF;

  v_chips := public.fn_sp_vip_signup_promo_claim_chips(p_user_id);

  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id;
  IF v_row.diamonds_status <> 'granted'
     AND (COALESCE(v_row.diamonds_detail ->> 'reason', '') = 'diamond_issuance_frozen' OR public.fn_platform_frozen()) THEN
    RETURN jsonb_build_object(
      'success', false,
      'status', 'frozen',
      'diamonds_status', v_row.diamonds_status,
      'chips_status', v_row.chips_status,
      'diamonds', 0,
      'chips', 0
    );
  END IF;
  RETURN jsonb_build_object(
    'success', true,
    'status', 'qualified',
    'diamonds_status', v_row.diamonds_status,
    'chips_status', v_row.chips_status,
    'diamonds', CASE WHEN v_row.diamonds_status = 'granted' THEN 500 ELSE 0 END,
    'chips', CASE WHEN v_row.chips_status = 'granted'
                  THEN COALESCE(NULLIF(v_row.chips_detail ->> 'amount', '')::numeric, 25) ELSE 0 END
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_sp_vip_signup_promo_award(uuid, text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_award(uuid, text, text, integer, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_sp_vip_renewal_promo_award(
  p_user_id uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_amount_paid_cents integer,
  p_paid_at timestamp with time zone
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_amount constant numeric := 20;
  v_row public.vip_renewal_promo_awards%ROWTYPE;
  v_club uuid;
  v_club_name text;
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_month text;
  v_ref text;
  v_stipend jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_renewal_promo_award is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL
     OR COALESCE(p_stripe_subscription_id, '') !~ '^sub_[A-Za-z0-9]+$'
     OR COALESCE(p_stripe_invoice_id, '') !~ '^in_[A-Za-z0-9]+$'
     OR COALESCE(p_amount_paid_cents, 0) <= 0
     OR p_paid_at IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_request');
  END IF;

  PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-paid-invoice:' || p_stripe_invoice_id, 0));
  IF EXISTS (SELECT 1 FROM public.financial_alerts f
              WHERE f.source = 'vip_promo_reversal'
                AND NOT f.resolved
                AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'payment_reversed');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.vip_subscriptions s
     WHERE s.user_id = p_user_id AND s.stripe_subscription_id = p_stripe_subscription_id
       AND s.status = 'active' AND s.price_usd * 100 = p_amount_paid_cents
       AND ((s.tier = 'monthly' AND p_amount_paid_cents IN (1999, 2000))
         OR (s.tier = 'yearly' AND p_amount_paid_cents IN (19999, 20000)))) THEN
    RETURN jsonb_build_object('success', false, 'status', 'subscription_mismatch');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('vip-renewal-chips:' || p_stripe_invoice_id, 0));

  INSERT INTO public.vip_renewal_promo_awards
    (stripe_invoice_id, user_id, stripe_subscription_id, amount_paid_cents, paid_at, op_id)
  VALUES (p_stripe_invoice_id, p_user_id, p_stripe_subscription_id, p_amount_paid_cents, p_paid_at,
          md5('vip-renewal-chips:' || p_stripe_invoice_id)::uuid)
  ON CONFLICT (stripe_invoice_id) DO NOTHING;

  SELECT * INTO v_row FROM public.vip_renewal_promo_awards a
   WHERE a.stripe_invoice_id = p_stripe_invoice_id FOR UPDATE;
  IF v_row.user_id <> p_user_id OR v_row.stripe_subscription_id <> p_stripe_subscription_id THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_owner_mismatch');
  END IF;
  IF v_row.paid_at IS DISTINCT FROM p_paid_at OR v_row.amount_paid_cents IS DISTINCT FROM p_amount_paid_cents
     OR v_row.reversed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_mismatch');
  END IF;
  IF v_row.status = 'awarded' AND v_row.diamonds = 500 THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_awarded', 'amount', v_row.chips,
                              'diamonds', v_row.diamonds, 'transaction_id', v_row.transaction_id);
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    v_err := 'frozen';
  ELSIF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    v_err := 'chip_dumping_disqualified';
  END IF;

  IF v_err IS DISTINCT FROM 'frozen' AND v_row.diamonds = 0 THEN
    v_month := to_char(p_paid_at AT TIME ZONE 'America/Chicago', 'YYYY-MM');
    v_ref := CASE WHEN p_amount_paid_cents IN (1999,2000)
      THEN 'vip_renewal_' || p_stripe_invoice_id
      ELSE 'vip_stipend_' || p_user_id::text || '_' || v_month END;
    BEGIN
      v_stipend := public.award_diamonds_v2(p_user_id, 'vip_stipend', v_ref, NULL,
        jsonb_build_object('source','vip_renewal','stripe_invoice_id',p_stripe_invoice_id,'month',v_month));
      IF COALESCE(v_stipend ->> 'reason', '') = 'diamond_issuance_frozen' THEN
        v_err := 'frozen';
      ELSIF NOT (SELECT count(*) = 1 AND count(*) FILTER (
           WHERE t.transaction_type = 'vip_stipend' AND t.amount = 500
             AND (p_amount_paid_cents IN (19999,20000)
                  OR t.metadata ->> 'stripe_invoice_id' = p_stripe_invoice_id)) = 1
         FROM public.diamond_transactions t
         WHERE t.user_id = p_user_id AND t.reference_id = v_ref) THEN
        RAISE EXCEPTION 'VIP stipend not verified: %', COALESCE(v_stipend ->> 'reason','unknown');
      ELSE
        UPDATE public.vip_renewal_promo_awards SET diamonds = 500, stipend_reference_id = v_ref
         WHERE stripe_invoice_id = p_stripe_invoice_id;
        v_row.diamonds := 500;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      v_err := 'stipend_error: ' || v_err;
    END;
  END IF;

  IF v_err IS NULL THEN
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY cm.joined_at DESC NULLS LAST, cm.created_at DESC NULLS LAST
     LIMIT 1;
    IF v_club IS NULL THEN
      v_err := 'no_union_club';
    END IF;
  END IF;

  IF v_err IS NULL THEN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
    LOOP
      v_try := v_try + 1;
      BEGIN
        v_payment := public.fn_promo_disburse(
          'union', v_union, 'player', p_user_id, v_amount,
          format('VIP Renewal - 20 promo chips from the Midway Union in %s', COALESCE(v_club_name, 'your club')),
          v_club, v_row.op_id);
        IF NOT COALESCE((v_payment ->> 'success')::boolean, false) THEN
          v_err := 'disburse_refused: ' || COALESCE(v_payment ->> 'error', 'unknown');
        END IF;
        EXIT;
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
        IF v_state = '55P03' AND v_try < 8 THEN
          PERFORM pg_sleep(0.15);
          v_err := NULL;
          CONTINUE;
        END IF;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
        v_err := 'disburse_error: ' || v_err;
        EXIT;
      END;
    END LOOP;
  END IF;

  IF v_err IS NOT NULL THEN
    UPDATE public.vip_renewal_promo_awards
       SET status = CASE WHEN v_err IN ('frozen', 'chip_dumping_disqualified', 'no_union_club')
                         THEN v_err ELSE 'failed' END,
           club_id = v_club, last_error = v_err, updated_at = clock_timestamp()
     WHERE stripe_invoice_id = p_stripe_invoice_id;
    IF v_err <> 'frozen' AND NOT EXISTS (
      SELECT 1 FROM public.financial_alerts f
       WHERE f.source = 'vip_renewal_promo_chips' AND NOT f.resolved
         AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id) THEN
      INSERT INTO public.financial_alerts (severity, source, message, context)
      VALUES ('critical', 'vip_renewal_promo_chips',
              'A paid VIP renewal did not receive its full 500 Diamonds and 20 promo chips.',
              jsonb_build_object('user_id', p_user_id, 'stripe_invoice_id', p_stripe_invoice_id, 'status', v_err));
    END IF;
    RETURN jsonb_build_object('success', false, 'status', v_err, 'amount', 0, 'diamonds', v_row.diamonds);
  END IF;

  UPDATE public.vip_renewal_promo_awards
     SET status = 'awarded', club_id = v_club,
         transaction_id = NULLIF(v_payment ->> 'transaction_id', '')::uuid,
         awarded_at = clock_timestamp(), last_error = NULL, updated_at = clock_timestamp()
   WHERE stripe_invoice_id = p_stripe_invoice_id;
  UPDATE public.financial_alerts f
     SET resolved = true, resolved_at = clock_timestamp(), resolution = 'The 20 promo chips were paid.'
   WHERE f.source = 'vip_renewal_promo_chips' AND NOT f.resolved
     AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'vip_renewal_chips',
      format('20 VIP Promo Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      format('Thanks For Renewing VIP. 20 Promo Chips From The Midway Union Are Ready In %s.', COALESCE(v_club_name, 'Your Club')),
      '/hub/club-arena',
      jsonb_build_object('amount', v_amount, 'club_id', v_club, 'club', v_club_name,
                         'op_id', v_row.op_id, 'stripe_invoice_id', p_stripe_invoice_id));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
  END;

  RETURN jsonb_build_object(
    'success', true, 'diamonds', v_row.diamonds,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_awarded' ELSE 'awarded' END,
    'amount', v_amount, 'club_id', v_club, 'club', v_club_name,
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid, 'op_id', v_row.op_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_sp_vip_renewal_promo_award(uuid, text, text, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_renewal_promo_award(uuid, text, text, integer, timestamptz) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. VIP subscription dispute lifecycle symmetry (charge.dispute.closed:won/lost)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_sp_vip_promo_payment_reversed(
  p_stripe_invoice_id text,
  p_stripe_subscription_id text,
  p_event text,
  p_charge_id text
)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pre_user uuid;
  v_user uuid;
  v_funds_gone boolean := false;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'VIP reversal requires service_role' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(p_stripe_invoice_id, '') !~ '^in_[A-Za-z0-9]+$'
     OR COALESCE(p_stripe_subscription_id, '') !~ '^sub_[A-Za-z0-9]+$'
     OR COALESCE(p_charge_id, '') !~ '^ch_[A-Za-z0-9]+$'
     OR COALESCE(p_event, '') NOT IN (
       'charge.refunded',
       'charge.dispute.created',
       'charge.dispute.funds_withdrawn',
       'charge.dispute.closed',
       'charge.dispute.closed:lost',
       'charge.dispute.closed:won'
     ) THEN
    RAISE EXCEPTION 'Invalid VIP reversal';
  END IF;

  SELECT COALESCE(
    (SELECT a.user_id FROM public.vip_signup_promo_awards a
      WHERE a.stripe_invoice_id = p_stripe_invoice_id AND a.stripe_subscription_id = p_stripe_subscription_id LIMIT 1),
    (SELECT a.user_id FROM public.vip_renewal_promo_awards a
      WHERE a.stripe_invoice_id = p_stripe_invoice_id AND a.stripe_subscription_id = p_stripe_subscription_id LIMIT 1),
    (SELECT s.user_id FROM public.vip_subscriptions s
      WHERE s.stripe_subscription_id = p_stripe_subscription_id LIMIT 1)
  ) INTO v_pre_user;

  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR NO KEY UPDATE;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-paid-invoice:' || p_stripe_invoice_id, 0));
  IF EXISTS (
    SELECT 1 FROM public.vip_paid_invoice_terms t
     WHERE t.stripe_invoice_id = p_stripe_invoice_id
       AND (t.stripe_subscription_id <> p_stripe_subscription_id
         OR (t.charge_id IS NOT NULL AND t.charge_id <> p_charge_id))) THEN
    RAISE EXCEPTION 'Reversal conflicts with original VIP payment';
  END IF;

  SELECT a.user_id INTO v_user FROM public.vip_signup_promo_awards a
   WHERE a.stripe_invoice_id = p_stripe_invoice_id AND a.stripe_subscription_id = p_stripe_subscription_id;
  IF NOT FOUND THEN
    SELECT a.user_id INTO v_user FROM public.vip_renewal_promo_awards a
     WHERE a.stripe_invoice_id = p_stripe_invoice_id AND a.stripe_subscription_id = p_stripe_subscription_id;
  END IF;
  IF NOT FOUND THEN
    SELECT s.user_id INTO v_user FROM public.vip_subscriptions s
     WHERE s.stripe_subscription_id = p_stripe_subscription_id;
  END IF;
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  IF v_user IS DISTINCT FROM v_pre_user THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_user FOR NO KEY UPDATE;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || v_user::text, 0));

  IF p_event = 'charge.dispute.closed:won' THEN
    -- Only clear a dispute hold when no separate refund or funds-withdrawn reversal stands.
    v_funds_gone := EXISTS (
      SELECT 1 FROM public.financial_alerts f
       WHERE f.source = 'vip_promo_reversal'
         AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id
         AND (
           COALESCE(f.context ->> 'event', '') IN ('charge.refunded', 'charge.dispute.funds_withdrawn')
           OR COALESCE(f.context ->> 'latest_event', '') IN ('charge.refunded', 'charge.dispute.funds_withdrawn')
           OR COALESCE((f.context ->> 'funds_withdrawn')::boolean, false)
         )
    );

    IF NOT v_funds_gone THEN
      UPDATE public.vip_signup_promo_awards
         SET reversed_at = NULL,
             updated_at = clock_timestamp()
       WHERE stripe_invoice_id = p_stripe_invoice_id
         AND reversed_at IS NOT NULL;

      UPDATE public.vip_renewal_promo_awards
         SET reversed_at = NULL,
             updated_at = clock_timestamp()
       WHERE stripe_invoice_id = p_stripe_invoice_id
         AND reversed_at IS NOT NULL;

      UPDATE public.financial_alerts f
         SET resolved = true,
             resolved_at = clock_timestamp(),
             resolution = 'Stripe dispute closed won without refund or funds withdrawal.'
       WHERE f.source = 'vip_promo_reversal'
         AND NOT f.resolved
         AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;
    END IF;
    RETURN true;
  END IF;

  UPDATE public.vip_signup_promo_awards
     SET reversed_at = COALESCE(reversed_at, clock_timestamp()),
         updated_at = clock_timestamp()
   WHERE stripe_invoice_id = p_stripe_invoice_id
     AND reversed_at IS NULL;

  UPDATE public.vip_renewal_promo_awards
     SET reversed_at = COALESCE(reversed_at, clock_timestamp()),
         updated_at = clock_timestamp()
   WHERE stripe_invoice_id = p_stripe_invoice_id
     AND reversed_at IS NULL;

  IF EXISTS (
    SELECT 1 FROM public.financial_alerts f
     WHERE f.source = 'vip_promo_reversal'
       AND NOT f.resolved
       AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id
  ) THEN
    UPDATE public.financial_alerts f
       SET context = COALESCE(f.context, '{}'::jsonb) || jsonb_build_object(
             'latest_event', p_event,
             'funds_withdrawn',
             COALESCE((f.context ->> 'funds_withdrawn')::boolean, false)
             OR p_event IN ('charge.refunded', 'charge.dispute.funds_withdrawn')
           )
     WHERE f.source = 'vip_promo_reversal'
       AND NOT f.resolved
       AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;
  ELSE
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES (
      'critical',
      'vip_promo_reversal',
      'A paid VIP invoice was refunded or disputed. Review already delivered benefits.',
      jsonb_build_object(
        'user_id', v_user,
        'stripe_invoice_id', p_stripe_invoice_id,
        'stripe_subscription_id', p_stripe_subscription_id,
        'event', p_event,
        'latest_event', p_event,
        'funds_withdrawn', p_event IN ('charge.refunded', 'charge.dispute.funds_withdrawn'),
        'charge_id', p_charge_id
      )
    );
  END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_sp_vip_promo_payment_reversed(text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_promo_payment_reversed(text, text, text, text) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. Sibling promo payout RPCs: profiles-first lock, 8x 55P03 retry & SQLSTATE propagation
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_claim_kings_club_ad_offer(
  p_user_id uuid,
  p_offer_type text DEFAULT NULL::text,
  p_invite_code text DEFAULT 'ZG9YGMZ'::text,
  p_ad_id text DEFAULT NULL::text,
  p_form_id text DEFAULT NULL::text,
  p_utm_campaign text DEFAULT NULL::text,
  p_offer_source text DEFAULT NULL::text,
  p_device_id text DEFAULT NULL::text,
  p_admin_override boolean DEFAULT false
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_union          constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings          constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_system_actor   constant uuid := '2d1cd6c3-5700-4af9-a271-d4863fdab20d';
  v_offer_in       text := lower(NULLIF(btrim(COALESCE(p_offer_type, '')), ''));
  v_code           text := upper(COALESCE(NULLIF(btrim(COALESCE(p_invite_code, '')), ''), 'ZG9YGMZ'));
  v_device         text := lower(NULLIF(btrim(COALESCE(p_device_id, '')), ''));
  v_offer          public.club_invite_promo_offers%ROWTYPE;
  v_profile        record;
  v_auth_email     text;
  v_canon_email    text;
  v_email_local    text;
  v_email_domain   text;
  v_email_hash     text;
  v_phone_digits   text;
  v_phone_hash     text;
  v_device_hash    text;
  v_club_name      text;
  v_review         text;
  v_risk_level     text;
  v_daily_cap      integer;
  v_today_count    integer;
  v_day_start      timestamptz;
  v_wallet_floor   numeric;
  v_promo_bal      numeric;
  v_ip_claims_24h  integer;
  v_paused_all     numeric;
  v_paused_offer   numeric;
  v_payment        jsonb;
  v_avail          numeric;
  v_after          numeric;
  v_ticket_id      uuid;
  v_tx_id          uuid;
  v_expires_at     timestamptz;
  v_context        jsonb;
  v_setting        text;
  v_prior_tx       record;
  v_clean          boolean;
  v_owner          uuid;
  v_err            text;
  v_state          text;
  v_try            integer := 0;
  v_offer_label    text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_claim_kings_club_ad_offer is service_role only' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  IF v_offer_in IS NOT NULL AND v_offer_in NOT IN ('chips25', 'ticket35') THEN
    v_offer_in := NULL;
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before
  -- fn_club_membership_lock, weekly-welcome-history, and offer rows.
  PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('kings-club-ad-offer:' || p_user_id::text, 0));

  IF v_offer_in IS NOT NULL THEN
    INSERT INTO public.club_invite_promo_offers (
      user_id, club_id, union_id, invite_code, offer_type, amount, status,
      ad_id, form_id, utm_campaign, offer_source
    ) VALUES (
      p_user_id, v_kings, v_union, left(v_code, 24), v_offer_in,
      CASE WHEN v_offer_in = 'chips25' THEN 25.00 ELSE 35.00 END,
      'pending',
      NULLIF(left(btrim(COALESCE(p_ad_id, '')), 64), ''),
      NULLIF(left(btrim(COALESCE(p_form_id, '')), 64), ''),
      NULLIF(left(btrim(COALESCE(p_utm_campaign, '')), 120), ''),
      NULLIF(left(btrim(COALESCE(p_offer_source, '')), 64), '')
    )
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  SELECT * INTO v_offer
    FROM public.club_invite_promo_offers
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'no_offer', 'amount', 0);
  END IF;

  v_offer_label := CASE
    WHEN v_offer.offer_type = 'chips25' THEN '25 Free Bankroll Builder Chips'
    ELSE '35 Free Tournament Ticket (30-Day Expiry)'
  END;

  IF v_offer.status = 'auto_issued' THEN
    RETURN jsonb_build_object(
      'success', true,
      'replayed', true,
      'status', 'already_issued',
      'offer_type', v_offer.offer_type,
      'amount', v_offer.amount,
      'ticket_id', v_offer.ticket_id,
      'transaction_id', v_offer.transaction_id,
      'expires_at', v_offer.expires_at
    );
  END IF;

  IF v_offer.status IN ('declined', 'expired', 'already_claimed') AND NOT p_admin_override THEN
    RETURN jsonb_build_object(
      'success', false,
      'status', v_offer.status,
      'offer_type', v_offer.offer_type,
      'amount', 0
    );
  END IF;

  SELECT p.id, p.username, p.phone, p.phone_verified, p.email_verified, p.is_horse
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;

  IF NOT FOUND OR COALESCE(v_profile.is_horse, false) THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    UPDATE public.club_invite_promo_offers
       SET status = 'declined', hold_reason = 'chip_dumping_disqualified', updated_at = clock_timestamp()
     WHERE id = v_offer.id;
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_review = 'denied' AND NOT p_admin_override THEN
    UPDATE public.club_invite_promo_offers
       SET status = 'declined', hold_reason = 'review_denied', updated_at = clock_timestamp()
     WHERE id = v_offer.id;
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  IF NULLIF(btrim(COALESCE(v_profile.username, '')), '') IS NULL
     OR v_profile.username ~* '^Player[0-9a-f]{8,}$' THEN
    UPDATE public.club_invite_promo_offers
       SET hold_reason = 'waiting_alias', updated_at = clock_timestamp()
     WHERE id = v_offer.id;
    RETURN jsonb_build_object('success', false, 'status', 'waiting_alias', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.club_members cm
     WHERE cm.club_id = v_offer.club_id
       AND cm.user_id = p_user_id
       AND cm.role <> 'owner'
       AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
  ) THEN
    UPDATE public.club_invite_promo_offers
       SET hold_reason = 'waiting_club_join', updated_at = clock_timestamp()
     WHERE id = v_offer.id;
    RETURN jsonb_build_object('success', false, 'status', 'waiting_club_join', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  IF v_profile.phone_verified IS DISTINCT FROM true AND v_profile.email_verified IS DISTINCT FROM true THEN
    UPDATE public.club_invite_promo_offers
       SET hold_reason = 'waiting_phone_and_email', updated_at = clock_timestamp()
     WHERE id = v_offer.id;
    RETURN jsonb_build_object('success', false, 'status', 'waiting_phone_and_email', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;
  IF v_profile.phone_verified IS DISTINCT FROM true THEN
    UPDATE public.club_invite_promo_offers
       SET hold_reason = 'waiting_phone_verification', updated_at = clock_timestamp()
     WHERE id = v_offer.id;
    RETURN jsonb_build_object('success', false, 'status', 'waiting_phone_verification', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;
  IF v_profile.email_verified IS DISTINCT FROM true THEN
    UPDATE public.club_invite_promo_offers
       SET hold_reason = 'waiting_email_verification', updated_at = clock_timestamp()
     WHERE id = v_offer.id;
    RETURN jsonb_build_object('success', false, 'status', 'waiting_email_verification', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  SELECT b.phone_hash INTO v_phone_hash
    FROM public.ca_signup_promo_verified_phones b
   WHERE b.user_id = p_user_id;

  IF v_phone_hash IS NULL THEN
    v_phone_digits := regexp_replace(COALESCE(v_profile.phone, ''), '[^0-9]', '', 'g');
    IF length(v_phone_digits) BETWEEN 10 AND 15 THEN
      v_phone_hash := encode(extensions.digest('signup-phone:' || v_phone_digits, 'sha256'), 'hex');
      INSERT INTO public.ca_signup_promo_verified_phones (user_id, phone_hash)
      VALUES (p_user_id, v_phone_hash)
      ON CONFLICT (user_id) DO NOTHING;
    ELSE
      RETURN jsonb_build_object('success', false, 'status', 'waiting_phone_verification', 'offer_type', v_offer.offer_type, 'amount', 0);
    END IF;
  END IF;

  SELECT lower(btrim(COALESCE(u.email, ''))) INTO v_auth_email
    FROM auth.users u
   WHERE u.id = p_user_id;

  IF v_auth_email <> '' AND position('@' IN v_auth_email) > 1 THEN
    v_email_local := split_part(v_auth_email, '@', 1);
    v_email_domain := split_part(v_auth_email, '@', 2);
    IF v_email_domain IN ('gmail.com', 'googlemail.com') THEN
      v_email_domain := 'gmail.com';
      v_email_local := replace(split_part(v_email_local, '+', 1), '.', '');
    ELSE
      v_email_local := split_part(v_email_local, '+', 1);
    END IF;
    v_canon_email := v_email_local || '@' || v_email_domain;
    v_email_hash := encode(extensions.digest('signup-email:' || v_canon_email, 'sha256'), 'hex');
  END IF;

  IF v_device IS NOT NULL AND v_device ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_device_hash := encode(extensions.digest('signup-device:' || v_device, 'sha256'), 'hex');
  END IF;

  UPDATE public.club_invite_promo_offers
     SET email_sha256 = COALESCE(v_email_hash, email_sha256),
         phone_sha256 = COALESCE(v_phone_hash, phone_sha256),
         updated_at = clock_timestamp()
   WHERE id = v_offer.id;

  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) OR EXISTS (
    SELECT 1 FROM public.club_invite_chip_offers c
     WHERE c.user_id = p_user_id AND c.status = 'claimed'
  ) THEN
    UPDATE public.club_invite_promo_offers
       SET status = 'already_claimed', hold_reason = 'prior_signup_promo_claimed', updated_at = clock_timestamp()
     WHERE id = v_offer.id;
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  IF NOT p_admin_override THEN
    v_paused_all := COALESCE(public.fn_sp_setting('kings_club_ad_offer_paused_all', 0), 0);
    v_paused_offer := COALESCE(
      public.fn_sp_setting(
        CASE WHEN v_offer.offer_type = 'chips25' THEN 'kings_club_ad_offer_paused_chips25' ELSE 'kings_club_ad_offer_paused_ticket35' END,
        0
      ),
      0
    );
    IF v_paused_all >= 1 OR v_paused_offer >= 1 THEN
      UPDATE public.club_invite_promo_offers
         SET status = 'manual_review', hold_reason = 'offer_paused', updated_at = clock_timestamp()
       WHERE id = v_offer.id;
      UPDATE public.club_invite_ticket_queue
         SET offer_type = COALESCE(offer_type, v_offer.offer_type),
             auto_payout_status = 'manual_review',
             notes = COALESCE(NULLIF(notes, ''), 'Paused For Manual Review: Auto-Payout Switch Paused By Operator'),
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id;
      RETURN jsonb_build_object('success', false, 'status', 'manual_review', 'reason', 'offer_paused', 'offer_type', v_offer.offer_type, 'amount', 0);
    END IF;

    IF lower(COALESCE(v_offer.carrier_type, '')) IN ('voip', 'virtual', 'nonfixedvoip') THEN
      UPDATE public.club_invite_promo_offers
         SET status = 'manual_review', hold_reason = 'voip_carrier_review', updated_at = clock_timestamp()
       WHERE id = v_offer.id;
      UPDATE public.club_invite_ticket_queue
         SET offer_type = COALESCE(offer_type, v_offer.offer_type),
             auto_payout_status = 'manual_review',
             notes = COALESCE(NULLIF(notes, ''), 'Paused For Manual Review: VoIP Or Virtual Carrier Detected'),
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id;
      RETURN jsonb_build_object('success', false, 'status', 'manual_review', 'reason', 'voip_carrier_review', 'offer_type', v_offer.offer_type, 'amount', 0);
    END IF;

    IF NULLIF(btrim(COALESCE(v_offer.claim_ip_sha256, '')), '') IS NOT NULL THEN
      SELECT count(*)::integer INTO v_ip_claims_24h
        FROM public.club_invite_promo_offers o_ip
       WHERE o_ip.user_id <> p_user_id
         AND o_ip.status = 'auto_issued'
         AND o_ip.claim_ip_sha256 = v_offer.claim_ip_sha256
         AND o_ip.claimed_at >= clock_timestamp() - interval '24 hours';
      IF v_ip_claims_24h >= 2 THEN
        UPDATE public.club_invite_promo_offers
           SET status = 'manual_review', hold_reason = 'ip_velocity_review', updated_at = clock_timestamp()
         WHERE id = v_offer.id;
        UPDATE public.club_invite_ticket_queue
           SET offer_type = COALESCE(offer_type, v_offer.offer_type),
               auto_payout_status = 'manual_review',
               notes = COALESCE(NULLIF(notes, ''), 'Paused For Manual Review: Multiple Auto-Payouts From Same IP In 24h'),
               updated_at = clock_timestamp()
         WHERE user_id = p_user_id;
        RETURN jsonb_build_object('success', false, 'status', 'manual_review', 'reason', 'ip_velocity_review', 'offer_type', v_offer.offer_type, 'amount', 0);
      END IF;
    END IF;

    SELECT q.risk_level INTO v_risk_level
      FROM public.club_invite_ticket_queue q
     WHERE q.user_id = p_user_id
     ORDER BY q.created_at DESC
     LIMIT 1;

    IF v_risk_level = 'high' THEN
      UPDATE public.club_invite_promo_offers
         SET status = 'manual_review', hold_reason = 'high_risk_review', updated_at = clock_timestamp()
       WHERE id = v_offer.id;
      UPDATE public.club_invite_ticket_queue
         SET offer_type = COALESCE(offer_type, v_offer.offer_type),
             auto_payout_status = 'manual_review',
             notes = COALESCE(NULLIF(notes, ''), 'Paused For Manual Review: High Risk Signals'),
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id;
      RETURN jsonb_build_object('success', false, 'status', 'manual_review', 'reason', 'high_risk_review', 'offer_type', v_offer.offer_type, 'amount', 0);
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.club_invite_promo_offers o2
       WHERE o2.user_id <> p_user_id
         AND o2.status = 'auto_issued'
         AND (
           o2.phone_sha256 = v_phone_hash
           OR (v_email_hash IS NOT NULL AND o2.email_sha256 = v_email_hash)
         )
    ) OR EXISTS (
      SELECT 1 FROM public.ca_signup_promo_identity_claims ic
       WHERE ic.user_id <> p_user_id
         AND (
           (ic.identity_kind = 'phone' AND ic.identity_hash = v_phone_hash)
           OR (v_device_hash IS NOT NULL AND ic.identity_kind = 'device' AND ic.identity_hash = v_device_hash)
         )
    ) THEN
      UPDATE public.club_invite_promo_offers
         SET status = 'manual_review', hold_reason = 'duplicate_identity', updated_at = clock_timestamp()
       WHERE id = v_offer.id;
      UPDATE public.club_invite_ticket_queue
         SET offer_type = COALESCE(offer_type, v_offer.offer_type),
             auto_payout_status = 'manual_review',
             notes = COALESCE(NULLIF(notes, ''), 'Paused For Manual Review: Matching Phone, Email, Or Device Already Claimed Promo'),
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id;
      RETURN jsonb_build_object('success', false, 'status', 'manual_review', 'reason', 'duplicate_identity', 'offer_type', v_offer.offer_type, 'amount', 0);
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('kings-club-ad-offer-daily-cap', 0));
    v_daily_cap := GREATEST(1, COALESCE(public.fn_sp_setting('kings_club_ad_offer_daily_cap', 50), 50)::integer);
    v_day_start := date_trunc('day', clock_timestamp() AT TIME ZONE 'America/Chicago') AT TIME ZONE 'America/Chicago';
    SELECT count(*)::integer INTO v_today_count
      FROM public.club_invite_promo_offers o
     WHERE o.status = 'auto_issued'
       AND o.claimed_at >= v_day_start;

    IF v_today_count >= v_daily_cap THEN
      UPDATE public.club_invite_promo_offers
         SET status = 'manual_review', hold_reason = 'daily_cap_reached', updated_at = clock_timestamp()
       WHERE id = v_offer.id;
      UPDATE public.club_invite_ticket_queue
         SET offer_type = COALESCE(offer_type, v_offer.offer_type),
             auto_payout_status = 'daily_cap_reached',
             notes = COALESCE(NULLIF(notes, ''), format('Daily Auto-Payout Cap Reached (%s/%s Today)', v_today_count, v_daily_cap)),
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id;
      RETURN jsonb_build_object(
        'success', false,
        'status', 'daily_cap_reached',
        'offer_type', v_offer.offer_type,
        'today_count', v_today_count,
        'daily_cap', v_daily_cap,
        'amount', 0
      );
    END IF;

    v_wallet_floor := GREATEST(0, COALESCE(public.fn_sp_setting('kings_club_ad_offer_min_promo_wallet', 5000), 5000));
    SELECT COALESCE(uw.promo_wallet, 0) INTO v_promo_bal
      FROM public.union_wallets uw
     WHERE uw.union_id = v_offer.union_id;
    IF v_promo_bal IS NULL OR (v_promo_bal - v_offer.amount) < v_wallet_floor THEN
      UPDATE public.club_invite_promo_offers
         SET status = 'manual_review',
             hold_reason = 'promo_wallet_floor_reached',
             last_error = format('Midway Union Promo Wallet (%s) At Or Below Reserve Floor (%s)', COALESCE(v_promo_bal, 0), v_wallet_floor),
             updated_at = clock_timestamp()
       WHERE id = v_offer.id;
      UPDATE public.club_invite_ticket_queue
         SET offer_type = COALESCE(offer_type, v_offer.offer_type),
             auto_payout_status = 'manual_review',
             notes = COALESCE(NULLIF(notes, ''), 'Paused For Manual Review: Midway Union Promo Wallet Reserve Floor Reached'),
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id;
      RETURN jsonb_build_object(
        'success', false,
        'status', 'insufficient_promo_balance',
        'reason', 'promo_wallet_floor_reached',
        'offer_type', v_offer.offer_type,
        'amount', 0
      );
    END IF;
  END IF;

  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_offer.club_id;

  LOOP
    v_try := v_try + 1;
    BEGIN
      IF NOT p_admin_override THEN
        INSERT INTO public.ca_signup_promo_identity_claims (identity_kind, identity_hash, user_id, operation_id)
        VALUES ('phone', v_phone_hash, p_user_id, v_offer.op_id)
        ON CONFLICT (identity_kind, identity_hash) DO NOTHING;

        SELECT ic.user_id INTO v_owner
          FROM public.ca_signup_promo_identity_claims ic
         WHERE ic.identity_kind = 'phone' AND ic.identity_hash = v_phone_hash;
        IF v_owner IS DISTINCT FROM p_user_id THEN
          RAISE EXCEPTION 'duplicate_identity' USING ERRCODE = 'PPT01';
        END IF;

        IF v_device_hash IS NOT NULL THEN
          INSERT INTO public.ca_signup_promo_identity_claims (identity_kind, identity_hash, user_id, operation_id)
          VALUES ('device', v_device_hash, p_user_id, v_offer.op_id)
          ON CONFLICT (identity_kind, identity_hash) DO NOTHING;

          SELECT ic.user_id INTO v_owner
            FROM public.ca_signup_promo_identity_claims ic
           WHERE ic.identity_kind = 'device' AND ic.identity_hash = v_device_hash;
          IF v_owner IS DISTINCT FROM p_user_id THEN
            RAISE EXCEPTION 'duplicate_identity' USING ERRCODE = 'PPT01';
          END IF;
        END IF;
      END IF;

      IF v_offer.offer_type = 'chips25' THEN
        v_payment := public.fn_promo_disburse(
          'union',
          v_offer.union_id,
          'player',
          p_user_id,
          v_offer.amount,
          format('Kings Club Ad Offer - 25 Free Bankroll Builder Chips From Midway Union In %s', COALESCE(v_club_name, 'KINGS CLUB')),
          v_offer.club_id,
          v_offer.op_id
        );

        IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
          RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Midway Union Promo Disbursement Refused')
            USING ERRCODE = 'PPT02';
        END IF;

        v_tx_id := NULLIF(v_payment ->> 'transaction_id', '')::uuid;
        v_ticket_id := NULL;
        v_expires_at := NULL;

        IF NOT COALESCE((v_payment ->> 'replayed')::boolean, false) THEN
          v_clean := COALESCE(NULLIF(v_payment ->> 'recipient_after', '')::numeric, v_offer.amount) <= v_offer.amount
            AND COALESCE((SELECT cm.promo_balance FROM public.club_members cm
                           WHERE cm.club_id = v_offer.club_id AND cm.user_id = p_user_id), 0) <= 0;
          INSERT INTO public.ca_bankroll_challenge_entries
            (user_id, club_id, started_at, time_limit_days, status, ended_reason, ended_detail, ended_at)
          VALUES (
            p_user_id, v_offer.club_id, clock_timestamp(), 45,
            CASE WHEN v_clean THEN 'active' ELSE 'ended' END,
            CASE WHEN v_clean THEN NULL ELSE 'transfer' END,
            CASE WHEN v_clean THEN NULL ELSE 'chips_before_ad_offer' END,
            CASE WHEN v_clean THEN NULL ELSE clock_timestamp() END
          )
          ON CONFLICT (user_id) DO NOTHING;
        END IF;
      ELSE
        PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:' || v_offer.club_id::text, 0));
        PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || v_offer.club_id::text, 0));
        PERFORM pg_advisory_xact_lock(hashtextextended('promo-disburse-op:' || v_offer.op_id::text, 0));

        SELECT ct.id, NULLIF(ct.metadata ->> 'ticket_id', '')::uuid AS ticket_id,
               NULLIF(ct.metadata ->> 'expires_at', '')::timestamptz AS expires_at
          INTO v_prior_tx
          FROM public.chip_transactions ct
         WHERE ct.transaction_type IN ('promo_disbursement', 'tournament_ticket_issue')
           AND ct.metadata ->> 'op_id' = v_offer.op_id::text
         LIMIT 1;

        IF FOUND AND v_prior_tx.ticket_id IS NOT NULL THEN
          v_tx_id := v_prior_tx.id;
          v_ticket_id := v_prior_tx.ticket_id;
          v_expires_at := COALESCE(v_prior_tx.expires_at, clock_timestamp() + interval '30 days');
        ELSE
          SELECT COALESCE(uw.promo_wallet, 0)
            INTO v_avail
            FROM public.union_wallets uw
           WHERE uw.union_id = v_offer.union_id
           FOR UPDATE;

          IF v_avail IS NULL THEN
            RAISE EXCEPTION 'Union Wallet Not Found' USING ERRCODE = 'PPT02';
          END IF;
          IF v_avail < v_offer.amount THEN
            RAISE EXCEPTION 'Insufficient Promo Balance' USING ERRCODE = 'PPT03';
          END IF;

          v_ticket_id := gen_random_uuid();
          v_expires_at := clock_timestamp() + interval '30 days';

          SELECT jsonb_object_agg(k, COALESCE(current_setting(k, true), ''))
            INTO v_context
            FROM unnest(ARRAY[
              'app.ledger_category',
              'app.ledger_counterparty',
              'app.ledger_counterparty_entity',
              'app.ledger_counterparty_label',
              'app.ledger_tournament',
              'app.ledger_autoledger_club_id',
              'app.ledger_autoskip_union_wallets'
            ]) settings(k);

          PERFORM set_config('app.ledger_tournament', '', true);
          PERFORM set_config('app.ledger_category', 'ticket_issue', true);
          PERFORM set_config('app.ledger_counterparty', 'escrow', true);
          PERFORM set_config('app.ledger_counterparty_entity', v_ticket_id::text, true);
          PERFORM set_config('app.ledger_counterparty_label', '', true);
          PERFORM set_config('app.ledger_autoledger_club_id', v_offer.club_id::text, true);
          PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

          UPDATE public.union_wallets
             SET promo_wallet = promo_wallet - v_offer.amount,
                 updated_at = now()
           WHERE union_id = v_offer.union_id
             AND COALESCE(promo_wallet, 0) >= v_offer.amount
           RETURNING round(promo_wallet, 2) INTO v_after;

          FOR v_setting IN SELECT jsonb_object_keys(v_context) LOOP
            PERFORM set_config(v_setting, v_context ->> v_setting, true);
          END LOOP;

          IF v_after IS NULL THEN
            RAISE EXCEPTION 'Insufficient Promo Balance' USING ERRCODE = 'PPT03';
          END IF;

          INSERT INTO public.tournament_tickets (
            id, club_id, issued_by, holder_id, value, note, redemption_mode
          ) VALUES (
            v_ticket_id,
            v_offer.club_id,
            v_system_actor,
            p_user_id,
            v_offer.amount,
            format('Kings Club Promo 35 Tournament Ticket (Expires %s)', to_char(v_expires_at AT TIME ZONE 'America/Chicago', 'Mon DD, YYYY')),
            'wallet_chips'
          );

          INSERT INTO public.chip_transactions (
            club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after
          ) VALUES (
            v_offer.club_id,
            v_system_actor,
            p_user_id,
            v_offer.amount,
            'tournament_ticket_issue',
            'Kings Club Ad Offer - 35 Free Tournament Ticket From Midway Union (30-Day Expiry)',
            jsonb_build_object(
              'op_id', v_offer.op_id,
              'funding_source', 'union_promo_wallet',
              'source_kind', 'union',
              'source_id', v_offer.union_id,
              'destination', 'tournament_ticket',
              'ticket_id', v_ticket_id,
              'escrow_entity_id', v_ticket_id,
              'expires_at', v_expires_at,
              'offer_type', 'ticket35',
              'play_through_subject', true,
              'promo_chip_play', true,
              'source_after', v_after
            ),
            NULL
          )
          RETURNING id INTO v_tx_id;

          INSERT INTO public.union_wallet_transactions (
            union_id, club_id, wallet, direction, amount, balance_after, tx_type, notes, created_by
          ) VALUES (
            v_offer.union_id,
            v_offer.club_id,
            'promo_wallet',
            'debit',
            v_offer.amount,
            v_after,
            'promo_ticket_disbursement',
            format('Kings Club Ad Offer - 35 Free Tournament Ticket (%s, 30-Day Expiry)', v_ticket_id),
            NULL
          );
        END IF;
      END IF;
      EXIT;
    EXCEPTION
      WHEN SQLSTATE 'PPT01' THEN
        UPDATE public.club_invite_promo_offers
           SET status = 'manual_review', hold_reason = 'duplicate_identity', updated_at = clock_timestamp()
         WHERE id = v_offer.id;
        RETURN jsonb_build_object('success', false, 'status', 'manual_review', 'reason', 'duplicate_identity', 'offer_type', v_offer.offer_type, 'amount', 0);
      WHEN SQLSTATE 'PPT03' THEN
        UPDATE public.club_invite_promo_offers
           SET status = 'manual_review', hold_reason = 'insufficient_promo_balance', last_error = 'Insufficient Midway Union Promo Wallet Balance', updated_at = clock_timestamp()
         WHERE id = v_offer.id;
        RETURN jsonb_build_object('success', false, 'status', 'insufficient_promo_balance', 'offer_type', v_offer.offer_type, 'amount', 0);
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
        IF v_state = '55P03' AND v_try < 8 THEN
          PERFORM pg_sleep(0.15);
          CONTINUE;
        END IF;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
        UPDATE public.club_invite_promo_offers
           SET last_error = v_err, updated_at = clock_timestamp()
         WHERE id = v_offer.id;
        RETURN jsonb_build_object('success', false, 'status', 'disburse_failed', 'error', v_err, 'offer_type', v_offer.offer_type, 'amount', 0);
    END;
  END LOOP;

  UPDATE public.club_invite_promo_offers
     SET status = 'auto_issued',
         ticket_id = v_ticket_id,
         transaction_id = v_tx_id,
         expires_at = v_expires_at,
         claimed_at = clock_timestamp(),
         hold_reason = NULL,
         last_error = NULL,
         email_code_hash = NULL,
         email_code_expires_at = NULL,
         updated_at = clock_timestamp()
   WHERE id = v_offer.id;

  UPDATE public.club_invite_ticket_queue
     SET offer_type = v_offer.offer_type,
         ticket_status = 'issued',
         ticket_issued_at = clock_timestamp(),
         auto_payout_status = 'auto_issued',
         auto_payout_ticket_id = v_ticket_id,
         auto_payout_transaction_id = v_tx_id,
         auto_payout_expires_at = v_expires_at,
         phone_verified = true,
         club_joined = true,
         notes = format('Auto-Issued From Midway Union Promo Wallet: %s', v_offer_label),
         updated_at = clock_timestamp()
   WHERE user_id = p_user_id;

  IF v_offer.offer_type = 'chips25' THEN
    BEGIN
      PERFORM public.fn_raise_notification(
        p_user_id,
        'welcome_back_chips',
        format('25 Free Chips Added To Your %s Wallet', COALESCE(v_club_name, 'KINGS CLUB')),
        format('Your 25 Free Bankroll Builder Chips From The Midway Union Are Ready In %s. Sit Down And Play!', COALESCE(v_club_name, 'KINGS CLUB')),
        '/hub/club-arena/?welcome=chips',
        jsonb_build_object(
          'amount', v_offer.amount,
          'club_id', v_offer.club_id,
          'club', COALESCE(v_club_name, 'KINGS CLUB'),
          'op_id', v_offer.op_id,
          'promotion', 'kings_club_ad_chips25'
        )
      );
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'replayed', false,
    'status', 'auto_issued',
    'offer_type', v_offer.offer_type,
    'amount', v_offer.amount,
    'club_id', v_offer.club_id,
    'club', COALESCE(v_club_name, 'KINGS CLUB'),
    'ticket_id', v_ticket_id,
    'transaction_id', v_tx_id,
    'expires_at', v_expires_at,
    'op_id', v_offer.op_id,
    'today_count', COALESCE(v_today_count, 0) + 1,
    'daily_cap', COALESCE(v_daily_cap, 50)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_claim_kings_club_ad_offer(uuid, text, text, text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_claim_kings_club_ad_offer(uuid, text, text, text, text, text, text, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_claim_club_invite_chip_offers(p_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cand record;
  v_offer public.club_invite_chip_offers%ROWTYPE;
  v_club_name text;
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer;
  v_claimed jsonb := '[]'::jsonb;
  v_failed jsonb := '[]'::jsonb;
  v_claimed_count integer := 0;
  v_failed_count integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_claim_club_invite_chip_offers is service_role only' USING ERRCODE = '42501';
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object(
      'success', false,
      'status', 'frozen',
      'claimed_count', 0,
      'failed_count', 0
    );
  END IF;

  IF p_user_id IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
  END IF;

  FOR v_cand IN
    SELECT o.id, o.user_id
      FROM public.club_invite_chip_offers o
      INNER JOIN public.club_members cm
        ON cm.club_id = o.club_id
       AND cm.user_id = o.user_id
       AND COALESCE(cm.is_active, true) = true
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     WHERE o.status = 'pending'
       AND (p_user_id IS NULL OR o.user_id = p_user_id)
     ORDER BY o.user_id, o.id
  LOOP
    -- Canonical lock order: acquire profiles FOR NO KEY UPDATE before locking the offer row.
    IF p_user_id IS NULL THEN
      PERFORM 1 FROM public.profiles p WHERE p.id = v_cand.user_id FOR NO KEY UPDATE SKIP LOCKED;
      IF NOT FOUND AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_cand.user_id) THEN
        CONTINUE;
      END IF;
    END IF;

    SELECT * INTO v_offer
      FROM public.club_invite_chip_offers o
     WHERE o.id = v_cand.id
       AND o.status = 'pending'
     FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_try := 0;
    v_err := NULL;
    LOOP
      v_try := v_try + 1;
      BEGIN
        SELECT name INTO v_club_name FROM public.clubs WHERE id = v_offer.club_id;

        v_payment := public.fn_promo_disburse(
          'union',
          v_offer.union_id,
          'player',
          v_offer.user_id,
          v_offer.amount,
          COALESCE(
            v_offer.note,
            format('KINGS CLUB Invite Welcome Bonus - %s free chips for joining %s', to_char(v_offer.amount, 'FM999999990.##'), COALESCE(v_club_name, 'KINGS CLUB'))
          ),
          v_offer.club_id,
          v_offer.op_id
        );

        IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
          RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Promo disbursement refused')
            USING ERRCODE = 'PPT02';
        END IF;

        v_err := NULL;
        EXIT;
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
        IF v_state = '55P03' AND v_try < 8 THEN
          PERFORM pg_sleep(0.15);
          CONTINUE;
        END IF;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
        EXIT;
      END;
    END LOOP;

    IF v_err IS NOT NULL THEN
      UPDATE public.club_invite_chip_offers
         SET last_error = v_err,
             updated_at = clock_timestamp()
       WHERE id = v_offer.id;
      v_failed_count := v_failed_count + 1;
      v_failed := v_failed || jsonb_build_object(
        'user_id', v_offer.user_id,
        'error', v_err
      );
      CONTINUE;
    END IF;

    UPDATE public.club_invite_chip_offers
       SET status = 'claimed',
           claimed_at = clock_timestamp(),
           transaction_id = NULLIF(v_payment ->> 'transaction_id', '')::uuid,
           last_error = NULL,
           updated_at = clock_timestamp()
     WHERE id = v_offer.id;

    BEGIN
      PERFORM public.fn_raise_notification(
        v_offer.user_id,
        'welcome_back_chips',
        format('%s Free Chips Added To Your %s Wallet', to_char(v_offer.amount, 'FM999999990.##'), COALESCE(v_club_name, 'KINGS CLUB')),
        format('Welcome to %s! Your %s free promo chips are ready in your club wallet. Grab a seat and play!', COALESCE(v_club_name, 'KINGS CLUB'), to_char(v_offer.amount, 'FM999999990.##')),
        '/hub/club-arena/?welcome=chips',
        jsonb_build_object(
          'amount', v_offer.amount,
          'club_id', v_offer.club_id,
          'club', COALESCE(v_club_name, 'KINGS CLUB'),
          'op_id', v_offer.op_id,
          'promotion', 'kings_club_invite_25'
        )
      );
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;

    v_claimed_count := v_claimed_count + 1;
    v_claimed := v_claimed || jsonb_build_object(
      'user_id', v_offer.user_id,
      'club_id', v_offer.club_id,
      'amount', v_offer.amount,
      'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'claimed_count', v_claimed_count,
    'failed_count', v_failed_count,
    'claimed', v_claimed,
    'failed', v_failed
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_claim_club_invite_chip_offers(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_claim_club_invite_chip_offers(uuid) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 5. Diamond card purchase & refund: profiles-first lock, DR9 SQLSTATE re-raise & alert resolve
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.settle_diamond_card_purchase_atomic(
  p_purchase_id uuid,
  p_session_id text,
  p_payment_intent_id text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre_user uuid;
  v_purchase public.diamond_purchases%ROWTYPE;
  v_credit jsonb;
  v_redemption jsonb;
  v_intent jsonb;
  v_total integer;
  v_new_balance integer;
  v_kind text;
  v_pkg public.diamond_packages%ROWTYPE;
  v_pkg_found boolean := false;
  v_refuse text;
  v_state text;
BEGIN
  SELECT dp.user_id INTO v_pre_user
    FROM public.diamond_purchases dp
   WHERE dp.id = p_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;

  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR NO KEY UPDATE;
  END IF;

  SELECT * INTO v_purchase FROM public.diamond_purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;

  IF v_purchase.status = 'completed' THEN
    IF v_purchase.stripe_checkout_session_id IS DISTINCT FROM p_session_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('diamond:' || v_purchase.id::text);
    IF p_session_id IS NOT NULL THEN
      PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
    END IF;
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'purchase_id', v_purchase.id,
      'redemption_status', v_purchase.metadata ->> 'redemption_status');
  END IF;

  IF v_purchase.status = 'refunded'
     AND COALESCE((v_purchase.metadata ->> 'refund_before_settlement')::boolean, false) THEN
    IF v_purchase.stripe_checkout_session_id IS NOT NULL
       AND v_purchase.stripe_checkout_session_id IS DISTINCT FROM p_session_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    IF v_purchase.stripe_payment_intent_id IS NOT NULL
       AND v_purchase.stripe_payment_intent_id IS DISTINCT FROM p_payment_intent_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    UPDATE public.diamond_purchases
       SET stripe_checkout_session_id = COALESCE(stripe_checkout_session_id, p_session_id),
           stripe_payment_intent_id = COALESCE(stripe_payment_intent_id, p_payment_intent_id),
           metadata = COALESCE(metadata, '{}'::jsonb)
             || jsonb_build_object('terminal_settlement_acknowledged_at', now()),
           updated_at = now()
     WHERE id = v_purchase.id;
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('diamond:' || v_purchase.id::text);
    IF p_session_id IS NOT NULL THEN
      PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
    END IF;
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'terminal_refund', true,
      'purchase_id', v_purchase.id, 'redemption_status', 'not_requested');
  END IF;
  IF v_purchase.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_pending');
  END IF;

  v_total := COALESCE(v_purchase.diamonds_amount, 0) + COALESCE(v_purchase.bonus_diamonds, 0);

  BEGIN
    IF p_session_id IS NOT NULL AND left(p_session_id, 8) = 'cs_test_' THEN
      PERFORM public.fn_ca_diamond_incident(
        'DR7:test_mode_session_settled', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'session_id', p_session_id,
          'package_name', v_purchase.package_name, 'price_usd', v_purchase.price_usd,
          'note', 'Stripe test-mode session credited real diamonds. Log-only by Dan risk rule 12.'));
      IF public.fn_ca_diamond_rule_mode('DR7:test_mode_session_settled') = 'refuse' THEN
        v_refuse := 'DR20:test_mode_session';
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
  END;

  BEGIN
    SELECT * INTO v_pkg FROM public.diamond_packages
     WHERE package_key = lower(COALESCE(v_purchase.package_name, ''))
        OR lower(display_name) = lower(COALESCE(v_purchase.package_name, ''))
     ORDER BY sort LIMIT 1;
    v_pkg_found := FOUND;

    IF NOT v_pkg_found THEN
      IF public.fn_ca_diamond_rule_mode('DR8:purchase_price_disagrees_with_package') = 'refuse' THEN
        v_refuse := COALESCE(v_refuse, 'DR8:purchase_price_disagrees_with_package');
      END IF;
      PERFORM public.fn_ca_diamond_incident(
        'DR8:purchase_price_disagrees_with_package', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'reason', 'unknown_package',
          'package_name', v_purchase.package_name,
          'row', jsonb_build_object('diamonds', v_purchase.diamonds_amount,
            'bonus', v_purchase.bonus_diamonds, 'price_usd', v_purchase.price_usd)));
    ELSIF COALESCE(v_purchase.diamonds_amount, -1) <> v_pkg.diamonds
       OR COALESCE(v_purchase.bonus_diamonds, -1) <> v_pkg.bonus_diamonds
       OR COALESCE(v_purchase.price_usd, -1) <> v_pkg.price_usd THEN
      IF public.fn_ca_diamond_rule_mode('DR8:purchase_price_disagrees_with_package') = 'refuse' THEN
        v_refuse := COALESCE(v_refuse, 'DR8:purchase_price_disagrees_with_package');
      END IF;
      PERFORM public.fn_ca_diamond_incident(
        'DR8:purchase_price_disagrees_with_package', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'reason', 'value_mismatch',
          'package_key', v_pkg.package_key,
          'row', jsonb_build_object('diamonds', v_purchase.diamonds_amount,
            'bonus', v_purchase.bonus_diamonds, 'price_usd', v_purchase.price_usd),
          'package', jsonb_build_object('diamonds', v_pkg.diamonds,
            'bonus', v_pkg.bonus_diamonds, 'price_usd', v_pkg.price_usd)));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
  END;

  IF v_refuse IS NOT NULL THEN
    UPDATE public.diamond_purchases
       SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
             'settlement_refused_at', now(), 'settlement_refused_by', v_refuse,
             'settlement_refused_session', p_session_id,
             'settlement_refused_payment_intent', p_payment_intent_id),
           updated_at = now()
     WHERE id = v_purchase.id;
    RETURN jsonb_build_object('success', false, 'error', 'settlement_refused', 'refused_by', v_refuse,
      'purchase_id', v_purchase.id, 'diamonds', v_total);
  END IF;

  v_credit := public.add_diamonds_to_balance(v_purchase.user_id, v_total, 'purchase',
    'Purchased ' || COALESCE(v_purchase.package_name, 'Diamond package') || ' (' || v_total || ' diamonds)',
    v_purchase.id::text);
  IF COALESCE((v_credit ->> 'success')::boolean, false) IS NOT TRUE
     AND COALESCE((v_credit ->> 'duplicate')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'diamond_credit_failed:%', COALESCE(v_credit ->> 'error', 'unknown');
  END IF;

  -- DR9: propagate transient concurrency/cancellation SQLSTATEs so the outer
  -- transaction retries atomically instead of committing without a sub-ledger lot row.
  BEGIN
    INSERT INTO public.diamond_purchase_lots (user_id, purchase_id, issued, settled_at)
    VALUES (v_purchase.user_id, v_purchase.id, v_total, now())
    ON CONFLICT (purchase_id) DO NOTHING;

    UPDATE public.diamond_transactions
       SET counterparty = 'purchase_clearing', issuance_class = 'purchased'
     WHERE reference_id = v_purchase.id::text
       AND user_id = v_purchase.user_id
       AND counterparty IS NULL;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    BEGIN
      PERFORM public.fn_ca_diamond_incident(
        'DR9:purchase_lot_write_failed', 'critical', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'sqlstate', v_state, 'message', SQLERRM));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END;

  v_intent := COALESCE(v_purchase.metadata -> 'redemption_intent', '{}'::jsonb);
  v_kind := v_intent ->> 'kind';
  IF v_kind = 'club_shop' THEN
    v_redemption := public.fn_purchase_club_shop_item_diamonds(
      (v_intent ->> 'club_id')::uuid, v_purchase.user_id, (v_intent ->> 'item_id')::uuid,
      'card-redemption:' || v_purchase.id::text);
  ELSIF v_kind = 'vip_daily' THEN
    v_redemption := public.purchase_vip_with_diamonds_atomic_v2(
      v_purchase.user_id, 150, 1, 'daily', 'card-redemption:' || v_purchase.id::text,
      'VIP Daily Pass (Card Funded)');
  ELSE
    v_redemption := jsonb_build_object('success', true, 'skipped', true);
  END IF;

  SELECT COALESCE(diamonds, 0) INTO v_new_balance FROM public.profiles WHERE id = v_purchase.user_id;
  UPDATE public.diamond_purchases
     SET status = 'completed', stripe_checkout_session_id = p_session_id,
         stripe_payment_intent_id = p_payment_intent_id, completed_at = now(),
         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'redemption_status', CASE WHEN v_kind IS NULL THEN 'not_requested'
             WHEN COALESCE((v_redemption ->> 'success')::boolean, false) THEN 'completed'
             ELSE 'needs_review' END,
           'redemption_error', CASE WHEN COALESCE((v_redemption ->> 'success')::boolean, false)
             THEN NULL ELSE v_redemption ->> 'error' END,
           'redemption_result', v_redemption, 'settled_at', now())
   WHERE id = v_purchase.id;

  PERFORM smarter_private.resolve_paid_stripe_checkout_alert('diamond:' || v_purchase.id::text);
  IF p_session_id IS NOT NULL THEN
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
  END IF;

  RETURN jsonb_build_object('success', true, 'duplicate', false, 'purchase_id', v_purchase.id,
    'new_balance', v_new_balance,
    'redemption_status', CASE WHEN v_kind IS NULL THEN 'not_requested'
      WHEN COALESCE((v_redemption ->> 'success')::boolean, false) THEN 'completed'
      ELSE 'needs_review' END,
    'redemption', v_redemption);
END;
$function$;
REVOKE ALL ON FUNCTION public.settle_diamond_card_purchase_atomic(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_diamond_card_purchase_atomic(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_diamond_purchase_refund(
  p_purchase_id uuid,
  p_charge_amount_cents integer,
  p_refunded_amount_cents integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre_user uuid;
  v_purchase public.diamond_purchases%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_total integer;
  v_cumulative integer;
  v_target integer;
  v_delta integer;
  v_full boolean;
  v_intent jsonb;
  v_redemption jsonb;
  v_unwind jsonb;
  v_wallet jsonb;
  v_unwind_state text := 'not_requested';
  v_balance integer;
  v_daily_cost integer := 150;
  v_available integer;
  v_applied integer := 0;
  v_shortfall integer := 0;
  v_state text;
BEGIN
  IF p_charge_amount_cents IS NULL OR p_charge_amount_cents <= 0
     OR p_refunded_amount_cents IS NULL OR p_refunded_amount_cents < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_refund_amount');
  END IF;

  SELECT dp.user_id INTO v_pre_user
    FROM public.diamond_purchases dp
   WHERE dp.id = p_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;
  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR NO KEY UPDATE;
  END IF;

  SELECT * INTO v_purchase FROM public.diamond_purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;
  v_cumulative := GREATEST(COALESCE(v_purchase.refunded_amount_cents, 0),
    LEAST(p_charge_amount_cents, p_refunded_amount_cents));
  v_full := v_cumulative >= p_charge_amount_cents;

  IF v_purchase.status = 'refunded'
     AND COALESCE((v_purchase.metadata ->> 'refund_before_settlement')::boolean, false) THEN
    UPDATE public.diamond_purchases SET refunded_amount_cents = v_cumulative, updated_at = now()
     WHERE id = v_purchase.id;
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'fully_refunded', true,
      'terminal_refund', true, 'refunded_diamonds', 0,
      'new_balance', (SELECT COALESCE(diamonds, diamond_balance, 0) FROM public.profiles WHERE id = v_purchase.user_id));
  END IF;
  IF v_purchase.status = 'pending' THEN
    IF NOT v_full THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_pending');
    END IF;
    UPDATE public.diamond_purchases
       SET status = 'refunded', refunded_amount_cents = v_cumulative, refunded_diamonds = 0,
           refunded_at = COALESCE(refunded_at, now()),
           metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('refund_before_settlement', true),
           updated_at = now()
     WHERE id = v_purchase.id;
    RETURN jsonb_build_object('success', true, 'fully_refunded', true, 'terminal_refund', true,
      'refunded_diamonds', 0,
      'new_balance', (SELECT COALESCE(diamonds, diamond_balance, 0) FROM public.profiles WHERE id = v_purchase.user_id));
  END IF;
  IF v_purchase.status NOT IN ('completed', 'refunded') THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_settled');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_purchase.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;
  v_total := COALESCE(v_purchase.diamonds_amount, 0) + COALESCE(v_purchase.bonus_diamonds, 0);
  v_target := GREATEST(COALESCE(v_purchase.refunded_diamonds, 0),
    LEAST(v_total, round(v_total::numeric * v_cumulative / p_charge_amount_cents)::integer));
  v_delta := GREATEST(0, v_target - COALESCE(v_purchase.refunded_diamonds, 0));
  v_intent := COALESCE(v_purchase.metadata -> 'redemption_intent', '{}'::jsonb);
  v_redemption := COALESCE(v_purchase.metadata -> 'redemption_result', '{}'::jsonb);
  IF v_full AND COALESCE(v_purchase.metadata ->> 'redemption_status', '') = 'completed'
     AND COALESCE(v_purchase.metadata ->> 'redemption_refund_status', '') NOT IN ('revoked', 'debt_recorded') THEN
    IF v_intent ->> 'kind' = 'club_shop' AND v_redemption ? 'purchase_id' THEN
      v_unwind := public.fn_refund_shop_purchase((v_intent ->> 'club_id')::uuid,
        (v_redemption ->> 'purchase_id')::uuid, v_purchase.user_id,
        'Card-funded Club Shop purchase reversed by Stripe refund');
      v_unwind_state := CASE WHEN COALESCE((v_unwind ->> 'success')::boolean, false) THEN 'revoked' ELSE 'debt_recorded' END;
    ELSIF v_intent ->> 'kind' = 'vip_daily' THEN
      IF v_profile.vip_tier = 'daily' AND v_profile.vip_expires_at IS NOT NULL
         AND v_redemption ? 'expires_at'
         AND abs(extract(epoch FROM (v_profile.vip_expires_at - (v_redemption ->> 'expires_at')::timestamptz))) < 2 THEN
        UPDATE public.profiles SET vip_expires_at = GREATEST(now(), vip_expires_at - interval '1 day'),
          is_vip = (vip_expires_at - interval '1 day') > now(), updated_at = now()
         WHERE id = v_purchase.user_id;
        PERFORM public.fn_ca_authorize_funded_return('vip_card',v_purchase.id,'diamonds',v_purchase.user_id,v_daily_cost,'card-redemption-refund:'||v_purchase.id::text);
        v_wallet := public.add_diamonds_to_balance(v_purchase.user_id, v_daily_cost, 'refund',
          'Reversed card-funded VIP Daily Pass', 'card-redemption-refund:' || v_purchase.id::text);
        IF COALESCE((v_wallet ->> 'success')::boolean, false) IS NOT TRUE
           AND COALESCE((v_wallet ->> 'duplicate')::boolean, false) IS NOT TRUE THEN
          RAISE EXCEPTION 'daily_redemption_refund_failed:%', COALESCE(v_wallet ->> 'error', 'unknown');
        END IF;
        v_unwind_state := 'revoked';
      ELSE
        v_unwind_state := 'debt_recorded';
      END IF;
    END IF;
  END IF;

  IF v_delta > 0 THEN
    SELECT COALESCE(diamonds, diamond_balance, 0) INTO v_available FROM public.profiles WHERE id = v_purchase.user_id;
    v_available := GREATEST(COALESCE(v_available, 0), 0);
    v_applied := LEAST(v_delta, v_available);
    v_shortfall := v_delta - v_applied;

    IF v_applied > 0 THEN
      UPDATE public.profiles
         SET diamonds = COALESCE(diamonds, diamond_balance, 0) - v_applied,
             diamond_balance = COALESCE(diamonds, diamond_balance, 0) - v_applied, updated_at = now()
       WHERE id = v_purchase.user_id RETURNING diamonds INTO v_balance;
    ELSE
      v_balance := v_available;
    END IF;

    IF v_shortfall > 0 THEN
      INSERT INTO public.diamond_debts (user_id, purchase_id, amount, reason)
      VALUES (v_purchase.user_id, v_purchase.id, v_shortfall, 'chargeback_exceeds_balance');
      BEGIN
        PERFORM public.fn_ca_diamond_incident('DR1:chargeback_exceeds_balance', 'critical', v_purchase.user_id, v_shortfall,
          'fn_diamond_purchase_refund',
          jsonb_build_object('purchase_id', v_purchase.id, 'reversal_owed', v_delta, 'balance_applied', v_applied,
                             'debt_booked', v_shortfall, 'balance_after', v_balance));
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
    END IF;

    INSERT INTO public.diamond_transactions(user_id,type,amount,balance_after,description,
      reference_id,transaction_type,source,metadata,counterparty,issuance_class)
    VALUES (v_purchase.user_id,'refund',-v_applied,v_balance,'Stripe refund',
      'diamond-refund:' || v_purchase.id::text || ':' || v_target,'refund','stripe',
      jsonb_build_object('purchase_id',v_purchase.id,'chargeback_debt',v_shortfall > 0,
        'reversal_owed',v_delta,'balance_applied',v_applied,'debt_booked',v_shortfall),
      'purchase_clearing','refund');

    -- DR9: propagate transient concurrency/cancellation SQLSTATEs before catching sub-ledger write errors.
    BEGIN
      UPDATE public.diamond_purchase_lots
         SET refunded = LEAST(issued - consumed, GREATEST(refunded, v_target))
       WHERE purchase_id = v_purchase.id;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      BEGIN
        PERFORM public.fn_ca_diamond_incident('DR9:purchase_lot_write_failed', 'critical', v_purchase.user_id, v_target,
          'fn_diamond_purchase_refund',
          jsonb_build_object('purchase_id', v_purchase.id, 'sqlstate', v_state, 'sqlerrm', SQLERRM, 'target', v_target));
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
    END;
  ELSE
    SELECT COALESCE(diamonds, diamond_balance, 0) INTO v_balance FROM public.profiles WHERE id = v_purchase.user_id;
  END IF;
  UPDATE public.diamond_purchases
     SET refunded_amount_cents = v_cumulative, refunded_diamonds = v_target,
         refunded_at = CASE WHEN v_full THEN COALESCE(refunded_at,now()) ELSE refunded_at END,
         status = CASE WHEN v_full THEN 'refunded' ELSE status END,
         metadata = COALESCE(metadata,'{}'::jsonb) || jsonb_build_object(
           'redemption_refund_status',v_unwind_state,'refund_balance_after',v_balance,
           'chargeback_debt',v_shortfall > 0,'chargeback_debt_amount',v_shortfall,
           'refunded_diamonds',v_target), updated_at=now()
   WHERE id=v_purchase.id;
  RETURN jsonb_build_object('success',true,'fully_refunded',v_full,'refunded_diamonds',v_target,
    'new_balance',v_balance,'redemption_refund_status',v_unwind_state,
    'chargeback_debt',v_shortfall > 0,'chargeback_debt_amount',v_shortfall,'balance_applied',v_applied);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_diamond_purchase_refund(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_purchase_refund(uuid, integer, integer) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 6. VIP gifts, lifetime VIP & merchandise: canonical profiles-first lock & alert resolve
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.redeem_vip_gift_atomic(p_user uuid, p_gift uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_recipient uuid;
  g public.vip_gifts%ROWTYPE;
  p public.profiles%ROWTYPE;
  v_expiry timestamptz;
  v_tier text;
BEGIN
  IF p_user IS NULL OR p_gift IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'gift_not_found');
  END IF;

  SELECT vg.recipient_id INTO v_recipient
    FROM public.vip_gifts vg
   WHERE vg.id = p_gift;
  IF NOT FOUND OR v_recipient IS DISTINCT FROM p_user THEN
    RETURN jsonb_build_object('success', false, 'error', 'gift_not_found');
  END IF;

  -- Canonical per-user lock order: lock public.profiles FOR UPDATE before vip_gifts
  -- and before reading vip_subscription_checkout_claims / vip_subscriptions.
  SELECT * INTO p FROM public.profiles WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;

  SELECT * INTO g FROM public.vip_gifts WHERE id = p_gift FOR UPDATE;
  IF NOT FOUND OR g.recipient_id IS DISTINCT FROM p_user THEN
    RETURN jsonb_build_object('success', false, 'error', 'gift_not_found');
  END IF;
  IF g.status = 'redeemed' THEN
    RETURN jsonb_build_object('success', true, 'duplicate', true);
  END IF;
  IF g.status <> 'available' THEN
    RETURN jsonb_build_object('success', false, 'error', 'gift_not_available');
  END IF;
  IF p.vip_tier = 'lifetime' THEN
    RETURN jsonb_build_object('success', false, 'error', 'already_lifetime');
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.vip_subscription_checkout_claims
        WHERE user_id = p_user AND (state = 'admitting' OR expires_at > now())
     )
     OR EXISTS (
       SELECT 1 FROM public.vip_subscriptions
        WHERE user_id = p_user
          AND status IN ('active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused')
          AND stripe_subscription_id IS NOT NULL
          AND left(stripe_subscription_id, 8) <> 'diamond_'
     ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'manage_card_subscription_first');
  END IF;

  v_tier := CASE
    WHEN g.plan = 'monthly' AND p.vip_tier = 'yearly' AND p.vip_expires_at > now() THEN 'yearly'
    ELSE g.plan
  END;
  v_expiry := CASE
    WHEN g.plan = 'lifetime' THEN NULL
    ELSE greatest(now(), COALESCE(p.vip_expires_at, now()))
         + make_interval(days => CASE WHEN g.plan = 'monthly' THEN 30 ELSE 365 END)
  END;

  UPDATE public.vip_gifts
     SET status = 'redeemed',
         redeemed_at = now(),
         previous_entitlement = jsonb_build_object('is_vip', p.is_vip, 'tier', p.vip_tier, 'expires_at', p.vip_expires_at),
         granted_entitlement = jsonb_build_object('tier', v_tier, 'expires_at', v_expiry)
   WHERE id = g.id;

  UPDATE public.profiles
     SET is_vip = true,
         vip_tier = v_tier,
         vip_expires_at = v_expiry,
         vip_gift_id = g.id,
         updated_at = now()
   WHERE id = p_user;

  RETURN jsonb_build_object('success', true, 'tier', v_tier, 'expiresAt', v_expiry);
END
$function$;
REVOKE ALL ON FUNCTION public.redeem_vip_gift_atomic(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_vip_gift_atomic(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.settle_vip_gift_atomic(
  p_gift uuid,
  p_session text,
  p_intent text,
  p_amount integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  g public.vip_gifts%ROWTYPE;
BEGIN
  SELECT * INTO g FROM public.vip_gifts WHERE id = p_gift FOR UPDATE;
  IF NOT FOUND
     OR g.method <> 'card'
     OR g.amount IS DISTINCT FROM p_amount
     OR COALESCE(p_session, '') = ''
     OR COALESCE(p_intent, '') = ''
     OR (g.session_id IS NOT NULL AND g.session_id <> p_session)
     OR (g.payment_intent_id IS NOT NULL AND g.payment_intent_id <> p_intent) THEN
    RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
  END IF;
  UPDATE public.vip_gifts SET session_id = p_session, payment_intent_id = p_intent WHERE id = g.id;
  IF g.status <> 'pending' THEN
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('vip_gift:' || g.id::text);
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session);
    RETURN jsonb_build_object('success', true, 'duplicate', true);
  END IF;
  UPDATE public.vip_gifts SET status = 'available', delivered_at = now() WHERE id = g.id;
  INSERT INTO public.notifications(user_id, actor_id, type, title, message, link, action_url, data)
  VALUES (
    g.recipient_id,
    g.sender_id,
    'vip_gift',
    'You Received A VIP Gift',
    'A Friend Sent You ' || initcap(g.plan) || ' VIP. Open Your Gift Card To Redeem It.',
    '/hub/vip-membership#gifts',
    '/hub/vip-membership#gifts',
    jsonb_build_object('gift_id', g.id)
  );
  PERFORM smarter_private.resolve_paid_stripe_checkout_alert('vip_gift:' || g.id::text);
  PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session);
  RETURN jsonb_build_object('success', true);
END
$function$;
REVOKE ALL ON FUNCTION public.settle_vip_gift_atomic(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_vip_gift_atomic(uuid, text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.settle_paid_merch_order_atomic(
  p_order_id uuid,
  p_session_id text,
  p_payment_intent_id text,
  p_shipping_address jsonb,
  p_metadata jsonb
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_order public.merchandise_orders%ROWTYPE;
  v_stock_lines jsonb;
  v_reservation jsonb := jsonb_build_object('success', true);
  v_stock_taken boolean := true;
  v_mode text;
  v_status text;
  v_metadata jsonb;
BEGIN
  IF p_session_id IS NULL OR btrim(p_session_id) = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_session');
  END IF;

  SELECT * INTO v_order
    FROM public.merchandise_orders
   WHERE id = p_order_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'order_not_found');
  END IF;
  IF v_order.payment_method = 'diamonds' THEN
    RETURN jsonb_build_object('success', false, 'error', 'wrong_payment_method');
  END IF;

  IF v_order.status <> 'pending' THEN
    IF v_order.stripe_checkout_session_id = p_session_id THEN
      PERFORM smarter_private.resolve_paid_stripe_checkout_alert('merchandise:' || v_order.id::text);
      PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
      RETURN jsonb_build_object(
        'success', true,
        'duplicate', true,
        'order_id', v_order.id,
        'status', v_order.status,
        'stock_taken', COALESCE((v_order.metadata ->> 'stock_reserved')::boolean, false),
        'metadata', v_order.metadata
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', COALESCE(line ->> 'id', line ->> 'catalogId'),
    'variant_id', COALESCE(line ->> 'variantId', line ->> 'variant_id'),
    'qty', LEAST(GREATEST(COALESCE((line ->> 'quantity')::integer, 1), 1), 10)
  )), '[]'::jsonb)
    INTO v_stock_lines
    FROM jsonb_array_elements(COALESCE(v_order.items, '[]'::jsonb)) line
   WHERE COALESCE((line ->> 'madeToOrder')::boolean, false) IS NOT TRUE;

  IF jsonb_array_length(v_stock_lines) > 0 THEN
    v_reservation := public.reserve_merch_order(v_stock_lines);
    v_stock_taken := COALESCE((v_reservation ->> 'success')::boolean, false);
  END IF;

  v_mode := CASE WHEN COALESCE(p_metadata ->> 'fulfillment_mode', '') = 'automatic'
    THEN 'automatic' ELSE 'manual' END;
  v_status := CASE WHEN v_stock_taken AND v_mode = 'automatic' THEN 'processing' ELSE 'paid' END;
  v_metadata := COALESCE(v_order.metadata, '{}'::jsonb)
    || COALESCE(p_metadata, '{}'::jsonb)
    || jsonb_build_object(
      'stock_reserved', v_stock_taken,
      'settled_at', now()
    );
  IF NOT v_stock_taken THEN
    v_metadata := v_metadata || jsonb_build_object(
      'needs_review', true,
      'reason', 'stock_unavailable_at_payment',
      'fulfillment_status', 'blocked',
      'stock_error', v_reservation ->> 'error',
      'flagged_at', now()
    );
  END IF;

  UPDATE public.merchandise_orders
     SET status = v_status,
         stripe_checkout_session_id = p_session_id,
         stripe_payment_intent_id = p_payment_intent_id,
         shipping_address = COALESCE(p_shipping_address, shipping_address),
         metadata = v_metadata,
         updated_at = now()
   WHERE id = v_order.id
   RETURNING * INTO v_order;

  PERFORM smarter_private.resolve_paid_stripe_checkout_alert('merchandise:' || v_order.id::text);
  PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);

  RETURN jsonb_build_object(
    'success', true,
    'duplicate', false,
    'order_id', v_order.id,
    'status', v_order.status,
    'stock_taken', v_stock_taken,
    'metadata', v_order.metadata
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.settle_paid_merch_order_atomic(uuid, text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_paid_merch_order_atomic(uuid, text, text, jsonb, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.settle_vip_lifetime_card_purchase_atomic(
  p_purchase_id uuid,
  p_session_id text,
  p_payment_intent_id text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pre_user uuid;
  v_purchase public.vip_lifetime_purchases%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF p_purchase_id IS NULL OR COALESCE(btrim(p_session_id), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_arguments');
  END IF;

  SELECT lp.user_id INTO v_pre_user
    FROM public.vip_lifetime_purchases lp
   WHERE lp.id = p_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;

  -- Canonical per-user lock order: lock public.profiles FOR UPDATE before vip_lifetime_purchases.
  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR UPDATE;
  END IF;

  SELECT * INTO v_purchase
    FROM public.vip_lifetime_purchases
   WHERE id = p_purchase_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;
  IF v_purchase.price_usd NOT IN (499.00, 500.00) OR v_purchase.price_usd IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'price_mismatch');
  END IF;

  IF v_purchase.status = 'completed' THEN
    IF v_purchase.stripe_checkout_session_id IS DISTINCT FROM p_session_id
       OR (
         v_purchase.stripe_payment_intent_id IS NOT NULL
         AND p_payment_intent_id IS NOT NULL
         AND v_purchase.stripe_payment_intent_id IS DISTINCT FROM p_payment_intent_id
       ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('vip_lifetime:' || v_purchase.id::text);
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
    RETURN jsonb_build_object(
      'success', true,
      'duplicate', true,
      'purchase_id', v_purchase.id,
      'tier', 'lifetime'
    );
  END IF;
  IF v_purchase.status = 'refunded' THEN
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('vip_lifetime:' || v_purchase.id::text);
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
    RETURN jsonb_build_object(
      'success', true,
      'duplicate', true,
      'terminal_refund', true,
      'purchase_id', v_purchase.id
    );
  END IF;
  IF v_purchase.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_pending');
  END IF;
  IF v_purchase.stripe_checkout_session_id IS NOT NULL
     AND v_purchase.stripe_checkout_session_id IS DISTINCT FROM p_session_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
  END IF;

  SELECT * INTO v_profile
    FROM public.profiles
   WHERE id = v_purchase.user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;

  UPDATE public.vip_lifetime_purchases
     SET previous_is_vip = COALESCE(previous_is_vip, v_profile.is_vip),
         previous_vip_tier = CASE
           WHEN previous_is_vip IS NULL THEN v_profile.vip_tier
           ELSE previous_vip_tier
         END,
         previous_vip_expires_at = CASE
           WHEN previous_is_vip IS NULL THEN v_profile.vip_expires_at
           ELSE previous_vip_expires_at
         END,
         status = 'completed',
         stripe_checkout_session_id = p_session_id,
         stripe_payment_intent_id = COALESCE(p_payment_intent_id, stripe_payment_intent_id),
         completed_at = COALESCE(completed_at, v_now),
         entitlement_acquired_at = COALESCE(entitlement_acquired_at, v_now),
         updated_at = v_now
   WHERE id = p_purchase_id;

  UPDATE public.profiles
     SET is_vip = true,
         vip_tier = 'lifetime',
         vip_expires_at = NULL,
         vip_lifetime_card_purchase_id = p_purchase_id,
         updated_at = v_now
   WHERE id = v_purchase.user_id;

  PERFORM smarter_private.resolve_paid_stripe_checkout_alert('vip_lifetime:' || v_purchase.id::text);
  PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);

  RETURN jsonb_build_object(
    'success', true,
    'duplicate', false,
    'purchase_id', v_purchase.id,
    'user_id', v_purchase.user_id,
    'tier', 'lifetime',
    'previous_tier', v_profile.vip_tier
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.settle_vip_lifetime_card_purchase_atomic(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_vip_lifetime_card_purchase_atomic(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.reconcile_vip_lifetime_card_reversal_atomic(
  p_purchase_id uuid,
  p_charge_amount_cents integer,
  p_refunded_amount_cents integer DEFAULT 0,
  p_event text DEFAULT 'refund'::text,
  p_dispute_id text DEFAULT NULL::text,
  p_dispute_amount_cents integer DEFAULT NULL::integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pre_user uuid;
  v_purchase public.vip_lifetime_purchases%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_event text := lower(btrim(COALESCE(p_event, '')));
  v_effective_refund integer;
  v_dispute_amount integer := COALESCE(p_dispute_amount_cents, 0);
  v_full_reversal boolean := false;
  v_should_restore boolean := false;
  v_should_regrant boolean := false;
  v_now timestamptz := now();
BEGIN
  IF p_purchase_id IS NULL
     OR (p_charge_amount_cents IS NULL OR p_charge_amount_cents NOT IN (49900, 50000))
     OR p_refunded_amount_cents IS NULL
     OR p_refunded_amount_cents < 0
     OR p_refunded_amount_cents > p_charge_amount_cents
     OR v_event NOT IN (
       'refund', 'dispute_created', 'dispute_funds_withdrawn',
       'dispute_closed_won', 'dispute_closed_lost'
     )
     OR (v_event <> 'refund' AND COALESCE(btrim(p_dispute_id), '') = '')
     OR (p_dispute_amount_cents IS NOT NULL AND (
       p_dispute_amount_cents < 0 OR p_dispute_amount_cents > p_charge_amount_cents
     ))
  THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_arguments');
  END IF;

  SELECT lp.user_id INTO v_pre_user
    FROM public.vip_lifetime_purchases lp
   WHERE lp.id = p_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;

  -- Canonical per-user lock order: lock public.profiles FOR UPDATE before vip_lifetime_purchases.
  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR UPDATE;
  END IF;

  SELECT * INTO v_purchase
    FROM public.vip_lifetime_purchases
   WHERE id = p_purchase_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;
  IF v_purchase.price_usd NOT IN (499.00, 500.00) OR v_purchase.price_usd IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'price_mismatch');
  END IF;
  IF p_charge_amount_cents IS DISTINCT FROM round(v_purchase.price_usd * 100)::integer THEN
    RETURN jsonb_build_object('success', false, 'error', 'price_mismatch');
  END IF;
  IF v_purchase.status NOT IN ('completed', 'refunded') THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_settled');
  END IF;
  IF v_purchase.dispute_id IS NOT NULL
     AND p_dispute_id IS NOT NULL
     AND v_purchase.dispute_id IS DISTINCT FROM p_dispute_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'dispute_conflict');
  END IF;

  SELECT * INTO v_profile
    FROM public.profiles
   WHERE id = v_purchase.user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;

  v_effective_refund := GREATEST(
    COALESCE(v_purchase.refunded_amount_cents, 0),
    p_refunded_amount_cents
  );
  v_full_reversal := v_effective_refund >= p_charge_amount_cents
    OR (
      v_event IN ('dispute_funds_withdrawn', 'dispute_closed_lost')
      AND v_dispute_amount >= p_charge_amount_cents
    );
  v_should_restore := v_full_reversal
    AND v_profile.vip_lifetime_card_purchase_id = p_purchase_id;

  IF v_event = 'dispute_closed_won' THEN
    v_should_regrant := v_purchase.reversal_reason = 'dispute'
      AND v_effective_refund < p_charge_amount_cents
      AND v_profile.vip_lifetime_card_purchase_id IS NULL
      AND v_profile.is_vip IS NOT DISTINCT FROM COALESCE(v_purchase.previous_is_vip, false)
      AND v_profile.vip_tier IS NOT DISTINCT FROM v_purchase.previous_vip_tier
      AND v_profile.vip_expires_at IS NOT DISTINCT FROM v_purchase.previous_vip_expires_at;

    UPDATE public.vip_lifetime_purchases
       SET status = CASE WHEN v_should_regrant THEN 'completed' ELSE status END,
           dispute_id = p_dispute_id,
           dispute_status = 'won',
           reversal_reason = CASE
             WHEN v_should_regrant THEN NULL
             ELSE reversal_reason
           END,
           reversed_at = CASE
             WHEN v_should_regrant THEN NULL
             ELSE reversed_at
           END,
           updated_at = v_now
     WHERE id = p_purchase_id;

    IF v_should_regrant
       AND (
         v_profile.vip_tier IS DISTINCT FROM 'lifetime'
         OR COALESCE(v_profile.is_vip, false) IS NOT TRUE
       ) THEN
      UPDATE public.profiles
         SET is_vip = true,
             vip_tier = 'lifetime',
             vip_expires_at = NULL,
             vip_lifetime_card_purchase_id = p_purchase_id,
             updated_at = v_now
       WHERE id = v_purchase.user_id;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'purchase_id', p_purchase_id,
      'event', v_event,
      'restored', v_should_regrant,
      'duplicate', v_purchase.dispute_status = 'won',
      'refund_preserved', v_effective_refund >= p_charge_amount_cents
    );
  END IF;

  IF v_should_restore THEN
    UPDATE public.profiles
       SET is_vip = COALESCE(v_purchase.previous_is_vip, false),
           vip_tier = v_purchase.previous_vip_tier,
           vip_expires_at = v_purchase.previous_vip_expires_at,
           vip_lifetime_card_purchase_id = NULL,
           updated_at = v_now
     WHERE id = v_purchase.user_id;
  END IF;

  UPDATE public.vip_lifetime_purchases
     SET refunded_amount_cents = v_effective_refund,
         status = CASE WHEN v_full_reversal THEN 'refunded' ELSE status END,
         dispute_id = COALESCE(p_dispute_id, dispute_id),
         dispute_status = CASE v_event
           WHEN 'dispute_created' THEN 'open'
           WHEN 'dispute_funds_withdrawn' THEN 'funds_withdrawn'
           WHEN 'dispute_closed_lost' THEN 'lost'
           ELSE dispute_status
         END,
         reversal_reason = CASE
           WHEN v_full_reversal AND v_event = 'refund' THEN 'refund'
           WHEN v_full_reversal THEN 'dispute'
           ELSE reversal_reason
         END,
         reversed_at = CASE WHEN v_full_reversal THEN COALESCE(reversed_at, v_now) ELSE reversed_at END,
         updated_at = v_now
   WHERE id = p_purchase_id;

  RETURN jsonb_build_object(
    'success', true,
    'purchase_id', p_purchase_id,
    'event', v_event,
    'refunded_amount_cents', v_effective_refund,
    'full_reversal', v_full_reversal,
    'profile_restored', v_should_restore
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.reconcile_vip_lifetime_card_reversal_atomic(uuid, integer, integer, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_vip_lifetime_card_reversal_atomic(uuid, integer, integer, text, text, integer) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 7. Mobile IAP fn_iap_settle_event: FOR UPDATE lease, profiles lock & Stripe card fence
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_iap_settle_event(p_event jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_event_id   text := p_event ->> 'id';
  v_type       text := upper(COALESCE(p_event ->> 'type', ''));
  v_user_id    uuid;
  v_product_id text := p_event ->> 'product_id';
  v_txn        text := COALESCE(p_event ->> 'transaction_id', p_event ->> 'id');
  v_orig_txn   text := COALESCE(p_event ->> 'original_transaction_id', p_event ->> 'transaction_id', p_event ->> 'id');
  v_store      text := p_event ->> 'store';
  v_env        text := upper(COALESCE(p_event ->> 'environment', 'PRODUCTION'));
  v_price      numeric;
  v_expires    timestamptz;
  v_period_start timestamptz;
  v_evt        public.iap_events%ROWTYPE;
  v_product    public.iap_products%ROWTYPE;
  v_pkg        public.diamond_packages%ROWTYPE;
  v_purchase_id uuid;
  v_settle     jsonb;
  v_result     jsonb;
  v_profile    record;
  v_tier       text;
  v_effective_tier text;
  v_existing_ms bigint;
  v_new_ms     bigint;
  v_rank_existing int;
  v_rank_new   int;
  v_inserted   integer := 0;
  v_has_active_stripe_sub boolean := false;
  v_state      text;
BEGIN
  IF COALESCE(auth.role(), current_user) NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'fn_iap_settle_event: service role only (caller %)', COALESCE(auth.role(), current_user)
      USING ERRCODE = '42501';
  END IF;
  IF v_event_id IS NULL OR v_event_id = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'missing_event_id');
  END IF;

  INSERT INTO public.iap_events (
    event_id, event_type, app_user_id, product_id, transaction_id,
    original_transaction_id, store, environment, raw, locked_at
  )
  VALUES (
    v_event_id,
    v_type,
    CASE WHEN (p_event ->> 'app_user_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN (p_event ->> 'app_user_id')::uuid END,
    v_product_id,
    v_txn,
    v_orig_txn,
    v_store,
    v_env,
    p_event,
    now()
  )
  ON CONFLICT (event_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT * INTO v_evt
    FROM public.iap_events
   WHERE event_id = v_event_id
   FOR UPDATE;

  IF v_inserted = 0 THEN
    IF v_evt.processed_at IS NOT NULL THEN
      RETURN COALESCE(v_evt.result, jsonb_build_object('success', true)) || jsonb_build_object('duplicate', true);
    END IF;
    IF v_evt.locked_at IS NOT NULL AND v_evt.locked_at >= now() - interval '300 seconds' THEN
      RETURN jsonb_build_object('success', true, 'duplicate', true, 'pending', true);
    END IF;
    UPDATE public.iap_events
       SET locked_at = now()
     WHERE event_id = v_event_id;
  END IF;

  v_user_id := v_evt.app_user_id;

  IF v_type IN ('TEST', 'TRANSFER', 'SUBSCRIBER_ALIAS', 'SUBSCRIPTION_PAUSED', 'SUBSCRIPTION_EXTENDED', 'TEMPORARY_ENTITLEMENT_GRANT') THEN
    v_result := jsonb_build_object('success', true, 'ignored', true, 'reason', 'no_settlement_for_type', 'type', v_type);
    UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
    RETURN v_result;
  END IF;
  IF v_user_id IS NULL THEN
    v_result := jsonb_build_object('success', false, 'error', 'unknown_user', 'app_user_id', p_event ->> 'app_user_id');
    UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
    RETURN v_result;
  END IF;
  SELECT * INTO v_product FROM public.iap_products WHERE product_id = v_product_id;
  IF NOT FOUND THEN
    v_result := jsonb_build_object('success', false, 'error', 'unknown_product', 'product_id', v_product_id);
    UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
    BEGIN
      PERFORM public.fn_ca_diamond_incident('IAP:unknown_product', 'critical', v_user_id, 0,
        'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'product_id', v_product_id, 'type', v_type));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN v_result;
  END IF;

  -- Canonical per-user lock order: lock public.profiles FOR UPDATE first across
  -- both consumable Diamond and auto-renewing VIP settlements.
  SELECT id, vip_tier, vip_expires_at, is_vip
    INTO v_profile
    FROM public.profiles
   WHERE id = v_user_id
   FOR UPDATE;

  v_price := COALESCE(NULLIF(p_event ->> 'price', '')::numeric, v_product.price_usd);
  IF v_env <> 'PRODUCTION' THEN
    BEGIN
      PERFORM public.fn_ca_diamond_incident('IAP:sandbox_event_settled', 'warning', v_user_id, v_price::bigint,
        'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'environment', v_env,
          'product_id', v_product_id, 'type', v_type, 'store', v_store,
          'note', 'Store sandbox event settled into live balances. Log-only, as DR7 is for Stripe test mode.'));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END IF;

  -- ═══════════════════════ DIAMONDS (consumable) ═══════════════════════
  IF v_product.kind = 'diamonds' THEN
    IF v_profile.id IS NULL THEN
      v_result := jsonb_build_object('success', false, 'error', 'profile_not_found');
      UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
      RETURN v_result;
    END IF;
    IF v_type IN ('NON_RENEWING_PURCHASE', 'INITIAL_PURCHASE') THEN
      SELECT * INTO v_pkg FROM public.diamond_packages WHERE package_key = v_product.package_key;
      SELECT id INTO v_purchase_id FROM public.diamond_purchases
       WHERE metadata ->> 'iap_transaction_id' = v_txn;
      IF v_purchase_id IS NULL THEN
        INSERT INTO public.diamond_purchases (user_id, package_name, diamonds_amount, bonus_diamonds,
                                              price_usd, status, metadata)
        VALUES (v_user_id, v_pkg.display_name, v_pkg.diamonds, v_pkg.bonus_diamonds, v_pkg.price_usd, 'pending',
                jsonb_build_object('provider', 'iap', 'iap_transaction_id', v_txn,
                  'iap_original_transaction_id', v_orig_txn, 'iap_store', v_store,
                  'iap_environment', v_env, 'iap_product_id', v_product_id, 'iap_event_id', v_event_id,
                  'store_price', v_price))
        RETURNING id INTO v_purchase_id;
      END IF;
      v_settle := public.settle_diamond_card_purchase_atomic(v_purchase_id, 'iap:' || v_txn, 'iap:' || v_orig_txn);
      v_result := jsonb_build_object('success', COALESCE((v_settle ->> 'success')::boolean, false),
                                     'kind', 'diamonds', 'purchase_id', v_purchase_id, 'settlement', v_settle);
    ELSIF v_type IN ('CANCELLATION', 'REFUND', 'REFUND_REVERSED') THEN
      SELECT id INTO v_purchase_id FROM public.diamond_purchases WHERE metadata ->> 'iap_transaction_id' = v_txn;
      BEGIN
        PERFORM public.fn_ca_diamond_incident('IAP:diamond_refund_received', 'warning', v_user_id, v_price::bigint,
          'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'type', v_type,
            'purchase_id', v_purchase_id, 'transaction_id', v_txn, 'store', v_store,
            'note', 'Store refunded a diamond purchase. Diamonds are not clawed back (10.9 rule 3). Review by hand.'));
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
      IF v_purchase_id IS NOT NULL THEN
        UPDATE public.diamond_purchases
           SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('iap_refund_event_id', v_event_id,
                 'iap_refund_type', v_type, 'iap_refund_at', now()),
               updated_at = now()
         WHERE id = v_purchase_id;
      END IF;
      v_result := jsonb_build_object('success', true, 'kind', 'diamonds', 'refund_noted', true, 'purchase_id', v_purchase_id);
    ELSE
      v_result := jsonb_build_object('success', true, 'ignored', true, 'kind', 'diamonds', 'reason', 'no_settlement_for_type', 'type', v_type);
    END IF;
  -- ═══════════════════════ VIP (auto-renewing) ═══════════════════════
  ELSE
    IF v_profile.id IS NULL THEN
      v_result := jsonb_build_object('success', false, 'error', 'profile_not_found');
      UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
      RETURN v_result;
    END IF;

    v_tier := v_product.vip_tier;
    v_expires := CASE WHEN (p_event ->> 'expiration_at_ms') ~ '^[0-9]+$'
                      THEN to_timestamp((p_event ->> 'expiration_at_ms')::bigint / 1000.0) END;
    v_period_start := CASE WHEN (p_event ->> 'purchased_at_ms') ~ '^[0-9]+$'
                           THEN to_timestamp((p_event ->> 'purchased_at_ms')::bigint / 1000.0) ELSE now() END;

    -- Active Stripe card subscription fence: never overwrite a live sub_... row in vip_subscriptions.
    v_has_active_stripe_sub := EXISTS (
      SELECT 1
        FROM public.vip_subscriptions s
       WHERE s.user_id = v_user_id
         AND s.status IN ('active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused')
         AND s.stripe_subscription_id IS NOT NULL
         AND left(s.stripe_subscription_id, 8) <> 'diamond_'
         AND left(s.stripe_subscription_id, 4) <> 'iap:'
    );

    IF v_type IN ('INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'PRODUCT_CHANGE', 'NON_RENEWING_PURCHASE') THEN
      IF v_expires IS NULL THEN
        v_expires := v_period_start + CASE WHEN v_tier = 'yearly' THEN interval '1 year' ELSE interval '1 month' END;
      END IF;
      v_existing_ms := CASE WHEN v_profile.vip_expires_at IS NULL THEN 0
                            ELSE (extract(epoch FROM v_profile.vip_expires_at) * 1000)::bigint END;
      v_new_ms := (extract(epoch FROM v_expires) * 1000)::bigint;
      v_rank_existing := CASE v_profile.vip_tier WHEN 'daily' THEN 1 WHEN 'monthly' THEN 2
                              WHEN 'annual' THEN 3 WHEN 'yearly' THEN 3 WHEN 'lifetime' THEN 4 ELSE 0 END;
      v_rank_new := CASE v_tier WHEN 'monthly' THEN 2 WHEN 'yearly' THEN 3 ELSE 0 END;
      IF v_profile.vip_tier = 'lifetime' THEN
        v_effective_tier := 'lifetime';
        UPDATE public.profiles SET is_vip = true, updated_at = now() WHERE id = v_user_id;
      ELSIF v_existing_ms > v_new_ms AND v_rank_existing > v_rank_new THEN
        v_effective_tier := v_profile.vip_tier;
        UPDATE public.profiles SET is_vip = true, updated_at = now() WHERE id = v_user_id;
      ELSIF v_existing_ms > v_new_ms AND v_has_active_stripe_sub THEN
        v_effective_tier := COALESCE(v_profile.vip_tier, v_tier);
        UPDATE public.profiles SET is_vip = true, updated_at = now() WHERE id = v_user_id;
      ELSE
        v_effective_tier := v_tier;
        UPDATE public.profiles
           SET is_vip = true,
               vip_tier = v_tier,
               vip_expires_at = GREATEST(COALESCE(v_profile.vip_expires_at, v_expires), v_expires),
               updated_at = now()
         WHERE id = v_user_id;
      END IF;

      IF v_has_active_stripe_sub THEN
        BEGIN
          PERFORM public.fn_ca_diamond_incident('IAP:active_stripe_subscription_preserved', 'warning', v_user_id, v_price::bigint,
            'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'transaction_id', v_txn,
              'original_transaction_id', v_orig_txn, 'store', v_store, 'tier', v_tier, 'expires_at', v_expires,
              'note', 'Member has an active Stripe card subscription in vip_subscriptions; preserved sub_... row and applied IAP coverage on profiles.'));
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
          IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
            RAISE;
          END IF;
        END;
      ELSE
        INSERT INTO public.vip_subscriptions (user_id, stripe_subscription_id, plan, tier, status, price_usd,
                                              current_period_start, current_period_end, cancel_at_period_end, updated_at)
        VALUES (v_user_id, 'iap:' || v_orig_txn, v_tier, v_tier, 'active', v_price,
                v_period_start, v_expires, false, now())
        ON CONFLICT (user_id) DO UPDATE
          SET stripe_subscription_id = EXCLUDED.stripe_subscription_id, plan = EXCLUDED.plan, tier = EXCLUDED.tier,
              status = 'active', price_usd = EXCLUDED.price_usd,
              current_period_start = EXCLUDED.current_period_start, current_period_end = EXCLUDED.current_period_end,
              cancel_at_period_end = false, canceled_at = NULL, updated_at = now();
      END IF;

      v_result := jsonb_build_object(
        'success', true,
        'kind', 'vip',
        'tier', v_effective_tier,
        'expires_at', v_expires,
        'stripe_subscription_preserved', v_has_active_stripe_sub
      );
    ELSIF v_type = 'CANCELLATION' THEN
      UPDATE public.vip_subscriptions
         SET cancel_at_period_end = true, canceled_at = now(),
             cancel_reason = COALESCE(p_event ->> 'cancel_reason', cancel_reason), updated_at = now()
       WHERE user_id = v_user_id AND stripe_subscription_id = 'iap:' || v_orig_txn;
      v_result := jsonb_build_object('success', true, 'kind', 'vip', 'cancel_at_period_end', true);
    ELSIF v_type IN ('EXPIRATION') THEN
      UPDATE public.vip_subscriptions
         SET status = 'canceled', canceled_at = COALESCE(canceled_at, now()), updated_at = now()
       WHERE user_id = v_user_id AND stripe_subscription_id = 'iap:' || v_orig_txn;
      IF v_profile.vip_tier IS DISTINCT FROM 'lifetime'
         AND NOT v_has_active_stripe_sub
         AND (v_profile.vip_expires_at IS NULL OR v_profile.vip_expires_at <= now()) THEN
        UPDATE public.profiles SET is_vip = false, updated_at = now() WHERE id = v_user_id;
        v_result := jsonb_build_object('success', true, 'kind', 'vip', 'expired', true, 'is_vip', false);
      ELSE
        v_result := jsonb_build_object('success', true, 'kind', 'vip', 'expired', true, 'is_vip', true,
                                       'reason', 'other_coverage_still_active');
      END IF;
    ELSIF v_type = 'BILLING_ISSUE' THEN
      UPDATE public.vip_subscriptions SET status = 'past_due', updated_at = now()
       WHERE user_id = v_user_id AND stripe_subscription_id = 'iap:' || v_orig_txn;
      v_result := jsonb_build_object('success', true, 'kind', 'vip', 'past_due', true);
    ELSE
      v_result := jsonb_build_object('success', true, 'ignored', true, 'kind', 'vip', 'reason', 'no_settlement_for_type', 'type', v_type);
    END IF;
  END IF;
  UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_iap_settle_event(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_iap_settle_event(jsonb) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 8. expire_lapsed_vip(): deterministic ORDER BY p.id FOR NO KEY UPDATE SKIP LOCKED
--    + active public.vip_subscriptions exclusion guard
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.expire_lapsed_vip()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer := 0;
BEGIN
  WITH candidates AS (
    SELECT p.id
      FROM public.profiles p
     WHERE p.is_vip = true
       AND p.vip_expires_at IS NOT NULL
       AND p.vip_expires_at < now()
       AND COALESCE(p.vip_tier, '') <> 'lifetime'
       AND NOT EXISTS (
         SELECT 1
           FROM public.vip_subscriptions s
          WHERE s.user_id = p.id
            AND s.status IN ('active', 'trialing')
            AND s.current_period_end > now()
       )
     ORDER BY p.id
     FOR NO KEY UPDATE OF p SKIP LOCKED
  )
  UPDATE public.profiles target
     SET is_vip     = false,
         vip_tier   = NULL,
         updated_at = now()
    FROM candidates c
   WHERE target.id = c.id;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;
REVOKE ALL ON FUNCTION public.expire_lapsed_vip() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_lapsed_vip() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 9. Register StripePaidCheckoutUnconfirmed & Stripe dispute classes
-- ═══════════════════════════════════════════════════════════════════════════
DO $classes$
BEGIN
  IF to_regclass('smarter_private.reliability_alert_classes') IS NOT NULL THEN
    INSERT INTO smarter_private.reliability_alert_classes
      (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
       default_severity, escalate_immediately, is_incident, note)
    SELECT 150, 'worldhub.stripe-webhook', 'StripePaidCheckoutUnconfirmed', '%', 'money_integrity',
           'critical', false, true,
           'World Hub paid non-VIP Stripe checkout settlement verification; resolves automatically via resolve_paid_stripe_checkout_alert / resolvePaidStripeCheckoutAlerts'
     WHERE NOT EXISTS (
       SELECT 1 FROM smarter_private.reliability_alert_classes c
        WHERE c.source_pattern = 'worldhub.stripe-webhook'
          AND c.alertname_pattern = 'StripePaidCheckoutUnconfirmed'
          AND c.severity_pattern = '%'
     );
  END IF;
END
$classes$;

DO $post$
DECLARE
  v_helper regprocedure := 'smarter_private.resolve_paid_stripe_checkout_alert(text)'::regprocedure;
  f record;
BEGIN
  IF has_function_privilege('service_role', v_helper, 'EXECUTE')
     OR has_function_privilege('authenticated', v_helper, 'EXECUTE')
     OR has_function_privilege('anon', v_helper, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply verification failed: private helper resolve_paid_stripe_checkout_alert exposed';
  END IF;

  IF has_function_privilege('service_role', 'smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.reconcile_stale_operational_alert_mirrors(integer)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply verification failed: private helper reconcile_stale_operational_alert_mirrors exposed';
  END IF;

  IF has_function_privilege('service_role', 'smarter_private.vip_note_welcome_chips()'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.vip_note_welcome_chips()'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'smarter_private.vip_note_welcome_chips()'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply verification failed: smarter_private.vip_note_welcome_chips exposed';
  END IF;

  FOR f IN SELECT * FROM (VALUES
    ('public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamp with time zone)'),
    ('public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamp with time zone)'),
    ('public.fn_sp_grant_promo_signup_chips(uuid,text)'),
    ('public.fn_ca_signup_bonus(uuid)'),
    ('public.fn_sp_vip_promo_payment_reversed(text,text,text,text)'),
    ('public.fn_claim_kings_club_ad_offer(uuid,text,text,text,text,text,text,text,boolean)'),
    ('public.fn_claim_club_invite_chip_offers(uuid)'),
    ('public.settle_diamond_card_purchase_atomic(uuid,text,text)'),
    ('public.fn_diamond_purchase_refund(uuid,integer,integer)'),
    ('public.redeem_vip_gift_atomic(uuid,uuid)'),
    ('public.settle_vip_gift_atomic(uuid,text,text,integer)'),
    ('public.settle_paid_merch_order_atomic(uuid,text,text,jsonb,jsonb)'),
    ('public.settle_vip_lifetime_card_purchase_atomic(uuid,text,text)'),
    ('public.reconcile_vip_lifetime_card_reversal_atomic(uuid,integer,integer,text,text,integer)'),
    ('public.fn_iap_settle_event(jsonb)'),
    ('public.expire_lapsed_vip()')
  ) v(sig) LOOP
    IF NOT has_function_privilege('service_role', to_regprocedure(f.sig), 'EXECUTE')
       OR has_function_privilege('authenticated', to_regprocedure(f.sig), 'EXECUTE')
       OR has_function_privilege('anon', to_regprocedure(f.sig), 'EXECUTE') THEN
      RAISE EXCEPTION 'post-apply verification failed: privileges drifted on %', f.sig;
    END IF;
  END LOOP;
END
$post$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (Tier 3 - paste as a new forward revert migration if needed)
-- ═══════════════════════════════════════════════════════════════════════════
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
-- -- Re-apply predecessor definitions of the 17 functions pinned in $pre$, then:
-- -- DROP FUNCTION IF EXISTS smarter_private.resolve_paid_stripe_checkout_alert(text);
-- COMMIT;