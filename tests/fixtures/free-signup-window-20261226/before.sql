-- Production function bodies read on 2027-01-01: the ones the migration changes, and the
-- eligibility gate they call (newest: 20270101081500).
SET check_function_bodies = off;
CREATE OR REPLACE FUNCTION smarter_private.facebook_email_unproven(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id = p.id
     WHERE p.id = p_user_id
       AND u.raw_app_meta_data ->> 'provider' = 'facebook'
       AND p.email_verified IS NOT TRUE
       AND (POSITION('@' IN COALESCE(u.email, '')) = 0 OR u.email_confirmed_at IS NULL)
  );
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_canonical_email_hash(p_email text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_clean text := lower(btrim(COALESCE(p_email, '')));
  v_at integer;
  v_local text;
  v_domain text;
  v_plus integer;
BEGIN
  v_at := position('@' IN v_clean);
  IF v_at <= 1 OR v_at = length(v_clean) THEN
    RETURN NULL;
  END IF;
  v_local := substr(v_clean, 1, v_at - 1);
  v_domain := substr(v_clean, v_at + 1);
  IF position('.' IN v_domain) = 0 THEN
    RETURN NULL;
  END IF;
  IF v_domain = 'googlemail.com' THEN
    v_domain := 'gmail.com';
  END IF;
  v_plus := position('+' IN v_local);
  IF v_plus > 1 THEN
    v_local := substr(v_local, 1, v_plus - 1);
  END IF;
  IF v_domain = 'gmail.com' THEN
    v_local := replace(v_local, '.', '');
  END IF;
  IF v_local = '' THEN
    RETURN NULL;
  END IF;
  RETURN encode(extensions.digest('signup-email:' || v_local || '@' || v_domain, 'sha256'), 'hex');
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_record_anti_abuse_shadow_hit(p_user_id uuid, p_rule_name text, p_compound_hash text, p_detail jsonb DEFAULT '{}'::jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id bigint;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_record_anti_abuse_shadow_hit is service_role only' USING ERRCODE = '42501';
  END IF;
  IF NULLIF(btrim(COALESCE(p_rule_name, '')), '') IS NULL THEN
    RAISE EXCEPTION 'rule_name is required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO smarter_private.ca_anti_abuse_shadow_hits (user_id, rule_name, compound_hash, detail)
  VALUES (p_user_id, left(btrim(p_rule_name), 128), NULLIF(btrim(p_compound_hash), ''), COALESCE(p_detail, '{}'::jsonb))
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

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

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_evidence_devices(p_user_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- OWN_PHONE_OWN_NUMBER_20270101. The devices that may be held against a
  -- player. With their own phone and number, a shared device is a household's,
  -- so only devices nobody else uses count. Otherwise every device counts.
  WITH own AS MATERIALIZED (
    SELECT smarter_private.fn_ca_has_own_phone_and_number(p_user_id) AS yes
  )
  SELECT COALESCE(array_agg(DISTINCT lower(s.device_id)), '{}'::text[])
    FROM public.anti_cheat_device_sightings s
   WHERE s.user_id = p_user_id
     AND btrim(s.device_id) <> ''
     AND (NOT (SELECT yes FROM own) OR NOT EXISTS (
       SELECT 1
         FROM public.anti_cheat_device_sightings o
         JOIN public.profiles op ON op.id = o.user_id
         JOIN auth.users ou ON ou.id = o.user_id
        WHERE lower(o.device_id) = lower(s.device_id)
          AND o.user_id <> p_user_id
          AND NOT COALESCE(op.is_horse, false)
          AND NOT COALESCE(ou.is_anonymous, false)));
$function$;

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
  -- OWN_PHONE_OWN_NUMBER_20270101: an approval lifts the automatic denial it overrules.
  IF EXISTS (
    SELECT 1 FROM public.ca_signup_bonus_reviews r
     WHERE r.user_id = p_user_id AND r.decision = 'approved'
  ) THEN
    RETURN true;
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

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_find_linked_accounts_2hop(p_user_id uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_hop1 uuid[];
  v_hop2 uuid[];
BEGIN
  IF p_user_id IS NULL THEN
    RETURN '{}'::uuid[];
  END IF;

  -- Hop 1: direct links via verified unique identifiers (device_id or phone/email/device identity_claims).
  SELECT COALESCE(array_agg(DISTINCT linked_id), '{}'::uuid[])
    INTO v_hop1
    FROM (
      SELECT s2.user_id AS linked_id
        FROM public.anti_cheat_device_sightings s1
        JOIN public.anti_cheat_device_sightings s2
          ON lower(s2.device_id) = lower(s1.device_id)
         AND s2.user_id <> p_user_id
       WHERE s1.user_id = p_user_id
         AND s1.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      UNION
      SELECT c2.user_id AS linked_id
        FROM public.ca_signup_promo_identity_claims c1
        JOIN public.ca_signup_promo_identity_claims c2
          ON c2.identity_kind = c1.identity_kind
         AND c2.identity_hash = c1.identity_hash
         AND c2.user_id <> p_user_id
       WHERE c1.user_id = p_user_id
         AND c1.identity_kind IN ('phone', 'email', 'device')
    ) h1
    JOIN public.profiles p ON p.id = h1.linked_id
   WHERE NOT COALESCE(p.is_horse, false);

  IF COALESCE(cardinality(v_hop1), 0) = 0 THEN
    RETURN '{}'::uuid[];
  END IF;

  -- Hop 2: accounts linked to any Hop-1 node via verified unique identifiers.
  SELECT COALESCE(array_agg(DISTINCT linked_id), '{}'::uuid[])
    INTO v_hop2
    FROM (
      SELECT unnest(v_hop1) AS linked_id
      UNION
      SELECT s2.user_id AS linked_id
        FROM public.anti_cheat_device_sightings s1
        JOIN public.anti_cheat_device_sightings s2
          ON lower(s2.device_id) = lower(s1.device_id)
         AND s2.user_id <> p_user_id
       WHERE s1.user_id = ANY(v_hop1)
         AND s1.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      UNION
      SELECT c2.user_id AS linked_id
        FROM public.ca_signup_promo_identity_claims c1
        JOIN public.ca_signup_promo_identity_claims c2
          ON c2.identity_kind = c1.identity_kind
         AND c2.identity_hash = c1.identity_hash
         AND c2.user_id <> p_user_id
       WHERE c1.user_id = ANY(v_hop1)
         AND c1.identity_kind IN ('phone', 'email', 'device')
    ) h2
    JOIN public.profiles p ON p.id = h2.linked_id
   WHERE NOT COALESCE(p.is_horse, false);

  RETURN COALESCE(v_hop2, '{}'::uuid[]);
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_bonus_circuit_breaker(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_global_15m integer := 0;
  v_subnet_24h integer := 0;
  v_raw_ips text[];
  v_subnets text[];
BEGIN
  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
    RETURN jsonb_build_object('tripped', false, 'global_15m', 0, 'subnet_24h', 0);
  END IF;

  -- Global free-signup velocity cap: >= 20 free bonuses in 15 minutes trips breaker.
  SELECT count(*)::integer INTO v_global_15m
    FROM public.sp_signup_welcome_back_awards a
    JOIN public.profiles p ON p.id = a.user_id
   WHERE a.status = 'awarded'
     AND a.awarded_at >= clock_timestamp() - interval '15 minutes'
     AND NOT COALESCE(p.is_horse, false)
     AND NOT EXISTS (
       SELECT 1 FROM public.vip_subscriptions vs
        WHERE vs.user_id = a.user_id
          AND vs.status IN ('active', 'trialing', 'past_due')
     );

  IF v_global_15m >= 20 THEN
    RETURN jsonb_build_object(
      'tripped', true,
      'reason', 'circuit_breaker_global_15m',
      'count', v_global_15m
    );
  END IF;

  -- /24 IPv4 subnet velocity cap: >= 8 free bonuses from same /24 in 24 hours trips breaker.
  SELECT array_agg(DISTINCT s.ip)
    INTO v_raw_ips
    FROM public.anti_cheat_device_sightings s
   WHERE s.user_id = p_user_id
     AND COALESCE(s.ip, '') ~ '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$';

  IF COALESCE(cardinality(v_raw_ips), 0) > 0 THEN
    SELECT array_agg(DISTINCT regexp_replace(ip_val, '\.[0-9]+$', ''))
      INTO v_subnets
      FROM unnest(v_raw_ips) AS ip_val
     WHERE NOT EXISTS (
       SELECT 1 FROM public.anti_cheat_shared_ip_ranges sr
        WHERE ip_val::inet << sr.cidr
     );
  END IF;

  IF COALESCE(cardinality(v_subnets), 0) > 0 THEN
    SELECT count(DISTINCT a.user_id)::integer INTO v_subnet_24h
      FROM public.sp_signup_welcome_back_awards a
      JOIN public.anti_cheat_device_sightings d ON d.user_id = a.user_id
      JOIN public.profiles p ON p.id = a.user_id
     WHERE a.status = 'awarded'
       AND a.user_id <> p_user_id
       AND a.awarded_at >= clock_timestamp() - interval '24 hours'
       AND NOT COALESCE(p.is_horse, false)
       AND NOT EXISTS (
         SELECT 1 FROM public.vip_subscriptions vs
          WHERE vs.user_id = a.user_id
            AND vs.status IN ('active', 'trialing', 'past_due')
       )
       AND regexp_replace(COALESCE(d.ip, ''), '\.[0-9]+$', '') = ANY(v_subnets);

    IF v_subnet_24h >= 8 THEN
      RETURN jsonb_build_object(
        'tripped', true,
        'reason', 'circuit_breaker_subnet_24h',
        'count', v_subnet_24h
      );
    END IF;
  END IF;

  RETURN jsonb_build_object('tripped', false, 'global_15m', v_global_15m, 'subnet_24h', v_subnet_24h);
END;
$function$;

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

DROP FUNCTION public.fn_ca_signup_bonus_existing_player(uuid);
CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_existing_player(p_user_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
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

CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_board()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_law_from  constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_uid uuid := auth.uid();
  v_kingfish uuid;
  v_signups jsonb;
  v_entries jsonb;
  v_totals jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;
  SELECT c.owner_id INTO v_kingfish FROM public.clubs c WHERE c.id = v_kings;
  IF NOT (
    v_uid = v_kingfish
    OR EXISTS (SELECT 1 FROM public.club_members cm
                WHERE cm.club_id = v_kings AND cm.user_id = v_uid
                  AND cm.role IN ('owner', 'co_owner', 'admin')
                  AND COALESCE(cm.status, 'active') IN ('active', 'approved'))
    OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)
  ) THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;

  WITH s AS (
    SELECT p.id, COALESCE(NULLIF(btrim(p.alias), ''), p.username) AS username, p.created_at,
           (p.created_at >= v_open_from AND p.created_at < v_open_to) AS open_window,
           COALESCE(NULLIF(btrim(r.alias), ''), r.username) AS signed_up_under,
           COALESCE(ac.name, mc.name) AS signup_club,
           COALESCE(p.phone_verified, false) AS phone_verified,
           (COALESCE(p.email_verified, false)
            OR (u.email_confirmed_at IS NOT NULL AND u.raw_app_meta_data ->> 'provider' IN ('google', 'apple'))) AS email_verified,
           (m.club_id IS NOT NULL) AS member,
           (at.status IN ('signed_up', 'verified')) AS invite_pending,
           EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p.id) AS real_human,
           a.status AS award_status, a.amount AS award_amount, a.awarded_at, a.last_error,
           pc.name AS paid_club,
           a.op_id = md5('kingfish-signup-bonus:' || p.id::text)::uuid AS signup_award
      FROM public.profiles p
      JOIN auth.users u ON u.id = p.id
      LEFT JOIN public.profiles r ON r.id = p.referred_by
      LEFT JOIN LATERAL (
        SELECT x.club_id, x.status FROM public.club_invite_attributions x
         WHERE x.user_id = p.id ORDER BY COALESCE(x.joined_at, x.verified_at, x.claimed_at, x.first_clicked_at) DESC NULLS LAST LIMIT 1) at ON true
      LEFT JOIN public.clubs ac ON ac.id = at.club_id
      LEFT JOIN LATERAL (
        SELECT cm.club_id FROM public.club_members cm
          JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
         WHERE cm.user_id = p.id AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
           AND COALESCE(cm.status, 'active') IN ('active', 'approved')
           AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
         ORDER BY cm.joined_at DESC NULLS LAST LIMIT 1) m ON true
      LEFT JOIN public.clubs mc ON mc.id = m.club_id
      LEFT JOIN public.sp_signup_welcome_back_awards a ON a.user_id = p.id
      LEFT JOIN public.clubs pc ON pc.id = a.club_id
     WHERE (p.created_at >= v_open_from AND p.created_at < v_open_to)
        OR (p.referred_by = v_kingfish AND p.created_at >= v_law_from)
     ORDER BY p.created_at DESC
     LIMIT 500
  ),
  t AS (
    SELECT s.*,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_existing_player(s.id) END AS existing_reason,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_same_network(s.id) END AS same_network,
           CASE WHEN s.award_status IS DISTINCT FROM 'awarded'
                THEN smarter_private.bankroll_challenge_has_chip_dumping(s.id) ELSE false END AS chip_dumping,
           rv.decision AS review_decision, rv.decided_at AS review_decided_at
      FROM s
      LEFT JOIN public.ca_signup_bonus_reviews rv ON rv.user_id = s.id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', s.id, 'username', s.username, 'signed_up_at', s.created_at,
           'law', CASE WHEN s.open_window THEN 'open_signup' ELSE 'kingfish' END,
           'signed_up_under', s.signed_up_under,
           'club', COALESCE(s.paid_club, s.signup_club),
           'phone_verified', s.phone_verified, 'email_verified', s.email_verified,
           'member', s.member,
           'existing_reason', s.existing_reason,
           'same_network', COALESCE(s.same_network, false),
           'review', CASE WHEN s.review_decision IS NOT NULL
                          THEN jsonb_build_object('decision', s.review_decision, 'decided_at', s.review_decided_at) END,
           'bonus', CASE
             WHEN s.award_status = 'awarded' AND s.signup_award THEN 'paid'
             WHEN s.award_status = 'awarded' THEN 'paid_by_signup_campaign'
             WHEN COALESCE(s.chip_dumping, false) THEN 'chip_dumping_disqualified'
             WHEN NOT s.phone_verified THEN 'phone_not_verified'
             WHEN NOT s.real_human THEN 'ineligible_account'
             WHEN s.review_decision = 'denied' THEN 'review_denied'
             WHEN s.existing_reason IS NOT NULL AND s.review_decision IS DISTINCT FROM 'approved' THEN 'existing_player'
             WHEN NOT s.member AND COALESCE(s.invite_pending, false) THEN 'waiting_for_club_join'
             WHEN NOT s.member AND NOT s.open_window THEN 'not_a_member_yet'
             WHEN s.award_status = 'failed' THEN 'refused'
             WHEN s.review_decision = 'approved' THEN 'approved_by_owner'
             ELSE 'waiting' END,
           'bonus_amount', CASE WHEN s.award_status = 'awarded' THEN s.award_amount END,
           'bonus_paid_at', CASE WHEN s.award_status = 'awarded' THEN s.awarded_at END,
           'bonus_error', CASE WHEN s.award_status = 'failed' THEN left(s.last_error, 160) END)
         ORDER BY s.created_at DESC), '[]'::jsonb)
    INTO v_signups
    FROM t s;

  WITH e AS (
    SELECT e.*, COALESCE(NULLIF(btrim(p.alias), ''), p.username) AS username,
           (SELECT c.name FROM public.clubs c WHERE c.id = e.club_id) AS club_name,
           (SELECT COALESCE(cm.chip_balance, 0) FROM public.club_members cm
             WHERE cm.club_id = e.club_id AND cm.user_id = e.user_id) AS wallet,
           (SELECT COALESCE(sum(ts.stack), 0) FROM public.table_seats ts
             WHERE ts.user_id = e.user_id AND ts.left_at IS NULL) AS on_table
      FROM public.ca_bankroll_challenge_entries e
      LEFT JOIN public.profiles p ON p.id = e.user_id
     ORDER BY e.started_at DESC
     LIMIT 500
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', e.user_id, 'username', e.username, 'club', e.club_name,
           'started_at', e.started_at,
           'expires_at', e.started_at + interval '45 days',
           'time_limit_days', COALESCE(e.time_limit_days, 45),
           'target_amount', e.target_amount,
           'status', e.status, 'ended_reason', e.ended_reason, 'ended_detail', e.ended_detail,
           'ended_at', e.ended_at, 'completed_at', e.completed_at,
           'bonus_transaction_id', e.bonus_transaction_id, 'last_error', e.last_error,
           'wallet_balance', round(COALESCE(e.wallet, 0), 2),
           'on_table', round(COALESCE(e.on_table, 0), 2),
           'peak_balance', round(e.peak_balance, 2),
           'progress_pct', LEAST(100, round(100 * COALESCE(e.wallet, 0) / NULLIF(e.target_amount, 0), 1)))
         ORDER BY e.started_at DESC), '[]'::jsonb)
    INTO v_entries
    FROM e;

  SELECT jsonb_build_object(
    'signups', (SELECT count(*) FROM jsonb_array_elements(v_signups)),
    'verified', (SELECT count(*) FROM jsonb_array_elements(v_signups) x
                  WHERE (x ->> 'phone_verified')::boolean),
    'paid', (SELECT count(*) FROM jsonb_array_elements(v_signups) x WHERE x ->> 'bonus' = 'paid'),
    'active', (SELECT count(*) FROM public.ca_bankroll_challenge_entries WHERE status = 'active'),
    'completed', (SELECT count(*) FROM public.ca_bankroll_challenge_entries WHERE status = 'completed'),
    'ended', (SELECT COALESCE(jsonb_object_agg(r, n), '{}'::jsonb)
                FROM (SELECT ended_reason r, count(*) n FROM public.ca_bankroll_challenge_entries
                       WHERE status = 'ended' GROUP BY 1) q),
    'signup_bonus_chips_paid', (SELECT COALESCE(sum(a.amount), 0) FROM public.sp_signup_welcome_back_awards a
                                 WHERE a.status = 'awarded'
                                   AND a.op_id = md5('kingfish-signup-bonus:' || a.user_id::text)::uuid),
    'challenge_bonus_chips_paid', (SELECT COALESCE(sum(bonus_amount), 0) FROM public.ca_bankroll_challenge_entries
                                    WHERE bonus_transaction_id IS NOT NULL),
    'union_promo_wallet', (SELECT round(w.promo_wallet, 2) FROM public.union_wallets w WHERE w.union_id = v_union)
  ) INTO v_totals;

  RETURN jsonb_build_object('allowed', true, 'read_at', clock_timestamp(),
    'can_review', (v_uid = v_kingfish
                   OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)),
    'totals', v_totals, 'signups', v_signups, 'entries', v_entries);
