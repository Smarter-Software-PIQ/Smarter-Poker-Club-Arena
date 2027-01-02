-- @standalone-clubs: Midway Union / KINGS CLUB house signup and Meta ad-offer payouts are funded exclusively from the Midway Union promo wallet; standalone clubs run their own club-funded promo campaigns and promo wallet sends via fn_club_promo_claim and fn_club_promo_wallet_send.
-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=fe5e379cde1b1706c095d8bb82a9321d
-- @replaces-md5: public.fn_claim_kings_club_ad_offer(uuid,text,text,text,text,text,text,text,boolean)=28dc70b4d0cb6b236003455cbe9c5121
-- @replaces-md5: public.fn_sp_vip_signup_promo_claim_chips(uuid)=6a83f8d981022c71a7635b57e14fb449
-- @replaces-md5: smarter_private.hold_signup_chips_for_break(uuid)=c6b86a9ca3ce63b622c13cfb034bffe2
-- @live-proof: (SELECT pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure) LIKE '%ATOMIC_OFFER_AND_QUEUE_SYNC_20270102%') AND (SELECT pg_get_functiondef('public.fn_claim_kings_club_ad_offer(uuid,text,text,text,text,text,text,text,boolean)'::regprocedure) LIKE '%hold_signup_chips_for_break%') AND (SELECT pg_get_functiondef('smarter_private.fn_player_signup_offer_state(uuid)'::regprocedure) LIKE '%chip_dumping_disqualified%')
-- Root-cause fix for KINGS CLUB auto-payout queue stall alerts & cross-table offer/queue drift:
-- 1. fn_ca_signup_bonus immediately syncs club_invite_promo_offers and club_invite_ticket_queue
--    in the same transaction on award or permanent denial (no 22-minute drift window).
-- 2. fn_claim_kings_club_ad_offer holds freeze-window claims in signup_chips_held_by_break
--    (for :05 thaw) and syncs club_invite_ticket_queue on review_denied, chip_dumping_disqualified,
--    and already_claimed outcomes.
-- 3. hold_signup_chips_for_break + fn_sp_vip_signup_promo_claim_chips admit and thaw pending
--    club_invite_promo_offers (including ticket35) on engine break release.
-- 4. fn_player_signup_offer_state recognizes bankroll_challenge_has_chip_dumping so disqualified
--    players report payout_status = 'denied' instead of looping in owed_ready.
-- 5. Idempotent one-time reconciliation of existing drifted rows in club_invite_promo_offers
--    and club_invite_ticket_queue.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.hold_signup_chips_for_break(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a
              WHERE a.user_id = p_user_id AND a.reversed_at IS NULL
                AND a.amount_paid_cents = 100 AND a.chips_status <> 'granted')
     OR (smarter_private.is_december_free_signup(p_user_id)
         AND NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards w
                          WHERE w.user_id = p_user_id AND w.status = 'awarded'))
     OR EXISTS (SELECT 1 FROM public.club_invite_promo_offers o
                 WHERE o.user_id = p_user_id AND o.status = 'pending') THEN
    INSERT INTO smarter_private.signup_chips_held_by_break AS h (user_id) VALUES (p_user_id)
    ON CONFLICT (user_id) DO UPDATE SET held_at = clock_timestamp(), settled_at = NULL, outcome = NULL
      WHERE h.settled_at IS NOT NULL;
  END IF;
