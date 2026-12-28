SET check_function_bodies = false;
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
                    AND (smarter_private.vip_signup_promo_qualified(v_uid) OR (p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-01-01 06:00:00+00'::timestamptz))) THEN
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
$function$
;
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
       -- TICKET35_PROTECTION_20261225: never steal a bound 35K Tournament Ticket with 25 chips
       AND p.phone_verified IS TRUE
       AND (
         smarter_private.vip_signup_promo_qualified(NEW.user_id)
         OR (
           p.created_at >= '2026-12-23 06:00:00+00'::timestamptz
           AND p.created_at < '2027-01-01 06:00:00+00'::timestamptz
           AND NOT EXISTS (
             SELECT 1 FROM public.club_invite_promo_offers o
              WHERE o.user_id = NEW.user_id
                AND o.offer_type = 'ticket35'
                AND o.status IN ('pending', 'auto_issued', 'manual_review')
           )
         )
       )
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
$function$
;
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
    PERFORM smarter_private.hold_signup_chips_for_break(p_user_id);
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
  -- DECEMBER_FREE_SIGNUP_CHIPS_20261223 (Dan, 2026-12-23): all players who
  -- sign up in December 2026 get 25 free chips on verified phone + club join
  -- without needing 1 USD VIP. Guard against double-paying players who already
  -- received 25 free chips from the KINGS CLUB chips25 ad-offer funnel.
  IF EXISTS (
    SELECT 1 FROM public.club_invite_ticket_queue q
     WHERE q.user_id = p_user_id
       AND q.offer_type = 'chips25'
       AND (q.auto_payout_status = 'auto_issued' OR q.auto_payout_transaction_id IS NOT NULL)
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;
  -- HAND_SENT_SIGNUP_CHIPS_20261224: the owner already sent these chips by hand.
  -- The full rule is in record_hand_sent_signup_chips; an ordinary send never counts.
  IF smarter_private.record_hand_sent_signup_chips(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;
  IF NOT (
       v_auth_created IS NOT NULL
       AND LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz
       AND LEAST(v_profile.created_at, v_auth_created) < '2027-01-01 06:00:00+00'::timestamptz
     )
     AND NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;

  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;

  LOOP
    v_try := v_try + 1;
    BEGIN
      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_amount,
        -- SIGNUP_CHIPS_SAY_WHAT_THEY_ARE_20261224: a December 2026 signup's grant under
        -- this key is the free signup chips; its 1 USD VIP chips travel under their own
        -- key and note (fn_sp_vip_signup_promo_claim_chips). Any other player's grant
        -- under this key is the paid 1 USD VIP signup grant.
        format(CASE WHEN v_auth_created IS NOT NULL
                     AND LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz
                     AND LEAST(v_profile.created_at, v_auth_created) < '2027-01-01 06:00:00+00'::timestamptz
                    THEN 'December Signup - 25 free chips from the Midway Union promo fund in %s'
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
$function$
;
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
                       -- TICKET35_PROTECTION_20261225: never steal a bound 35K Tournament Ticket with 25 chips
                       AND p.phone_verified IS TRUE
                       AND (
                         smarter_private.vip_signup_promo_qualified(NEW.user_id)
                         OR (
                           p.created_at >= '2026-12-23 06:00:00+00'::timestamptz
                           AND p.created_at < '2027-01-01 06:00:00+00'::timestamptz
                           AND NOT EXISTS (
                             SELECT 1 FROM public.club_invite_promo_offers o
                              WHERE o.user_id = NEW.user_id
                                AND o.offer_type = 'ticket35'
                                AND o.status IN ('pending', 'auto_issued', 'manual_review')
                           )
                         )
                       ))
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
$function$
;
CREATE OR REPLACE FUNCTION public.fn_club_growth_overview(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_uid uuid := (SELECT auth.uid()); v_unverified jsonb; v_unverified_count integer; v_owed jsonb; v_funnel jsonb; v_agents jsonb;
BEGIN
  IF v_uid IS NULL OR p_club_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND (c.owner_id = v_uid
       OR EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id = c.id AND cm.user_id = v_uid
                   AND cm.status IN ('active', 'approved', 'automatic') AND cm.role IN ('owner', 'co_owner', 'admin')))) THEN
    RETURN jsonb_build_object('success', false, 'code', 'not_authorized', 'error', 'Club Owner Or Admin Access Required.');
  END IF;

  WITH recent AS (
    SELECT p.id, COALESCE(NULLIF(btrim(p.username), ''), 'Player') AS username, p.created_at,
           v.phone_verified IS TRUE AS phone_ok, v.email_verified IS TRUE AS email_ok, inv.username AS invited_by
      FROM public.club_members cm
      JOIN public.profiles p ON p.id = cm.user_id
      JOIN smarter_private.sp_real_humans h ON h.id = p.id
      CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(p.id) v
      LEFT JOIN public.profiles inv ON inv.id = cm.invited_by
     WHERE cm.club_id = p_club_id AND cm.status IN ('active', 'approved') AND cm.user_id <> v_uid
       AND p.created_at > now() - interval '30 days' AND v.fully_verified IS NOT TRUE
  )
  SELECT count(*), COALESCE(jsonb_agg(jsonb_build_object('user_id', r.id, 'username', r.username, 'joined_at', r.created_at,
           'phone_verified', r.phone_ok, 'email_verified', r.email_ok, 'invited_by', r.invited_by) ORDER BY r.created_at DESC)
           FILTER (WHERE r.rn <= 200), '[]'::jsonb)
    INTO v_unverified_count, v_unverified
    FROM (SELECT recent.*, row_number() OVER (ORDER BY created_at DESC) AS rn FROM recent) r;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', o.user_id, 'username', o.username, 'owed_since', o.owed_since) ORDER BY o.owed_since), '[]'::jsonb)
    INTO v_owed FROM smarter_private.owed_signup_chips(p_club_id) o;

  WITH december AS (
    SELECT p.id, p.phone_verified IS TRUE AS verified FROM public.profiles p
      JOIN public.club_members cm ON cm.club_id = p_club_id AND cm.user_id = p.id AND cm.status IN ('active', 'approved')
      JOIN smarter_private.sp_real_humans h ON h.id = p.id
     WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-01-01 06:00:00+00'::timestamptz
  ), play AS (
    SELECT d.user_id, count(DISTINCT d.day) AS days FROM public.ca_club_rake_daily_user d
     WHERE d.club_id = p_club_id AND d.day >= date '2026-12-22' AND d.hands > 0 AND d.user_id IN (SELECT id FROM december) GROUP BY d.user_id
  )
  SELECT jsonb_build_object('signed_up', count(*), 'verified', count(*) FILTER (WHERE e.verified),
           'paid', count(*) FILTER (WHERE e.verified AND NOT smarter_private.december_signup_chips_unclaimed(e.id)),
           'played', count(*) FILTER (WHERE pl.user_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.tournament_players tp
                       WHERE tp.user_id = e.id AND tp.status IN ('playing', 'eliminated', 'winner'))),
           'came_back', count(*) FILTER (WHERE pl.days >= 2))
    INTO v_funnel FROM december e LEFT JOIN play pl ON pl.user_id = e.id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', q.user_id, 'username', q.username, 'approved_at', q.approved_at,
           'commission_rate', q.commission_rate, 'can_undo', q.can_undo, 'players', s.players, 'active_players', s.active_players,
           'rake', s.rake, 'new_signups', s.new_signups) ORDER BY q.approved_at DESC), '[]'::jsonb)
    INTO v_agents
    FROM (SELECT DISTINCT ON (ar.user_id) ar.user_id, COALESCE(NULLIF(btrim(p.username), ''), 'Player') AS username, ar.reviewed_at AS approved_at,
                 a.commission_rate, ar.reviewed_at > now() - interval '24 hours' AS can_undo
            FROM public.club_referral_agent_requests ar
            JOIN public.agents a ON a.club_id = ar.club_id AND a.user_id = ar.user_id AND a.status = 'active'
            LEFT JOIN public.profiles p ON p.id = ar.user_id
           WHERE ar.club_id = p_club_id AND ar.status = 'approved' AND ar.reviewed_at > now() - interval '30 days'
           ORDER BY ar.user_id, ar.reviewed_at DESC) q
    CROSS JOIN LATERAL (
      SELECT (SELECT count(*) FROM public.club_members m WHERE m.club_id = p_club_id AND m.agent_id = q.user_id) AS players,
             (SELECT count(*) FROM public.club_members m WHERE m.club_id = p_club_id AND m.invited_by = q.user_id AND m.created_at >= q.approved_at) AS new_signups,
             count(DISTINCT d.user_id) FILTER (WHERE d.day >= (now() - interval '7 days')::date AND d.hands > 0) AS active_players,
             round(COALESCE(sum(d.rake_cents) FILTER (WHERE d.day >= q.approved_at::date), 0) / 100.0, 2) AS rake
        FROM public.ca_club_rake_daily_user d
       WHERE d.club_id = p_club_id AND d.day >= (now() - interval '31 days')::date
         AND d.user_id IN (SELECT m.user_id FROM public.club_members m WHERE m.club_id = p_club_id AND m.agent_id = q.user_id)) s;

  RETURN jsonb_build_object('success', true, 'unverified', v_unverified, 'unverified_count', v_unverified_count,
    'owed', v_owed, 'funnel', v_funnel, 'new_agents', v_agents);
