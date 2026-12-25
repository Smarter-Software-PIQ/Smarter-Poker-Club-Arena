-- ═══════════════════════════════════════════════════════════════════════
-- 20261218024339_a_paid_vip_signup_always_pays_its_25_promo_chips.sql
-- ═══════════════════════════════════════════════════════════════════════
-- TIER:         3
-- AUTHOR:       Claude (VIP 1 USD signup chips, 2026-12-17)
-- AFFECTS:      functions public.fn_ca_signup_bonus(uuid),
--               public.fn_ca_promo_play_through_on_ledger(),
--               smarter_private.vip_signup_promo_note_chips(uuid,jsonb);
--               rows: vip_signup_promo_awards and sp_signup_welcome_back_awards
--               for one player (Capalot), recording chips the owner paid by hand.
--               No table, column, index, trigger or lock change. No chips move.
-- IRREVERSIBLE: no (rollback below)
--
-- OWNER RULING (Dan, 2026-12-17 20:13-20:34 CT): "capalot saying he bought the
--   $1 vip but the chips were never sent to his account ... fix this so it never
--   happens to anyone ever again", "make sure these chips are always paid for out
--   of the 'midway union promo fund' and awarded as 'promo chips' only", and
--   "I will send the chips myself now, just make sure all other accounts get the
--   chips automatically in the future".
--
-- WHAT HAPPENED: Capalot paid the 1 USD VIP signup at 01:51 UTC on 2026-12-18
--   (invoice in_1UnqKFQMAlYoh8I4Bqd1HsFJ). The 500 Diamonds landed; the 25 chips
--   were refused with existing_player / older_account_on_this_device, because an
--   older account (J3TheGoat) had used his household's device. 20261215160000
--   opened the 25 chips to every player who pays, but kept the free-promo
--   anti-alt checks (fn_ca_signup_bonus_existing_player and the shared
--   phone/device claim fn_ca_signup_promo_claim_identity). Those checks ran
--   AFTER the player paid, so a paying player could be refused with no warning.
--
-- SECOND DEFECT: since 20261203051228 the play-through trigger exempted op id
--   md5('kingfish-signup-bonus:'||user), so every 25-chip signup payout landed as
--   ordinary chips (no play-through grant), unlike every other Midway Union promo.
--
-- THE RULE NOW:
--   1. fn_ca_signup_bonus pays only a paid 1 USD VIP signup (the 20261214 gate is
--      unchanged), so the purchase is the gate: one first month per card
--      (vip_intro_card_fingerprints, at checkout), one award per account
--      (sp_signup_welcome_back_awards + the md5 op id), verified phone, chip-
--      dumping disqualification and an owner denial (ca_signup_bonus_reviews)
--      still refuse. The older-account and shared phone/device refusals are gone
--      from this path.
--   2. Funding is unchanged: fn_promo_disburse('union', Midway Union
--      fade0000-...-0001, ...), the Midway Union promo fund.
--   3. Only the 2,500 bankroll-challenge bonus stays exempt from play-through;
--      the 25 signup chips get a union_promo play-through grant (promo chips).
--   4. A paid signup whose chips did not pay raises one critical
--      financial_alerts row (source vip_signup_promo_chips) instead of a silent
--      chips_status. 'frozen' is transient and does not alert.
--   5. Capalot: the owner sent his 25 chips by hand (chip_ledger
--      c4845baf-8aad-47ba-afb2-70f0848f661a, 02:34 UTC, with a play-through
--      grant). Both receipts now say so, so no path can pay him twice.
--   Signup chips already paid before this file keep their current form: nothing
--   is taken back from a player for our mistake.
--
-- @live-proof: position('PAID_SIGNUP_ALWAYS_PAYS_CHIPS_20261217' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND position('kingfish-signup-bonus' IN pg_get_functiondef('public.fn_ca_promo_play_through_on_ledger()'::regprocedure)) = 0 AND position('PAID_SIGNUP_CHIPS_ALERT_20261217' IN pg_get_functiondef('smarter_private.vip_signup_promo_note_chips(uuid,jsonb)'::regprocedure)) > 0
--
-- ROLLBACK (a new migration, one BEGIN/COMMIT): restore the three bodies pinned in
--   the pre-flight below from 20261215160000 (fn_ca_signup_bonus),
--   20261203051228 (fn_ca_promo_play_through_on_ledger) and the migration that
--   installed vip_signup_promo_note_chips. Leave Capalot's receipts as they are:
--   the owner paid him.
-- ═══════════════════════════════════════════════════════════════════════

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- 1. PRE-FLIGHT: the installed bodies are exactly the ones this file edits.
DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure))
     IS DISTINCT FROM 'b0aedc8cfae19a38e941299b2021af7a' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_ca_signup_bonus changed since it was read';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_play_through_on_ledger()'::regprocedure))
     IS DISTINCT FROM 'fa78541e41134fc306fa43f1647622e2' THEN
    RAISE EXCEPTION 'pre-flight failed: fn_ca_promo_play_through_on_ledger changed since it was read';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.vip_signup_promo_note_chips(uuid,jsonb)'::regprocedure))
     IS DISTINCT FROM 'a8bd0f8df045f36008e05a93fac559e5' THEN
    RAISE EXCEPTION 'pre-flight failed: vip_signup_promo_note_chips changed since it was read';
  END IF;