END
$function$;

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
  -- BANKROLL_CHALLENGE_VIP_1500_20261221: land VIP signup chips in the player's active
  -- Bankroll Challenge club when enrolled, raising their payout target to 1,500.
  -- FREE_SIGNUP_BONUS_ZERO_HUMAN_AUTO_DENY_20261229: unpaid free signup bonuses must
  -- pass smarter_private.fn_ca_free_signup_bonus_auto_deny (zero alerts, zero human).
  -- ATOMIC_OFFER_AND_QUEUE_SYNC_20270102: keep club_invite_promo_offers and
  -- club_invite_ticket_queue in lockstep with award/denial in the same transaction.
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := smarter_private.free_signup_chips_until();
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
  v_payment jsonb;
  v_tx_id uuid;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_clean boolean;
  v_auth_created timestamptz;
  v_review text;
  v_had_active_challenge boolean := false;
  v_prior_award record;
  v_vip_inv text;
  v_free_gate jsonb;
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
  IF v_profile.phone_verified IS DISTINCT FROM true AND NOT
          (smarter_private.vip_signup_promo_qualified(p_user_id)
           AND LEAST(v_profile.created_at, v_auth_created) >= smarter_private.free_signup_chips_from()) THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;

  -- FACEBOOK_EMAIL_BEFORE_FREE_CHIPS_20261231 (Dan): a Facebook signup that skipped
  -- the email proves both the phone and an email before the free chips. The paid
  -- 1 USD VIP signup is bought, not free, and keeps its own rule.
  IF smarter_private.facebook_email_unproven(p_user_id)
     AND NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'email_not_verified', 'amount', 0);
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    PERFORM smarter_private.hold_signup_chips_for_break(p_user_id);
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    UPDATE public.club_invite_promo_offers
       SET status = 'declined', hold_reason = 'chip_dumping_disqualified', updated_at = clock_timestamp()
     WHERE user_id = p_user_id AND status = 'pending';
    UPDATE public.club_invite_ticket_queue
       SET ticket_status = 'declined',
           offer_type = COALESCE(offer_type, 'chips25'),
           auto_payout_status = 'declined',
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id AND ticket_status = 'pending';
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
  END IF;

  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  PERFORM public.fn_club_invite_emit_joined(j.club_id, p_user_id)
    FROM smarter_private.club_invite_join_notifications j
   WHERE j.member_user_id = p_user_id AND j.state IN ('pending', 'failed');

  SELECT a.amount, a.club_id, a.op_id, a.transaction_id
    INTO v_prior_award
    FROM public.sp_signup_welcome_back_awards a
   WHERE a.user_id = p_user_id AND a.status = 'awarded'
   LIMIT 1;
  IF FOUND THEN
    IF NOT smarter_private.is_december_free_signup(p_user_id) AND EXISTS (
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
    UPDATE public.club_invite_promo_offers
       SET status = 'declined', hold_reason = 'review_denied', updated_at = clock_timestamp()
     WHERE user_id = p_user_id AND status = 'pending';
    UPDATE public.club_invite_ticket_queue
       SET ticket_status = 'declined',
           offer_type = COALESCE(offer_type, 'chips25'),
           auto_payout_status = 'declined',
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id AND ticket_status = 'pending';
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
  END IF;

  SELECT e.club_id, true INTO v_club, v_had_active_challenge
    FROM public.ca_bankroll_challenge_entries e
    JOIN public.union_clubs uc ON uc.club_id = e.club_id AND uc.union_id = v_union
    JOIN public.club_members cm ON cm.club_id = e.club_id AND cm.user_id = e.user_id
   WHERE e.user_id = p_user_id AND e.status = 'active'
     AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
     AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
   LIMIT 1;

  IF v_club IS NULL THEN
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
  END IF;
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
          PERFORM smarter_private.remember_club_referral(v_kings, p_user_id,
            smarter_private.club_placement_referrer(v_kings, p_user_id), public.fn_club_recorded_upline(v_kings, p_user_id));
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

    PERFORM public.fn_club_invite_emit_joined(v_kings, p_user_id);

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

  PERFORM public.fn_club_invite_emit_joined(v_club, p_user_id)
    FROM public.club_members cm
   WHERE cm.club_id = v_club AND cm.user_id = p_user_id
     AND (cm.created_at > now() - interval '1 hour' OR EXISTS (
       SELECT 1 FROM smarter_private.club_invite_join_notifications j
        WHERE j.club_id = v_club AND j.member_user_id = p_user_id AND j.state IN ('pending', 'failed')));

  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
  IF LEAST(v_profile.created_at, v_auth_created) >= smarter_private.free_signup_chips_from()
     AND LEAST(v_profile.created_at, v_auth_created) < smarter_private.free_signup_chips_until() THEN
    IF v_profile.phone_verified IS DISTINCT FROM true THEN
      RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
    END IF;
    IF NOT smarter_private.is_december_free_signup(p_user_id) THEN
      RETURN jsonb_build_object('success', false, 'status', 'ticket_reserved', 'amount', 0);
    END IF;
  END IF;
  -- DECEMBER_FREE_SIGNUP_CHIPS_20261223
  IF EXISTS (
    SELECT 1 FROM public.club_invite_ticket_queue q
     WHERE q.user_id = p_user_id
       AND q.offer_type = 'chips25'
       AND (q.auto_payout_status = 'auto_issued' OR q.auto_payout_transaction_id IS NOT NULL)
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;
  -- HAND_SENT_SIGNUP_CHIPS_20261224
  IF smarter_private.record_hand_sent_signup_chips(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;
  IF NOT (
       v_auth_created IS NOT NULL
       AND LEAST(v_profile.created_at, v_auth_created) >= smarter_private.free_signup_chips_from()
       AND LEAST(v_profile.created_at, v_auth_created) < smarter_private.free_signup_chips_until()
     )
     AND NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;

  -- FREE_SIGNUP_BONUS_ZERO_HUMAN_AUTO_DENY_20261229:
  -- Unpaid free signup chips must pass the automated multi-account & VoIP farm gate
  -- before any chip disbursement. Paid 1 USD VIP signups bypass this gate.
  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id)
     AND COALESCE(v_review, '') <> 'approved' THEN
    v_free_gate := smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id);
    IF COALESCE((v_free_gate ->> 'allow')::boolean, false) IS NOT TRUE THEN
      IF COALESCE((v_free_gate ->> 'permanent_deny')::boolean, false) IS TRUE THEN
        UPDATE public.club_invite_promo_offers
           SET status = 'declined', hold_reason = 'review_denied', updated_at = clock_timestamp()
         WHERE user_id = p_user_id AND status = 'pending';
        UPDATE public.club_invite_ticket_queue
           SET ticket_status = 'declined',
               offer_type = COALESCE(offer_type, 'chips25'),
               auto_payout_status = 'declined',
               updated_at = clock_timestamp()
         WHERE user_id = p_user_id AND ticket_status = 'pending';
      END IF;
      RETURN jsonb_build_object(
        'success', false,
        'status', COALESCE(v_free_gate ->> 'status', 'auto_denied'),
        'amount', 0
      );
    END IF;
  END IF;

  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;

  LOOP
    v_try := v_try + 1;
    BEGIN
      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_amount,
        -- SIGNUP_CHIPS_SAY_WHAT_THEY_ARE_20261224
        format(CASE WHEN v_auth_created IS NOT NULL
                     AND LEAST(v_profile.created_at, v_auth_created) >= smarter_private.free_signup_chips_from()
                     AND LEAST(v_profile.created_at, v_auth_created) < smarter_private.free_signup_chips_until()
                    THEN 'New Player Signup - 25 free chips from the Midway Union promo fund in %s'
                    ELSE 'VIP Signup - 25 promo chips from the Midway Union promo fund in %s' END,
               COALESCE(v_club_name, 'your club')),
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

  v_tx_id := NULLIF(v_payment ->> 'transaction_id', '')::uuid;

  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, email, phone, last_error)
  VALUES
    (p_user_id, v_human.created_at, 'awarded',
     COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
     v_union, v_club, v_op,
     v_tx_id,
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

  -- ATOMIC_OFFER_AND_QUEUE_SYNC_20270102: immediately mirror the award into
  -- club_invite_promo_offers and club_invite_ticket_queue so neither funnel_health
  -- nor /admin/signup-health can ever observe a paid player as pending or declined.
  UPDATE public.club_invite_promo_offers
     SET status = 'already_claimed',
         hold_reason = 'prior_signup_promo_claimed',
         transaction_id = COALESCE(transaction_id, v_tx_id),
         claimed_at = COALESCE(claimed_at, clock_timestamp()),
         updated_at = clock_timestamp()
   WHERE user_id = p_user_id
     AND status IN ('pending', 'manual_review', 'declined');

  UPDATE public.club_invite_ticket_queue
     SET ticket_status = 'issued',
         ticket_issued_at = COALESCE(ticket_issued_at, clock_timestamp()),
         offer_type = COALESCE(offer_type, 'chips25'),
         auto_payout_status = 'already_claimed',
         auto_payout_transaction_id = COALESCE(auto_payout_transaction_id, v_tx_id),
         updated_at = clock_timestamp()
   WHERE user_id = p_user_id
     AND ticket_status = 'pending';

  IF NOT COALESCE((v_payment ->> 'replayed')::boolean, false) AND NOT COALESCE(v_had_active_challenge, false) THEN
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
  ELSIF COALESCE(v_had_active_challenge, false) THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET target_amount = 1500,
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id
       AND status = 'active'
       AND target_amount < 1500;
  END IF;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'welcome_back_chips',
      format('25 Free Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      CASE
        WHEN COALESCE(v_had_active_challenge, false) THEN
          format('Your 25 VIP Signup Chips From The Midway Union Are Ready In %s. Your Bankroll Challenge Remains Active With A 1,500 Chip Target Within 45 Days To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club'))
        ELSE
          format('Your 25 Free Signup Chips From The Midway Union Are Ready In %s. Turn Them Into 1,000 Within 45 Days To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club'))
      END,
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
    'transaction_id', v_tx_id,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;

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
  v_dup_device     boolean := false;
  v_dup_identity   boolean := false;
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
    PERFORM smarter_private.hold_signup_chips_for_break(p_user_id);
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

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
      'reason', v_offer.hold_reason,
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
    UPDATE public.club_invite_ticket_queue
       SET offer_type = COALESCE(offer_type, v_offer.offer_type),
           ticket_status = 'declined',
           auto_payout_status = 'declined',
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id AND ticket_status = 'pending';
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_review = 'denied' AND NOT p_admin_override THEN
    UPDATE public.club_invite_promo_offers
       SET status = 'declined', hold_reason = 'review_denied', updated_at = clock_timestamp()
     WHERE id = v_offer.id;
    UPDATE public.club_invite_ticket_queue
       SET offer_type = COALESCE(offer_type, v_offer.offer_type),
           ticket_status = 'declined',
           auto_payout_status = 'declined',
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id AND ticket_status = 'pending';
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
    UPDATE public.club_invite_ticket_queue
       SET offer_type = COALESCE(offer_type, v_offer.offer_type),
           ticket_status = 'issued',
           ticket_issued_at = COALESCE(ticket_issued_at, clock_timestamp()),
           auto_payout_status = 'already_claimed',
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id AND ticket_status = 'pending';
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'offer_type', v_offer.offer_type, 'amount', 0);
  END IF;

  IF NOT p_admin_override THEN
    -- SAME_DEVICE_AUTO_DENY_20261222 (Dan): any player sharing a device with
    -- another real account is auto-denied free chips/tickets immediately.
    v_dup_device := (
      v_device IS NOT NULL
      AND v_device ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND EXISTS (
        SELECT 1
          FROM public.anti_cheat_device_sightings s_other
          JOIN public.profiles o ON o.id = s_other.user_id
          JOIN auth.users ou ON ou.id = o.id
         WHERE lower(s_other.device_id) = v_device
           AND s_other.user_id <> p_user_id
           AND NOT COALESCE(o.is_horse, false)
           AND NOT COALESCE(ou.is_anonymous, false)
      )
    ) OR EXISTS (
      SELECT 1
        FROM public.anti_cheat_device_sightings s_mine
        JOIN public.anti_cheat_device_sightings s_other
          ON lower(s_other.device_id) = lower(s_mine.device_id)
         AND s_other.user_id <> p_user_id
        JOIN public.profiles o ON o.id = s_other.user_id
        JOIN auth.users ou ON ou.id = o.id
       WHERE s_mine.user_id = p_user_id
         AND s_mine.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         AND NOT COALESCE(o.is_horse, false)
         AND NOT COALESCE(ou.is_anonymous, false)
    ) OR (
      v_device_hash IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.ca_signup_promo_identity_claims ic
         WHERE ic.user_id <> p_user_id
           AND ic.identity_kind = 'device'
           AND ic.identity_hash = v_device_hash
      )
    );

    -- RECORD_DEVICE_SIGHTING_20261222: anchor this player's device immediately
    -- (after checking other accounts so it never self-matches) so subsequent
    -- accounts on the same device are caught even if this player has not opened
    -- Club Arena yet.
    IF v_device IS NOT NULL
       AND v_device ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      INSERT INTO public.anti_cheat_device_sightings AS s
        (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
      VALUES (p_user_id, v_device, '', 'kings-club-ad-offer', now(), now(), 1)
      ON CONFLICT (user_id, device_id, ip) DO UPDATE
        SET last_seen = now(),
            hits = s.hits + 1
        WHERE s.last_seen < now() - interval '5 minutes';
    END IF;

    -- OWN_PHONE_OWN_NUMBER_20270101 (Dan): "if its its own phone, and phone
    -- number... it should never be flagged." This replaces SAME_DEVICE_AUTO_DENY
    -- for a player with their own phone and verified number: the computer they
    -- share is a household's, so it neither refuses them nor is claimed by them.
    IF smarter_private.fn_ca_has_own_phone_and_number(p_user_id) THEN
      v_dup_device := false;
      IF v_device IS NOT NULL AND NOT (v_device = ANY(smarter_private.fn_ca_evidence_devices(p_user_id))) THEN
        v_device_hash := NULL;
      END IF;
    END IF;

    IF v_dup_device THEN
      UPDATE public.club_invite_promo_offers
         SET status = 'declined', hold_reason = 'duplicate_device', updated_at = clock_timestamp()
       WHERE id = v_offer.id;
      UPDATE public.club_invite_ticket_queue
         SET offer_type = COALESCE(offer_type, v_offer.offer_type),
             ticket_status = 'declined',
             auto_payout_status = 'declined',
             notes = COALESCE(NULLIF(notes, ''), 'Auto-Denied: Device Already Linked To Another Account'),
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id;
      RETURN jsonb_build_object(
        'success', false,
        'status', 'declined',
        'reason', 'duplicate_device',
        'offer_type', v_offer.offer_type,
        'amount', 0
      );
    END IF;

    v_dup_identity := EXISTS (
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
         AND ic.identity_kind = 'phone'
         AND ic.identity_hash = v_phone_hash
    );

    IF v_dup_identity THEN
      UPDATE public.club_invite_promo_offers
         SET status = 'declined', hold_reason = 'duplicate_identity', updated_at = clock_timestamp()
       WHERE id = v_offer.id;
      UPDATE public.club_invite_ticket_queue
         SET offer_type = COALESCE(offer_type, v_offer.offer_type),
             ticket_status = 'declined',
             auto_payout_status = 'declined',
             notes = COALESCE(NULLIF(notes, ''), 'Auto-Denied: Matching Phone Or Email Already Claimed Promo'),
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id;
      RETURN jsonb_build_object(
        'success', false,
        'status', 'declined',
        'reason', 'duplicate_identity',
        'offer_type', v_offer.offer_type,
        'amount', 0
      );
    END IF;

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
            RAISE EXCEPTION 'duplicate_device' USING ERRCODE = 'PPT01';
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
        GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
        v_err := CASE WHEN v_err = 'duplicate_device' THEN 'duplicate_device' ELSE 'duplicate_identity' END;
        UPDATE public.club_invite_promo_offers
           SET status = 'declined', hold_reason = v_err, updated_at = clock_timestamp()
         WHERE id = v_offer.id;
        UPDATE public.club_invite_ticket_queue
           SET offer_type = COALESCE(offer_type, v_offer.offer_type),
               ticket_status = 'declined',
               auto_payout_status = 'declined',
               notes = COALESCE(NULLIF(notes, ''), CASE WHEN v_err = 'duplicate_device' THEN 'Auto-Denied: Device Already Linked To Another Account' ELSE 'Auto-Denied: Matching Phone Or Email Already Claimed Promo' END),
               updated_at = clock_timestamp()
         WHERE user_id = p_user_id;
        RETURN jsonb_build_object('success', false, 'status', 'declined', 'reason', v_err, 'offer_type', v_offer.offer_type, 'amount', 0);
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

CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_claim_chips(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- DECEMBER_VIP_STACK_20261223 (Dan, 2026-12-23): December 2026 signups get
  -- 25 free chips on join + verified phone AND another 25 chips on 1 USD VIP.
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_row record;
  v_entry record;
  v_profile record;
  v_auth_created timestamptz;
  v_in_december boolean := false;
  v_had_free_25 boolean := false;
  v_review text;
  v_club uuid;
  v_club_name text;
  v_op uuid;
  v_payment jsonb;
  v_chips jsonb;
  v_free_bonus jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_signup_promo_claim_chips is service_role only' USING ERRCODE = '42501';
  END IF;
  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before
  -- fn_club_membership_lock and VIP award tables.
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;
  SELECT p.phone_verified, p.created_at INTO v_profile FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));
  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    -- If the player has a pending ticket35 ad offer (e.g. held during a 3-hour cutover break),
    -- settle it directly via fn_claim_kings_club_ad_offer on thaw.
    IF EXISTS (
      SELECT 1 FROM public.club_invite_promo_offers o
       WHERE o.user_id = p_user_id
         AND o.offer_type = 'ticket35'
         AND o.status = 'pending'
    ) THEN
      RETURN public.fn_claim_kings_club_ad_offer(p_user_id);
    END IF;
    -- No paid 1 USD VIP signup yet: ask the December free-signup door.
    -- December 2026 signups receive 25 free chips on verified phone; everyone
    -- else receives vip_signup_required.
    RETURN public.fn_ca_signup_bonus(p_user_id);
  END IF;
  IF v_row.reversed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'payment_reversed', 'amount', 0);
  END IF;
  IF v_row.chips_status = 'granted' THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_granted', 'replayed', true,
      'amount', COALESCE(NULLIF(v_row.chips_detail ->> 'amount', '')::numeric, 25));
  END IF;

  BEGIN
    SELECT u.created_at INTO v_auth_created FROM auth.users u WHERE u.id = p_user_id;
    v_in_december := v_auth_created IS NOT NULL
      AND v_profile.created_at IS NOT NULL
      AND LEAST(v_profile.created_at, v_auth_created) >= smarter_private.free_signup_chips_from()
      AND LEAST(v_profile.created_at, v_auth_created) < smarter_private.free_signup_chips_until();

    v_had_free_25 := EXISTS (
      SELECT 1 FROM public.sp_signup_welcome_back_awards w
       WHERE w.user_id = p_user_id AND w.status = 'awarded'
    ) OR EXISTS (
      SELECT 1 FROM public.club_invite_ticket_queue q
       WHERE q.user_id = p_user_id
         AND q.offer_type = 'chips25'
         AND (q.auto_payout_status = 'auto_issued' OR q.auto_payout_transaction_id IS NOT NULL)
    );

    -- For December 2026 signups (or anyone who already received 25 free signup
    -- chips), 1 USD VIP disburses ANOTHER 25 chips under its own distinct op ID.
    IF v_in_december OR v_had_free_25 THEN
      -- If a December 2026 player paid 1 USD VIP before claiming their free 25
      -- signup chips, ensure their free 25 signup chips are granted first (this
      -- also handles club auto-join into KINGS CLUB and Bankroll Challenge start).
      IF v_in_december AND NOT v_had_free_25 AND smarter_private.is_december_free_signup(p_user_id) THEN
        v_free_bonus := public.fn_ca_signup_bonus(p_user_id);
      END IF;

      SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
      -- VIP_INDEPENDENT_20261228: phone is required only for the separate free bonus.
      IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
        RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
      ELSIF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
        PERFORM smarter_private.hold_signup_chips_for_break(p_user_id);
        v_chips := jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
      ELSIF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
        v_chips := jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
      ELSIF NOT EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p_user_id) THEN
        v_chips := jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
      ELSIF v_review = 'denied' THEN
        v_chips := jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
      ELSE
        -- Prefer active Bankroll Challenge club, else latest active Midway Union club.
        SELECT e.* INTO v_entry
          FROM public.ca_bankroll_challenge_entries e
          JOIN public.union_clubs uc ON uc.club_id = e.club_id AND uc.union_id = v_union
          JOIN public.club_members cm ON cm.club_id = e.club_id AND cm.user_id = e.user_id
         WHERE e.user_id = p_user_id
           AND e.status = 'active'
           AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
           AND COALESCE(cm.status, 'active') IN ('active', 'approved')
           AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
         LIMIT 1;
        IF FOUND THEN
          v_club := v_entry.club_id;
        ELSE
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
          v_chips := jsonb_build_object('success', false, 'status', 'waiting_for_club_join', 'amount', 0);
        ELSE
          SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
          v_op := md5('vip-signup-challenge-chips:' || p_user_id::text)::uuid;
          v_try := 0;
          LOOP
            v_try := v_try + 1;
            BEGIN
              v_payment := public.fn_promo_disburse(
                'union', v_union, 'player', p_user_id, 25,
                format('VIP Signup - 25 promo chips from the Midway Union promo fund in %s', COALESCE(v_club_name, 'your club')),
                v_club, v_op
              );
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
              v_payment := jsonb_build_object('success', false, 'error', v_err);
              EXIT;
            END;
          END LOOP;
          IF COALESCE((v_payment ->> 'success')::boolean, false) IS TRUE THEN
            UPDATE public.ca_bankroll_challenge_entries
               SET target_amount = 1500,
                   updated_at = clock_timestamp()
             WHERE user_id = p_user_id AND status = 'active' AND target_amount < 1500;
            v_chips := jsonb_build_object(
              'success', true,
              'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_granted' ELSE 'granted' END,
              'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false),
              'amount', 25,
              'club_id', v_club,
              'club', v_club_name,
              'op_id', v_op,
              'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid
            );
          ELSE
            v_chips := jsonb_build_object(
              'success', false,
              'status', 'disburse_refused',
              'error', COALESCE(v_payment ->> 'error', 'VIP Signup Chip Credit Was Refused'),
              'amount', 0
            );
          END IF;
        END IF;
      END IF;
    ELSE
      -- Non-December player with no prior free 25: single 25-chip VIP grant.
      v_chips := public.fn_ca_signup_bonus(p_user_id);
      IF NOT COALESCE((v_chips ->> 'success')::boolean, false)
         AND v_chips ->> 'status' IN ('not_signed_up_under_kingfish', 'signed_up_before_the_law') THEN
        v_chips := public.fn_sp_grant_promo_signup_chips(p_user_id, NULL);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    v_chips := jsonb_build_object('success', false, 'status', 'error', 'error', v_err, 'sqlstate', v_state);
  END;
  PERFORM smarter_private.vip_signup_promo_note_chips(p_user_id, v_chips);
  IF COALESCE((v_chips ->> 'success')::boolean, false) AND v_row.diamonds_status = 'granted' THEN
    PERFORM smarter_private.vip_resolve_paid_invoice_alert(v_row.stripe_invoice_id);
  END IF;
  RETURN v_chips;
