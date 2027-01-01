-- A player with their own phone and their own number is never flagged.
--
-- Dan, 2027-01-01 01:34 America/Chicago: "the rule one phone one device, if its
-- its own phone, and phone number... it should never be flagged."
--
-- What happened: Mason bought Diamond Spins on 2026-12-31 and won 61 chips. At
-- 23:28 Chicago a new network sighting fired the post-award reclaim of
-- 20261229211500, which matched a shared household computer and took back every
-- open promo grant he had, prizes included, telling only him and never the owner.
--
-- 1. smarter_private.fn_ca_has_own_phone_and_number(uuid): verified number no
--    other real account holds, and a device no other real account has used.
-- 2. The reclaim, the existing-player check and the free signup auto-deny never
--    flag such an account. Duplicate number, VoIP number and duplicate or
--    disposable email checks are unchanged.
-- 3. The reclaim takes back only the free signup bonus itself, never a prize or
--    another promo, and tells the promo fund's owner whenever it takes chips.
-- No past denial is rewritten and no chip moves in this file.
--
-- @replaces-md5: smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)=7310002530273caeb5dccd85f7523175
-- @replaces-md5: smarter_private.fn_ca_reclaim_post_award_multi_account(uuid)=29eade0c640277ba84f4ce7bf0da2709
-- @replaces-md5: public.fn_ca_signup_bonus_existing_player(uuid)=61ab25e91461218318e2a0b3f441f57f
-- @live-proof: to_regprocedure('smarter_private.fn_ca_has_own_phone_and_number(uuid)') IS NOT NULL AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('smarter_private.fn_ca_reclaim_post_award_multi_account(uuid)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('public.fn_ca_signup_bonus_existing_player(uuid)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_has_own_phone_and_number(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- OWN_PHONE_OWN_NUMBER_20270101
  v_digits text;
BEGIN
  SELECT regexp_replace(COALESCE(p.phone, ''), '[^0-9]', '', 'g') INTO v_digits
    FROM public.profiles p
   WHERE p.id = p_user_id AND p.phone_verified IS TRUE;
  IF v_digits IS NULL OR length(v_digits) < 10 THEN
    RETURN false;
  END IF;
  IF length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN
    v_digits := substr(v_digits, 2);
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.profiles o
      JOIN auth.users ou ON ou.id = o.id
     WHERE o.id <> p_user_id
       AND o.phone IS NOT NULL
       AND o.phone_verified IS TRUE
       AND NOT COALESCE(o.is_horse, false)
       AND NOT COALESCE(ou.is_anonymous, false)
       AND regexp_replace(o.phone, '[^0-9]', '', 'g') IN (v_digits, '1' || v_digits)
  ) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.anti_cheat_device_sightings mine
     WHERE mine.user_id = p_user_id
       AND mine.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND NOT EXISTS (
         SELECT 1
           FROM public.anti_cheat_device_sightings other
           JOIN public.profiles o ON o.id = other.user_id
           JOIN auth.users ou ON ou.id = o.id
          WHERE lower(other.device_id) = lower(mine.device_id)
            AND other.user_id <> p_user_id
            AND NOT COALESCE(o.is_horse, false)
            AND NOT COALESCE(ou.is_anonymous, false)));
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_has_own_phone_and_number(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_has_own_phone_and_number(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_existing_player(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- NEW_PLAYERS_ONLY_20261203. Read only. NULL means no older account was
  -- found; otherwise the reason, as the owner board prints it.
  v_created timestamptz;
  v_digits text;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT LEAST(p.created_at, COALESCE(u.created_at, p.created_at)),
         regexp_replace(COALESCE(p.phone, ''), '[^0-9]', '', 'g')
    INTO v_created, v_digits
    FROM public.profiles p
    LEFT JOIN auth.users u ON u.id = p.id
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- The same phone number, verified, on an older account (a number someone
  -- merely typed into an older profile proves nothing). Compared as digits,
  -- with and without the North American 1, so a reformatted number is the
  -- same number.
  IF length(v_digits) >= 10 AND EXISTS (
    SELECT 1
      FROM public.profiles o
      JOIN auth.users ou ON ou.id = o.id
     WHERE o.id <> p_user_id
       AND NOT COALESCE(o.is_horse, false)
       AND NOT COALESCE(ou.is_anonymous, false)
       AND LEAST(o.created_at, ou.created_at) < v_created
       AND o.phone IS NOT NULL
       AND o.phone_verified IS TRUE
       AND regexp_replace(o.phone, '[^0-9]', '', 'g') IN (
             v_digits,
             '1' || v_digits,
             CASE WHEN length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN substr(v_digits, 2) END)
  ) THEN
    RETURN 'older_account_on_this_phone';
  END IF;

  -- OWN_PHONE_OWN_NUMBER_20270101: a player with their own phone and their own
  -- verified number is their own person, whatever computer they also used.
  IF smarter_private.fn_ca_has_own_phone_and_number(p_user_id) THEN
    RETURN NULL;
  END IF;

  -- A device an older account has used. Horses and anonymous sessions are
  -- not accounts, so a guest visit before signing up never counts.
  IF EXISTS (
    SELECT 1
      FROM public.anti_cheat_device_sightings mine
      JOIN public.anti_cheat_device_sightings other
        ON lower(other.device_id) = lower(mine.device_id) AND other.user_id <> mine.user_id
      JOIN public.profiles o ON o.id = other.user_id
      JOIN auth.users ou ON ou.id = o.id
     WHERE mine.user_id = p_user_id
       AND mine.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND NOT COALESCE(o.is_horse, false)
       AND NOT COALESCE(ou.is_anonymous, false)
       AND LEAST(o.created_at, ou.created_at) < v_created
  ) THEN
    RETURN 'older_account_on_this_device';
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus_existing_player(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus_existing_player(uuid) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- OWN_PHONE_OWN_NUMBER_20270101
  v_own boolean := false;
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

  -- Own phone + own verified number: shared devices, names, networks and
  -- velocity are never evidence. Only the devices nobody else uses are kept,
  -- so a shared household computer is neither matched nor claimed. Duplicate
  -- number, VoIP number and duplicate/disposable email checks still run.
  v_own := smarter_private.fn_ca_has_own_phone_and_number(p_user_id);
  IF v_own THEN
    SELECT array_agg(DISTINCT lower(s.device_id))
      INTO v_devices
      FROM public.anti_cheat_device_sightings s
     WHERE s.user_id = p_user_id
       AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND NOT EXISTS (
         SELECT 1
           FROM public.anti_cheat_device_sightings o
           JOIN public.profiles op ON op.id = o.user_id
           JOIN auth.users ou ON ou.id = o.user_id
          WHERE lower(o.device_id) = lower(s.device_id)
            AND o.user_id <> p_user_id
            AND NOT COALESCE(op.is_horse, false)
            AND NOT COALESCE(ou.is_anonymous, false));
  END IF;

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

  IF v_reason IS NULL AND NOT v_own AND length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN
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

    IF v_reason IS NULL AND NOT v_own AND v_local ~ '[0-9]+$' THEN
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
  IF v_reason IS NULL AND NOT v_own AND length(v_norm_name) >= 5 AND position(' ' IN v_norm_name) > 0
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
  IF v_reason IS NULL AND NOT v_own AND v_referrer_id IS NOT NULL AND v_referrer_id <> p_user_id THEN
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
    IF NOT v_own AND COALESCE(cardinality(v_matched), 0) > 0 THEN
      v_reason := 'same_device_as_existing_account';
      v_detail := jsonb_build_object('rule', 'device_identity_claim_collision');
    END IF;
  END IF;

  -- 8. IPv4 /24 mass subnet bot-farm guard (>= 8 in 14d; owner order 2026-12-31:
  -- distinct physical devices with verified non-VoIP carrier phones on the same
  -- household/venue Wi-Fi IP are allowed without a 1-bonus-per-IP block).
  IF v_reason IS NULL AND NOT v_own AND COALESCE(cardinality(v_subnets), 0) > 0 THEN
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
  IF v_reason IS NULL AND NOT v_own THEN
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
  IF v_reason IS NULL AND NOT v_own THEN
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

      IF v_owner IS DISTINCT FROM p_user_id AND NOT (v_own AND v_claim.kind = 'device') THEN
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

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_reclaim_post_award_multi_account(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- OWN_PHONE_OWN_NUMBER_20270101
  v_owner_id uuid;
  v_name text;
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

  -- Owner ruling 2027-01-01: their own phone and their own number is never flagged
  IF smarter_private.fn_ca_has_own_phone_and_number(p_user_id) THEN
    RETURN jsonb_build_object('reclaimed', false, 'reason', 'own_phone_and_number', 'amount', 0);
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

  -- Reclaim what is left of the free signup bonus ITSELF, and nothing else.
  -- Prizes and every other promo were earned or paid for and are never taken.
  FOR v_rec IN
    SELECT g.id AS grant_id, g.remaining
      FROM public.ca_promo_play_through_grants g
      JOIN public.chip_ledger l ON l.id = g.source_ledger_id
      JOIN public.sp_signup_welcome_back_awards a
        ON a.user_id = g.user_id AND a.status = 'awarded'
       AND (l.idempotency_key = 'promo_disburse:' || a.op_id::text OR l.correlation_id = a.op_id)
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
      IF SQLSTATE IN ('40001', '40P01', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN RAISE; END IF;
      RAISE WARNING 'signup bonus reclaim of grant % refused: %', v_rec.grant_id, SQLERRM;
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
          || 'Action Taken: The unspent part of the free signup bonus (' || round(v_reclaimed, 2)::text || ' chips) has been returned to the Midway Union promotional fund, and this account is permanently disqualified from free promotional rewards.',
        'text',
        jsonb_build_object('official_notice', true, 'category', 'bonus_abuse_post_award_reclaim', 'reclaimed', v_reclaimed)
      );
    END IF;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40001', '40P01', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN RAISE; END IF;
    RAISE WARNING 'signup bonus reclaim notice failed for %: %', p_user_id, SQLERRM;
  END;

  -- The owner of the promo fund is told every time chips are taken from a player:
  -- the union's owner, or the club's own owner for a standalone club.
  IF v_reclaimed > 0 THEN
    BEGIN
      SELECT COALESCE(u.owner_id, c.owner_id) INTO v_owner_id
        FROM public.sp_signup_welcome_back_awards a
        LEFT JOIN public.unions u ON u.id = a.union_id
        LEFT JOIN public.clubs c ON c.id = a.club_id
       WHERE a.user_id = p_user_id AND a.status = 'awarded'
       ORDER BY a.awarded_at DESC NULLS LAST
       LIMIT 1;
      SELECT COALESCE(p.username, p.full_name, 'A Player') INTO v_name
        FROM public.profiles p WHERE p.id = p_user_id;
      IF v_owner_id IS NOT NULL THEN
        PERFORM public.fn_send_message_once(
          (public.fn_get_or_create_conversation('2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid, v_owner_id) ->> 'conversation_id')::uuid,
          '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid,
          md5('post-award-reclaim-owner-notice:' || p_user_id::text || ':' || txid_current()::text)::uuid,
          'Signup Bonus Taken Back: ' || round(v_reclaimed, 2)::text || ' chips of the free signup bonus were returned from '
            || v_name || ' to the promo fund that paid it. Reason: shares a device with an older account and has no phone and verified number of their own.',
          'text',
          jsonb_build_object('official_notice', true, 'category', 'signup_bonus_reclaim_owner_notice',
                             'player_id', p_user_id, 'reclaimed', v_reclaimed));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40001', '40P01', '55P03', '57014') THEN RAISE; END IF;
      RAISE WARNING 'signup bonus reclaim owner notice failed for %: %', p_user_id, SQLERRM;
    END;
  END IF;

  RETURN jsonb_build_object('reclaimed', true, 'reason', v_reason, 'amount', v_reclaimed);
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_reclaim_post_award_multi_account(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_reclaim_post_award_multi_account(uuid) TO service_role;

-- @probe-for: smarter_private.fn_ca_has_own_phone_and_number
-- @probe-for: public.fn_ca_signup_bonus_existing_player
-- @probe-for: smarter_private.fn_ca_free_signup_bonus_auto_deny
-- @probe-for: smarter_private.fn_ca_reclaim_post_award_multi_account
DO $probe$
DECLARE
  v_nobody uuid := gen_random_uuid();
BEGIN
  IF smarter_private.fn_ca_has_own_phone_and_number(v_nobody) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe failed: an unknown account owns a phone';
  END IF;
  PERFORM public.fn_ca_signup_bonus_existing_player(v_nobody);
  IF smarter_private.fn_ca_free_signup_bonus_auto_deny(v_nobody) ->> 'status' IS DISTINCT FROM 'invalid_user' THEN
    RAISE EXCEPTION 'probe failed: auto_deny unknown account';
  END IF;
  IF smarter_private.fn_ca_reclaim_post_award_multi_account(v_nobody) ->> 'reason' IS DISTINCT FROM 'not_awarded' THEN
    RAISE EXCEPTION 'probe failed: reclaim unknown account';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
