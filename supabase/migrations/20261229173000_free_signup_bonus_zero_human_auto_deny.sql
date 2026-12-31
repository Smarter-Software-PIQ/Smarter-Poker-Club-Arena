-- @live-proof: to_regclass('smarter_private.ca_bonus_auto_denials') IS NOT NULL AND to_regprocedure('smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)') IS NOT NULL
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- FREE_SIGNUP_BONUS_ZERO_HUMAN_AUTO_DENY_20261229 (owner direction, 2026-12-29):
-- Close the December/Q1 free 25-chip signup bonus multi-account & VoIP farm gap
-- with a fully automated, zero-human, zero-alert auto-deny gate.
--
-- Paid 1 USD VIP signups remain governed by PAID_SIGNUP_ALWAYS_PAYS_CHIPS_20261217
-- (Stripe card fingerprint + paid invoice) and are never blocked by this free gate.
--
-- Free signup bonuses MUST pass all 8 automated checks in
-- smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id):
--   1. Verified phone already used or claimed by another human account
--   2. VoIP / virtual carrier OR NPA-NXX 7-digit burner prefix burst (>=2 prior awards in 14d)
--   3. Gmail dot/plus canonical duplicate OR sequential numbered email stem farm (>=2 prior in 30d)
--   4. Duplicate normalized full_name (>=2 words) + shared city/state, birth_year, /24, or referrer
--   5. Self-referral (referrer shares device, IP, or normalized full_name)
--   6. Real Club Arena device sighting required BEFORE free chip disbursement (closes pre-launch timing gap)
--   7. Device ID already seen on another human account OR claimed in ca_signup_promo_identity_claims
--   8. Non-shared IP match (30d) OR IPv4 /24 subnet farm (>=2 prior free awards in 14d)
--
-- Any violation permanently records decision='denied' in public.ca_signup_bonus_reviews
-- and an audit row in smarter_private.ca_bonus_auto_denials with ZERO owner alerts,
-- and also blocks public.fn_ca_daily_bonus_eligibility for the denied account.

CREATE TABLE IF NOT EXISTS smarter_private.ca_bonus_auto_denials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason_code text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  matched_user_ids uuid[] NOT NULL DEFAULT '{}',
  denied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_ca_bonus_auto_denials_user_id
  ON smarter_private.ca_bonus_auto_denials(user_id, denied_at DESC);

CREATE INDEX IF NOT EXISTS idx_ca_bonus_auto_denials_reason
  ON smarter_private.ca_bonus_auto_denials(reason_code, denied_at DESC);

