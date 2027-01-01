-- @live-proof: to_regprocedure('smarter_private.fn_ca_account_promo_eligible(uuid)') IS NOT NULL AND to_regprocedure('smarter_private.fn_ca_reclaim_post_award_multi_account(uuid)') IS NOT NULL AND to_regprocedure('smarter_private.fn_ca_bonus_abuse_savings_summary(timestamptz)') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- CENTRAL_PROMO_ELIGIBILITY_AND_RETROACTIVE_RECLAIM_20261229 (owner direction, 2026-12-29):
-- 1. Single centralized promo eligibility gate: smarter_private.fn_ca_account_promo_eligible(uuid)
-- 2. Post-award retroactive multi-account link detector + automatic unspent promo chip reclaim
--    triggered on anti_cheat_device_sightings INSERT (zero human involvement, zero owner alerts)
-- 3. Self-referral & abuse-denied referee payout block in public.fn_settle_signup_referral(uuid)
-- 4. Silent read-only abuse-savings telemetry helper for digest visibility (zero alerts)
-- 5. Unify daily bonus, wheel daily spin, and wheel chip prize claims onto fn_ca_account_promo_eligible

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_account_promo_eligible(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- CENTRAL_PROMO_ELIGIBILITY_AND_RETROACTIVE_RECLAIM_20261229
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.ca_signup_bonus_reviews r
     WHERE r.user_id = p_user_id AND r.decision = 'denied'
  ) THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1 FROM smarter_private.ca_bonus_auto_denials d
     WHERE d.user_id = p_user_id
  ) THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_account_promo_eligible(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_account_promo_eligible(uuid) TO service_role;

-- @probe-for: smarter_private.fn_ca_account_promo_eligible
DO $probe$
DECLARE
  v_ok boolean;
BEGIN
  v_ok := smarter_private.fn_ca_account_promo_eligible(gen_random_uuid());
  IF v_ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'unexpected promo eligibility probe result: %', v_ok;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_reclaim_post_award_multi_account(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- CENTRAL_PROMO_ELIGIBILITY_AND_RETROACTIVE_RECLAIM_20261229
  v_created timestamptz;
  v_matched uuid[];
  v_reason text := NULL;
  v_rec record;
  v_reclaimed numeric := 0;
  v_ret numeric := 0;
  v_req_id uuid;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_reclaim_post_award_multi_account is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('reclaimed', false, 'reason', 'invalid_user', 'amount', 0);
  END IF;

  -- Never touch paid $1 VIP signups or owner-approved household exemptions
  IF smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('reclaimed', false, 'reason', 'paid_vip_exempt', 'amount', 0);
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.ca_signup_bonus_reviews r
     WHERE r.user_id = p_user_id AND r.decision = 'approved'
  ) THEN
    RETURN jsonb_build_object('reclaimed', false, 'reason', 'owner_approved_exempt', 'amount', 0);
  END IF;

  -- Only applies to accounts that received an unpaid free signup bonus
  IF NOT EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('reclaimed', false, 'reason', 'not_awarded', 'amount', 0);
  END IF;

  SELECT LEAST(p.created_at, COALESCE(u.created_at, p.created_at))
    INTO v_created
    FROM public.profiles p
    LEFT JOIN auth.users u ON u.id = p.id
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('reclaimed', false, 'reason', 'invalid_user', 'amount', 0);
  END IF;

  -- Check if this account now shares a device_id with an older human account
  SELECT array_agg(DISTINCT other.user_id) INTO v_matched
    FROM public.anti_cheat_device_sightings mine
    JOIN public.anti_cheat_device_sightings other
      ON lower(other.device_id) = lower(mine.device_id)
     AND other.user_id <> mine.user_id
    JOIN public.profiles o ON o.id = other.user_id
    JOIN auth.users ou ON ou.id = o.id
   WHERE mine.user_id = p_user_id
     AND mine.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND NOT COALESCE(o.is_horse, false)
     AND NOT COALESCE(ou.is_anonymous, false)
     AND LEAST(o.created_at, ou.created_at) < v_created;

  IF COALESCE(cardinality(v_matched), 0) > 0 THEN
    v_reason := 'post_award_same_device_link';
  END IF;

  IF v_reason IS NULL THEN
    RETURN jsonb_build_object('reclaimed', false, 'reason', 'clean', 'amount', 0);
  END IF;

  -- Record permanent denial (idempotent)
  IF NOT EXISTS (
    SELECT 1 FROM smarter_private.ca_bonus_auto_denials d
     WHERE d.user_id = p_user_id AND d.reason_code = v_reason
  ) THEN
    INSERT INTO smarter_private.ca_bonus_auto_denials (user_id, reason_code, detail, matched_user_ids)
    VALUES (p_user_id, v_reason, jsonb_build_object('rule', 'post_award_device_link'), v_matched);
  END IF;

  INSERT INTO public.ca_signup_bonus_reviews (user_id, decision, reason_at_review, decided_by, decided_at, note)
  VALUES (p_user_id, 'denied', v_reason, NULL, clock_timestamp(), 'auto_denied: ' || v_reason)
  ON CONFLICT (user_id) DO UPDATE
    SET decision = 'denied',
        reason_at_review = EXCLUDED.reason_at_review,
        decided_at = EXCLUDED.decided_at,
        note = EXCLUDED.note;

  -- Reclaim any remaining unspent promo principal back to Midway Union
  FOR v_rec IN
    SELECT g.id AS grant_id, g.remaining
      FROM public.ca_promo_play_through_grants g
     WHERE g.user_id = p_user_id
       AND g.closed_at IS NULL
       AND g.remaining > 0
  LOOP
    BEGIN
      v_ret := public.fn_ca_promo_return_principal(
        v_rec.grant_id,
        'player_wallet',
        'returned',
        NULL,
        'auto-reclaim-post-award:' || v_rec.grant_id::text
      );
      v_reclaimed := v_reclaimed + COALESCE(v_ret, 0);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;

  -- Send idempotent Smarter.Poker Official DM explaining the reclamation & rule violation
  v_req_id := md5('post-award-reclaim-official-notice:' || p_user_id::text)::uuid;
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM public.messenger_send_requests msr
       WHERE msr.request_id = v_req_id
    ) THEN
      PERFORM public.fn_send_message_once(
        (public.fn_get_or_create_conversation('2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid, p_user_id) ->> 'conversation_id')::uuid,
        '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid,
        v_req_id,
        'Official Account & Promotional Integrity Notice from Smarter.Poker:' || E'\n\n'
          || 'Our automated integrity systems linked this account to an older Smarter.Poker account on the same device after a free signup bonus was issued.' || E'\n\n'
          || 'Rule Violation: Smarter.Poker strictly permits ONE account per person and ONE free signup bonus per person, device, phone number, and household.' || E'\n\n'
          || 'Action Taken: Any unspent promotional chips (' || round(v_reclaimed, 2)::text || ' chips) have been returned to the Midway Union promotional fund, and this account is permanently disqualified from free promotional rewards.',
        'text',
        jsonb_build_object('official_notice', true, 'category', 'bonus_abuse_post_award_reclaim', 'reclaimed', v_reclaimed)
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN jsonb_build_object('reclaimed', true, 'reason', v_reason, 'amount', v_reclaimed);
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_reclaim_post_award_multi_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_reclaim_post_award_multi_account(uuid) TO service_role;

-- @probe-for: smarter_private.fn_ca_reclaim_post_award_multi_account
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_res := smarter_private.fn_ca_reclaim_post_award_multi_account(gen_random_uuid());
  IF v_res ->> 'reclaimed' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'unexpected reclaim probe result: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_on_device_sighting()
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
  v_awarded boolean;
BEGIN
  IF NEW.user_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = NEW.user_id AND a.status = 'awarded'
  ) INTO v_awarded;

  -- Path A: Already awarded a free signup bonus -> check for post-award multi-account link & auto-reclaim
  IF v_awarded THEN
    BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      PERFORM smarter_private.fn_ca_reclaim_post_award_multi_account(NEW.user_id);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
    RETURN NULL;
  END IF;

  -- Path B: Not yet awarded -> evaluate free signup bonus on first Club Arena arrival
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = NEW.user_id
       AND p.phone_verified IS TRUE
       AND p.created_at >= '2026-12-23 06:00:00+00'::timestamptz
       AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz
       AND smarter_private.fn_ca_account_promo_eligible(NEW.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.club_invite_promo_offers o
          WHERE o.user_id = NEW.user_id
            AND o.offer_type = 'ticket35'
            AND o.status IN ('pending', 'auto_issued', 'manual_review')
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
    RAISE WARNING 'fn_ca_signup_bonus(%) on device sighting failed: %', NEW.user_id, SQLERRM;
  END;

  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus_on_device_sighting() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus_on_device_sighting() TO service_role;

-- Unify daily bonus, wheel daily spin, and wheel chip prize claims onto centralized fn_ca_account_promo_eligible
CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_eligibility(p_user_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF smarter_private.daily_v1_uses_program(p_user_id,(now() AT TIME ZONE 'America/Chicago')::date) THEN
    RETURN 'daily_v1';
  END IF;
  IF p_user_id IS NULL THEN RETURN 'unauthenticated'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN RETURN 'no_profile'; END IF;
  IF public.fn_ca_is_cert_account(p_user_id) OR public.fn_ca_is_fixture_account(p_user_id) THEN
    RETURN 'fixture';
  END IF;
  IF NOT smarter_private.fn_ca_account_promo_eligible(p_user_id) THEN
    RETURN 'bonus_abuser_denied';
  END IF;
  RETURN 'ok';
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_daily_bonus_eligibility(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_daily_bonus_eligibility(uuid) TO service_role;

-- @probe-for: public.fn_ca_daily_bonus_eligibility
DO $probe$
DECLARE
  v_res text;
BEGIN
  v_res := public.fn_ca_daily_bonus_eligibility(gen_random_uuid());
  IF v_res IS DISTINCT FROM 'no_profile' THEN
    RAISE EXCEPTION 'unexpected daily bonus probe status: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_wheel_daily_bonus_spin(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_ticket_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To Spin'); END IF;
  IF NOT smarter_private.fn_ca_account_promo_eligible(auth.uid()) THEN
    RETURN jsonb_build_object('ok',false,'error','This Account Is Not Eligible For Promotional Bonus Spins');
  END IF;
  IF p_ticket_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Claim A Daily Bonus Spin First'); END IF;
  RETURN public.fn_wheel_spin_core(p_club_id,p_commit_id,p_client_seed,false,p_ticket_id);
END $function$;

REVOKE ALL ON FUNCTION public.fn_wheel_daily_bonus_spin(uuid, uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_wheel_daily_bonus_spin(uuid, uuid, text, uuid) TO authenticated, service_role;

-- @probe-for: public.fn_wheel_daily_bonus_spin
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_res := public.fn_wheel_daily_bonus_spin(gen_random_uuid(), gen_random_uuid(), 'probe', NULL);
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'unexpected wheel daily bonus probe status: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_wheel_claim_chip_prize(p_club_id uuid, p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE q public.wheel_midway_prize_claims; target uuid; result jsonb; host constant uuid:='fade0000-0000-0000-0000-000000000001';
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT smarter_private.fn_ca_account_promo_eligible(auth.uid()) THEN
    RETURN jsonb_build_object('ok',false,'error','This Account Is Not Eligible For Promotional Chip Prizes');
  END IF;
 SELECT * INTO q FROM public.wheel_midway_prize_claims WHERE prize_key=p_key AND player_id=auth.uid() AND club_id=p_club_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','Prize Could Not Be Found'); END IF;
 IF q.paid_at IS NULL THEN
   IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('ok',false,'error','The Platform Is In Its Maintenance Break'); END IF;
   target:=split_part(p_key,':',2)::uuid;
   CASE q.category
    WHEN 'crash_prize' THEN result:=public.fn_crash_settle(target,false);
    WHEN 'plinko_prize' THEN result:=public.fn_wheel_plinko_release(target,(q.decision->>'request')::uuid,(q.decision->>'all')::boolean);
    WHEN 'mines_prize','crossing_prize' THEN result:=public.fn_choice_act(target,q.decision->>'action',(q.decision->>'cell')::integer,(q.decision->>'step')::integer);
    WHEN 'wheel_prize' THEN
     PERFORM 1 FROM public.wheel_pools WHERE host_id=host FOR UPDATE;
     SELECT * INTO STRICT q FROM public.wheel_midway_prize_claims WHERE prize_key=p_key;
     IF q.paid_at IS NULL THEN
      BEGIN
       PERFORM public.fn_diamond_game_pay_chips(q.category,host,'union',q.club_id,q.player_id,q.amount,p_key,q.decision->>'note',q.decision->'meta');
       UPDATE public.wheel_pools SET chips_paid=chips_paid+CASE WHEN (q.decision#>>'{meta,welcome}')::boolean THEN 0 ELSE q.amount END,
         welcome_chips_paid=welcome_chips_paid+CASE WHEN (q.decision#>>'{meta,welcome}')::boolean THEN q.amount ELSE 0 END WHERE host_id=host;
      EXCEPTION WHEN SQLSTATE 'PMW01' THEN NULL;
      END;
     END IF;
    ELSE RAISE EXCEPTION 'Unknown reserved chip prize';
   END CASE;
 END IF;
 SELECT * INTO STRICT q FROM public.wheel_midway_prize_claims WHERE prize_key=p_key;
 RETURN jsonb_build_object('ok',q.paid_at IS NOT NULL,'paid',q.paid_at IS NOT NULL,'chips',q.amount::text,
   'error',CASE WHEN q.paid_at IS NULL THEN coalesce(result->>'error','Your Prize Is Still Reserved. Try Again When Funding Is Available.') END);
END $function$;

REVOKE ALL ON FUNCTION public.fn_wheel_claim_chip_prize(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_wheel_claim_chip_prize(uuid, text) TO authenticated, service_role;

-- @probe-for: public.fn_wheel_claim_chip_prize
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_res := public.fn_wheel_claim_chip_prize(gen_random_uuid(), 'probe:missing');
  IF v_res ->> 'ok' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'unexpected wheel claim probe status: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Block self-referral & abuse-denied referee payouts in fn_settle_signup_referral
CREATE OR REPLACE FUNCTION public.fn_settle_signup_referral(p_referee uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_confirmed  timestamptz;
    v_referrer   uuid;
    v_number     text;
    v_referrer_r jsonb;
    v_referee_r  jsonb;
    v_ok_referrer boolean;
    v_ok_referee  boolean;
    v_status      text;
    v_waiting     text;
    v_claims      text;
    v_role        text;
    v_sub         text;
BEGIN
    IF p_referee IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
    END IF;

    PERFORM pg_advisory_xact_lock(1799876947, hashtext(p_referee::text));
    PERFORM set_config('ca.settling_referral', p_referee::text, true);

    SELECT u.email_confirmed_at INTO v_confirmed FROM auth.users u WHERE u.id = p_referee;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'no_user');
    END IF;
    IF v_confirmed IS NULL AND NOT EXISTS (SELECT 1 FROM public.profiles p
                                             WHERE p.id = p_referee AND p.email_verified IS TRUE) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'email_not_verified');
    END IF;

    SELECT r.referrer_id, r.referral_code_used INTO v_referrer, v_number
      FROM public.referrals r WHERE r.referee_id = p_referee;
    IF v_referrer IS NULL THEN
        SELECT s.referrer_id, s.player_number INTO v_referrer, v_number
          FROM public.fn_signup_referrer(p_referee) s;
    END IF;
    IF v_referrer IS NULL THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'no_referral');
    END IF;
    IF v_referrer = p_referee THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'self_referral');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_referee) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'no_profile');
    END IF;

    INSERT INTO public.referrals (referrer_id, referee_id, referral_code_used, status)
    VALUES (v_referrer, p_referee, COALESCE(v_number, ''), 'pending')
    ON CONFLICT (referee_id) DO NOTHING;

    UPDATE public.profiles SET referred_by = v_referrer
     WHERE id = p_referee AND referred_by IS NULL;

    SELECT r.status INTO v_status FROM public.referrals r WHERE r.referee_id = p_referee;
    IF v_status = 'completed' THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'paid', 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;
    IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
                WHERE a.user_id = p_referee AND a.inviter_id = v_referrer AND a.status = 'blocked') THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'blocked', 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;

    -- CENTRAL_PROMO_ELIGIBILITY_AND_RETROACTIVE_RECLAIM_20261229:
    -- Never pay referral rewards when the referee is denied for bonus abuse or shares
    -- a device, IP, or normalized full name with the referrer (self-referral ring).
    IF NOT smarter_private.fn_ca_account_promo_eligible(p_referee)
       OR EXISTS (
         SELECT 1
           FROM public.anti_cheat_device_sightings a
           JOIN public.anti_cheat_device_sightings b
             ON (lower(a.device_id) = lower(b.device_id) OR (COALESCE(a.ip, '') <> '' AND a.ip = b.ip))
          WHERE a.user_id = p_referee AND b.user_id = v_referrer
       )
       OR EXISTS (
         SELECT 1
           FROM public.profiles p1
           JOIN public.profiles p2 ON p2.id = v_referrer
          WHERE p1.id = p_referee
            AND length(btrim(COALESCE(p1.full_name, ''))) >= 5
            AND position(' ' IN btrim(COALESCE(p1.full_name, ''))) > 0
            AND lower(regexp_replace(btrim(p1.full_name), '\s+', ' ', 'g'))
              = lower(regexp_replace(btrim(COALESCE(p2.full_name, '')), '\s+', ' ', 'g'))
       ) THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'blocked_multi_account', 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;

    v_waiting := smarter_private.referral_waiting_on(p_referee);
    IF v_waiting IS NOT NULL THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'waiting_' || v_waiting, 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;

    v_claims := current_setting('request.jwt.claims', true);
    v_role   := current_setting('request.jwt.claim.role', true);
    v_sub    := current_setting('request.jwt.claim.sub', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

    v_referrer_r := public.award_diamonds_v2(
        v_referrer, 'referral_qualified',
        'referral_qualified_' || v_referrer || '_' || p_referee,
        p_referee::text,
        jsonb_build_object('referee_id', p_referee, 'source', 'fn_settle_signup_referral')
    );
    v_referee_r := public.award_diamonds_v2(
        p_referee, 'referral_referee',
        'referral_referee_' || p_referee || '_' || v_referrer,
        v_referrer::text,
        jsonb_build_object('referrer_id', v_referrer, 'source', 'fn_settle_signup_referral')
    );

    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);

    v_ok_referrer := COALESCE((v_referrer_r ->> 'success')::boolean, false)
        OR EXISTS (SELECT 1 FROM public.diamond_transactions t
                    WHERE t.user_id = v_referrer AND t.amount > 0
                      AND t.reference_id = 'referral_qualified_' || v_referrer || '_' || p_referee);
    v_ok_referee := COALESCE((v_referee_r ->> 'success')::boolean, false)
        OR EXISTS (SELECT 1 FROM public.diamond_transactions t
                    WHERE t.user_id = p_referee AND t.amount > 0
                      AND t.transaction_type = 'referral_referee');

    UPDATE public.referrals
       SET reward_claimed_referrer = COALESCE(reward_claimed_referrer, false) OR v_ok_referrer,
           reward_claimed_referee  = COALESCE(reward_claimed_referee, false) OR v_ok_referee,
           status       = CASE WHEN v_ok_referrer AND v_ok_referee THEN 'completed' ELSE status END,
           completed_at = CASE WHEN v_ok_referrer AND v_ok_referee THEN COALESCE(completed_at, now()) ELSE completed_at END
     WHERE referee_id = p_referee;

    RETURN jsonb_build_object(
        'ok', v_ok_referrer AND v_ok_referee,
        'reason', CASE WHEN v_ok_referrer AND v_ok_referee THEN 'paid' ELSE 'award_refused' END,
        'referrer_id', v_referrer,
        'referrer', v_referrer_r,
        'referee', v_referee_r
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_settle_signup_referral(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_settle_signup_referral(uuid) TO service_role;

-- @probe-for: public.fn_settle_signup_referral
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_settle_signup_referral(gen_random_uuid());
  IF v_res ->> 'reason' IS DISTINCT FROM 'no_user' THEN
    RAISE EXCEPTION 'unexpected settle referral probe status: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Silent read-only abuse-savings summary helper (zero owner alerts)
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_bonus_abuse_savings_summary(p_since timestamptz DEFAULT now() - interval '24 hours')
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_total bigint;
  v_reclaims bigint;
  v_reasons jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_bonus_abuse_savings_summary is service_role only' USING ERRCODE = '42501';
  END IF;
  SELECT count(*),
         count(*) FILTER (WHERE reason_code LIKE 'post_award_%')
    INTO v_total, v_reclaims
    FROM smarter_private.ca_bonus_auto_denials
   WHERE denied_at >= p_since;

  SELECT COALESCE(jsonb_object_agg(reason_code, cnt), '{}'::jsonb)
    INTO v_reasons
    FROM (
      SELECT reason_code, count(*) AS cnt
        FROM smarter_private.ca_bonus_auto_denials
       WHERE denied_at >= p_since
       GROUP BY reason_code
    ) t;

  RETURN jsonb_build_object(
    'since', p_since,
    'auto_denials', COALESCE(v_total, 0),
    'estimated_chips_saved', COALESCE(v_total, 0) * 25,
    'post_award_reclaims', COALESCE(v_reclaims, 0),
    'by_reason', v_reasons
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_bonus_abuse_savings_summary(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_bonus_abuse_savings_summary(timestamptz) TO service_role;

-- @probe-for: smarter_private.fn_ca_bonus_abuse_savings_summary
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_res := smarter_private.fn_ca_bonus_abuse_savings_summary(now() - interval '24 hours');
  IF v_res ->> 'auto_denials' IS NULL THEN
    RAISE EXCEPTION 'unexpected abuse savings probe status: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
