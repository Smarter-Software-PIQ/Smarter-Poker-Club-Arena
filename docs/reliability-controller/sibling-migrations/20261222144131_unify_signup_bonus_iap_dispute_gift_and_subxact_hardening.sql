-- ═══════════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Antigravity (money-and-accounting / diamond / World Hub commerce, promos, IAP & VIP)
-- AFFECTS:      public.fn_ca_signup_bonus(uuid),
--               public.fn_sp_vip_signup_promo_claim_chips(uuid),
--               public.fn_ca_bankroll_challenge_pay_bonus(uuid),
--               public.fn_iap_settle_event(jsonb),
--               public.fn_diamond_purchase_dispute(uuid, text, text, integer, timestamptz),
--               public.fn_ca_consume_purchase_lots(uuid, bigint),
--               public.fn_ca_diamond_incident(text, text, uuid, numeric, text, jsonb),
--               public.fn_award_daily_mission_milestones(uuid),
--               public.reverse_vip_gift_atomic(uuid, integer, text, text),
--               public.return_vip_gift_atomic(uuid, uuid),
--               public.fn_ca_commerce_execute_approved_refunds(uuid, integer),
--               public.fn_growth_apply_play_grant(uuid, integer, text, text, uuid, text),
--               public.fn_sp_announcement_award_run(),
--               public.fn_ca_kingfish_signup_bonus_on_event(),
--               public.fn_ca_signup_bonus_on_member(),
--               public.fn_bankroll_challenge_my_status(),
--               public.fn_ca_bankroll_challenge_on_diamonds(),
--               public.fn_ca_bankroll_challenge_on_ledger()
-- IRREVERSIBLE: no (explicit paste-able ROLLBACK block included below)
-- @live-proof: (SELECT position('FOR NO KEY UPDATE' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND position('lease_active' IN pg_get_functiondef('public.fn_iap_settle_event(jsonb)'::regprocedure)) > 0 AND position('40P01' IN pg_get_functiondef('public.fn_ca_consume_purchase_lots(uuid,bigint)'::regprocedure)) > 0)
--
-- WHY:
--   1. Migration 20261221163822 (BANKROLL_CHALLENGE_VIP_1500_20261221) installed
--      after 20261221203010 and overwrote public.fn_ca_signup_bonus(uuid),
--      dropping canonical `profiles FOR NO KEY UPDATE` lock ordering and
--      `already_claimed` / `disburse_refused` synchronization with
--      `public.vip_signup_promo_awards` + `vip_resolve_paid_invoice_alert`.
--      This migration unifies BOTH changes cleanly without losing either.
--   2. `public.fn_sp_vip_signup_promo_claim_chips(uuid)` had an unretried
--      `fn_promo_disburse` call in its pre-Dec-14 Bankroll Challenge branch
--      (`vip-signup-challenge-chips:`).
--   3. `public.fn_ca_bankroll_challenge_pay_bonus(uuid)` locked
--      `ca_bankroll_challenge_entries FOR UPDATE` before `profiles` and swallowed
--      `40P01`/`40001`/`55P03`/`57014` into `status: 'refused'`.
--   4. `public.fn_iap_settle_event(jsonb)` used a lowercase-only UUID regex on
--      `app_user_id` (dropping uppercase iOS UUIDs and `original_app_user_id` /
--      `aliases`), returned `success: true` (`200 OK`) on active lease collisions
--      instead of `error: 'lease_active'` (`409`), permanently cached retryable
--      failures (`profile_not_found`, `diamond_issuance_frozen`, `frozen`) with
--      `processed_at = now()`, lacked a `diamond_packages` `NOT FOUND` guard and
--      safe numeric `price` parse, and did not auto-resolve open
--      `RevenueCatIapSettlementUnconfirmed` alerts on successful settlement.
--   5. `public.fn_diamond_purchase_dispute`, `reverse_vip_gift_atomic`, and
--      `return_vip_gift_atomic` locked child rows (`diamond_purchases` / `vip_gifts`)
--      before `public.profiles`, risking AB-BA deadlocks; `funds_withdrawn`
--      retained its `diamond_purchase_disputes` idempotency row even when
--      `fn_diamond_purchase_refund` failed.
--   6. `fn_ca_consume_purchase_lots`, `fn_ca_diamond_incident`,
--      `fn_award_daily_mission_milestones`, `fn_ca_commerce_execute_approved_refunds`,
--      `fn_growth_apply_play_grant`, `fn_sp_announcement_award_run`, and the 5
--      signup/challenge trigger & status wrappers caught `EXCEPTION WHEN OTHERS`
--      without re-raising transient concurrency/cancellation SQLSTATEs
--      (`40P01`, `40001`, `55P03`, `57014`, `53300`, `57P01`..`57P03`).
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $pre$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('public.fn_ca_signup_bonus(uuid)', 'e31cf268cf255ffb0a913651d765afc1'),
    ('public.fn_sp_vip_signup_promo_claim_chips(uuid)', '227f6a39e3b268502253236148eae5ef'),
    ('public.fn_ca_bankroll_challenge_pay_bonus(uuid)', '020dcd5d7dc645464bd1e6db3579471d'),
    ('public.fn_iap_settle_event(jsonb)', '7756551db45fbd23bbbe5a2d22a81458'),
    ('public.fn_diamond_purchase_dispute(uuid,text,text,integer,timestamp with time zone)', 'd75d5e25c44bd7f537c212b1ba331402'),
    ('public.fn_ca_consume_purchase_lots(uuid,bigint)', 'd8674a23766c140fa3e85834d540a4ac'),
    ('public.fn_ca_diamond_incident(text,text,uuid,numeric,text,jsonb)', '184127186e82dcfecd7d0dac92310fab'),
    ('public.fn_award_daily_mission_milestones(uuid)', '4d78e619cd071959aef354984d6bef1e'),
    ('public.reverse_vip_gift_atomic(uuid,integer,text,text)', '4264dc5ce2b014b1547306259761b226'),
    ('public.return_vip_gift_atomic(uuid,uuid)', '9ae70bbe13cd1474a88d9153fc0705a4'),
    ('public.fn_ca_commerce_execute_approved_refunds(uuid,integer)', 'f0418c518c5213b4aee4f76f4400758d'),
    ('public.fn_growth_apply_play_grant(uuid,integer,text,text,uuid,text)', '94f7e92ee7835d4c6bae2a0f77eb2d93'),
    ('public.fn_sp_announcement_award_run()', '497debe5cbdcc68254556bc31ff31797'),
    ('public.fn_ca_kingfish_signup_bonus_on_event()', 'ad9e95444b2fb6ed1ba92d374a4ed570'),
    ('public.fn_ca_signup_bonus_on_member()', '83f46b97c445d7ec0db31dc480ac8d60'),
    ('public.fn_bankroll_challenge_my_status()', '4f748303c698a816270a9e07de246d2a'),
    ('public.fn_ca_bankroll_challenge_on_diamonds()', '5e399d7b77ccc9f0e6d665142192f8ba'),
    ('public.fn_ca_bankroll_challenge_on_ledger()', '6076fe6aaf20b0906e52a01503e6efd0')
  ) v(sig, hash) LOOP
    IF md5(pg_get_functiondef(to_regprocedure(f.sig))) IS DISTINCT FROM f.hash THEN
      RAISE EXCEPTION 'pre-flight failed: % changed since review (got %)',
        f.sig, md5(pg_get_functiondef(to_regprocedure(f.sig)));
    END IF;
  END LOOP;