END
$precheck$;

-- 2. THE PAID SIGNUP ALWAYS PAYS ITS 25 CHIPS (Midway Union promo fund).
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

  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.email_verified, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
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
  PERFORM public.fn_club_invite_emit_joined(j.club_id,p_user_id)
    FROM smarter_private.club_invite_join_notifications j
   WHERE j.member_user_id=p_user_id AND j.state IN ('pending','failed');

  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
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
  -- The older-account refusal (fn_ca_signup_bonus_existing_player) is gone from
  -- this path (2026-12-17): every payment here requires the paid 1 USD VIP signup
  -- below, and it refused a paying player (Capalot) after he paid because an
  -- older account had used his household's device.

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

    -- Membership and its notice are independent of whether the bonus pays.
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

  -- Only this recent membership event or its existing failed receipt. A bonus
  -- retry is not a blanket historical notification backfill.
  PERFORM public.fn_club_invite_emit_joined(v_club,p_user_id)
    FROM public.club_members cm
   WHERE cm.club_id=v_club AND cm.user_id=p_user_id
     AND (cm.created_at>now()-interval '1 hour' OR EXISTS (
       SELECT 1 FROM smarter_private.club_invite_join_notifications j
        WHERE j.club_id=v_club AND j.member_user_id=p_user_id AND j.state IN ('pending','failed')));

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
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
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

-- 3. THOSE CHIPS ARE PROMO CHIPS (play-through like every other union promo).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_AND_CHALLENGE_BONUS_EXEMPT_20261203
  -- SIGNUP_CHIPS_ARE_PROMO_CHIPS_20261217: only the 2,500 bankroll-challenge bonus is
  -- exempt now. The 25 VIP signup chips are promo chips with play-through (Dan).
  -- fn_promo_disburse writes its op id to chip_ledger.correlation_id.
  v_op text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id',
                        NULLIF(current_setting('app.ledger_correlation', true), ''));
BEGIN
  IF v_op IS NOT NULL AND NEW.to_entity_id IS NOT NULL
     AND v_op = md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text THEN
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_play_through_record_grant(
    NEW.club_id,
    NEW.to_entity_id,
    NEW.amount,
    CASE
      WHEN NEW.category = 'wheel_prize' THEN 'wheel_prize'
      WHEN NEW.category LIKE '%\_prize' THEN 'other_promo'
      WHEN NEW.from_type = 'union_wallet' THEN 'union_promo'
      WHEN NEW.category = 'promo_send'
           AND COALESCE(NEW.metadata ->> 'actor_role', '') IN ('super_agent', 'agent', 'sub_agent')
        THEN 'agent_promo'
      ELSE 'club_promo'
    END,
    'chip_ledger:' || NEW.id::text,
    NEW.id,
    NEW.from_type,
    NEW.from_entity_id,
    NULL);
  RETURN NULL;
END;
$function$;