ALTER TABLE smarter_private.ca_bonus_auto_denials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.ca_bonus_auto_denials FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE smarter_private.ca_bonus_auto_denials TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- FREE_SIGNUP_BONUS_ZERO_HUMAN_AUTO_DENY_20261229
  v_profile record;
  v_user record;
  v_created timestamptz;
  v_digits text;
  v_phone_variants text[];
  v_phone_hash text;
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
  v_reason text := NULL;
  v_detail jsonb := '{}'::jsonb;
  v_claim record;
  v_owner uuid;
  v_op uuid;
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

  -- Resolve referrer UUID from referred_by or numeric player_number
  v_referrer_id := v_profile.referred_by;
  IF v_referrer_id IS NULL AND v_ref_code IS NOT NULL AND v_ref_code ~ '^[0-9]+$' THEN
    SELECT p.id INTO v_referrer_id
      FROM public.profiles p
     WHERE p.player_number::text = v_ref_code
     LIMIT 1;
  END IF;

  -- Gather device sightings (if already present)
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

  -- 1. Phone duplicate check (verified phone on any other human account OR prior identity claim)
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

  -- 2. VoIP / virtual carrier OR NPA-NXX 7-digit burner prefix burst (>=2 prior awards in 14d)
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

  -- 3. Email pattern farm: Gmail dot/plus canonical collision OR sequential numbered stem (>=2 prior in 30d)
  IF v_reason IS NULL AND position('@' IN v_email) > 1 THEN
    v_local := split_part(v_email, '@', 1);
    v_domain := split_part(v_email, '@', 2);

    IF v_domain IN ('gmail.com', 'googlemail.com') THEN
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

  -- 4. Duplicate normalized full_name (>=2 words) + secondary signal (city/state, birth_year, referrer, or /24)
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

  -- If any non-device rule already tripped, permanently auto-deny now (zero alerts, zero human)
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
          'Official Account & Promotional Integrity Notice from Smarter.Poker:' || E'\n\n'
            || 'Your free signup bonus request was automatically denied by our Promotional Integrity system (reason: ' || v_reason || ').' || E'\n\n'
            || 'Smarter.Poker strictly permits ONE account per person and ONE free signup bonus per person, device, phone number, and household. Duplicate accounts, self-referrals, and virtual/VoIP burner numbers are not eligible for free promotional chips.',
          'text',
          jsonb_build_object('official_notice', true, 'category', 'bonus_abuse_auto_deny', 'reason', v_reason)
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;

    RETURN jsonb_build_object('allow', false, 'status', 'auto_denied_' || v_reason, 'reason', v_reason, 'permanent_deny', true);
  END IF;

  -- 6. Require a real Club Arena device sighting BEFORE paying free chips (closes pre-launch timing gap)
  IF COALESCE(cardinality(v_devices), 0) = 0 THEN
    RETURN jsonb_build_object('allow', false, 'status', 'device_sighting_required', 'permanent_deny', false);
  END IF;

  SELECT array_agg(encode(extensions.digest('signup-device:' || d_id, 'sha256'), 'hex'))
    INTO v_device_hashes
    FROM unnest(v_devices) AS d_id;

  -- 7. Device ID already seen on another human account OR claimed in ca_signup_promo_identity_claims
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

  -- 8. Non-shared exact IP match (30d) OR IPv4 /24 subnet farm (>=2 prior free awards in 14d)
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
          'Official Account & Promotional Integrity Notice from Smarter.Poker:' || E'\n\n'
            || 'Your free signup bonus request was automatically denied by our Promotional Integrity system (reason: ' || v_reason || ').' || E'\n\n'
            || 'Smarter.Poker strictly permits ONE account per person and ONE free signup bonus per person, device, phone number, and household. Duplicate accounts, self-referrals, and virtual/VoIP burner numbers are not eligible for free promotional chips.',
          'text',
          jsonb_build_object('official_notice', true, 'category', 'bonus_abuse_auto_deny', 'reason', v_reason)
        );
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;

    RETURN jsonb_build_object('allow', false, 'status', 'auto_denied_' || v_reason, 'reason', v_reason, 'permanent_deny', true);
  END IF;

  -- Atomically reserve phone + device identity keys in deterministic order to prevent concurrent races
  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;
  BEGIN
    FOR v_claim IN
      SELECT kind, identity_hash FROM (
        SELECT 'phone'::text AS kind, v_phone_hash AS identity_hash
         WHERE v_phone_hash IS NOT NULL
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
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid) TO service_role;

-- @probe-for: smarter_private.fn_ca_free_signup_bonus_auto_deny
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_res := smarter_private.fn_ca_free_signup_bonus_auto_deny(gen_random_uuid());
  IF v_res ->> 'status' IS DISTINCT FROM 'invalid_user' THEN
    RAISE EXCEPTION 'unexpected probe status: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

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
           AND LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz) THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    PERFORM smarter_private.hold_signup_chips_for_break(p_user_id);
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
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
  IF LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz
     AND LEAST(v_profile.created_at, v_auth_created) < '2027-03-01 06:00:00+00'::timestamptz THEN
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
       AND LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz
       AND LEAST(v_profile.created_at, v_auth_created) < '2027-03-01 06:00:00+00'::timestamptz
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
                     AND LEAST(v_profile.created_at, v_auth_created) >= '2026-12-23 06:00:00+00'::timestamptz
                     AND LEAST(v_profile.created_at, v_auth_created) < '2027-03-01 06:00:00+00'::timestamptz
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
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus(uuid) TO service_role;