END
$pre$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. public.fn_ca_signup_bonus(uuid)
-- ═══════════════════════════════════════════════════════════════════════════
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
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_clean boolean;
  v_auth_created timestamptz;
  v_review text;
  v_had_active_challenge boolean := false;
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
  -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215: Dan (2026-12-15) removed the
  -- new-player cutoff and 2027-01-02 expiry so every player (new or existing)
  -- can claim the 25 chips once upon verified phone + paid 1 USD VIP signup.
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

  -- The email is kept on the award record only; it is not a condition.
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  -- Players caught dumping or receiving dumped chips are not eligible for the promo.
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
  END IF;

  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  -- An original promo-request retry can retry a failed event already recorded
  -- for this player without replaying a chip payment or historical cohort.
  PERFORM public.fn_club_invite_emit_joined(j.club_id, p_user_id)
    FROM smarter_private.club_invite_join_notifications j
   WHERE j.member_user_id = p_user_id AND j.state IN ('pending', 'failed');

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

  -- If the player already holds an active Bankroll Challenge in a Midway Union
  -- club, pay the 25 VIP signup chips into that exact challenge club.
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

    -- Membership and its notice are independent of whether the bonus pays.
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

  -- Only this recent membership event or its existing failed receipt. A bonus
  -- retry is not a blanket historical notification backfill.
  PERFORM public.fn_club_invite_emit_joined(v_club, p_user_id)
    FROM public.club_members cm
   WHERE cm.club_id = v_club AND cm.user_id = p_user_id
     AND (cm.created_at > now() - interval '1 hour' OR EXISTS (
       SELECT 1 FROM smarter_private.club_invite_join_notifications j
        WHERE j.club_id = v_club AND j.member_user_id = p_user_id AND j.state IN ('pending', 'failed')));

  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
  -- VIP_SIGNUP_PROMO_GATE_20261214: the 25 signup chips are part of the paid 1 USD
  -- VIP signup (Dan, 2026-12-14). Phone verification alone earns the free VIP month only.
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
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus(uuid) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. public.fn_sp_vip_signup_promo_claim_chips(uuid)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_claim_chips(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_row record;
  v_entry record;
  v_profile record;
  v_review text;
  v_club_name text;
  v_op uuid;
  v_payment jsonb;
  v_chips jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_signup_promo_claim_chips is service_role only' USING ERRCODE = '42501';
  END IF;
  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before
  -- fn_club_membership_lock and VIP award tables.
  IF p_user_id IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
  END IF;
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));
  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;
  IF v_row.reversed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'payment_reversed', 'amount', 0);
  END IF;
  IF v_row.chips_status = 'granted' THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_granted', 'replayed', true,
      'amount', COALESCE(NULLIF(v_row.chips_detail ->> 'amount', '')::numeric, 25));
  END IF;

  BEGIN
    SELECT e.* INTO v_entry
      FROM public.ca_bankroll_challenge_entries e
     WHERE e.user_id = p_user_id
       AND e.status = 'active'
       AND e.started_at < v_row.paid_at - interval '1 minute';

    IF FOUND AND EXISTS (
      SELECT 1 FROM public.sp_signup_welcome_back_awards w
       WHERE w.user_id = p_user_id
         AND w.status = 'awarded'
         AND COALESCE(w.awarded_at, w.signed_up_at) < v_row.paid_at - interval '1 minute'
    ) THEN
      -- Pre-Dec-14 Bankroll Challenge player joining $1 VIP: disburse their 25
      -- VIP signup promo chips into their challenge club and raise target to 1,500.
      SELECT p.phone_verified INTO v_profile FROM public.profiles p WHERE p.id = p_user_id;
      SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
      IF v_profile.phone_verified IS DISTINCT FROM true THEN
        v_chips := jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
      ELSIF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
        v_chips := jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
      ELSIF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
        v_chips := jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
      ELSIF NOT EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p_user_id) THEN
        v_chips := jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
      ELSIF v_review = 'denied' THEN
        v_chips := jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
      ELSE
        SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_entry.club_id;
        v_op := md5('vip-signup-challenge-chips:' || p_user_id::text)::uuid;
        v_try := 0;
        LOOP
          v_try := v_try + 1;
          BEGIN
            v_payment := public.fn_promo_disburse(
              'union', v_union, 'player', p_user_id, 25,
              format('VIP Signup - 25 promo chips from the Midway Union promo fund in %s', COALESCE(v_club_name, 'your club')),
              v_entry.club_id, v_op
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
           WHERE user_id = p_user_id AND status = 'active';
          v_chips := jsonb_build_object(
            'success', true,
            'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_granted' ELSE 'granted' END,
            'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false),
            'amount', 25,
            'club_id', v_entry.club_id,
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
    ELSE
      SELECT jsonb_build_object('success', true, 'status', 'already_granted',
         'replayed', true, 'amount', 25, 'club_id', w.club_id, 'op_id', w.op_id,
         'transaction_id', w.transaction_id, 'chip_ledger_id', l.id)
        INTO v_chips
        FROM public.sp_signup_welcome_back_awards w
        JOIN public.chip_ledger l ON l.to_entity_id = w.user_id AND l.club_id = w.club_id
         AND l.from_entity_id = w.union_id AND l.amount = w.amount
         AND l.from_type = 'union_wallet' AND l.to_type = 'player_wallet'
         AND l.category = 'promo' AND l.status = 'posted'
         AND (l.correlation_id = w.op_id OR l.created_at = w.awarded_at)
       WHERE w.user_id = p_user_id AND w.status = 'awarded' AND w.amount = 25
         AND w.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
       ORDER BY l.created_at LIMIT 1;
      IF NOT FOUND THEN
        v_chips := public.fn_ca_signup_bonus(p_user_id);
      END IF;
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

REVOKE ALL ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. public.fn_ca_bankroll_challenge_pay_bonus(uuid)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- BANKROLL_CHALLENGE_PAY_BONUS_20261203
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
  -- BANKROLL_CHALLENGE_VIP_1500_20261221
  -- VIP_TRANSIENT_CONCURRENCY_PROPAGATION_20261222
  v_union           constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_entry           record;
  v_club_name       text;
  v_payment         jsonb;
  v_err             text;
  v_state           text;
  v_try             integer := 0;
  v_vip_upgraded    boolean := false;
  v_required_target numeric;
  v_target_label    text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_bankroll_challenge_pay_bonus is service_role only' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'missing_user');
  END IF;

  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before ca_bankroll_challenge_entries.
  PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;

  SELECT * INTO v_entry
    FROM public.ca_bankroll_challenge_entries
   WHERE user_id = p_user_id
     AND status = 'completed'
     AND bonus_transaction_id IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_payable');
  END IF;

  -- Chip dumping (dumper or receiver) disqualifies the player from receiving the bonus.
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET status = 'ended',
           ended_reason = 'chip_dumping',
           ended_detail = COALESCE(ended_detail, 'chip_dumping_detected_before_payout'),
           ended_at = clock_timestamp(),
           completed_at = NULL,
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id
       AND status = 'completed'
       AND bonus_transaction_id IS NULL;
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified');
  END IF;

  -- 45-day cap: completion after 45 days is never eligible for the bonus.
  IF v_entry.completed_at IS NULL
     OR v_entry.completed_at > v_entry.started_at + interval '45 days' THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET status = 'ended',
           ended_reason = 'expired',
           ended_detail = COALESCE(ended_detail, '45_day_cap_exceeded_before_payout'),
           ended_at = clock_timestamp(),
           completed_at = NULL,
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id
       AND status = 'completed'
       AND bonus_transaction_id IS NULL;
    RETURN jsonb_build_object('success', false, 'status', 'expired');
  END IF;

  -- If the player accepted the $1 VIP signup promo during their active challenge,
  -- their payout target is strictly 1,500 chips.
  v_vip_upgraded := EXISTS (
    SELECT 1 FROM public.vip_signup_promo_awards v
     WHERE v.user_id = p_user_id
       AND v.reversed_at IS NULL
       AND v.amount_paid_cents = 100
       AND v.paid_at >= v_entry.started_at
  ) OR EXISTS (
    SELECT 1 FROM public.diamond_transactions dt
     WHERE dt.user_id = p_user_id
       AND dt.transaction_type = 'mint'
       AND dt.amount = 500
       AND (
         COALESCE(dt.reference_id, '') = 'vip-signup:' || p_user_id::text
         OR COALESCE(dt.metadata ->> 'op_id', '') = 'vip-signup:' || p_user_id::text
       )
       AND dt.created_at >= v_entry.started_at
  );
  v_required_target := CASE WHEN v_vip_upgraded THEN 1500 ELSE v_entry.target_amount END;
  v_target_label := CASE WHEN v_entry.target_amount = 1500 THEN '1,500' ELSE '1,000' END;

  -- Recheck the posted starter, 45-day window, clean provenance, and qualifying movement.
  IF v_entry.start_amount <> 25
     OR v_entry.target_amount NOT IN (1000, 1500)
     OR v_entry.target_amount < v_required_target
     OR v_entry.bonus_amount <> 2500
     OR v_entry.peak_balance < v_required_target
     OR v_entry.completed_at IS NULL
     OR COALESCE(smarter_private.bankroll_challenge_proven_balance(
          p_user_id, v_entry.club_id, v_entry.qualifying_ledger_id), 0) < v_required_target THEN
    RETURN jsonb_build_object('success', false, 'status', 'qualification_unverified');
  END IF;

  LOOP
    v_try := v_try + 1;
    BEGIN
      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_entry.bonus_amount,
        format('Bankroll Challenge Bonus - 25 Chips Turned Into %s, 2,500 Chip Bonus From The Midway Union', v_target_label),
        v_entry.club_id, md5('bankroll-challenge-bonus:' || p_user_id::text)::uuid);
      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Bankroll Challenge Bonus Was Refused')
          USING ERRCODE = 'PPT02';
      END IF;
      IF NULLIF(v_payment ->> 'transaction_id', '') IS NULL THEN
        RAISE EXCEPTION 'Bankroll challenge bonus has no transaction receipt' USING ERRCODE = 'PPT02';
      END IF;
      UPDATE public.ca_bankroll_challenge_entries
         SET bonus_transaction_id = NULLIF(v_payment ->> 'transaction_id', '')::uuid,
             last_error = NULL,
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id
         AND status = 'completed'
         AND bonus_transaction_id IS NULL;
      v_err := NULL;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 8 THEN
        PERFORM pg_sleep(0.10);
        CONTINUE;
      END IF;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      EXIT;
    END;
  END LOOP;

  IF v_err IS NOT NULL THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET last_error = left('bonus: ' || v_err, 300),
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
    RETURN jsonb_build_object('success', false, 'status', 'refused', 'error', v_err);
  END IF;

  BEGIN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_entry.club_id;
    PERFORM public.fn_raise_notification(
      p_user_id, 'bankroll_challenge_completed', 'Bankroll Challenge Complete',
      format('You Turned 25 Chips Into %s. Your 2,500 Chip Bonus Has Been Added To Your %s Wallet.',
             v_target_label, COALESCE(v_club_name, 'Club')),
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('bonus', v_entry.bonus_amount, 'target_amount', v_entry.target_amount, 'promotion', 'bankroll_challenge'));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    RAISE WARNING 'bankroll challenge completion notice for % failed: %', p_user_id, SQLERRM;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', 'paid',
    'transaction_id', v_payment ->> 'transaction_id',
    'amount', v_entry.bonus_amount
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(uuid) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. public.fn_iap_settle_event(jsonb)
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
  v_txn        text := COALESCE(NULLIF(p_event ->> 'transaction_id', ''), p_event ->> 'id');
  v_orig_txn   text := COALESCE(NULLIF(p_event ->> 'original_transaction_id', ''), NULLIF(p_event ->> 'transaction_id', ''), p_event ->> 'id');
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
  v_raw_app_user text := btrim(COALESCE(p_event ->> 'app_user_id', ''));
  v_raw_orig_user text := btrim(COALESCE(p_event ->> 'original_app_user_id', ''));
  v_firing_ids bigint[];
  v_alert_key  text;
BEGIN
  IF COALESCE(auth.role(), current_user) NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'fn_iap_settle_event: service role only (caller %)', COALESCE(auth.role(), current_user)
      USING ERRCODE = '42501';
  END IF;
  IF v_event_id IS NULL OR v_event_id = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'missing_event_id');
  END IF;

  -- Resolve member UUID case-insensitively across app_user_id, original_app_user_id,
  -- and aliases (preferring an existing profile row when aliases include old IDs).
  WITH raw_candidates AS (
    SELECT 1 AS ord, v_raw_app_user AS val
    UNION ALL
    SELECT 2 AS ord, v_raw_orig_user AS val
    UNION ALL
    SELECT 3 + a.ord::int AS ord, btrim(a.val) AS val
      FROM jsonb_array_elements_text(
             CASE WHEN jsonb_typeof(p_event -> 'aliases') = 'array' THEN p_event -> 'aliases' ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS a(val, ord)
  ),
  uuid_candidates AS (
    SELECT rc.ord, lower(rc.val)::uuid AS uid
      FROM raw_candidates rc
     WHERE rc.val ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
  SELECT uc.uid
    INTO v_user_id
    FROM uuid_candidates uc
    LEFT JOIN public.profiles pr ON pr.id = uc.uid
   ORDER BY (pr.id IS NOT NULL) DESC, uc.ord ASC
   LIMIT 1;

  INSERT INTO public.iap_events (
    event_id, event_type, app_user_id, product_id, transaction_id,
    original_transaction_id, store, environment, raw, locked_at
  )
  VALUES (
    v_event_id,
    v_type,
    v_user_id,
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
      RETURN jsonb_build_object('success', false, 'error', 'lease_active', 'pending', true);
    END IF;
    UPDATE public.iap_events
       SET locked_at = now(),
           app_user_id = COALESCE(v_evt.app_user_id, v_user_id)
     WHERE event_id = v_event_id;
  END IF;

  v_user_id := COALESCE(v_evt.app_user_id, v_user_id);

  IF v_type IN ('TEST', 'TRANSFER', 'SUBSCRIBER_ALIAS', 'SUBSCRIPTION_PAUSED', 'SUBSCRIPTION_EXTENDED', 'TEMPORARY_ENTITLEMENT_GRANT') THEN
    v_result := jsonb_build_object('success', true, 'ignored', true, 'reason', 'no_settlement_for_type', 'type', v_type);
    UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
    RETURN v_result;
  END IF;

  IF v_user_id IS NULL THEN
    IF (v_raw_app_user <> '' AND v_raw_app_user NOT LIKE '$RCAnonymousID:%')
       OR (v_raw_orig_user <> '' AND v_raw_orig_user NOT LIKE '$RCAnonymousID:%') THEN
      BEGIN
        PERFORM public.fn_ca_diamond_incident(
          'IAP:unknown_user',
          'warning',
          NULL,
          0,
          'fn_iap_settle_event',
          jsonb_build_object(
            'event_id', v_event_id,
            'type', v_type,
            'product_id', v_product_id,
            'app_user_id', p_event ->> 'app_user_id',
            'original_app_user_id', p_event ->> 'original_app_user_id'
          )
        );
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
    END IF;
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

  v_price := COALESCE(
    CASE WHEN btrim(COALESCE(p_event ->> 'price', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
         THEN btrim(p_event ->> 'price')::numeric END,
    v_product.price_usd,
    0
  );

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
      -- Leave processed_at NULL so RevenueCat's HTTP 500 retry re-executes once profile replication completes.
      v_result := jsonb_build_object('success', false, 'error', 'profile_not_found');
      UPDATE public.iap_events SET processed_at = NULL, locked_at = NULL, result = v_result WHERE event_id = v_event_id;
      RETURN v_result;
    END IF;
    IF v_type IN ('NON_RENEWING_PURCHASE', 'INITIAL_PURCHASE') THEN
      SELECT * INTO v_pkg FROM public.diamond_packages WHERE package_key = v_product.package_key;
      IF NOT FOUND THEN
        v_result := jsonb_build_object('success', false, 'error', 'unknown_product', 'package_key', v_product.package_key);
        UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
        BEGIN
          PERFORM public.fn_ca_diamond_incident('IAP:unknown_product', 'critical', v_user_id, 0,
            'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'product_id', v_product_id, 'package_key', v_product.package_key));
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
          IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
            RAISE;
          END IF;
        END;
        RETURN v_result;
      END IF;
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
      IF COALESCE((v_settle ->> 'success')::boolean, false) IS NOT TRUE THEN
        -- Retryable settlement refusal (e.g. diamond_issuance_frozen): release lease without stamping processed_at!
        v_result := jsonb_build_object(
          'success', false,
          'error', COALESCE(v_settle ->> 'error', 'diamond_settlement_failed'),
          'kind', 'diamonds',
          'purchase_id', v_purchase_id,
          'settlement', v_settle
        );
        UPDATE public.iap_events SET processed_at = NULL, locked_at = NULL, result = v_result WHERE event_id = v_event_id;
        RETURN v_result;
      END IF;
      v_result := jsonb_build_object('success', true, 'kind', 'diamonds', 'purchase_id', v_purchase_id, 'settlement', v_settle);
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
      UPDATE public.iap_events SET processed_at = NULL, locked_at = NULL, result = v_result WHERE event_id = v_event_id;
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
              cancel_at_period_end = false, canceled_at = NULL, updated_at = now()
          WHERE public.vip_subscriptions.stripe_subscription_id IS NULL
             OR left(public.vip_subscriptions.stripe_subscription_id, 4) = 'iap:'
             OR left(public.vip_subscriptions.stripe_subscription_id, 8) = 'diamond_'
             OR public.vip_subscriptions.status NOT IN ('active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused');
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

  IF COALESCE((v_result ->> 'success')::boolean, false)
     AND NOT COALESCE((v_result ->> 'ignored')::boolean, false)
     AND to_regclass('public.operational_alert_events') IS NOT NULL
     AND to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NOT NULL THEN
    v_alert_key := 'revenuecat_iap:' || regexp_replace(COALESCE(NULLIF(v_txn, ''), v_event_id), '[^A-Za-z0-9:_-]', '_', 'g');
    SELECT array_agg(e.id ORDER BY e.id)
      INTO v_firing_ids
      FROM public.operational_alert_events e
     WHERE e.source = 'worldhub.revenuecat-webhook'
       AND e.alertname = 'RevenueCatIapSettlementUnconfirmed'
       AND e.status = 'firing'
       AND (
         e.event_key = v_alert_key
         OR e.event_key = 'revenuecat_iap:evt_' || regexp_replace(v_event_id, '[^A-Za-z0-9:_-]', '_', 'g')
         OR e.payload ->> 'event_id' = v_event_id
         OR (NULLIF(v_txn, '') IS NOT NULL AND e.payload ->> 'transaction_id' = v_txn)
       );
    IF COALESCE(array_length(v_firing_ids, 1), 0) > 0 THEN
      PERFORM public.fn_record_operational_alert(
        'worldhub.revenuecat-webhook',
        v_alert_key || ':resolved',
        'RevenueCatIapSettlementUnconfirmed',
        'resolved',
        'info',
        jsonb_build_object(
          'resolves', v_alert_key,
          'resolves_event_ids', to_jsonb(v_firing_ids),
          'event_id', v_event_id,
          'transaction_id', v_txn,
          'resolved_at', clock_timestamp()
        )
      );
    END IF;
  END IF;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_iap_settle_event(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_iap_settle_event(jsonb) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 5. public.fn_diamond_purchase_dispute(uuid, text, text, integer, timestamptz)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_diamond_purchase_dispute(
  p_purchase_id uuid,
  p_dispute_id text,
  p_event text,
  p_amount_cents integer,
  p_evidence_due_by timestamp with time zone DEFAULT NULL::timestamp with time zone
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre_user uuid;
  v_purchase public.diamond_purchases%ROWTYPE;
  v_charge_cents integer;
  v_claimed integer;
  v_reversal jsonb;
  v_frozen integer := 0;
  v_withdrawn jsonb;
  v_state text;
BEGIN
  IF p_purchase_id IS NULL OR COALESCE(p_dispute_id, '') = '' OR COALESCE(p_event, '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_arguments');
  END IF;
  IF p_event NOT IN ('charge.dispute.created', 'charge.dispute.funds_withdrawn',
                     'charge.dispute.closed:won', 'charge.dispute.closed:lost') THEN
    RETURN jsonb_build_object('success', false, 'error', 'unsupported_event', 'event', p_event);
  END IF;

  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before diamond_purchases FOR UPDATE.
  SELECT dp.user_id INTO v_pre_user FROM public.diamond_purchases dp WHERE dp.id = p_purchase_id;
  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR NO KEY UPDATE;
  END IF;

  SELECT * INTO v_purchase FROM public.diamond_purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;
  IF v_purchase.user_id IS NOT NULL AND v_purchase.user_id IS DISTINCT FROM v_pre_user THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_purchase.user_id FOR NO KEY UPDATE;
  END IF;

  INSERT INTO public.diamond_purchase_disputes (dispute_id, event, purchase_id, amount_cents)
  VALUES (p_dispute_id, p_event, p_purchase_id, p_amount_cents)
  ON CONFLICT (dispute_id, event) DO NOTHING;
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'event', p_event,
      'purchase_id', p_purchase_id, 'dispute_id', p_dispute_id);
  END IF;

  IF p_event = 'charge.dispute.created' THEN
    UPDATE public.diamond_purchase_lots SET frozen_at = COALESCE(frozen_at, now()) WHERE purchase_id = p_purchase_id;
    GET DIAGNOSTICS v_frozen = ROW_COUNT;
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR10:dispute_opened', 'critical', v_purchase.user_id,
        COALESCE(v_purchase.diamonds_amount, 0) + COALESCE(v_purchase.bonus_diamonds, 0),
        'fn_diamond_purchase_dispute',
        jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id, 'amount_cents', p_amount_cents,
          'lots_frozen', v_frozen, 'evidence_due_by', p_evidence_due_by,
          'note', CASE WHEN p_evidence_due_by IS NULL
                       THEN 'Stripe sent no evidence deadline with this event; check the dispute in the Stripe dashboard. A dispute lost by silence is a money defect (D10).'
                       ELSE 'Submit evidence before evidence_due_by or the dispute is lost by default (D10).' END));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN jsonb_build_object('success', true, 'event', p_event, 'purchase_id', p_purchase_id,
      'lots_frozen', v_frozen, 'evidence_due_by', p_evidence_due_by);

  ELSIF p_event = 'charge.dispute.funds_withdrawn' THEN
    v_charge_cents := round(COALESCE(v_purchase.price_usd, 0) * 100)::integer;
    IF v_charge_cents <= 0 THEN
      DELETE FROM public.diamond_purchase_disputes
       WHERE dispute_id = p_dispute_id AND event = p_event;
      BEGIN
        PERFORM public.fn_ca_diamond_incident('DR10:dispute_charge_amount_unknown', 'critical', v_purchase.user_id, NULL,
          'fn_diamond_purchase_dispute',
          jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id, 'price_usd', v_purchase.price_usd,
            'note', 'The purchase row carries no usable price, so the pro-rata reversal cannot be computed. Reversed nothing.'));
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
      RETURN jsonb_build_object('success', false, 'error', 'charge_amount_unknown', 'purchase_id', p_purchase_id);
    END IF;
    v_reversal := public.fn_diamond_purchase_refund(
      p_purchase_id, v_charge_cents, LEAST(COALESCE(p_amount_cents, v_charge_cents), v_charge_cents));
    IF COALESCE((v_reversal ->> 'success')::boolean, false) IS NOT TRUE THEN
      DELETE FROM public.diamond_purchase_disputes
       WHERE dispute_id = p_dispute_id AND event = p_event;
      RETURN jsonb_build_object(
        'success', false,
        'error', COALESCE(v_reversal ->> 'error', 'reversal_failed'),
        'purchase_id', p_purchase_id,
        'reversal', v_reversal
      );
    END IF;
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR10:dispute_funds_withdrawn', 'critical', v_purchase.user_id,
        COALESCE((v_reversal ->> 'refunded_diamonds')::integer, 0), 'fn_diamond_purchase_dispute',
        jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id, 'charge_cents', v_charge_cents,
          'withdrawn_cents', p_amount_cents, 'reversal', v_reversal));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN jsonb_build_object('success', true, 'event', p_event, 'purchase_id', p_purchase_id, 'reversal', v_reversal);

  ELSIF p_event = 'charge.dispute.closed:won' THEN
    UPDATE public.diamond_purchase_lots SET frozen_at = NULL WHERE purchase_id = p_purchase_id;
    GET DIAGNOSTICS v_frozen = ROW_COUNT;
    SELECT to_jsonb(d) INTO v_withdrawn FROM public.diamond_purchase_disputes d
     WHERE d.dispute_id = p_dispute_id AND d.event = 'charge.dispute.funds_withdrawn';
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR10:dispute_closed_won',
        CASE WHEN v_withdrawn IS NULL THEN 'info' ELSE 'critical' END, v_purchase.user_id,
        CASE WHEN v_withdrawn IS NULL THEN NULL ELSE COALESCE(v_purchase.refunded_diamonds, 0) END,
        'fn_diamond_purchase_dispute',
        jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id, 'lots_unfrozen', v_frozen,
          'reversal_before_win', v_withdrawn,
          'note', CASE WHEN v_withdrawn IS NULL THEN 'Dispute won; nothing had been reversed. The lot is spendable again.'
                       ELSE 'Dispute won AFTER funds_withdrawn reversed the grant: Stripe returns the funds and the player is owed the reversed diamonds. Re-credit through the Mint (class purchased) under a four-eyes adjustment.' END));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN jsonb_build_object('success', true, 'event', p_event, 'purchase_id', p_purchase_id,
      'lots_unfrozen', v_frozen, 'player_owed', v_withdrawn IS NOT NULL);

  ELSE
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR10:dispute_closed_lost', 'info', v_purchase.user_id, NULL,
        'fn_diamond_purchase_dispute',
        jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id,
          'note', 'Dispute lost. Any reversal booked by funds_withdrawn stands and the lot stays frozen.'));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN jsonb_build_object('success', true, 'event', p_event, 'purchase_id', p_purchase_id, 'reversal_stands', true);
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_diamond_purchase_dispute(uuid, text, text, integer, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_purchase_dispute(uuid, text, text, integer, timestamp with time zone) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 6. public.fn_ca_consume_purchase_lots(uuid, bigint)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_ca_consume_purchase_lots(p_user_id uuid, p_amount bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_left bigint := COALESCE(p_amount, 0);
  v_lot record;
  v_take bigint;
  v_consumed bigint := 0;
  v_state text;
  v_inner_state text;
BEGIN
  IF v_left <= 0 THEN
    RETURN 0;
  END IF;
  BEGIN
    FOR v_lot IN
      SELECT l.id, (l.issued - l.consumed - l.refunded - l.arena_reserved) AS avail
        FROM public.diamond_purchase_lots l
       WHERE l.user_id = p_user_id AND l.frozen_at IS NULL
         AND (l.issued - l.consumed - l.refunded - l.arena_reserved) > 0
       ORDER BY l.created_at, l.id
       FOR UPDATE
    LOOP
      EXIT WHEN v_left <= 0;
      v_take := LEAST(v_lot.avail, v_left);
      UPDATE public.diamond_purchase_lots SET consumed = consumed + v_take WHERE id = v_lot.id;
      v_left := v_left - v_take;
      v_consumed := v_consumed + v_take;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR9:purchase_lot_write_failed', 'critical', p_user_id, p_amount,
        'fn_ca_consume_purchase_lots', jsonb_build_object('sqlstate', v_state, 'message', SQLERRM));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_inner_state = RETURNED_SQLSTATE;
      IF v_inner_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END;
  RETURN v_consumed;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_consume_purchase_lots(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_consume_purchase_lots(uuid, bigint) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 7. public.fn_ca_diamond_incident(text, text, uuid, numeric, text, jsonb)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_ca_diamond_incident(
  p_rule text,
  p_severity text,
  p_user_id uuid,
  p_amount numeric,
  p_writer text,
  p_detail jsonb DEFAULT '{}'::jsonb
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sev text := COALESCE(p_severity, 'info');
  v_state text;
BEGIN
  -- Fixture accounts are not players (docs/DIAMOND-RULINGS.md): a rule filed against one is info
  -- unless it is critical. Horses are players and are never fixtures.
  IF v_sev <> 'critical' AND p_user_id IS NOT NULL AND public.fn_ca_is_fixture_account(p_user_id) THEN
    v_sev := 'info';
  END IF;
  INSERT INTO public.ca_diamond_incidents (rule, severity, user_id, amount, writer, detail)
  VALUES (p_rule, v_sev, p_user_id, p_amount, p_writer,
          COALESCE(p_detail, '{}'::jsonb) || CASE WHEN v_sev <> COALESCE(p_severity, 'info')
                                                  THEN jsonb_build_object('severity_requested', p_severity, 'fixture_account', true)
                                                  ELSE '{}'::jsonb END);
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
  IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
    RAISE;
  END IF;
  RAISE WARNING 'fn_ca_diamond_incident could not record % (%): %', p_rule, p_writer, SQLERRM;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_diamond_incident(text, text, uuid, numeric, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_diamond_incident(text, text, uuid, numeric, text, jsonb) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 8. public.fn_award_daily_mission_milestones(uuid)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_award_daily_mission_milestones(p_user_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_streak_receipt jsonb;
  v_streak integer;
  v_run_id uuid;
  v_started date;
  v_ended date;
  v_max integer;
  v_max_reward numeric;
  v_owed record;
  v_reference text;
  v_credit jsonb;
  v_paid numeric := 0;
  v_refused text;
  v_msg text;
  v_state text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'A Daily Missions milestone player is required';
  END IF;

  PERFORM public.fn_lock_daily_mission_user(p_user_id);
  v_streak_receipt := public.get_challenge_streak(p_user_id);
  v_streak := COALESCE((v_streak_receipt ->> 'streak')::integer, 0);
  v_run_id := NULLIF(v_streak_receipt ->> 'streakRunId', '')::uuid;
  v_started := NULLIF(v_streak_receipt ->> 'streakStartedOn', '')::date;
  v_ended := NULLIF(v_streak_receipt ->> 'streakEndedOn', '')::date;

  IF v_streak > 0 AND v_run_id IS NOT NULL AND v_started IS NOT NULL AND v_ended IS NOT NULL THEN
    SELECT max(days) INTO v_max
    FROM public.daily_challenge_milestones;

    SELECT reward_diamonds INTO v_max_reward
    FROM public.daily_challenge_milestones
    WHERE days = v_max;

    INSERT INTO public.daily_challenge_milestone_claims (
      user_id,
      streak_run_id,
      streak_started_on,
      milestone_days,
      reward_diamonds
    )
    SELECT p_user_id, v_run_id, v_started, due.days, due.reward_diamonds
    FROM (
      SELECT days, reward_diamonds
      FROM public.daily_challenge_milestones
      WHERE days <= v_streak
      UNION ALL
      SELECT day, v_max_reward
      FROM generate_series(
        v_max + 30,
        v_max + ((v_streak - v_max) / 30) * 30,
        30
      ) day
    ) due
    ON CONFLICT DO NOTHING;
  END IF;

  v_refused := COALESCE(current_setting('ca.daily_mission_milestones_refused', true), '');
  FOR v_owed IN
    SELECT c.streak_run_id, c.milestone_days, c.reward_diamonds
      FROM public.daily_challenge_milestone_claims c
     WHERE c.user_id = p_user_id
       AND c.reward_diamonds > 0
       AND NOT EXISTS (
         SELECT 1 FROM public.diamond_transactions t
          WHERE t.user_id = c.user_id
            AND t.reference_id = 'daily_mission_milestones:' || c.user_id::text || ':'
                                 || c.streak_run_id::text || ':' || c.milestone_days::text)
     ORDER BY c.claimed_at, c.milestone_days
  LOOP
    v_reference := 'daily_mission_milestones:' || p_user_id::text || ':'
                   || v_owed.streak_run_id::text || ':' || v_owed.milestone_days::text;
    CONTINUE WHEN position(',' || v_reference || ',' IN ',' || v_refused || ',') > 0;
    BEGIN
      v_credit := public.add_diamonds_to_balance(
        p_user_id,
        v_owed.reward_diamonds::integer,
        'daily_mission_milestone',
        'Daily Missions streak circuit',
        v_reference
      );
      IF COALESCE((v_credit ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Daily Missions streak milestone could not be credited: %',
          COALESCE(v_credit ->> 'error', 'unknown');
      END IF;
      v_paid := v_paid + v_owed.reward_diamonds;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      v_refused := concat_ws(',', NULLIF(v_refused, ''), v_reference);
      PERFORM set_config('ca.daily_mission_milestones_refused', v_refused, true);
      PERFORM public.fn_ca_diamond_incident(
        'CH3:milestone_refused', 'warning', p_user_id, v_owed.reward_diamonds,
        'fn_award_daily_mission_milestones',
        jsonb_build_object(
          'milestone_days', v_owed.milestone_days,
          'streak_run_id', v_owed.streak_run_id,
          'reference_id', v_reference,
          'refused_by', v_msg,
          'owed', true,
          'note', 'The milestone stays owed. The player''s next daily claim pays it; nothing is forfeited.'));
    END;
  END LOOP;

  RETURN v_paid;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_award_daily_mission_milestones(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_award_daily_mission_milestones(uuid) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 9. public.reverse_vip_gift_atomic(uuid, integer, text, text)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.reverse_vip_gift_atomic(
  p_gift uuid,
  p_refunded integer,
  p_dispute text DEFAULT NULL::text,
  p_dispute_id text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre_recipient uuid;
  g public.vip_gifts%ROWTYPE;
  blocked boolean;
  v_card_tier text;
  v_card_end timestamptz;
  v_card_wins boolean;
BEGIN
  -- Canonical per-user lock order: lock recipient profile FOR UPDATE before vip_gifts FOR UPDATE.
  SELECT vg.recipient_id INTO v_pre_recipient FROM public.vip_gifts vg WHERE vg.id = p_gift;
  IF v_pre_recipient IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_recipient FOR UPDATE;
  END IF;

  SELECT * INTO g FROM public.vip_gifts WHERE id = p_gift FOR UPDATE;
  IF NOT FOUND OR g.method <> 'card' OR p_refunded IS NULL OR p_refunded < 0 OR p_refunded > g.amount OR
     (p_dispute IS NOT NULL AND p_dispute NOT IN ('open', 'won', 'lost')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_reversal');
  END IF;
  IF g.recipient_id IS NOT NULL AND g.recipient_id IS DISTINCT FROM v_pre_recipient THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = g.recipient_id FOR UPDATE;
  END IF;

  -- Refunds are monotonic. A late created event cannot reopen a closed dispute.
  UPDATE public.vip_gifts
     SET refunded_amount = greatest(refunded_amount, p_refunded),
         dispute_id = COALESCE(p_dispute_id, dispute_id),
         dispute_status = CASE WHEN dispute_status IN ('won', 'lost') AND p_dispute = 'open' THEN dispute_status
                               ELSE COALESCE(p_dispute, dispute_status) END
   WHERE id = g.id
   RETURNING * INTO g;

  blocked := g.refunded_amount >= g.amount OR g.dispute_status IN ('open', 'lost');
  IF blocked THEN
    -- Never take back a month a live Card subscription paid for (2026-12-17):
    -- the restored term is the later of the pre-gift term and the paid period.
    SELECT t.tier, t.period_end INTO v_card_tier, v_card_end FROM public.vip_live_card_term(g.recipient_id) t;
    v_card_wins := v_card_end IS NOT NULL AND COALESCE(g.previous_entitlement ->> 'tier', '') <> 'lifetime' AND
      v_card_end > COALESCE((g.previous_entitlement ->> 'expires_at')::timestamptz, '-infinity'::timestamptz);
    UPDATE public.profiles
       SET is_vip = CASE WHEN v_card_wins THEN true ELSE COALESCE((g.previous_entitlement ->> 'is_vip')::boolean, false) END,
           vip_tier = CASE WHEN v_card_wins THEN v_card_tier ELSE g.previous_entitlement ->> 'tier' END,
           vip_expires_at = CASE WHEN v_card_wins THEN v_card_end ELSE (g.previous_entitlement ->> 'expires_at')::timestamptz END,
           vip_gift_id = NULL,
           updated_at = now()
     WHERE id = g.recipient_id AND vip_gift_id = g.id;
    UPDATE public.vip_gifts SET status = CASE WHEN refunded_amount >= amount THEN 'refunded' ELSE 'disputed' END WHERE id = g.id;
  ELSIF g.status = 'disputed' THEN
    IF g.redeemed_at IS NULL THEN
      UPDATE public.vip_gifts SET status = 'available' WHERE id = g.id;
    ELSE
      UPDATE public.profiles
         SET is_vip = true,
             vip_tier = g.granted_entitlement ->> 'tier',
             vip_expires_at = (g.granted_entitlement ->> 'expires_at')::timestamptz,
             vip_gift_id = g.id,
             updated_at = now()
       WHERE id = g.recipient_id
         AND vip_gift_id IS NULL
         AND (is_vip, vip_tier, vip_expires_at) IS NOT DISTINCT FROM
             ((g.previous_entitlement ->> 'is_vip')::boolean,
              g.previous_entitlement ->> 'tier',
              (g.previous_entitlement ->> 'expires_at')::timestamptz);
      UPDATE public.vip_gifts SET status = 'redeemed' WHERE id = g.id;
    END IF;
  END IF;
  RETURN jsonb_build_object('success', true);
END
$function$;

REVOKE ALL ON FUNCTION public.reverse_vip_gift_atomic(uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_vip_gift_atomic(uuid, integer, text, text) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 10. public.return_vip_gift_atomic(uuid, uuid)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.return_vip_gift_atomic(p_user uuid, p_gift uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre_sender uuid;
  g public.vip_gifts%ROWTYPE;
  w jsonb;
BEGIN
  -- Canonical per-user lock order: lock sender profile FOR UPDATE before vip_gifts FOR UPDATE
  -- because add_diamonds_to_balance(g.sender_id, ...) locks profiles WHERE id = g.sender_id FOR UPDATE.
  SELECT vg.sender_id INTO v_pre_sender FROM public.vip_gifts vg WHERE vg.id = p_gift;
  IF v_pre_sender IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_sender FOR UPDATE;
  END IF;

  SELECT * INTO g FROM public.vip_gifts WHERE id = p_gift FOR UPDATE;
  IF NOT FOUND OR p_user IS NULL OR p_user NOT IN (g.sender_id, g.recipient_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'gift_not_found');
  END IF;
  IF g.sender_id IS NOT NULL AND g.sender_id IS DISTINCT FROM v_pre_sender THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = g.sender_id FOR UPDATE;
  END IF;

  IF g.method <> 'diamonds' THEN
    RETURN jsonb_build_object('success', false, 'error', 'wrong_method');
  END IF;
  IF g.status = 'refunded' THEN
    RETURN jsonb_build_object('success', true, 'duplicate', true);
  END IF;
  IF g.status <> 'available' THEN
    RETURN jsonb_build_object('success', false, 'error', 'gift_not_returnable');
  END IF;
  w := public.add_diamonds_to_balance(
    g.sender_id, g.amount, 'refund', 'Returned VIP Gift',
    'vip-gift-return:' || g.id::text, g.recipient_id
  );
  IF NOT COALESCE((w ->> 'success')::boolean, false) THEN
    RETURN jsonb_build_object('success', false, 'error', COALESCE(w ->> 'error', 'wallet_refused'));
  END IF;
  UPDATE public.vip_gifts SET status = 'refunded', refunded_amount = amount WHERE id = g.id;
  RETURN jsonb_build_object('success', true);
END
$function$;

REVOKE ALL ON FUNCTION public.return_vip_gift_atomic(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.return_vip_gift_atomic(uuid, uuid) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 11. public.fn_ca_commerce_execute_approved_refunds(uuid, integer)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_ca_commerce_execute_approved_refunds(p_lease_token uuid, p_limit integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ids uuid[];
  v_id uuid;
  v_r public.ca_commerce_refund_requests;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_refunded integer := 0;
  v_owed integer := 0;
  v_failed integer := 0;
  v_title text;
  v_url text;
  v_reason_words text;
  v_owed_reason text;
  v_state text;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' AND session_user <> 'postgres' THEN
    RAISE EXCEPTION 'Service Role Required';
  END IF;
  IF p_lease_token IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'lease_token_required');
  END IF;
  WITH due AS (
    SELECT r.id FROM public.ca_commerce_refund_requests r
     WHERE r.state IN ('approved', 'owed') AND (r.lease_until IS NULL OR r.lease_until <= clock_timestamp())
     ORDER BY r.decided_at, r.id
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50))
     FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.ca_commerce_refund_requests r
       SET lease_token = p_lease_token, lease_until = clock_timestamp() + interval '2 minutes', attempts = r.attempts + 1, updated_at = now()
      FROM due WHERE r.id = due.id
    RETURNING r.id, r.decided_at
  )
  SELECT array_agg(id ORDER BY decided_at, id) INTO v_ids FROM claimed;

  FOREACH v_id IN ARRAY COALESCE(v_ids, '{}'::uuid[]) LOOP
    SELECT * INTO v_r FROM public.ca_commerce_refund_requests WHERE id = v_id;
    v_title := COALESCE((SELECT l ->> 'title' FROM public.ca_commerce_purchases p, jsonb_array_elements(p.lines) l
                          WHERE p.id = v_r.purchase_id AND (l ->> 'index')::integer = v_r.line_index), 'This Service');
    v_url := '/hub/club-arena/' || v_r.scope_kind || 's/' || v_r.scope_id::text || '/diamond-costs';
    BEGIN
      v_res := public.fn_ca_commerce_refund(v_r.purchase_id, v_r.line_index, v_r.approved_amount,
        'Refund Request ' || v_r.id::text || ': ' || initcap(replace(v_r.reason_code, '_', ' ')), v_r.id::text);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      v_res := jsonb_build_object('success', false, 'error', 'unexpected_error', 'detail', SQLERRM, 'retry_same_request_key', true);
    END;
    IF COALESCE((v_res ->> 'success')::boolean, false) THEN
      UPDATE public.ca_commerce_refund_requests
         SET state = 'refunded', refund_id = (v_res ->> 'refund_id')::uuid, executed_at = now(), owed_reason = NULL, last_error = NULL,
             lease_token = NULL, lease_until = NULL, updated_at = now()
       WHERE id = v_r.id;
      INSERT INTO public.ca_commerce_events (kind, actor_id, scope_kind, scope_id, reference_id, detail)
      VALUES ('refund_request_executed', NULL, v_r.scope_kind, v_r.scope_id, v_r.id,
              jsonb_build_object('refund_id', v_res ->> 'refund_id', 'gross', v_res -> 'gross', 'is_replay', v_res -> 'is_replay', 'attempts', v_r.attempts));
      v_refunded := v_refunded + 1;
      v_results := v_results || jsonb_build_object('request_id', v_r.id, 'outcome', 'refunded', 'refund_id', v_res ->> 'refund_id');
    ELSIF COALESCE((v_res ->> 'retry_same_request_key')::boolean, false)
          OR v_res ->> 'error' IN ('staff_required', 'refund_requires_service_route') THEN
      v_owed_reason := CASE WHEN v_res ->> 'error' = 'refund_refused' AND COALESCE(v_res ->> 'detail', '') ~ '^[a-z_]{3,60}$'
                            THEN v_res ->> 'detail' ELSE COALESCE(v_res ->> 'error', 'unknown') END;
      v_reason_words := initcap(replace(v_owed_reason, '_', ' '));
      UPDATE public.ca_commerce_refund_requests
         SET state = 'owed', owed_reason = v_owed_reason, last_error = left(COALESCE(v_res ->> 'error', '') || ': ' || COALESCE(v_res ->> 'detail', ''), 500),
             lease_token = NULL, lease_until = NULL, updated_at = now()
       WHERE id = v_r.id;
      IF v_r.state <> 'owed' THEN
        INSERT INTO public.ca_commerce_events (kind, actor_id, scope_kind, scope_id, reference_id, detail)
        VALUES ('refund_request_owed', NULL, v_r.scope_kind, v_r.scope_id, v_r.id, v_res);
        PERFORM public.fn_ca_commerce_notice(v_r.payer_id, 'refund-owed:' || v_r.id::text, 'club_commerce_refund_owed',
          'Refund Owed: ' || to_char(v_r.approved_amount, 'FM999,999,999,990') || ' Diamonds',
          'Your Approved Refund Of ' || to_char(v_r.approved_amount, 'FM999,999,999,990') || ' Diamonds For ' || v_title
            || ' Could Not Be Added To Your Balance Yet (' || v_reason_words || '). It Stays Owed To You And Is Paid As Soon As Your Balance Can Receive It.',
          v_url, jsonb_build_object('request_id', v_r.id, 'owed_reason', v_owed_reason));
      END IF;
      v_owed := v_owed + 1;
      v_results := v_results || jsonb_build_object('request_id', v_r.id, 'outcome', 'owed', 'reason', v_owed_reason);
    ELSE
      v_reason_words := initcap(replace(COALESCE(v_res ->> 'error', 'unknown'), '_', ' '));
      UPDATE public.ca_commerce_refund_requests
         SET state = 'failed', last_error = COALESCE(v_res ->> 'error', 'unknown'), owed_reason = NULL,
             lease_token = NULL, lease_until = NULL, updated_at = now()
       WHERE id = v_r.id;
      INSERT INTO public.ca_commerce_events (kind, actor_id, scope_kind, scope_id, reference_id, detail)
      VALUES ('refund_request_failed', NULL, v_r.scope_kind, v_r.scope_id, v_r.id, v_res);
      PERFORM public.fn_ca_commerce_notice(v_r.payer_id, 'refund-failed:' || v_r.id::text, 'club_commerce_refund_failed',
        'Refund Could Not Be Completed',
        'Your Approved Refund For ' || v_title || ' Could Not Be Completed (' || v_reason_words || '). Platform Staff Can See This Request.',
        v_url, jsonb_build_object('request_id', v_r.id, 'error', v_res ->> 'error'));
      v_failed := v_failed + 1;
      v_results := v_results || jsonb_build_object('request_id', v_r.id, 'outcome', 'failed', 'reason', v_res ->> 'error');
    END IF;
  END LOOP;
  RETURN jsonb_build_object('success', true, 'claimed', COALESCE(array_length(v_ids, 1), 0),
    'refunded', v_refunded, 'owed', v_owed, 'failed', v_failed, 'results', v_results);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_commerce_execute_approved_refunds(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_commerce_execute_approved_refunds(uuid, integer) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 12. public.fn_growth_apply_play_grant(uuid, integer, text, text, uuid, text)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_growth_apply_play_grant(
  p_user uuid,
  p_amount integer,
  p_source text,
  p_idempotency_key text,
  p_counterparty uuid,
  p_note text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.growth_play_chip_grants%ROWTYPE;
  v_op uuid;
  v_res jsonb;
  v_try integer := 0;
  v_err text;
  v_state text;
BEGIN
  IF p_user IS NULL OR p_amount IS NULL OR p_amount <= 0 OR p_amount > 100000
     OR p_source IS NULL OR p_source NOT IN ('arena_referral_referrer', 'arena_referral_referee')
     OR p_idempotency_key IS NULL OR length(p_idempotency_key) < 8 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid');
  END IF;

  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before growth-grant and fn_promo_disburse.
  PERFORM 1 FROM public.profiles p WHERE p.id = p_user FOR NO KEY UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('growth-grant:' || p_idempotency_key));

  INSERT INTO public.growth_play_chip_grants
    (user_id, amount, source, idempotency_key, counterparty_user_id, note, status)
  VALUES
    (p_user, p_amount, p_source, p_idempotency_key, p_counterparty, p_note, 'pending')
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_row
    FROM public.growth_play_chip_grants
   WHERE idempotency_key = p_idempotency_key
   FOR UPDATE;

  IF v_row.status = 'posted' THEN
    RETURN jsonb_build_object(
      'granted', false, 'duplicate', true,
      'amount', v_row.amount, 'source', v_row.source, 'status', 'posted'
    );
  END IF;

  v_op := md5('growth:' || p_idempotency_key)::uuid;
  LOOP
    v_try := v_try + 1;
    BEGIN
      v_res := public.fn_promo_disburse(
        'union',
        'fade0000-0000-0000-0000-000000000001'::uuid,
        'player',
        p_user,
        p_amount,
        COALESCE(p_note, 'Play chip grant'),
        NULL,
        v_op
      );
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
      UPDATE public.growth_play_chip_grants
         SET status = 'pending_club', error = left(v_err, 400)
       WHERE idempotency_key = p_idempotency_key;
      RETURN jsonb_build_object('granted', false, 'pending', true, 'reason', left(v_err, 400), 'status', 'pending_club');
    END;
  END LOOP;

  IF COALESCE((v_res ->> 'success')::boolean, false) THEN
    UPDATE public.growth_play_chip_grants
       SET status = 'posted', posted_at = now(), op_id = v_op, error = NULL
     WHERE idempotency_key = p_idempotency_key;
    RETURN jsonb_build_object(
      'granted', true, 'duplicate', false,
      'amount', p_amount, 'source', p_source, 'status', 'posted'
    );
  END IF;

  UPDATE public.growth_play_chip_grants
     SET status = 'pending_club',
         error = COALESCE(v_res ->> 'error', 'not_in_club'),
         op_id = v_op
   WHERE idempotency_key = p_idempotency_key;
  RETURN jsonb_build_object(
    'granted', false, 'pending', true, 'duplicate', false,
    'reason', COALESCE(v_res ->> 'error', 'not_in_club'),
    'status', 'pending_club', 'amount', p_amount, 'source', p_source
  );
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
  IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
    RAISE;
  END IF;
  UPDATE public.growth_play_chip_grants
     SET status = 'pending_club', error = left(v_err, 400)
   WHERE idempotency_key = p_idempotency_key;
  RETURN jsonb_build_object('granted', false, 'pending', true, 'reason', left(v_err, 400), 'status', 'pending_club');
END
$function$;

REVOKE ALL ON FUNCTION public.fn_growth_apply_play_grant(uuid, integer, text, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_growth_apply_play_grant(uuid, integer, text, text, uuid, text) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 13. public.fn_sp_announcement_award_run()
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_sp_announcement_award_run()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '120s'
AS $function$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  r record;
  v_club uuid;
  v_res jsonb;
  v_paid int := 0;
  v_wait int := 0;
  v_fail int := 0;
  v_amt text;
  v_try int;
  v_err text;
  v_state text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role only' USING ERRCODE = '42501';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('fn_sp_announcement_award_run')) THEN
    RETURN jsonb_build_object('already_running', true);
  END IF;
  FOR r IN
    SELECT x.*, a.slug, a.chips, a.title
      FROM sp_player_announcement_recipients x
      JOIN sp_player_announcements a ON a.id = x.announcement_id
     WHERE x.status IN ('owed', 'failed') AND x.attempts < 50
     ORDER BY x.created_at
     FOR UPDATE OF x SKIP LOCKED
  LOOP
    IF EXISTS (
      SELECT 1 FROM chip_transactions c
       WHERE c.transaction_type = 'promo_disbursement'
         AND c.metadata ->> 'op_id' = r.op_id::text
    ) THEN
      UPDATE sp_player_announcement_recipients
         SET status = 'awarded', awarded_at = COALESCE(awarded_at, now()), updated_at = now()
       WHERE announcement_id = r.announcement_id AND user_id = r.user_id;
      CONTINUE;
    END IF;
    v_club := NULL;
    SELECT cm.club_id INTO v_club
      FROM club_members cm
      JOIN union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = r.user_id
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     ORDER BY cm.updated_at DESC NULLS LAST
     LIMIT 1;
    IF v_club IS NULL THEN
      v_wait := v_wait + 1;
      CONTINUE;
    END IF;
    v_try := 0;
    LOOP
      v_try := v_try + 1;
      BEGIN
        v_res := public.fn_promo_disburse(
          'union', v_union, 'player', r.user_id, r.chips,
          r.title || ' - ' || r.chips || ' chips from the Midway Union', v_club, r.op_id
        );
        EXIT;
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
        IF v_state = '55P03' AND v_try < 4 THEN
          PERFORM pg_sleep(0.10);
          CONTINUE;
        END IF;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
        v_res := jsonb_build_object('success', false, 'error', v_err);
        EXIT;
      END;
    END LOOP;
    IF COALESCE((v_res ->> 'success')::boolean, false) THEN
      UPDATE sp_player_announcement_recipients
         SET status = 'awarded',
             club_id = v_club,
             transaction_id = NULLIF(v_res ->> 'transaction_id', '')::uuid,
             awarded_at = now(),
             updated_at = now(),
             last_error = NULL,
             attempts = attempts + 1
       WHERE announcement_id = r.announcement_id AND user_id = r.user_id;
      v_paid := v_paid + 1;
      IF r.landed_notified_at IS NULL AND r.push_raised_at IS NOT NULL AND r.push_raised_at < now() - interval '1 minute' THEN
        v_amt := to_char(r.chips, 'FM999990.##');
        BEGIN
          PERFORM public.fn_raise_notification(
            r.user_id, 'announcement_chips_landed',
            v_amt || ' Chips Just Landed In Your Wallet',
            'Your ' || v_amt || ' chips from the Midway Union (' || r.title || ') are in your wallet. Good luck out there!',
            '/hub/club-arena/',
            jsonb_build_object('announcement', r.slug, 'amount', r.chips, 'club_id', v_club)
          );
          UPDATE sp_player_announcement_recipients
             SET landed_notified_at = now()
           WHERE announcement_id = r.announcement_id AND user_id = r.user_id;
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
          IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
            RAISE;
          END IF;
        END;
      END IF;
    ELSE
      UPDATE sp_player_announcement_recipients
         SET status = 'failed',
             last_error = left(v_res ->> 'error', 300),
             attempts = attempts + 1,
             updated_at = now()
       WHERE announcement_id = r.announcement_id AND user_id = r.user_id;
      v_fail := v_fail + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('paid', v_paid, 'waiting_for_club', v_wait, 'failed', v_fail, 'ran_at', now());
END
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_announcement_award_run() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_announcement_award_run() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 14. public.fn_ca_kingfish_signup_bonus_on_event()
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_ca_kingfish_signup_bonus_on_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kings constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_claims text := current_setting('request.jwt.claims', true);
  v_role   text := current_setting('request.jwt.claim.role', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v_state  text;
BEGIN
  IF TG_TABLE_NAME = 'club_invite_attributions'
     AND (to_jsonb(NEW) ->> 'status') IS DISTINCT FROM 'joined' THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = NEW.user_id
       -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215
       AND (p.phone_verified IS TRUE AND smarter_private.vip_signup_promo_qualified(NEW.user_id))
  ) THEN
    RETURN NULL;
  END IF;

  BEGIN
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM public.fn_ca_signup_bonus(NEW.user_id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    RAISE WARNING 'fn_ca_signup_bonus(%) failed: %', NEW.user_id, SQLERRM;
  END;

  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_kingfish_signup_bonus_on_event() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_kingfish_signup_bonus_on_event() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 15. public.fn_ca_signup_bonus_on_member()
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_on_member()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_claims text := current_setting('request.jwt.claims', true);
  v_role   text := current_setting('request.jwt.claim.role', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v_state  text;
BEGIN
  IF COALESCE(current_setting('app.signup_bonus_door', true), '') = '1'
     OR COALESCE(NEW.status, 'active') NOT IN ('active', 'approved')
     OR NOT EXISTS (SELECT 1 FROM public.union_clubs uc
                     WHERE uc.club_id = NEW.club_id AND uc.union_id = 'fade0000-0000-0000-0000-000000000001')
     OR NOT EXISTS (SELECT 1 FROM public.profiles p
                     WHERE p.id = NEW.user_id
                       -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215
                       AND p.phone_verified IS TRUE AND smarter_private.vip_signup_promo_qualified(NEW.user_id))
  THEN
    RETURN NULL;
  END IF;

  BEGIN
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM public.fn_ca_signup_bonus(NEW.user_id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    RAISE WARNING 'fn_ca_signup_bonus(%) on join failed: %', NEW.user_id, SQLERRM;
  END;

  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus_on_member() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus_on_member() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 16. public.fn_bankroll_challenge_my_status()
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_my_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_entry record;
  v_club_name text;
  v_balance numeric;
  v_on_table numeric;
  v_in_event boolean;
  v_claims text;
  v_role   text;
  v_sub    text;
  v_state  text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('signed_in', false, 'enrolled', false,
      'start_amount', 25, 'target_amount', 1000, 'bonus_amount', 2500, 'time_limit_days', 45,
      'vip_target_upgraded', false);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards a
                  WHERE a.user_id = v_uid AND a.status = 'awarded')
     AND EXISTS (SELECT 1 FROM public.profiles p
                  WHERE p.id = v_uid AND p.phone_verified IS TRUE
                    -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215
                    AND smarter_private.vip_signup_promo_qualified(v_uid)) THEN
    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      PERFORM public.fn_ca_signup_bonus(v_uid);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      RAISE WARNING 'fn_ca_signup_bonus(%) from status failed: %', v_uid, SQLERRM;
    END;
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  END IF;

  SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('signed_in', true, 'enrolled', false,
      'start_amount', 25, 'target_amount', 1000, 'bonus_amount', 2500, 'time_limit_days', 45,
      'vip_target_upgraded', false);
  END IF;

  IF v_entry.status = 'active' THEN
    IF smarter_private.bankroll_challenge_has_chip_dumping(v_uid) THEN
      v_claims := current_setting('request.jwt.claims', true);
      v_role := current_setting('request.jwt.claim.role', true);
      v_sub := current_setting('request.jwt.claim.sub', true);
      BEGIN
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        PERFORM set_config('request.jwt.claim.sub', '', true);
        PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
        PERFORM public.fn_ca_bankroll_challenge_end(v_uid, 'chip_dumping', 'chip_dumping_detected_on_status');
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
        PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
        PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
        RAISE WARNING 'fn_ca_bankroll_challenge_end(%) chip_dumping from status failed: %', v_uid, SQLERRM;
      END;
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
    ELSIF clock_timestamp() > v_entry.started_at + interval '45 days' THEN
      v_claims := current_setting('request.jwt.claims', true);
      v_role := current_setting('request.jwt.claim.role', true);
      v_sub := current_setting('request.jwt.claim.sub', true);
      BEGIN
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        PERFORM set_config('request.jwt.claim.sub', '', true);
        PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
        PERFORM public.fn_ca_bankroll_challenge_end(v_uid, 'expired', '45_day_cap_exceeded');
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
        PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
        PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
        RAISE WARNING 'fn_ca_bankroll_challenge_end(%) expired from status failed: %', v_uid, SQLERRM;
      END;
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
    END IF;
  END IF;

  IF v_entry.status = 'completed' AND v_entry.bonus_transaction_id IS NULL THEN
    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      PERFORM public.fn_ca_bankroll_challenge_pay_bonus(v_uid);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      RAISE WARNING 'fn_ca_bankroll_challenge_pay_bonus(%) from status failed: %', v_uid, SQLERRM;
    END;
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
    SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
  END IF;

  SELECT COALESCE(cm.chip_balance, 0) INTO v_balance
    FROM public.club_members cm WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_uid;
  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_entry.club_id;
  SELECT COALESCE(sum(s.stack), 0) INTO v_on_table
    FROM public.table_seats s WHERE s.user_id = v_uid AND s.left_at IS NULL;
  SELECT EXISTS (SELECT 1 FROM public.tournament_players tp
                  WHERE tp.user_id = v_uid AND tp.status IN ('registered', 'playing')) INTO v_in_event;
  RETURN jsonb_build_object(
    'signed_in', true,
    'enrolled', true,
    'status', v_entry.status,
    'club_id', v_entry.club_id,
    'club_name', v_club_name,
    'ended_reason', v_entry.ended_reason,
    'started_at', v_entry.started_at,
    'expires_at', v_entry.started_at + interval '45 days',
    'time_limit_days', COALESCE(v_entry.time_limit_days, 45),
    'ended_at', v_entry.ended_at,
    'completed_at', v_entry.completed_at,
    'start_amount', v_entry.start_amount,
    'target_amount', v_entry.target_amount,
    'vip_target_upgraded', (v_entry.target_amount = 1500),
    'bonus_amount', v_entry.bonus_amount,
    'bonus_paid', v_entry.bonus_transaction_id IS NOT NULL,
    'wallet_balance', round(COALESCE(v_balance, 0), 2),
    'on_table', round(COALESCE(v_on_table, 0), 2),
    'in_tournament', COALESCE(v_in_event, false),
    'peak_balance', round(v_entry.peak_balance, 2),
    'chips_gone', v_entry.status = 'active' AND COALESCE(v_balance, 0) <= 0
                  AND COALESCE(v_on_table, 0) <= 0 AND NOT COALESCE(v_in_event, false)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_my_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_my_status() TO authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 17. public.fn_ca_bankroll_challenge_on_diamonds()
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_diamonds()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_claims text := current_setting('request.jwt.claims', true);
  v_role   text := current_setting('request.jwt.claim.role', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v_state  text;
BEGIN
  IF NEW.user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.ca_bankroll_challenge_entries e
     WHERE e.user_id = NEW.user_id AND e.status = 'active'
  ) THEN
    RETURN NULL;
  END IF;

  BEGIN
    IF NEW.transaction_type = 'mint'
       AND NEW.amount = 500
       AND (
         COALESCE(NEW.reference_id, '') = 'vip-signup:' || NEW.user_id::text
         OR COALESCE(NEW.metadata ->> 'op_id', '') = 'vip-signup:' || NEW.user_id::text
       )
       AND smarter_private.vip_signup_promo_qualified(NEW.user_id) THEN
      UPDATE public.ca_bankroll_challenge_entries
         SET target_amount = 1500,
             updated_at = clock_timestamp()
       WHERE user_id = NEW.user_id
         AND status = 'active'
         AND target_amount < 1500;
      RETURN NULL;
    END IF;

    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM public.fn_ca_bankroll_challenge_end(
      NEW.user_id,
      CASE WHEN NEW.transaction_type = 'purchase' THEN 'diamond_purchase' ELSE 'diamond_transfer' END,
      NEW.transaction_type);
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    RAISE WARNING 'bankroll challenge diamond check for % failed: %', NEW.user_id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_on_diamonds() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_on_diamonds() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 18. public.fn_ca_bankroll_challenge_on_ledger()
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- BANKROLL_CHALLENGE_LEDGER_20261202
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
  -- BANKROLL_CHALLENGE_VIP_1500_20261221
  -- VIP_TRANSIENT_CONCURRENCY_PROPAGATION_20261222
  v_inflow  boolean := NEW.to_type IN ('player_wallet', 'promo_wallet');
  v_user    uuid := CASE WHEN NEW.to_type IN ('player_wallet', 'promo_wallet')
                         THEN NEW.to_entity_id ELSE NEW.from_entity_id END;
  v_entry   record;
  v_source  text := COALESCE(NEW.from_type, '') || ':' || COALESCE(NEW.category, '');
  v_op      text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id', '');
  v_balance numeric;
  v_pre     numeric;
  v_post    numeric;
  v_proven  numeric;
  v_claims  text := current_setting('request.jwt.claims', true);
  v_role    text := current_setting('request.jwt.claim.role', true);
  v_sub     text := current_setting('request.jwt.claim.sub', true);
  v_state   text;
BEGIN
  IF NEW.status IS DISTINCT FROM 'posted' OR v_user IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.ca_bankroll_challenge_entries e
     WHERE e.user_id = v_user AND e.status = 'active'
  ) THEN
    RETURN NULL;
  END IF;

  BEGIN
    SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries
     WHERE user_id = v_user AND status = 'active'
     FOR UPDATE;
    IF NOT FOUND OR COALESCE(NEW.amount, 0) <= 0 THEN
      RETURN NULL;
    END IF;

    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

    IF COALESCE(NEW.created_at, clock_timestamp()) > v_entry.started_at + interval '45 days'
       OR clock_timestamp() > v_entry.started_at + interval '45 days' THEN
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'expired', '45_day_cap_exceeded');
    ELSIF smarter_private.bankroll_challenge_has_chip_dumping(v_user) THEN
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'chip_dumping', 'chip_dumping_detected');
    ELSIF NOT v_inflow THEN
      IF NEW.to_type NOT IN ('table_stack', 'prize_liability', 'escrow')
         AND NEW.club_id = v_entry.club_id
         AND COALESCE((SELECT cm.chip_balance FROM public.club_members cm
                        WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_user), 0) <= 0
         AND NOT EXISTS (SELECT 1 FROM public.table_seats s
                          WHERE s.user_id = v_user AND s.left_at IS NULL AND COALESCE(s.stack, 0) > 0)
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp
                          WHERE tp.user_id = v_user AND tp.status IN ('registered', 'playing')) THEN
        PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'busted', 'outflow:' || v_source);
      END IF;
    ELSIF NEW.club_id = v_entry.club_id
          AND smarter_private.bankroll_challenge_is_vip_signup_chip_credit(
            v_user, v_entry.club_id, NEW.from_type, NEW.from_entity_id,
            NEW.to_type, NEW.category, NEW.amount, v_op
          ) THEN
      SELECT COALESCE(cm.chip_balance, 0) INTO v_balance
        FROM public.club_members cm
       WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_user;
      v_post := GREATEST(COALESCE(v_balance, 0), COALESCE(NEW.post_to_balance, 0), NEW.amount);
      UPDATE public.ca_bankroll_challenge_entries
         SET target_amount = 1500,
             peak_balance = GREATEST(peak_balance, v_post),
             updated_at = clock_timestamp()
       WHERE user_id = v_user AND status = 'active';
    ELSIF NEW.to_type = 'promo_wallet' OR NOT smarter_private.bankroll_challenge_earned_credit(NEW.from_type, NEW.category) THEN
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'transfer', NEW.to_type || ':' || v_source);
    ELSIF NEW.club_id = v_entry.club_id THEN
      SELECT COALESCE(cm.chip_balance, 0) INTO v_balance
        FROM public.club_members cm
       WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_user;
      v_balance := COALESCE(v_balance, 0);
      v_pre := v_balance - NEW.amount;
      IF v_pre < 0 THEN
        v_pre := v_balance;
        v_post := v_balance + NEW.amount;
      ELSE
        v_post := v_balance;
      END IF;

      IF NEW.from_type NOT IN ('table_stack', 'prize_liability')
         AND v_pre <= 0
         AND NOT EXISTS (SELECT 1 FROM public.table_seats s
                          WHERE s.user_id = v_user AND s.left_at IS NULL AND COALESCE(s.stack, 0) > 0)
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp
                          WHERE tp.user_id = v_user AND tp.status IN ('registered', 'playing')) THEN
        PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'busted', v_source);
      ELSE
        UPDATE public.ca_bankroll_challenge_entries
           SET peak_balance = GREATEST(peak_balance, v_post), updated_at = clock_timestamp()
         WHERE user_id = v_user;

        IF GREATEST(v_post, v_balance + NEW.amount) >= v_entry.target_amount THEN
          v_proven := smarter_private.bankroll_challenge_proven_balance(v_user, v_entry.club_id, NEW.id);
        END IF;
        IF v_proven >= v_entry.target_amount THEN
          UPDATE public.ca_bankroll_challenge_entries
             SET status = 'completed',
                 qualifying_ledger_id = NEW.id,
                 peak_balance = GREATEST(peak_balance, v_proven),
                 completed_at = clock_timestamp(),
                 updated_at = clock_timestamp()
           WHERE user_id = v_user AND status = 'active';
        END IF;
      END IF;
    END IF;

    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    RAISE WARNING 'bankroll challenge ledger check for % failed: %', v_user, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_on_ledger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_on_ledger() TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- Post-apply privilege & definition verification
-- ═══════════════════════════════════════════════════════════════════════════
DO $post$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('public.fn_ca_signup_bonus(uuid)'),
    ('public.fn_sp_vip_signup_promo_claim_chips(uuid)'),
    ('public.fn_ca_bankroll_challenge_pay_bonus(uuid)'),
    ('public.fn_iap_settle_event(jsonb)'),
    ('public.fn_diamond_purchase_dispute(uuid,text,text,integer,timestamp with time zone)'),
    ('public.fn_ca_consume_purchase_lots(uuid,bigint)'),
    ('public.fn_ca_diamond_incident(text,text,uuid,numeric,text,jsonb)'),
    ('public.fn_award_daily_mission_milestones(uuid)'),
    ('public.reverse_vip_gift_atomic(uuid,integer,text,text)'),
    ('public.return_vip_gift_atomic(uuid,uuid)'),
    ('public.fn_ca_commerce_execute_approved_refunds(uuid,integer)'),
    ('public.fn_growth_apply_play_grant(uuid,integer,text,text,uuid,text)'),
    ('public.fn_sp_announcement_award_run()'),
    ('public.fn_ca_kingfish_signup_bonus_on_event()'),
    ('public.fn_ca_signup_bonus_on_member()'),
    ('public.fn_ca_bankroll_challenge_on_diamonds()'),
    ('public.fn_ca_bankroll_challenge_on_ledger()')
  ) v(sig) LOOP
    IF NOT has_function_privilege('service_role', to_regprocedure(f.sig), 'EXECUTE')
       OR has_function_privilege('authenticated', to_regprocedure(f.sig), 'EXECUTE')
       OR has_function_privilege('anon', to_regprocedure(f.sig), 'EXECUTE') THEN
      RAISE EXCEPTION 'post-apply verification failed: privileges drifted on %', f.sig;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('service_role', 'public.fn_bankroll_challenge_my_status()'::regprocedure, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_bankroll_challenge_my_status()'::regprocedure, 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_bankroll_challenge_my_status()'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'post-apply verification failed: privileges drifted on fn_bankroll_challenge_my_status()';
  END IF;
END
$post$;

COMMIT;

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (Tier 3 - paste as a new forward revert migration if needed)
-- ═══════════════════════════════════════════════════════════════════════════
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
-- -- Re-apply predecessor definitions of the 18 functions pinned in $pre$.
-- COMMIT;
