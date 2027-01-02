-- Production's own definitions on 2027-01-02, before 20270102155109.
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
       AND p.created_at >= smarter_private.free_signup_chips_from()
       AND p.created_at < smarter_private.free_signup_chips_until()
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
$function$
;
CREATE OR REPLACE FUNCTION smarter_private.midway_referral_on_verified()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_club uuid;
BEGIN
  PERFORM smarter_private.midway_referral_settle_friend(NEW.id);
  PERFORM smarter_private.notify_owners_for_referred_user(NEW.id);
  -- Phone first, email never: 114 players in the 60 days before this shipped
  -- stopped there, because nothing asked them for the email. Ask once, here.
  IF NEW.phone_verified IS TRUE AND OLD.phone_verified IS DISTINCT FROM true
     AND NEW.email_verified IS DISTINCT FROM true THEN
    BEGIN
      SELECT x.club_id INTO v_club FROM public.club_invite_attributions a
        CROSS JOIN LATERAL smarter_private.midway_referral_verdict(a.id) x
       WHERE a.user_id = NEW.id AND x.state = 'waiting_email'
         AND smarter_private.midway_referral_closed(x.inviter_id) IS DISTINCT FROM 'paused' ORDER BY a.claimed_at LIMIT 1;
      IF v_club IS NOT NULL THEN
        INSERT INTO public.notifications(user_id, type, title, message, data, action_url)
        VALUES (NEW.id, 'bonus', 'One Step Left: Verify Your Email',
          'Verify Your Email To Finish Your Signup And Reward The Friend Who Invited You.',
          jsonb_build_object('source', 'midway_referral_email', 'club_id', v_club),
          '/hub/club-arena/clubs/' || v_club::text || '/promotions');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'referral email reminder for % failed: %', NEW.id, SQLERRM;
    END;
  END IF;
  RETURN NULL;
END
$function$
;
