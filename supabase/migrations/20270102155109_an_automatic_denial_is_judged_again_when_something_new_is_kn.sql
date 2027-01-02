-- 20270102155109_an_automatic_denial_is_judged_again_when_something_new_is_kn.sql
--
-- AN AUTOMATIC SIGN-UP DENIAL IS JUDGED AGAIN WHEN SOMETHING NEW IS KNOWN (2027-01-02).
--
-- AUTHORITY. Dan, 2027-01-01: "the rule one phone one device, if its its own phone, and phone number... it should
-- never be flagged."
--
-- WHAT WAS WRONG. A player signed up on January 1 at 8:37 AM Chicago on a friend's phone. At 8:38:52 the free 25 chips
-- were denied automatically: her only known device was one another account uses. At 9:00 she opened Poker Arena on her
-- own phone, with her own verified number, and the rule above then said she is her own person. The denial stood. She was
-- left without the chips and refused by every promo that asks smarter_private.fn_ca_account_promo_eligible.
--
-- WHY. The gate is asked once, at the first try, and a denial is final. 20270101081500 cleared the denials that stood on
-- January 1, by hand, and gave the live path no way to do the same. So the order of two events decided.
--
-- NOW. smarter_private.fn_ca_judge_automatic_denial_again runs when something new is known about the player: a device
-- never seen for them, or a number verified just now. Never on an ordinary open. It reopens only a denial the automatic
-- rule wrote, only when every reason on file is one of the nine that an own phone answers, and only when the sign-up
-- gate itself, asked again in full, says yes. The approval carries its evidence. The chips then come through
-- fn_ca_signup_bonus, which pays an account once and keeps the offer's own dates.
--
-- THE DENIALS THAT STAND TODAY are asked the same question once, below.
--
-- WHAT THIS COULD REOPEN, read on production on 2027-01-02 at 9:50 AM Chicago: 6 automatic denials in all, each for one
-- of the nine reasons. 5 hold a verified number, 5 different numbers, one account each. No person they were matched with
-- is matched to more than one of them. 3 are known by one device, 2 by two, 1 by ten. At most 5 accounts and 125 chips;
-- today 1 meets the rule. A cleared browser makes a new device id, which sign-up already accepts with an own number.
--
-- Nothing the poker engine reads or writes is altered.
--
-- Regression: tests/unit/ownPhoneOwnNumberIsNeverFlagged.pg.test.ts.
--
-- @standalone-clubs: one rule for every club, in a union or not.
-- @replaces-md5: public.fn_ca_signup_bonus_on_device_sighting()=531982a1935a1900d9cca91aeecfd3e7
-- @replaces-md5: smarter_private.midway_referral_on_verified()=ebbddd0bb1d7ce76adc8467da00e07af
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_ca_judge_automatic_denial_again(uuid,text)'::regprocedure)) = 'd0f16621c58e8c831cacfc2acdfd7872'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_signup_bonus_on_device_sighting()'::regprocedure)) = '77182e3c0e4694e0316feedd60af8a1e'
-- @live-proof: md5(pg_get_functiondef('smarter_private.midway_referral_on_verified()'::regprocedure)) = 'ea12e96f031d5bef5c4cec91298ecbc1'
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.fn_ca_judge_automatic_denial_again(uuid,text)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_signup_bonus_on_device_sighting()'::regprocedure)) IS DISTINCT FROM '531982a1935a1900d9cca91aeecfd3e7' THEN
    RAISE EXCEPTION 'not the definition this was written against: public.fn_ca_signup_bonus_on_device_sighting()';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.midway_referral_on_verified()'::regprocedure)) IS DISTINCT FROM 'ebbddd0bb1d7ce76adc8467da00e07af' THEN
    RAISE EXCEPTION 'not the definition this was written against: smarter_private.midway_referral_on_verified()';
  END IF;
END $pre$;