END
$function$
;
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
      AND LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz
      AND LEAST(v_profile.created_at, v_auth_created) < '2027-01-01 06:00:00+00'::timestamptz;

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
      IF v_in_december AND NOT v_had_free_25 AND v_profile.phone_verified IS TRUE THEN
        v_free_bonus := public.fn_ca_signup_bonus(p_user_id);
      END IF;

      SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
      IF v_profile.phone_verified IS DISTINCT FROM true THEN
        v_chips := jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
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
$function$
;
CREATE OR REPLACE FUNCTION public.fn_tell_owners_about_owed_signup_chips(p_at timestamp with time zone DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v record; v_told integer := 0;
BEGIN
  IF public.fn_caller_is_engine() IS NOT TRUE THEN
    RAISE EXCEPTION 'fn_tell_owners_about_owed_signup_chips is service_role only' USING ERRCODE = '42501';
  END IF;
  -- 9 AM to 11 PM Central, like the referral reminders.
  IF extract(hour FROM p_at AT TIME ZONE 'America/Chicago') NOT BETWEEN 9 AND 22 THEN RETURN 0; END IF;
  FOR v IN
    SELECT c.id AS club_id, c.name, c.owner_id, array_agg(o.username ORDER BY o.owed_since) AS names, jsonb_agg(o.user_id) AS players
      FROM (SELECT DISTINCT cm.club_id FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id
             WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-01-01 06:00:00+00'::timestamptz) x
      JOIN public.clubs c ON c.id = x.club_id AND c.owner_id IS NOT NULL
      CROSS JOIN LATERAL smarter_private.owed_signup_chips(c.id) o
     WHERE o.owed_since < now() - interval '48 hours'
       AND NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.user_id = c.owner_id AND n.type = 'referral_signup_chips_owed'
                        AND n.data ->> 'club_id' = c.id::text AND n.data -> 'players' ? o.user_id::text)
     GROUP BY c.id, c.name, c.owner_id
  LOOP
    PERFORM public.fn_raise_notification(v.owner_id, 'referral_signup_chips_owed',
      cardinality(v.names) || CASE WHEN cardinality(v.names) = 1 THEN ' Player Is' ELSE ' Players Are' END || ' Still Owed 25 Chips',
      array_to_string(v.names[1:5], ', ') || CASE WHEN cardinality(v.names) > 5 THEN ' And ' || (cardinality(v.names) - 5) || ' More' ELSE '' END
        || ' Verified Over 48 Hours Ago And Have Not Opened The App Since. They Are Paid When They Do. Message Them From Agents.',
      '/hub/club-arena/clubs/' || v.club_id::text || '/agents', jsonb_build_object('club_id', v.club_id, 'players', v.players));
    v_told := v_told + cardinality(v.names);
  END LOOP;
  RETURN v_told;
END
$function$
;
CREATE OR REPLACE FUNCTION smarter_private.december_signup_chips_unclaimed(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id = p.id
     WHERE p.id = p_user_id
       AND LEAST(p.created_at, u.created_at) >= '2026-12-23 06:00:00+00'::timestamptz
       AND LEAST(p.created_at, u.created_at) <  '2027-01-01 06:00:00+00'::timestamptz
       AND NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards w
                        WHERE w.user_id = p.id AND w.status = 'awarded')
       AND NOT EXISTS (SELECT 1 FROM public.club_invite_ticket_queue q
                        WHERE q.user_id = p.id AND q.offer_type = 'chips25'
                          AND (q.auto_payout_status = 'auto_issued' OR q.auto_payout_transaction_id IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM public.chip_transactions t
                        WHERE t.to_user_id = p.id AND t.transaction_type = 'promo_wallet_send'
                          AND t.amount = 25 AND COALESCE(t.is_reversed, false) IS FALSE)
  );
$function$
;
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
   WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-01-01 06:00:00+00'::timestamptz
     AND p.phone_verified IS TRUE AND smarter_private.december_signup_chips_unclaimed(p.id);
$function$
;
CREATE OR REPLACE FUNCTION smarter_private.signup_promo_summary(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH december AS (
    SELECT p.id, p.phone_verified IS TRUE AS verified FROM public.profiles p
      JOIN public.club_members cm ON cm.club_id = p_club_id AND cm.user_id = p.id
       AND cm.status IN ('active', 'approved')
      JOIN smarter_private.sp_real_humans h ON h.id = p.id
     WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz
       AND p.created_at <  '2027-01-01 06:00:00+00'::timestamptz
  )
  SELECT jsonb_build_object(
    'december_signups', count(*),
    'phone_verified', count(*) FILTER (WHERE d.verified),
    'free_chips_paid', count(*) FILTER (WHERE d.verified AND NOT smarter_private.december_signup_chips_unclaimed(d.id)),
    'free_chips_owed', count(*) FILTER (WHERE d.verified AND smarter_private.december_signup_chips_unclaimed(d.id)),
    'vip_dollar_signups', count(*) FILTER (WHERE smarter_private.vip_signup_promo_qualified(d.id)))
    FROM december d;
$function$
;
CREATE OR REPLACE FUNCTION smarter_private.is_december_free_signup(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id = p.id
     WHERE p.id = p_user_id
       AND LEAST(p.created_at, u.created_at) >= '2026-12-23 06:00:00+00'::timestamptz
       AND LEAST(p.created_at, u.created_at) <  '2027-01-01 06:00:00+00'::timestamptz
       AND NOT EXISTS (
         SELECT 1 FROM public.club_invite_promo_offers o
          WHERE o.user_id = p_user_id
            AND o.offer_type = 'ticket35'
            AND o.status IN ('pending', 'auto_issued', 'manual_review')
       )
  );
$function$
;
SET check_function_bodies = true;