END;
$function$;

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
                    AND (smarter_private.vip_signup_promo_qualified(v_uid) OR (p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz))) THEN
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

CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_review(p_user_id uuid, p_decision text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- OWNER_REVIEW_20261203
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_uid uuid := auth.uid();
  v_claims text := current_setting('request.jwt.claims', true);
  v_role   text := current_setting('request.jwt.claim.role', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v_kingfish uuid;
  v_profile record;
  v_auth_created timestamptz;
  v_open boolean;
  v_kf boolean;
  v_reason text;
  v_prev text;
  v_door jsonb;
BEGIN
  -- Only the KINGS CLUB owner and the Midway Union owner rule: an approval
  -- leads to a chip payment, so co-owners and admins read the board and no more.
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_allowed');
  END IF;
  SELECT c.owner_id INTO v_kingfish FROM public.clubs c WHERE c.id = v_kings;
  IF NOT (
    v_uid IS NOT DISTINCT FROM v_kingfish
    OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_allowed');
  END IF;

  IF p_user_id IS NULL OR p_decision IS NULL OR p_decision NOT IN ('approved', 'denied') THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_request');
  END IF;
  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen');
  END IF;

  SELECT p.id, p.created_at, p.referred_by INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user');
  END IF;

  -- THE ACCOUNT-AGE LAW IS NEVER REVIEWED. The same test the door applies, on
  -- the profile stamp and the auth.users stamp: an account older than the law
  -- it claims under cannot be ruled on at all.
  SELECT u.created_at INTO v_auth_created FROM auth.users u WHERE u.id = p_user_id;
  v_open := v_auth_created IS NOT NULL
    AND LEAST(v_profile.created_at, v_auth_created) >= v_open_from
    AND GREATEST(v_profile.created_at, v_auth_created) < v_open_to;
  v_kf := v_auth_created IS NOT NULL
    AND v_profile.referred_by = v_kingfish
    AND LEAST(v_profile.created_at, v_auth_created) >= v_kf_from
    AND p_user_id <> v_kingfish;
  IF NOT COALESCE(v_open, false) AND NOT COALESCE(v_kf, false) THEN
    RETURN jsonb_build_object('success', false, 'status', 'outside_the_law');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('signup-bonus-review:' || p_user_id::text, 0));

  IF EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards a
              WHERE a.user_id = p_user_id AND a.status = 'awarded') THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_paid');
  END IF;

  -- Only a signup the existing-player check holds, or one already ruled on.
  v_reason := public.fn_ca_signup_bonus_existing_player(p_user_id);
  SELECT r.decision INTO v_prev FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_reason IS NULL AND v_prev IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_held');
  END IF;

  INSERT INTO public.ca_signup_bonus_reviews AS r
    (user_id, decision, reason_at_review, decided_by, decided_at, note)
  VALUES
    (p_user_id, p_decision, v_reason, v_uid, clock_timestamp(), NULLIF(left(btrim(COALESCE(p_note, '')), 500), ''))
  ON CONFLICT (user_id) DO UPDATE
    SET decision = EXCLUDED.decision,
        reason_at_review = COALESCE(EXCLUDED.reason_at_review, r.reason_at_review),
        decided_by = EXCLUDED.decided_by,
        decided_at = EXCLUDED.decided_at,
        note = EXCLUDED.note;

  IF p_decision = 'denied' THEN
    RETURN jsonb_build_object('success', true, 'status', 'denied', 'reason', v_reason);
  END IF;

  -- Approved: ask the door now, the way the phone-verified trigger asks it.
  -- The door still applies every other rule (phone, real account, one award,
  -- one claim per phone and device, club) and its answer is returned as is.
  BEGIN
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    v_door := public.fn_ca_signup_bonus(p_user_id);
  EXCEPTION WHEN OTHERS THEN
    v_door := jsonb_build_object('success', false, 'status', 'door_failed', 'error', left(SQLERRM, 200));
  END;
  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);

  RETURN jsonb_build_object('success', true, 'status', 'approved', 'reason', v_reason, 'door', v_door);