-- @probe-for: public.fn_ca_signup_bonus
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_res := public.fn_ca_signup_bonus(gen_random_uuid());
  IF v_res ->> 'status' IS NULL OR v_res ->> 'status' NOT IN ('invalid_user', 'club_unavailable') THEN
    RAISE EXCEPTION 'unexpected probe status: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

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
  -- Horses are players (Diamond Accounting Standard D22). Fixtures are not.
  IF public.fn_ca_is_cert_account(p_user_id) OR public.fn_ca_is_fixture_account(p_user_id) THEN
    RETURN 'fixture';
  END IF;
  -- FREE_SIGNUP_BONUS_ZERO_HUMAN_AUTO_DENY_20261229:
  -- Accounts auto-denied or owner-denied for multi-account / bonus farming cannot
  -- claim secondary free daily bonuses either.
  IF EXISTS (
    SELECT 1 FROM public.ca_signup_bonus_reviews r
     WHERE r.user_id = p_user_id AND r.decision = 'denied'
  ) OR EXISTS (
    SELECT 1 FROM smarter_private.ca_bonus_auto_denials d
     WHERE d.user_id = p_user_id
  ) THEN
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

-- Trigger on anti_cheat_device_sightings: when a phone-verified player in the
-- free signup window opens Club Arena for the first time, immediately evaluate
-- fn_ca_signup_bonus so legitimate players receive their 25 chips on arrival
-- and multi-account abusers are permanently auto-denied on arrival.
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
BEGIN
  IF NEW.user_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = NEW.user_id
       AND p.phone_verified IS TRUE
       AND p.created_at >= '2026-12-23 06:00:00+00'::timestamptz
       AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz
       AND NOT EXISTS (
         SELECT 1 FROM public.sp_signup_welcome_back_awards a
          WHERE a.user_id = NEW.user_id AND a.status = 'awarded'
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_signup_bonus_reviews r
          WHERE r.user_id = NEW.user_id AND r.decision = 'denied'
       )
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

DROP TRIGGER IF EXISTS zz_signup_bonus_on_device_sighting ON public.anti_cheat_device_sightings;
CREATE TRIGGER zz_signup_bonus_on_device_sighting
  AFTER INSERT ON public.anti_cheat_device_sightings
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_ca_signup_bonus_on_device_sighting();

-- Gate secondary free-chip promos (Wheel daily bonus spins & reserved chip prize claims)
-- so accounts denied for multi-account / bonus farming cannot farm Wheel/Plinko/Mines/Crossing chips either.
CREATE OR REPLACE FUNCTION public.fn_wheel_daily_bonus_spin(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_ticket_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To Spin'); END IF;
  -- FREE_SIGNUP_BONUS_ZERO_HUMAN_AUTO_DENY_20261229
  IF EXISTS (
    SELECT 1 FROM public.ca_signup_bonus_reviews r
     WHERE r.user_id = auth.uid() AND r.decision = 'denied'
  ) OR EXISTS (
    SELECT 1 FROM smarter_private.ca_bonus_auto_denials d
     WHERE d.user_id = auth.uid()
  ) THEN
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
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  -- FREE_SIGNUP_BONUS_ZERO_HUMAN_AUTO_DENY_20261229
  IF auth.uid() IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.ca_signup_bonus_reviews r
       WHERE r.user_id = auth.uid() AND r.decision = 'denied'
    ) OR EXISTS (
      SELECT 1 FROM smarter_private.ca_bonus_auto_denials d
       WHERE d.user_id = auth.uid()
    )
  ) THEN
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

COMMIT;
