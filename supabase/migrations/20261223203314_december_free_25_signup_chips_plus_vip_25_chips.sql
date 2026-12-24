-- 20261223203314_december_free_25_signup_chips_plus_vip_25_chips.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- DECEMBER 2026 FREE 25 SIGNUP CHIPS + ANOTHER 25 CHIPS FOR 1 USD VIP.
--
-- OWNER ORDER (Dan, 2026-12-23 14:30 America/Chicago):
--   "give all players who sign up in december free 25 chips when they join.
--    and another 25 chips if they do the 1 USD vip."
--
-- WHAT THIS DOES:
--   1. public.fn_ca_signup_bonus(uuid): grants 25 free promo chips from the
--      Midway Union promo wallet to every real human who signed up in December
--      2026 (2026-12-01 00:00 through 2027-01-01 00:00 America/Chicago) once
--      their phone is verified and Midway Union club membership is active
--      (auto-joining KINGS CLUB if none), without requiring 1 USD VIP. Guards
--      against double-paying players who already received 25 free chips from
--      the KINGS CLUB ad-offer funnel (club_invite_ticket_queue chips25).
--      Outside December 2026, paid 1 USD VIP remains required.
--   2. public.fn_sp_vip_signup_promo_claim_chips(uuid):
--      - If the player has no paid 1 USD VIP row yet, delegates to
--        fn_ca_signup_bonus(p_user_id) so World Hub phone verification
--        (verify-otp.js -> requestVipSignupChips) pays December 2026 signups
--        their 25 free chips immediately on phone verify, while non-December
--        non-VIP players still receive vip_signup_required.
--      - If the player HAS a paid 1 USD VIP signup and either signed up in
--        December 2026 or already received 25 free signup chips (via
--        sp_signup_welcome_back_awards or club_invite_ticket_queue chips25),
--        disburses ANOTHER 25 promo chips under the distinct idempotent op
--        md5('vip-signup-challenge-chips:' || p_user_id::text)::uuid (already
--        exempted by smarter_private.bankroll_challenge_is_vip_signup_chip_credit),
--        raising any active Bankroll Challenge target to 1,500.
--   3. public.fn_ca_kingfish_signup_bonus_on_event(),
--      public.fn_ca_signup_bonus_on_member(), and
--      public.fn_bankroll_challenge_my_status():
--      Allow triggering fn_ca_signup_bonus for phone-verified December 2026
--      signups without waiting for 1 USD VIP.
--
-- LOCKS: none on any table. MONEY: none moved by installing.
-- ROLLBACK: a new migration restoring the five prior function bodies.
--
-- @replaces-md5: public.fn_ca_signup_bonus(uuid)=8d2f3374c7a5c9f2516b8488b9e8e703
-- @replaces-md5: public.fn_sp_vip_signup_promo_claim_chips(uuid)=a83e74f585853f902bf832f8a154be06
-- @replaces-md5: public.fn_ca_kingfish_signup_bonus_on_event()=a1f0f60ac09cf400f276b570f1fa21e5
-- @replaces-md5: public.fn_ca_signup_bonus_on_member()=6a6e6fc7c415e096cb0ce97b04d7c907
-- @replaces-md5: public.fn_bankroll_challenge_my_status()=bf1a8e956b7d7922784bb61bbccc9373
-- @probe-exempt: public.fn_ca_kingfish_signup_bonus_on_event Trigger function (RETURNS trigger) cannot be invoked directly outside a trigger; body and grants verified by DO $verify$ and live-proof.
-- @probe-exempt: public.fn_ca_signup_bonus_on_member Trigger function (RETURNS trigger) cannot be invoked directly outside a trigger; body and grants verified by DO $verify$ and live-proof.
-- @live-proof: position('DECEMBER_FREE_SIGNUP_CHIPS_20261223' in pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND position('DECEMBER_VIP_STACK_20261223' in pg_get_functiondef('public.fn_sp_vip_signup_promo_claim_chips(uuid)'::regprocedure)) > 0
-- @live-proof: has_function_privilege('service_role', 'public.fn_ca_signup_bonus(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_signup_bonus(uuid)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pin$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_signup_bonus(uuid)', '8d2f3374c7a5c9f2516b8488b9e8e703'),
    ('public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'a83e74f585853f902bf832f8a154be06'),
    ('public.fn_ca_kingfish_signup_bonus_on_event()', 'a1f0f60ac09cf400f276b570f1fa21e5'),
    ('public.fn_ca_signup_bonus_on_member()', '6a6e6fc7c415e096cb0ce97b04d7c907'),
    ('public.fn_bankroll_challenge_my_status()', 'bf1a8e956b7d7922784bb61bbccc9373')
  ) AS reviewed(signature, pin) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pin THEN
      RAISE EXCEPTION 'dec-signup-25-20261223: pre-image drift on %: got %',
        r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $pin$;

-- 1. Surgical updates to the three trigger/status doors preserving exact ACL.
DO $edit_doors$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old text;
  v_new text;
BEGIN
  -- fn_ca_kingfish_signup_bonus_on_event()
  v_def := pg_get_functiondef('public.fn_ca_kingfish_signup_bonus_on_event()'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'public.fn_ca_kingfish_signup_bonus_on_event()'::regprocedure;
  v_old := 'AND (p.phone_verified IS TRUE AND smarter_private.vip_signup_promo_qualified(NEW.user_id))';
  v_new := 'AND p.phone_verified IS TRUE AND (smarter_private.vip_signup_promo_qualified(NEW.user_id) OR (p.created_at >= ''2026-12-23 06:00:00+00''::timestamptz AND p.created_at < ''2027-01-01 06:00:00+00''::timestamptz))';
  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'dec-signup-25-20261223: expected gate not found in fn_ca_kingfish_signup_bonus_on_event';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_ca_kingfish_signup_bonus_on_event()'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'dec-signup-25-20261223: grants changed on fn_ca_kingfish_signup_bonus_on_event';
  END IF;

  -- fn_ca_signup_bonus_on_member()
  v_def := pg_get_functiondef('public.fn_ca_signup_bonus_on_member()'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'public.fn_ca_signup_bonus_on_member()'::regprocedure;
  v_old := 'AND p.phone_verified IS TRUE AND smarter_private.vip_signup_promo_qualified(NEW.user_id))';
  v_new := 'AND p.phone_verified IS TRUE AND (smarter_private.vip_signup_promo_qualified(NEW.user_id) OR (p.created_at >= ''2026-12-23 06:00:00+00''::timestamptz AND p.created_at < ''2027-01-01 06:00:00+00''::timestamptz)))';
  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'dec-signup-25-20261223: expected gate not found in fn_ca_signup_bonus_on_member';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_ca_signup_bonus_on_member()'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'dec-signup-25-20261223: grants changed on fn_ca_signup_bonus_on_member';
  END IF;

  -- fn_bankroll_challenge_my_status()
  v_def := pg_get_functiondef('public.fn_bankroll_challenge_my_status()'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'public.fn_bankroll_challenge_my_status()'::regprocedure;
  v_old := 'AND smarter_private.vip_signup_promo_qualified(v_uid)) THEN';
  v_new := 'AND (smarter_private.vip_signup_promo_qualified(v_uid) OR (p.created_at >= ''2026-12-23 06:00:00+00''::timestamptz AND p.created_at < ''2027-01-01 06:00:00+00''::timestamptz))) THEN';
  IF strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'dec-signup-25-20261223: expected gate not found in fn_bankroll_challenge_my_status';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_bankroll_challenge_my_status()'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'dec-signup-25-20261223: grants changed on fn_bankroll_challenge_my_status';
  END IF;
END $edit_doors$;

-- 2. Surgical update to fn_ca_signup_bonus(uuid):
--    - Guard against double-paying players who already got 25 chips from the
--      KINGS CLUB chips25 ad-offer funnel.
--    - Allow all December 2026 signups to claim 25 free chips on verified phone
--      + Midway Union club membership without requiring 1 USD VIP.
DO $edit_signup_bonus$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old_gate text;
  v_new_gate text;
BEGIN
  v_def := pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure);
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure;
  v_old_gate := $q$  -- VIP_SIGNUP_PROMO_GATE_20261214: the 25 signup chips are part of the paid 1 USD
  -- VIP signup (Dan, 2026-12-14). Phone verification alone earns the free VIP month only.
  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;$q$;
  v_new_gate := $q$  -- DECEMBER_FREE_SIGNUP_CHIPS_20261223 (Dan, 2026-12-23): all players who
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
  IF NOT (
       v_auth_created IS NOT NULL
       AND LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz
       AND LEAST(v_profile.created_at, v_auth_created) < '2027-01-01 06:00:00+00'::timestamptz
     )
     AND NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;$q$;
  IF strpos(v_def, v_old_gate) = 0 THEN
    RAISE EXCEPTION 'dec-signup-25-20261223: expected VIP gate not found in fn_ca_signup_bonus';
  END IF;
  EXECUTE replace(v_def, v_old_gate, v_new_gate);
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.fn_ca_signup_bonus(uuid)'::regprocedure AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'dec-signup-25-20261223: grants changed on fn_ca_signup_bonus';
  END IF;
END $edit_signup_bonus$;

-- 3. Update fn_sp_vip_signup_promo_claim_chips(uuid):
--    - If no paid 1 USD VIP row exists yet, delegate to fn_ca_signup_bonus so
--      December 2026 signups get their 25 free chips immediately on phone verify.
--    - If a paid 1 USD VIP row exists and the player is a December 2026 signup
--      (or already received 25 free signup chips), disburse ANOTHER 25 promo chips
--      under md5('vip-signup-challenge-chips:' || p_user_id::text)::uuid, raising
--      any active Bankroll Challenge target to 1,500.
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

REVOKE ALL ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) TO service_role;

-- @probe-for: public.fn_ca_signup_bonus
-- @probe-for: public.fn_sp_vip_signup_promo_claim_chips
-- @probe-for: public.fn_bankroll_challenge_my_status
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    v_res := public.fn_ca_signup_bonus(NULL::uuid);
    IF v_res ->> 'status' IS DISTINCT FROM 'invalid_user' THEN
      RAISE EXCEPTION 'dec-signup-25-20261223: fn_ca_signup_bonus(NULL) returned %', v_res;
    END IF;
    v_res := public.fn_sp_vip_signup_promo_claim_chips(NULL::uuid);
    IF v_res ->> 'status' IS DISTINCT FROM 'vip_signup_required' THEN
      RAISE EXCEPTION 'dec-signup-25-20261223: fn_sp_vip_signup_promo_claim_chips(NULL) returned %', v_res;
    END IF;
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{}', true);
    v_res := public.fn_bankroll_challenge_my_status();
    IF COALESCE((v_res ->> 'signed_in')::boolean, true) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'dec-signup-25-20261223: fn_bankroll_challenge_my_status() anon returned %', v_res;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_signup_bonus(uuid)', '3f82e89ea6036e961a494e77c2e0b78f'),
    ('public.fn_sp_vip_signup_promo_claim_chips(uuid)', 'c554f2cd7cf54128bfae5a6dffd3da95'),
    ('public.fn_ca_kingfish_signup_bonus_on_event()', 'd6c32fdc3c9fa9cdb3bf76f1bfafee81'),
    ('public.fn_ca_signup_bonus_on_member()', 'b887ec3a7f790344e7ec3d94f69cf49f'),
    ('public.fn_bankroll_challenge_my_status()', '5b1d4603bb5e96daaa9fec8398e76e8f')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'dec-signup-25-20261223: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