END;
$function$;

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
    AND v_signed_up_at >= smarter_private.free_signup_chips_from()
    AND v_signed_up_at < smarter_private.free_signup_chips_until()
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

  IF v_denial_reason IS NULL AND smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    v_denial_reason := 'chip_dumping_disqualified';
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

  -- 2. Free 25-chip signup offer window (Dec 23 2026 - Feb 1 2027 Central)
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

-- Idempotent reconciliation of existing drifted rows in club_invite_promo_offers & club_invite_ticket_queue
UPDATE public.club_invite_promo_offers o
   SET status = 'already_claimed',
       hold_reason = 'prior_signup_promo_claimed',
       transaction_id = COALESCE(o.transaction_id, w.transaction_id),
       claimed_at = COALESCE(o.claimed_at, w.awarded_at),
       updated_at = clock_timestamp()
  FROM public.sp_signup_welcome_back_awards w
 WHERE w.user_id = o.user_id
   AND w.status = 'awarded'
   AND o.status IN ('pending', 'manual_review', 'declined');

UPDATE public.club_invite_promo_offers o
   SET status = 'declined',
       hold_reason = 'review_denied',
       updated_at = clock_timestamp()
  FROM public.ca_signup_bonus_reviews r
 WHERE r.user_id = o.user_id
   AND r.decision = 'denied'
   AND o.status = 'pending';