CREATE FUNCTION smarter_private.fn_ca_judge_automatic_denial_again(p_user_id uuid, p_news text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_was    public.ca_signup_bonus_reviews%ROWTYPE;
  v_rules  text[];
  v_gate   jsonb;
  v_role   text := current_setting('request.jwt.claim.role', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
BEGIN
  -- Only what the automatic rule wrote. A person's decision is never reopened.
  SELECT * INTO v_was FROM public.ca_signup_bonus_reviews r
   WHERE r.user_id = p_user_id AND r.decision = 'denied'
     AND r.decided_by IS NULL AND r.note LIKE 'auto_denied:%'
     FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Only reasons that a phone and number of one's own answer, the same nine
  -- 20270101081500 cleared. Any other reason on file keeps the door shut.
  SELECT array_agg(DISTINCT COALESCE(d.detail ->> 'rule', 'unnamed')) INTO v_rules
    FROM smarter_private.ca_bonus_auto_denials d WHERE d.user_id = p_user_id;
  IF v_rules IS NULL OR NOT v_rules <@ ARRAY[
       'phone_prefix_burst_14d', 'sequential_email_stem_30d', 'full_name_plus_secondary_match',
       'referrer_shared_identity', 'device_sighting_collision', 'device_identity_claim_collision',
       'subnet_24_velocity_14d', 'transitive_2hop_ring', 'post_award_device_link'] THEN
    RETURN false;
  END IF;
  IF smarter_private.fn_ca_has_own_phone_and_number(p_user_id) IS NOT TRUE THEN RETURN false; END IF;

  -- The sign-up gate itself answers, with everything it asks a new player:
  -- duplicate number, VoIP, disposable or duplicate email. A refusal is its own
  -- new denial. An exception undoes the service context with everything else.
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_gate := smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id);
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  IF (v_gate ->> 'allow')::boolean IS NOT TRUE THEN RETURN false; END IF;

  UPDATE public.ca_signup_bonus_reviews r
     SET decision = 'approved',
         decided_at = clock_timestamp(),
         note = format('cleared_by_owner_rule_2027-01-01: own phone and own verified number. News: %s. Rules on file: %s. Was %s at %s',
                       p_news, array_to_string(v_rules, ', '), v_was.note, v_was.decided_at)
   WHERE r.user_id = p_user_id;
  RETURN true;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_judge_automatic_denial_again(uuid,text) FROM PUBLIC, anon, authenticated, service_role;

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

  -- JUDGED_AGAIN_ON_NEWS_20270102: a device never seen for this player is news.
  -- The same device on another network is not, and neither is another open.
  IF NOT EXISTS (
    SELECT 1 FROM public.anti_cheat_device_sightings s
     WHERE s.user_id = NEW.user_id AND s.device_id = NEW.device_id AND s.ip IS DISTINCT FROM NEW.ip
  ) THEN
    BEGIN
      PERFORM smarter_private.fn_ca_judge_automatic_denial_again(NEW.user_id, 'a device not seen before');
    EXCEPTION WHEN OTHERS THEN
      -- The device stays recorded. Only a passing conflict goes back to the app,
      -- which reports again, and the device is then still news.
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      RAISE WARNING 'automatic denial of % could not be judged again: %', NEW.user_id, SQLERRM;
    END;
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
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus_on_device_sighting() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus_on_device_sighting() TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.midway_referral_on_verified()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE v_club uuid;
BEGIN
  -- JUDGED_AGAIN_ON_NEWS_20270102: a number verified just now is news.
  IF NEW.phone_verified IS TRUE AND OLD.phone_verified IS DISTINCT FROM true THEN
    BEGIN
      PERFORM smarter_private.fn_ca_judge_automatic_denial_again(NEW.id, 'a number verified just now');
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'automatic denial of % could not be judged again: %', NEW.id, SQLERRM;
    END;
  END IF;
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
$function$;
REVOKE ALL ON FUNCTION smarter_private.midway_referral_on_verified() FROM PUBLIC, anon, authenticated, service_role;

-- The denials that stand today, asked once by the same function.
DO $standing$
DECLARE
  v_user uuid;
  v_cleared integer := 0;
BEGIN
  FOR v_user IN
    SELECT r.user_id FROM public.ca_signup_bonus_reviews r
     WHERE r.decision = 'denied' AND r.decided_by IS NULL AND r.note LIKE 'auto_denied:%' ORDER BY r.user_id
  LOOP
    IF smarter_private.fn_ca_judge_automatic_denial_again(v_user, 'asked once by 20270102155109') THEN
      v_cleared := v_cleared + 1;
    END IF;
  END LOOP;
  IF v_cleared > 5 THEN
    RAISE EXCEPTION '% denials would be cleared; at most 5 were read before this was written', v_cleared;
  END IF;
  RAISE NOTICE 'automatic denials cleared: %', v_cleared;
END $standing$;

-- @probe-for: smarter_private.fn_ca_judge_automatic_denial_again
-- @probe-for: public.fn_ca_signup_bonus_on_device_sighting
-- @probe-for: smarter_private.midway_referral_on_verified
DO $probe$
DECLARE
  v_user uuid;
BEGIN
  IF smarter_private.fn_ca_judge_automatic_denial_again(gen_random_uuid(), 'probe') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'a player without a denial was cleared of one';
  END IF;
  -- Both triggers run for a real account when there is one; everything is undone.
  SELECT p.id INTO v_user FROM public.profiles p WHERE p.phone_verified IS NOT TRUE LIMIT 1;
  IF v_user IS NOT NULL THEN
    INSERT INTO public.anti_cheat_device_sightings (user_id, device_id, ip, first_seen, last_seen, hits)
    VALUES (v_user, gen_random_uuid()::text, '', now(), now(), 1);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