-- 4. A PAID SIGNUP THAT GETS NO CHIPS RAISES A CRITICAL FINANCIAL ALERT.
CREATE OR REPLACE FUNCTION smarter_private.vip_signup_promo_note_chips(p_user_id uuid, p_result jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  UPDATE public.vip_signup_promo_awards a
     SET chips_status = CASE WHEN COALESCE((p_result ->> 'success')::boolean, false)
                             THEN 'granted'
                             ELSE COALESCE(NULLIF(p_result ->> 'status', ''), 'refused') END,
         chips_detail = p_result,
         updated_at = clock_timestamp()
   WHERE a.user_id = p_user_id
     AND a.chips_status <> 'granted';
  -- PAID_SIGNUP_CHIPS_ALERT_20261217: a paid signup whose chips did not land is a
  -- critical financial alert (one open alert per player), never a silent row.
  IF NOT COALESCE((p_result ->> 'success')::boolean, false)
     AND COALESCE(p_result ->> 'status', '') <> 'frozen'
     AND EXISTS (SELECT 1 FROM public.vip_signup_promo_awards a
                  WHERE a.user_id = p_user_id AND a.chips_status <> 'granted')
     AND NOT EXISTS (SELECT 1 FROM public.financial_alerts f
                      WHERE f.source = 'vip_signup_promo_chips' AND NOT f.resolved
                        AND f.context ->> 'user_id' = p_user_id::text) THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('critical', 'vip_signup_promo_chips',
            'A player paid the 1 USD VIP signup and their 25 promo chips were not paid.',
            jsonb_build_object('user_id', p_user_id, 'result', p_result));
  END IF;
END;
$function$;

-- @probe-for: public.fn_ca_signup_bonus
DO $probe$
BEGIN
  PERFORM public.fn_ca_signup_bonus(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.vip_signup_promo_note_chips
DO $probe$
BEGIN
  PERFORM smarter_private.vip_signup_promo_note_chips(gen_random_uuid(), '{"success": false, "status": "probe"}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE EXECUTE ON FUNCTION public.fn_ca_promo_play_through_on_ledger() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.vip_signup_promo_note_chips(uuid,jsonb) FROM PUBLIC, anon, authenticated;

-- 5. CAPALOT: the owner paid his 25 chips by hand. Record it on both receipts
--    so no path (claim, status page, membership trigger) can pay him again.
UPDATE public.vip_signup_promo_awards
   SET chips_status = 'granted',
       chips_detail = jsonb_build_object('success', true, 'status', 'granted_by_owner', 'amount', 25,
                                         'chip_ledger_id', 'c4845baf-8aad-47ba-afb2-70f0848f661a',
                                         'refused_before', chips_detail),
       updated_at = clock_timestamp()
 WHERE user_id = '4c6dee8c-984d-4dda-8e21-7c3c4e088354' AND chips_status = 'existing_player';
INSERT INTO public.sp_signup_welcome_back_awards AS a
  (user_id, signed_up_at, status, amount, union_id, club_id, op_id, awarded_at, last_error)
SELECT '4c6dee8c-984d-4dda-8e21-7c3c4e088354', h.created_at, 'awarded', 25, 'fade0000-0000-0000-0000-000000000001',
       'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', md5('kingfish-signup-bonus:4c6dee8c-984d-4dda-8e21-7c3c4e088354')::uuid,
       l.created_at, NULL
  FROM smarter_private.sp_real_humans h, public.chip_ledger l
 WHERE h.id = '4c6dee8c-984d-4dda-8e21-7c3c4e088354' AND l.id = 'c4845baf-8aad-47ba-afb2-70f0848f661a'
ON CONFLICT (user_id) DO NOTHING;

-- 6. POST-APPLY.
DO $postcheck$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure))
     IS DISTINCT FROM 'c3f933958ef92cb22263a0571eb3d342' THEN
    RAISE EXCEPTION 'post-image mismatch: fn_ca_signup_bonus';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_play_through_on_ledger()'::regprocedure))
     IS DISTINCT FROM '76d3fa3c8e718637d6599866dd978c74' THEN
    RAISE EXCEPTION 'post-image mismatch: fn_ca_promo_play_through_on_ledger';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.vip_signup_promo_note_chips(uuid,jsonb)'::regprocedure))
     IS DISTINCT FROM '179165d2d2c90653b84a6ee2d5180f8e' THEN
    RAISE EXCEPTION 'post-image mismatch: vip_signup_promo_note_chips';
  END IF;
  IF position('PAID_SIGNUP_ALWAYS_PAYS_CHIPS_20261217' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 0
     OR position('v_existing := public.fn_ca_signup_bonus_existing_player' IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0
     OR position('fn_ca_signup_promo_claim_identity' IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0
     OR position('fn_promo_disburse' IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply failed: fn_ca_signup_bonus is not the paid-signup body';
  END IF;
  IF position('kingfish-signup-bonus' IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_ca_promo_play_through_on_ledger()'::regprocedure)) > 0
     OR position('bankroll-challenge-bonus' IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_ca_promo_play_through_on_ledger()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply failed: signup chips are still exempt from play-through';
  END IF;
  IF position('PAID_SIGNUP_CHIPS_ALERT_20261217' IN pg_get_functiondef('smarter_private.vip_signup_promo_note_chips(uuid,jsonb)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'post-apply failed: the paid-signup chips alert is missing';
  END IF;
  -- Capalot's receipts are written only where the owner's hand payment exists
  -- (production); a schema-only copy has no player rows and skips them.
  IF EXISTS (SELECT 1 FROM public.chip_ledger l
              WHERE l.id = 'c4845baf-8aad-47ba-afb2-70f0848f661a'
                AND l.to_entity_id = '4c6dee8c-984d-4dda-8e21-7c3c4e088354' AND l.amount = 25)
     AND EXISTS (SELECT 1 FROM public.vip_signup_promo_awards WHERE user_id = '4c6dee8c-984d-4dda-8e21-7c3c4e088354')
     AND ((SELECT chips_status FROM public.vip_signup_promo_awards WHERE user_id = '4c6dee8c-984d-4dda-8e21-7c3c4e088354') IS DISTINCT FROM 'granted'
     OR NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards WHERE user_id = '4c6dee8c-984d-4dda-8e21-7c3c4e088354' AND status = 'awarded')) THEN
    RAISE EXCEPTION 'post-apply failed: Capalot''s hand-paid chips are not recorded';
  END IF;
END
$postcheck$;

COMMIT;