UPDATE public.club_invite_ticket_queue q
   SET ticket_status = 'issued',
       ticket_issued_at = COALESCE(q.ticket_issued_at, w.awarded_at, clock_timestamp()),
       offer_type = COALESCE(q.offer_type, 'chips25'),
       auto_payout_status = 'already_claimed',
       auto_payout_transaction_id = COALESCE(q.auto_payout_transaction_id, w.transaction_id),
       updated_at = clock_timestamp()
  FROM public.sp_signup_welcome_back_awards w
 WHERE w.user_id = q.user_id
   AND w.status = 'awarded'
   AND q.ticket_status = 'pending';

UPDATE public.club_invite_ticket_queue q
   SET ticket_status = 'declined',
       offer_type = COALESCE(q.offer_type, 'chips25'),
       auto_payout_status = 'declined',
       updated_at = clock_timestamp()
 WHERE q.ticket_status = 'pending'
   AND (
     EXISTS (
       SELECT 1 FROM public.ca_signup_bonus_reviews r
        WHERE r.user_id = q.user_id AND r.decision = 'denied'
     )
     OR EXISTS (
       SELECT 1 FROM public.club_invite_promo_offers o
        WHERE o.user_id = q.user_id AND o.status = 'declined'
     )
   );

-- Explicit SECURITY DEFINER privilege hardening for all replaced functions
REVOKE ALL ON FUNCTION smarter_private.hold_signup_chips_for_break(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.hold_signup_chips_for_break(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_claim_kings_club_ad_offer(uuid, text, text, text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_claim_kings_club_ad_offer(uuid, text, text, text, text, text, text, text, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) TO service_role;

REVOKE ALL ON FUNCTION smarter_private.fn_player_signup_offer_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_player_signup_offer_state(uuid) TO service_role;

-- @probe-for: smarter_private.hold_signup_chips_for_break
-- @probe-for: public.fn_ca_signup_bonus
-- @probe-for: public.fn_claim_kings_club_ad_offer
-- @probe-for: public.fn_sp_vip_signup_promo_claim_chips
-- @probe-for: smarter_private.fn_player_signup_offer_state
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM smarter_private.hold_signup_chips_for_break(NULL::uuid);
  v_res := public.fn_ca_signup_bonus(NULL::uuid);
  IF COALESCE(v_res ->> 'status', '') <> 'invalid_user' THEN
    RAISE EXCEPTION 'fn_ca_signup_bonus probe failed: %', v_res;
  END IF;
  v_res := public.fn_claim_kings_club_ad_offer(NULL::uuid);
  IF COALESCE(v_res ->> 'status', '') <> 'invalid_user' THEN
    RAISE EXCEPTION 'fn_claim_kings_club_ad_offer probe failed: %', v_res;
  END IF;
  v_res := public.fn_sp_vip_signup_promo_claim_chips(NULL::uuid);
  IF COALESCE(v_res ->> 'status', '') <> 'vip_signup_required' THEN
    RAISE EXCEPTION 'fn_sp_vip_signup_promo_claim_chips probe failed: %', v_res;
  END IF;
  v_res := smarter_private.fn_player_signup_offer_state(NULL::uuid);
  IF COALESCE(v_res ->> 'offer_kind', '') <> 'ineligible' THEN
    RAISE EXCEPTION 'fn_player_signup_offer_state probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