END;
$function$;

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
           AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz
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
$function$;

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

  -- FACEBOOK_EMAIL_BEFORE_FREE_CHIPS_20261231 (Dan): a Facebook signup that skipped
  -- the email proves both the phone and an email before the free chips. The paid
  -- 1 USD VIP signup is bought, not free, and keeps its own rule.
  IF smarter_private.facebook_email_unproven(p_user_id)
     AND NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'email_not_verified', 'amount', 0);
  END IF;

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
                       AND (p.phone_verified IS TRUE OR EXISTS (
                         SELECT 1 FROM public.vip_signup_promo_awards paid
                         WHERE paid.user_id = NEW.user_id AND paid.amount_paid_cents = 100
                         AND paid.reversed_at IS NULL AND paid.chips_status = 'waiting_for_club_join'))
                       AND (
                         smarter_private.vip_signup_promo_qualified(NEW.user_id)
                         OR (
                           p.created_at >= '2026-12-23 06:00:00+00'::timestamptz
                           AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz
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
    IF EXISTS (SELECT 1 FROM public.vip_signup_promo_awards paid
      WHERE paid.user_id = NEW.user_id AND paid.reversed_at IS NULL AND paid.amount_paid_cents = 100
      AND paid.chips_status = 'waiting_for_club_join') THEN
      PERFORM public.fn_sp_vip_signup_promo_claim_chips(NEW.user_id);
    END IF;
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
     WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz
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
$function$;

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
      AND LEAST(v_profile.created_at, v_auth_created) < '2027-03-01 06:00:00+00'::timestamptz;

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
      IF v_in_december AND NOT v_had_free_25 AND smarter_private.is_december_free_signup(p_user_id) THEN
        v_free_bonus := public.fn_ca_signup_bonus(p_user_id);
      END IF;

      SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
      -- VIP_INDEPENDENT_20261228: phone is required only for the separate free bonus.
      IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
        RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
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
$function$;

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
             WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz) x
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
$function$;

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
       AND LEAST(p.created_at, u.created_at) <  '2027-03-01 06:00:00+00'::timestamptz
       AND NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards w
                        WHERE w.user_id = p.id AND w.status = 'awarded')
       AND NOT EXISTS (SELECT 1 FROM public.club_invite_ticket_queue q
                        WHERE q.user_id = p.id AND q.offer_type = 'chips25'
                          AND (q.auto_payout_status = 'auto_issued' OR q.auto_payout_transaction_id IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM public.chip_transactions t
                        WHERE t.to_user_id = p.id AND t.transaction_type = 'promo_wallet_send'
                          AND t.amount = 25 AND COALESCE(t.is_reversed, false) IS FALSE)
  );
