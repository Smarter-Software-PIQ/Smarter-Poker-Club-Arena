-- @live-proof: to_regprocedure('smarter_private.fn_ca_free_bonus_earnout_status(uuid)') IS NOT NULL AND to_regprocedure('smarter_private.fn_ca_classify_profile_synthetic(uuid)') IS NOT NULL AND to_regprocedure('smarter_private.fn_ca_synthetic_qa_hygiene_summary(timestamptz)') IS NOT NULL AND pg_get_functiondef('smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)'::regprocedure) LIKE '%duplicate_hardware_fingerprint%'
-- PHASE4_HWFP_EARNOUT_AND_QA_HYGIENE_20261230
-- Non-engine Phase 4 hardening:
--   1. Wire hardware/WebGL fingerprint (`hw_fp`) check + atomic immutable claim reservation
--      into smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid).
--   2. Authoritative free-bonus earn-out / play-through milestone status RPC
--      (smarter_private.fn_ca_free_bonus_earnout_status).
--   3. Synthetic QA / post-deploy probe profile classifier & hygiene summary
--      (smarter_private.fn_ca_classify_profile_synthetic, fn_ca_synthetic_qa_hygiene_summary)
--      so dashboards and audits cleanly separate real human signups from QA rows.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

-- 1. Upgrade fn_ca_free_signup_bonus_auto_deny to enforce & atomically claim hw_fp.
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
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
  v_ips text[];
  v_subnets text[];
  v_matched uuid[];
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

  SELECT array_agg(DISTINCT s.ip)
    INTO v_ips
    FROM public.anti_cheat_device_sightings s
   WHERE s.user_id = p_user_id
     AND COALESCE(s.ip, '') ~ '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'
     AND NOT EXISTS (
       SELECT 1 FROM public.anti_cheat_shared_ip_ranges sr
        WHERE s.ip::inet << sr.cidr
     );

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

  -- 1b. Hardware/WebGL fingerprint collision across Incognito / browser switches
  IF v_reason IS NULL AND v_hw_fp IS NOT NULL THEN
    SELECT array_agg(DISTINCT c.user_id) INTO v_matched
      FROM public.ca_signup_promo_identity_claims c
     WHERE c.identity_kind = 'hw_fp'
       AND c.identity_hash = v_hw_fp
       AND c.user_id <> p_user_id;
    IF COALESCE(cardinality(v_matched), 0) > 0 THEN
      v_reason := 'duplicate_hardware_fingerprint';
      v_detail := jsonb_build_object('rule', 'hw_fp_identity_claim_collision');
    END IF;
  END IF;

  -- 2. VoIP / virtual carrier OR NPA-NXX 7-digit burner prefix burst
  IF v_reason IS NULL AND EXISTS (
    SELECT 1 FROM public.club_invite_promo_offers o
     WHERE o.user_id = p_user_id
       AND lower(COALESCE(o.carrier_type, '')) IN ('voip', 'nonfixedvoip', 'virtual', 'landline_voip')
  ) THEN
    v_reason := 'voip_or_burner_phone';
    v_detail := jsonb_build_object('rule', 'carrier_type_voip');
  END IF;

  IF v_reason IS NULL AND length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN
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

    IF v_reason IS NULL AND v_local ~ '[0-9]+$' THEN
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
  IF v_reason IS NULL AND length(v_norm_name) >= 5 AND position(' ' IN v_norm_name) > 0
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

  -- 5. Self-referral (referrer shares normalized full_name, device, or IP)
  IF v_reason IS NULL AND v_referrer_id IS NOT NULL AND v_referrer_id <> p_user_id THEN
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
    ) OR (
      COALESCE(cardinality(v_ips), 0) > 0
      AND EXISTS (
        SELECT 1 FROM public.anti_cheat_device_sightings rd
         WHERE rd.user_id = v_referrer_id
           AND rd.ip = ANY(v_ips)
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
    IF COALESCE(cardinality(v_matched), 0) > 0 THEN
      v_reason := 'same_device_as_existing_account';
      v_detail := jsonb_build_object('rule', 'device_identity_claim_collision');
    END IF;
  END IF;

  -- 8. Non-shared exact IP match (30d) OR IPv4 /24 subnet farm
  IF v_reason IS NULL AND COALESCE(cardinality(v_ips), 0) > 0 THEN
    SELECT array_agg(DISTINCT other.user_id) INTO v_matched
      FROM public.anti_cheat_device_sightings other
      JOIN public.profiles o ON o.id = other.user_id
      JOIN auth.users ou ON ou.id = o.id
     WHERE other.user_id <> p_user_id
       AND NOT COALESCE(o.is_horse, false)
       AND NOT COALESCE(ou.is_anonymous, false)
       AND other.ip = ANY(v_ips)
       AND other.last_seen >= clock_timestamp() - interval '30 days'
       AND (
         LEAST(o.created_at, ou.created_at) < v_created
         OR EXISTS (
           SELECT 1 FROM public.sp_signup_welcome_back_awards a
            WHERE a.user_id = o.id AND a.status = 'awarded'
         )
       );
    IF COALESCE(cardinality(v_matched), 0) > 0 THEN
      v_reason := 'same_ip_as_existing_account';
      v_detail := jsonb_build_object('rule', 'exact_ip_collision_30d');
    END IF;
  END IF;

  IF v_reason IS NULL AND COALESCE(cardinality(v_subnets), 0) > 0 THEN
    SELECT array_agg(DISTINCT a.user_id) INTO v_matched
      FROM public.sp_signup_welcome_back_awards a
      JOIN public.anti_cheat_device_sightings d ON d.user_id = a.user_id
      JOIN public.profiles o ON o.id = a.user_id
     WHERE a.status = 'awarded'
       AND a.user_id <> p_user_id
       AND a.awarded_at >= clock_timestamp() - interval '14 days'
       AND NOT COALESCE(o.is_horse, false)
       AND regexp_replace(COALESCE(d.ip, ''), '\.[0-9]+$', '') = ANY(v_subnets);
    IF COALESCE(cardinality(v_matched), 0) >= 2 THEN
      v_reason := 'subnet_24_bonus_farm';
      v_detail := jsonb_build_object('rule', 'subnet_24_velocity_14d', 'prior_count', cardinality(v_matched));
    END IF;
  END IF;

  -- 9. 2-hop transitive ring closure
  IF v_reason IS NULL THEN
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
  IF v_reason IS NULL THEN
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

  -- Atomically reserve phone + email + hw_fp + device identity keys in deterministic order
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
        SELECT 'hw_fp'::text AS kind, v_hw_fp AS identity_hash
         WHERE v_hw_fp IS NOT NULL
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

      IF v_owner IS DISTINCT FROM p_user_id THEN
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
$$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid) TO service_role;

-- 2. Authoritative free-bonus earn-out / play-through milestone status RPC.
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_bonus_earnout_status(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_grant record;
  v_unlocked_pct numeric := 0;
  v_tier text := 'none';
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('has_grant', false, 'milestone_tier', 'none', 'unlocked_pct', 0, 'cashout_eligible', false);
  END IF;

  SELECT g.id, g.amount, g.remaining, g.multiplier, g.fee_target, g.closed_at, g.close_reason
    INTO v_grant
    FROM public.ca_promo_play_through_grants g
   WHERE g.user_id = p_user_id
   ORDER BY g.granted_at DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('has_grant', false, 'milestone_tier', 'none', 'unlocked_pct', 0, 'cashout_eligible', false);
  END IF;

  IF v_grant.closed_at IS NOT NULL AND COALESCE(v_grant.close_reason, '') IN ('cleared', 'completed', 'released') THEN
    v_unlocked_pct := 100;
    v_tier := 'full_25';
  ELSIF COALESCE(v_grant.amount, 0) > 0 THEN
    v_unlocked_pct := ROUND(GREATEST(0, LEAST(100, ((v_grant.amount - COALESCE(v_grant.remaining, 0)) / v_grant.amount) * 100)), 1);
    v_tier := CASE
      WHEN v_unlocked_pct >= 100 THEN 'full_25'
      WHEN v_unlocked_pct >= 40 THEN 'mid_15'
      ELSE 'starter_5'
    END;
  END IF;

  RETURN jsonb_build_object(
    'has_grant', true,
    'grant_id', v_grant.id,
    'amount', v_grant.amount,
    'remaining_principal', v_grant.remaining,
    'fee_target', v_grant.fee_target,
    'multiplier', v_grant.multiplier,
    'unlocked_pct', v_unlocked_pct,
    'milestone_tier', v_tier,
    'cashout_eligible', (v_grant.closed_at IS NOT NULL AND COALESCE(v_grant.close_reason, '') IN ('cleared', 'completed', 'released'))
  );
END;
$$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_free_bonus_earnout_status(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_free_bonus_earnout_status(uuid) TO service_role;

-- 3. Synthetic QA / post-deploy probe profile classifier & hygiene summary.
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_classify_profile_synthetic(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN NOT EXISTS (
    SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p_user_id
  ) AND EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND NOT COALESCE(p.is_horse, false)
  );
END;
$$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_classify_profile_synthetic(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_classify_profile_synthetic(uuid) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_synthetic_qa_hygiene_summary(
  p_since timestamptz DEFAULT (clock_timestamp() - interval '45 days')
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_real_humans integer := 0;
  v_real_awarded integer := 0;
  v_raw_non_horse integer := 0;
BEGIN
  IF p_since IS NULL THEN
    RETURN jsonb_build_object('since', NULL, 'real_human_signups', 0, 'real_human_awarded', 0, 'synthetic_qa_rows', 0, 'total_raw_non_horse', 0);
  END IF;

  SELECT count(*)::integer INTO v_real_humans
    FROM smarter_private.sp_real_humans h
   WHERE h.created_at >= p_since;

  SELECT count(DISTINCT a.user_id)::integer INTO v_real_awarded
    FROM public.sp_signup_welcome_back_awards a
    JOIN smarter_private.sp_real_humans h ON h.id = a.user_id
   WHERE a.status = 'awarded'
     AND h.created_at >= p_since;

  SELECT count(*)::integer INTO v_raw_non_horse
    FROM public.profiles p
   WHERE NOT COALESCE(p.is_horse, false)
     AND p.created_at >= p_since;

  RETURN jsonb_build_object(
    'since', p_since,
    'real_human_signups', v_real_humans,
    'real_human_awarded', v_real_awarded,
    'synthetic_qa_rows', GREATEST(0, v_raw_non_horse - v_real_humans),
    'total_raw_non_horse', v_raw_non_horse
  );
END;
$$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_synthetic_qa_hygiene_summary(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_synthetic_qa_hygiene_summary(timestamptz) TO service_role;

-- @probe-for: smarter_private.fn_ca_free_signup_bonus_auto_deny
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := smarter_private.fn_ca_free_signup_bonus_auto_deny(NULL::uuid);
  IF v_res IS NULL OR COALESCE(v_res ->> 'status', '') <> 'invalid_user' THEN
    RAISE EXCEPTION 'fn_ca_free_signup_bonus_auto_deny probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_ca_free_bonus_earnout_status
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := smarter_private.fn_ca_free_bonus_earnout_status(NULL::uuid);
  IF v_res IS NULL OR COALESCE((v_res ->> 'has_grant')::boolean, true) THEN
    RAISE EXCEPTION 'fn_ca_free_bonus_earnout_status probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_ca_classify_profile_synthetic
DO $probe$
DECLARE
  v_res boolean;
BEGIN
  v_res := smarter_private.fn_ca_classify_profile_synthetic(NULL::uuid);
  IF v_res IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'fn_ca_classify_profile_synthetic probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.fn_ca_synthetic_qa_hygiene_summary
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := smarter_private.fn_ca_synthetic_qa_hygiene_summary(NULL::timestamptz);
  IF v_res IS NULL OR NOT (v_res ? 'synthetic_qa_rows') THEN
    RAISE EXCEPTION 'fn_ca_synthetic_qa_hygiene_summary probe failed: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