$function$;

CREATE OR REPLACE FUNCTION smarter_private.deliver_arena_message(job arena_onboarding_deliveries)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  player uuid:=job.user_id;
  welcome boolean:=job.kind='arena_support_welcome';
  confirmation boolean:=job.kind='arena_phone_reward';
  offer boolean:=job.kind='kings_phone_offer';
  phone boolean:=job.kind IN ('kings_phone_offer','arena_phone_reminder');
  spin boolean:=false;
  reminder boolean:=NOT (welcome OR confirmation);
  outcome text:='sent';
  refusal text;
  actor record;
  quiet boolean:=false;
  local_hour int;
  recent timestamptz;
  later timestamptz;
  club uuid;
  sender uuid:='7f5b582a-b07e-40c6-81cc-35fbfd74b885';
  sender_name text:='Smarter.Poker Support';
  thread uuid;
  msg uuid;
  push_id uuid;
  push_state text;
  body text;
  lang text;
BEGIN
  SELECT coalesce(nullif(trim(p.display_name),''),nullif(trim(p.username),''),p.alias) screen_name,
     greatest(p.last_seen,u.last_sign_in_at) last_active,coalesce(pref.reminders_enabled,true)
        AND NOT coalesce(np.mute_all,false) AND coalesce(np.social_alerts,true)
        AND coalesce(np.marketing_enabled,true) allowed,
     coalesce(np.push_enabled,true) push_ok,coalesce(np.quiet_hours_tz,pref.timezone) tz,
     np.quiet_hours_start qstart,np.quiet_hours_end qend
   INTO actor FROM public.profiles p JOIN auth.users u ON u.id=p.id
    JOIN smarter_private.sp_real_humans h ON h.id=p.id
    LEFT JOIN public.arena_onboarding_preferences pref ON pref.user_id=p.id
    LEFT JOIN public.notification_preferences np ON np.user_id=p.id
   WHERE p.id=player AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=now());
  IF NOT FOUND THEN refusal:='not_player';
  ELSIF reminder AND NOT actor.allowed THEN refusal:='opted_out';
  ELSIF offer AND EXISTS(SELECT FROM smarter_private.kings_phone_offer_deliveries WHERE user_id=player)
    THEN refusal:='already_decided';
  ELSIF confirmation AND NOT smarter_private.arena_phone_paid(player) THEN
    -- The authenticated route prepared this before calling the Mint. Never
    -- issue or replay money here and never mistake an unrelated promo for it.
    RAISE EXCEPTION 'Credit not confirmed' USING ERRCODE='PAM01';
  ELSIF phone THEN
    refusal:=smarter_private.kings_phone_offer_refusal(player);
  END IF;
  IF refusal IS NULL AND job.kind='arena_phone_reminder' THEN
    SELECT d.decided_at INTO recent FROM smarter_private.kings_phone_offer_deliveries d
      WHERE d.user_id=player AND d.status='sent';
    IF recent IS NULL AND EXISTS(SELECT FROM public.arena_onboarding_deliveries d
      WHERE d.user_id=player AND d.kind='kings_phone_offer' AND d.status='pending') THEN
      later:=now()+interval '1 hour';
    ELSIF recent IS NULL THEN refusal:='no_prior_offer';
    ELSIF recent>now()-interval '24 hours' THEN later:=recent+interval '24 hours'; END IF;
  END IF;
  IF refusal IS NULL AND job.kind='arena_welcome_back' AND actor.last_active>now()-interval '7 days'
    THEN later:=actor.last_active+interval '7 days'; END IF;
  IF refusal IS NULL AND reminder THEN
    SELECT max(d.decided_at) INTO recent FROM public.arena_onboarding_deliveries d
     WHERE d.user_id=player AND d.status='sent' AND d.kind NOT IN ('arena_support_welcome','arena_phone_reward');
    IF recent>now()-interval '24 hours' THEN later:=greatest(later,recent+interval '24 hours'); END IF;
    IF actor.tz IS NOT NULL AND actor.qstart IS NOT NULL AND actor.qend IS NOT NULL THEN
      BEGIN
        local_hour:=extract(hour from now() AT TIME ZONE actor.tz);
        quiet:=CASE WHEN actor.qstart>actor.qend THEN local_hour>=actor.qstart OR local_hour<actor.qend
                   ELSE local_hour>=actor.qstart AND local_hour<actor.qend END;
      EXCEPTION WHEN invalid_parameter_value THEN quiet:=false;
      END;
      IF quiet THEN later:=greatest(later,now()+interval '30 minutes'); END IF;
    END IF;
  END IF;
  IF refusal IS NULL AND NOT confirmation AND
     (EXISTS(SELECT FROM public.table_seats s WHERE s.user_id=player AND s.left_at IS NULL)
     OR EXISTS(SELECT FROM public.tournament_players tp JOIN public.tournaments t ON t.id=tp.tournament_id
        WHERE tp.user_id=player AND tp.status='playing' AND t.status IN ('RUNNING','LATE_REG'))) THEN
    later:=greatest(later,now()+interval '5 minutes');
  END IF;
  IF reminder AND job.created_at<now()-(CASE WHEN job.kind='arena_welcome_back' THEN interval '30 days' ELSE interval '4 days' END)
    THEN refusal:=coalesce(refusal,'expired'); END IF;
  IF refusal IS NULL AND later IS NOT NULL THEN
    IF later<=job.created_at+(CASE WHEN job.kind='arena_welcome_back' THEN interval '30 days' ELSE interval '4 days' END) THEN
      UPDATE public.arena_onboarding_deliveries SET due_at=later,reason='deferred'
        WHERE user_id=player AND kind=job.kind;
      RETURN 'deferred';
    END IF;
    refusal:='expired';
  END IF;
  IF refusal IS NULL THEN
    club:=smarter_private.arena_message_club(player);
    IF phone AND club='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' THEN
      SELECT c.owner_id,coalesce(nullif(trim(p.username),''),nullif(trim(p.alias),''),'KingFish')
        INTO sender,sender_name FROM public.clubs c JOIN public.profiles p ON p.id=c.owner_id WHERE c.id=club;
    END IF;
    IF (welcome AND actor.allowed) OR job.kind='arena_spin_reminder' THEN
      spin:=smarter_private.arena_welcome_spin(player,club) IS TRUE;
      IF NOT spin AND NOT welcome THEN refusal:='spin_used_or_unavailable'; END IF;
    END IF;
    IF refusal IS NULL THEN
      thread:=smarter_private.arena_message_thread(sender,player);
      IF thread IS NULL THEN refusal:='blocked_or_self';
      ELSIF offer AND EXISTS(SELECT FROM public.social_messages m
        WHERE m.conversation_id=thread AND m.sender_id=sender AND NOT coalesce(m.is_deleted,false)
        AND (m.content ILIKE '%verify your phone number%' OR m.media_metadata->>'kind'='kings_phone_offer'))
        THEN refusal:='already_sent_by_sender'; END IF;
    END IF;
  END IF;
  IF refusal IS NULL THEN
    lang:=smarter_private.arena_message_locale(player);
    -- Combine overlapping follow-ups, but never advertise a redeemed spin.
    IF phone AND club IS NOT NULL AND EXISTS(SELECT FROM public.arena_onboarding_deliveries d
        WHERE d.user_id=player AND d.kind='arena_spin_reminder' AND d.status='pending' AND d.due_at<=now()) THEN
      spin:=smarter_private.arena_welcome_spin(player,club) IS TRUE;
    END IF;
    body:=smarter_private.arena_copy(job.kind,lang,job.variant,actor.screen_name,phone,spin,club);
    -- DECEMBER_SIGNUP_CHIPS_COPY_20261224: say the whole offer, only to a player
    -- it applies to, and only while it is still theirs to earn.
    IF phone AND smarter_private.december_signup_chips_unclaimed(player) THEN
      body:=body||E'\n\n'||(ARRAY[
        'Your December signup also earns 25 Free Chips when you verify, and another 25 Chips when you join VIP for 1 USD.',
        'Tu registro de diciembre también te da 25 fichas gratis al verificar, y otras 25 fichas al unirte a VIP por 1 USD.',
        'Seu cadastro de dezembro também dá 25 fichas grátis ao verificar, e mais 25 fichas ao entrar no VIP por 1 USD.',
        'Votre inscription de décembre vous donne aussi 25 jetons gratuits à la vérification, et 25 jetons de plus en rejoignant le VIP pour 1 USD.'])
        [coalesce(array_position(ARRAY['en','es','pt','fr'],lang),1)];
    END IF;
    -- NEVER_DOUBLE_SEND_SAME_MESSAGE_20261223: never send the exact same message
    -- body twice in the same conversation from the same sender.
    IF EXISTS(
      SELECT 1 FROM public.social_messages m
       WHERE m.conversation_id=thread AND m.sender_id=sender
         AND NOT coalesce(m.is_deleted,false)
         AND btrim(coalesce(m.content,''))=btrim(coalesce(body,''))
    ) THEN
      refusal:='already_sent_same_message';
      outcome:='skipped';
      UPDATE public.arena_onboarding_deliveries
        SET status=outcome,reason=refusal,message_id=NULL,decided_at=now(),attempts=attempts+1
        WHERE user_id=player AND kind=job.kind;
      RETURN outcome;
    END IF;
    INSERT INTO public.social_messages(conversation_id,sender_id,content,message_type,media_metadata)
     VALUES(thread,sender,body,'text',jsonb_strip_nulls(jsonb_build_object('kind',job.kind,'variant',job.variant,
      'locale',lang,'club_id',club,'free_spin',spin,'login_number',CASE WHEN offer THEN 2 WHEN phone THEN 3 END)))
      RETURNING id INTO STRICT msg;
    IF reminder AND actor.push_ok THEN
      INSERT INTO public.push_outbox(recipient_user_id,title,body,url,tag,event,status,related_entity_id)
        VALUES(player,(ARRAY['Message from ','Mensaje de ','Mensagem de ','Message de '])
          [array_position(ARRAY['en','es','pt','fr'],lang)]||sender_name,body,
          '/hub/messenger?c='||thread,'msg-'||thread,'new_message','pending',msg)
        RETURNING id,status INTO push_id,push_state;
    END IF;
    IF welcome THEN
      PERFORM smarter_private.enqueue_arena_message(player,'arena_spin_reminder',
        job.created_at+interval '24 hours');
      PERFORM smarter_private.enqueue_arena_message(player,'arena_welcome_back',job.created_at+CASE WHEN job.variant='A' THEN interval '7 days' ELSE interval '169 hours' END);
    ELSIF phone AND spin THEN
      UPDATE public.arena_onboarding_deliveries SET status='skipped',reason='combined',decided_at=now()
        WHERE user_id=player AND kind='arena_spin_reminder' AND status='pending';
    END IF;
  ELSE outcome:='skipped';
  END IF;
  IF offer AND refusal IS DISTINCT FROM 'already_decided' THEN
    INSERT INTO smarter_private.kings_phone_offer_deliveries
      (user_id,status,reason,login_number,sender_user_id,conversation_id,message_id,push_outbox_id,push_status)
    VALUES(player,outcome,refusal,2,sender,thread,msg,push_id,push_state);
  ELSIF welcome THEN
    UPDATE public.arena_login_welcomes SET arena_welcome_result=coalesce(refusal,'sent'),arena_welcome_message=msg
     WHERE user_id=player;
  END IF;
  UPDATE public.arena_onboarding_deliveries
    SET status=outcome,reason=refusal,message_id=msg,decided_at=now(),attempts=attempts+1
    WHERE user_id=player AND kind=job.kind;
  RETURN outcome;
END $function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_player_signup_offer_state(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_profile record;
  v_user record;
  v_is_real_human boolean := false;
  v_phone_verified boolean := false;
  v_email_verified boolean := false;
  v_signed_up_at timestamptz;
  v_in_free_window boolean := false;
  v_offer record;
  v_queue record;
  v_welcome record;
  v_vip record;
  v_review record;
  v_denial record;
  v_fb_email_unproven boolean := false;
  v_has_sighting boolean := false;
  v_offer_kind text := 'ineligible';
  v_payout_status text := 'not_applicable';
  v_awarded_at timestamptz := NULL;
  v_ticket_id uuid := NULL;
  v_transaction_id uuid := NULL;
  v_denial_reason text := NULL;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object(
      'is_real_human', false,
      'offer_kind', 'ineligible',
      'phone_verified', false,
      'email_verified', false,
      'payout_status', 'not_applicable',
      'awarded_at', NULL,
      'ticket_id', NULL,
      'transaction_id', NULL,
      'denial_reason', 'invalid_user'
    );
  END IF;

  SELECT p.id, p.created_at, p.phone_verified, p.email_verified, p.is_horse
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'is_real_human', false,
      'offer_kind', 'ineligible',
      'phone_verified', false,
      'email_verified', false,
      'payout_status', 'not_applicable',
      'awarded_at', NULL,
      'ticket_id', NULL,
      'transaction_id', NULL,
      'denial_reason', 'profile_not_found'
    );
  END IF;

  SELECT u.id, u.created_at, u.email, u.email_confirmed_at, u.is_anonymous, u.raw_app_meta_data
    INTO v_user
    FROM auth.users u
   WHERE u.id = p_user_id;

  v_is_real_human := EXISTS (
    SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p_user_id
  );
  v_phone_verified := COALESCE(v_profile.phone_verified, false);
  v_email_verified := (COALESCE(v_profile.email_verified, false) OR v_user.email_confirmed_at IS NOT NULL);
  v_fb_email_unproven := (
    COALESCE(v_user.raw_app_meta_data ->> 'provider', '') = 'facebook'
    AND v_profile.email_verified IS NOT TRUE
    AND (POSITION('@' IN COALESCE(v_user.email, '')) = 0 OR v_user.email_confirmed_at IS NULL)
  );
  v_signed_up_at := LEAST(v_profile.created_at, COALESCE(v_user.created_at, v_profile.created_at));
  v_in_free_window := (
    v_user.created_at IS NOT NULL
    AND v_signed_up_at >= '2026-12-23 06:00:00+00'::timestamptz
    AND v_signed_up_at < '2027-03-01 06:00:00+00'::timestamptz
  );

  SELECT o.offer_type, o.status, o.ticket_id, o.transaction_id, o.claimed_at, o.updated_at
    INTO v_offer
    FROM public.club_invite_promo_offers o
   WHERE o.user_id = p_user_id
   ORDER BY (o.offer_type = 'ticket35') DESC, o.created_at DESC
   LIMIT 1;

  SELECT q.offer_type, q.ticket_status, q.ticket_issued_at,
         q.auto_payout_status, q.auto_payout_ticket_id, q.auto_payout_transaction_id
    INTO v_queue
    FROM public.club_invite_ticket_queue q
   WHERE q.user_id = p_user_id
   ORDER BY (q.offer_type = 'ticket35') DESC, q.created_at DESC
   LIMIT 1;

  SELECT w.status, w.awarded_at, w.transaction_id
    INTO v_welcome
    FROM public.sp_signup_welcome_back_awards w
   WHERE w.user_id = p_user_id
   LIMIT 1;

  SELECT va.chips_status, va.chips_detail, va.paid_at, va.updated_at
    INTO v_vip
    FROM public.vip_signup_promo_awards va
   WHERE va.user_id = p_user_id
     AND va.amount_paid_cents = 100
     AND va.reversed_at IS NULL
   ORDER BY va.created_at DESC
   LIMIT 1;

  SELECT r.decision, r.reason_at_review, r.note
    INTO v_review
    FROM public.ca_signup_bonus_reviews r
   WHERE r.user_id = p_user_id
   LIMIT 1;

  SELECT d.reason_code, d.denied_at
    INTO v_denial
    FROM smarter_private.ca_bonus_auto_denials d
   WHERE d.user_id = p_user_id
   ORDER BY d.denied_at DESC
   LIMIT 1;

  IF v_review.decision = 'denied' THEN
    v_denial_reason := COALESCE(NULLIF(btrim(v_review.reason_at_review), ''), NULLIF(btrim(v_review.note), ''), v_denial.reason_code, 'review_denied');
  ELSIF v_denial.reason_code IS NOT NULL AND COALESCE(v_review.decision, '') <> 'approved' THEN
    v_denial_reason := v_denial.reason_code;
  END IF;

  -- Non-human / Horse / anonymous / synthetic fixture accounts
  IF COALESCE(v_profile.is_horse, false) OR COALESCE(v_user.is_anonymous, false) OR NOT v_is_real_human THEN
    RETURN jsonb_build_object(
      'is_real_human', v_is_real_human,
      'offer_kind', 'ineligible',
      'phone_verified', v_phone_verified,
      'email_verified', v_email_verified,
      'payout_status', CASE WHEN v_denial_reason IS NOT NULL THEN 'denied' ELSE 'not_applicable' END,
      'awarded_at', NULL,
      'ticket_id', NULL,
      'transaction_id', NULL,
      'denial_reason', v_denial_reason
    );
  END IF;

  -- 1. Ticket35 invite promo offer takes precedence over free chips25 (e.g. SONNY619)
  IF (v_offer.offer_type = 'ticket35' AND v_offer.status IN ('pending', 'auto_issued', 'manual_review'))
     OR v_queue.offer_type = 'ticket35' THEN
    v_offer_kind := 'ticket35';
    v_ticket_id := COALESCE(v_offer.ticket_id, v_queue.auto_payout_ticket_id);
    v_transaction_id := COALESCE(v_offer.transaction_id, v_queue.auto_payout_transaction_id);

    IF v_offer.status = 'auto_issued'
       OR v_queue.ticket_status = 'issued'
       OR v_queue.auto_payout_status = 'auto_issued'
       OR v_ticket_id IS NOT NULL THEN
      v_payout_status := 'awarded';
      v_awarded_at := COALESCE(v_offer.claimed_at, v_queue.ticket_issued_at, v_offer.updated_at);
    ELSIF v_denial_reason IS NOT NULL OR v_queue.ticket_status IN ('denied', 'rejected') THEN
      v_payout_status := 'denied';
      v_denial_reason := COALESCE(v_denial_reason, v_queue.ticket_status);
    ELSIF NOT v_phone_verified THEN
      v_payout_status := 'awaiting_phone';
    ELSIF v_fb_email_unproven THEN
      v_payout_status := 'not_applicable';
    ELSE
      v_payout_status := 'owed_ready';
    END IF;

  -- 2. Free 25-chip signup offer window (Dec 23 2026 - Mar 1 2027 Central)
  ELSIF v_in_free_window AND smarter_private.is_december_free_signup(p_user_id) THEN
    v_offer_kind := 'chips25';

    IF v_welcome.status = 'awarded' THEN
      v_payout_status := 'awarded';
      v_awarded_at := v_welcome.awarded_at;
      v_transaction_id := v_welcome.transaction_id;
    ELSIF v_queue.offer_type = 'chips25'
          AND (v_queue.auto_payout_status = 'auto_issued' OR v_queue.auto_payout_transaction_id IS NOT NULL) THEN
      v_payout_status := 'awarded';
      v_awarded_at := v_queue.ticket_issued_at;
      v_transaction_id := v_queue.auto_payout_transaction_id;
    ELSIF v_offer.offer_type = 'chips25'
          AND (v_offer.status = 'auto_issued' OR v_offer.transaction_id IS NOT NULL) THEN
      v_payout_status := 'awarded';
      v_awarded_at := COALESCE(v_offer.claimed_at, v_offer.updated_at);
      v_transaction_id := v_offer.transaction_id;
    ELSIF NOT smarter_private.december_signup_chips_unclaimed(p_user_id) THEN
      -- Owner hand-sent 25 promo chips within 24h of signup
      v_payout_status := 'awarded';
      v_awarded_at := v_signed_up_at;
    ELSIF v_denial_reason IS NOT NULL THEN
      v_payout_status := 'denied';
    ELSIF NOT v_phone_verified THEN
      v_payout_status := 'awaiting_phone';
    ELSIF v_fb_email_unproven THEN
      v_payout_status := 'not_applicable';
    ELSE
      v_has_sighting := EXISTS (
        SELECT 1
          FROM public.anti_cheat_device_sightings s
         WHERE s.user_id = p_user_id
           AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      );
      IF v_has_sighting THEN
        v_payout_status := 'owed_ready';
      ELSE
        v_payout_status := 'awaiting_device_sighting';
      END IF;
    END IF;

  -- 3. Paid 1 USD VIP intro signup promo outside free chips25 window
  ELSIF v_vip.chips_status IS NOT NULL THEN
    v_offer_kind := 'vip_promo';
    IF v_vip.chips_status = 'granted' OR v_welcome.status = 'awarded' THEN
      v_payout_status := 'awarded';
      v_awarded_at := COALESCE(v_welcome.awarded_at, v_vip.updated_at, v_vip.paid_at);
      IF COALESCE(v_vip.chips_detail ->> 'transaction_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_transaction_id := (v_vip.chips_detail ->> 'transaction_id')::uuid;
      ELSE
        v_transaction_id := v_welcome.transaction_id;
      END IF;
    ELSIF v_denial_reason IS NOT NULL THEN
      v_payout_status := 'denied';
    ELSE
      v_payout_status := 'owed_ready';
    END IF;

  -- 4. Outside free signup promo window
  ELSE
    v_offer_kind := 'outside_window';
    IF v_welcome.status = 'awarded' THEN
      v_payout_status := 'awarded';
      v_awarded_at := v_welcome.awarded_at;
      v_transaction_id := v_welcome.transaction_id;
    ELSIF v_denial_reason IS NOT NULL THEN
      v_payout_status := 'denied';
    ELSE
      v_payout_status := 'not_applicable';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'is_real_human', v_is_real_human,
    'offer_kind', v_offer_kind,
    'phone_verified', v_phone_verified,
    'email_verified', v_email_verified,
    'payout_status', v_payout_status,
    'awarded_at', v_awarded_at,
    'ticket_id', v_ticket_id,
    'transaction_id', v_transaction_id,
    'denial_reason', v_denial_reason
  );
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses(p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_limit integer := GREATEST(0, LEAST(COALESCE(p_limit, 25), 100));
  v_cand record;
  v_has_sighting boolean;
  v_session record;
  v_attr_device text;
  v_signin_key text;
  v_seed_device_id text;
  v_other record;
  v_res jsonb;
  v_status text;
  v_processed integer := 0;
  v_seeded integer := 0;
  v_granted integer := 0;
  v_denied integer := 0;
  v_deferred integer := 0;
  v_items jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_reconcile_verified_signup_bonuses is service_role only' USING ERRCODE = '42501';
  END IF;

  IF v_limit = 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'completed',
      'processed', 0,
      'seeded_sightings', 0,
      'granted', 0,
      'denied', 0,
      'deferred', 0,
      'items', '[]'::jsonb
    );
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'frozen',
      'processed', 0,
      'seeded_sightings', 0,
      'granted', 0,
      'denied', 0,
      'deferred', 0,
      'items', '[]'::jsonb
    );
  END IF;

  FOR v_cand IN
    SELECT p.id AS user_id, p.username, p.created_at
      FROM public.profiles p
      JOIN auth.users u ON u.id = p.id
      JOIN smarter_private.sp_real_humans h ON h.id = p.id
     WHERE LEAST(p.created_at, u.created_at) >= '2026-12-23 06:00:00+00'::timestamptz
       AND LEAST(p.created_at, u.created_at) < '2027-03-01 06:00:00+00'::timestamptz
       AND p.phone_verified IS TRUE
       AND smarter_private.is_december_free_signup(p.id)
       AND smarter_private.december_signup_chips_unclaimed(p.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_signup_bonus_reviews r
          WHERE r.user_id = p.id
            AND r.decision = 'denied'
       )
       AND EXISTS (
         SELECT 1
           FROM public.club_members cm
          WHERE cm.user_id = p.id
            AND cm.role <> 'owner'
            AND COALESCE(cm.is_active, true)
            AND COALESCE(cm.status, 'active') IN ('active', 'approved')
            AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
       )
       AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'offer_kind') = 'chips25'
       AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'payout_status') IN ('owed_ready', 'awaiting_device_sighting')
     ORDER BY p.created_at ASC
     LIMIT v_limit
  LOOP
    v_has_sighting := EXISTS (
      SELECT 1
        FROM public.anti_cheat_device_sightings s
       WHERE s.user_id = v_cand.user_id
         AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    );

    IF NOT v_has_sighting THEN
      v_seed_device_id := NULL;
      v_attr_device := NULL;
      v_signin_key := NULL;

      SELECT host(ss.ip)::text AS ip_text,
             left(btrim(ss.user_agent), 300) AS ua_text,
             COALESCE(ss.updated_at, ss.created_at, clock_timestamp()) AS seen_at
        INTO v_session
        FROM auth.sessions ss
       WHERE ss.user_id = v_cand.user_id
         AND ss.ip IS NOT NULL
         AND ss.user_agent IS NOT NULL
         AND btrim(ss.user_agent) <> ''
         AND lower(btrim(ss.user_agent)) <> 'node'
         AND ss.user_agent NOT ILIKE '%bot%'
         AND ss.user_agent NOT ILIKE '%headless%'
         AND ss.user_agent NOT ILIKE '%playwright%'
       ORDER BY COALESCE(ss.updated_at, ss.created_at) DESC, ss.created_at DESC
       LIMIT 1;

      IF FOUND AND NULLIF(btrim(v_session.ip_text), '') IS NOT NULL THEN
        SELECT lower(btrim(a.device_id))
          INTO v_attr_device
          FROM public.club_invite_attributions a
         WHERE a.user_id = v_cand.user_id
           AND a.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         ORDER BY COALESCE(a.joined_at, a.verified_at, a.claimed_at) DESC NULLS LAST
         LIMIT 1;

        IF v_attr_device IS NOT NULL THEN
          v_seed_device_id := v_attr_device;
        ELSE
          SELECT lower(btrim(d.device_key))
            INTO v_signin_key
            FROM public.account_sign_in_devices d
           WHERE d.user_id = v_cand.user_id
             AND NULLIF(btrim(d.device_key), '') IS NOT NULL
           ORDER BY d.last_seen_at DESC
           LIMIT 1;

          IF v_signin_key IS NOT NULL THEN
            IF v_signin_key ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
              v_seed_device_id := v_signin_key;
            ELSE
              v_seed_device_id := md5('account-sign-in-device:' || v_signin_key)::uuid::text;
            END IF;

            -- Mirror any other account sharing the exact same account_sign_in_devices.device_key
            -- into anti_cheat_device_sightings under the same deterministic UUID so cross-account
            -- device collision checks inside fn_ca_free_signup_bonus_auto_deny catch shared browsers
            -- even across rotated IPs.
            FOR v_other IN
              SELECT DISTINCT d2.user_id,
                     COALESCE(
                       (SELECT host(s2.ip)::text
                          FROM auth.sessions s2
                         WHERE s2.user_id = d2.user_id
                           AND s2.ip IS NOT NULL
                           AND COALESCE(lower(btrim(s2.user_agent)), '') <> 'node'
                         ORDER BY COALESCE(s2.updated_at, s2.created_at) DESC
                         LIMIT 1),
                       ''
                     ) AS ip_text,
                     d2.first_seen_at,
                     d2.last_seen_at
                FROM public.account_sign_in_devices d2
                JOIN public.profiles op ON op.id = d2.user_id
               WHERE lower(btrim(d2.device_key)) = v_signin_key
                 AND d2.user_id <> v_cand.user_id
                 AND NOT COALESCE(op.is_horse, false)
            LOOP
              INSERT INTO public.anti_cheat_device_sightings
                (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
              VALUES
                (v_other.user_id, v_seed_device_id, COALESCE(v_other.ip_text, ''), 'account_sign_in_device_mirror',
                 COALESCE(v_other.first_seen_at, clock_timestamp()), COALESCE(v_other.last_seen_at, clock_timestamp()), 1)
              ON CONFLICT (user_id, device_id, ip) DO NOTHING;
            END LOOP;
          END IF;
        END IF;

        IF v_seed_device_id IS NOT NULL THEN
          INSERT INTO public.anti_cheat_device_sightings
            (user_id, device_id, ip, user_agent, first_seen, last_seen, hits)
          VALUES
            (v_cand.user_id, v_seed_device_id, v_session.ip_text, v_session.ua_text,
             v_session.seen_at, clock_timestamp(), 1)
          ON CONFLICT (user_id, device_id, ip) DO NOTHING;

          v_seeded := v_seeded + 1;
          v_has_sighting := true;
        END IF;
      END IF;
    END IF;

    IF NOT v_has_sighting THEN
      v_deferred := v_deferred + 1;
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'user_id', v_cand.user_id,
        'username', v_cand.username,
        'seeded', false,
        'status', 'awaiting_browser_session_or_device'
      ));
      CONTINUE;
    END IF;

    v_processed := v_processed + 1;
    v_res := public.fn_ca_signup_bonus(v_cand.user_id);
    v_status := COALESCE(v_res ->> 'status', 'unknown');

    IF COALESCE((v_res ->> 'success')::boolean, false) OR v_status IN ('granted', 'already_claimed') THEN
      v_granted := v_granted + 1;
    ELSIF v_status LIKE 'auto_denied%' OR v_status IN ('review_denied', 'existing_player', 'chip_dumping_disqualified') THEN
      v_denied := v_denied + 1;
    ELSE
      v_deferred := v_deferred + 1;
    END IF;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'user_id', v_cand.user_id,
      'username', v_cand.username,
      'status', v_status,
      'success', COALESCE((v_res ->> 'success')::boolean, false)
    ));
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'status', 'completed',
    'processed', v_processed,
    'seeded_sightings', v_seeded,
    'granted', v_granted,
    'denied', v_denied,
    'deferred', v_deferred,
    'items', v_items
  );
END;
$function$;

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
       AND LEAST(p.created_at, u.created_at) <  '2027-03-01 06:00:00+00'::timestamptz
       AND NOT EXISTS (
         SELECT 1 FROM public.club_invite_promo_offers o
          WHERE o.user_id = p_user_id
            AND o.offer_type = 'ticket35'
            AND o.status IN ('pending', 'auto_issued', 'manual_review')
       )
  );
$function$;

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
   WHERE p.created_at >= '2026-12-23 06:00:00+00'::timestamptz AND p.created_at < '2027-03-01 06:00:00+00'::timestamptz
     AND p.phone_verified IS TRUE
     AND smarter_private.is_december_free_signup(p.id)
     AND NOT EXISTS (
       SELECT 1 FROM public.club_invite_ticket_queue q
        WHERE q.user_id = p.id
          AND q.offer_type = 'ticket35'
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.ca_signup_bonus_reviews r
        WHERE r.user_id = p.id
          AND r.decision = 'denied'
     )
     AND NOT EXISTS (
       SELECT 1 FROM auth.users u
        WHERE u.id = p.id
          AND u.raw_app_meta_data ->> 'provider' = 'facebook'
          AND p.email_verified IS NOT TRUE
          AND (POSITION('@' IN COALESCE(u.email, '')) = 0 OR u.email_confirmed_at IS NULL)
     )
     AND smarter_private.december_signup_chips_unclaimed(p.id)
     AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'offer_kind') = 'chips25'
     AND (smarter_private.fn_player_signup_offer_state(p.id) ->> 'payout_status') IN ('owed_ready', 'awaiting_device_sighting');
$function$;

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
       AND p.created_at <  '2027-03-01 06:00:00+00'::timestamptz
  )
  SELECT jsonb_build_object(
    'december_signups', count(*),
    'phone_verified', count(*) FILTER (WHERE d.verified),
    'free_chips_paid', count(*) FILTER (WHERE d.verified AND NOT smarter_private.december_signup_chips_unclaimed(d.id)),
    'free_chips_owed', count(*) FILTER (WHERE d.verified AND smarter_private.december_signup_chips_unclaimed(d.id)),
    'vip_dollar_signups', count(*) FILTER (WHERE smarter_private.vip_signup_promo_qualified(d.id)))
    FROM december d;
$function$;
