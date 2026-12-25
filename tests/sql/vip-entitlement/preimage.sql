-- The two bodies this migration replaces that 20261223044912 does not install, as
-- production held them on 2026-12-23 UTC (pg_get_functiondef). Test fixture only.
CREATE OR REPLACE FUNCTION public.fn_purchase_feature_v2(p_user_id uuid, p_feature text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller            uuid := auth.uid();
  v_price             record;
  v_deduct            jsonb;
  v_expires           timestamptz;
  v_uses              integer;
  v_category          text;
  v_asset_id          text;
  v_is_customization  boolean := false;
  v_lifetime_included boolean := false;
  v_balance           integer;
  v_request_payload   jsonb := jsonb_build_object('feature', p_feature);
  v_cached_kind       text;
  v_cached_payload    jsonb;
  v_cached_result     jsonb;
  v_result            jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  IF p_user_id IS DISTINCT FROM v_caller THEN
    RETURN jsonb_build_object('success', false, 'error', 'Purchases Are Limited To Your Own Account');
  END IF;
  IF p_request_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Secure Request Id Required');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'digital_purchase_request:' || v_caller::text || ':' || p_request_id::text,
      0
    )
  );

  SELECT r.purchase_kind, r.request_payload, r.result
    INTO v_cached_kind, v_cached_payload, v_cached_result
    FROM public.digital_purchase_receipts r
   WHERE r.user_id = v_caller
     AND r.request_id = p_request_id;

  IF FOUND THEN
    IF v_cached_kind IS DISTINCT FROM 'feature'
       OR v_cached_payload IS DISTINCT FROM v_request_payload
    THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Request Id Already Used For Another Purchase',
        'code', 'REQUEST_ID_REUSED'
      );
    END IF;

    -- DIAMOND PHASE 11: A RETRY GETS ITS FIRST RECEIPT. The stored result is
    -- the first answer, and it answers every retry word for word - the cost it
    -- charged, the grant it made, the balance it left - so a client that lost
    -- the first response reads what its purchase did. Nothing moves.
    RETURN v_cached_result;
  END IF;

  SELECT feature, diamond_cost, usage_type INTO v_price
    FROM public.feature_pricing
   WHERE feature = p_feature;
  IF v_price.feature IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unknown Feature: ' || p_feature);
  END IF;
  IF v_price.diamond_cost < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Feature Pricing Is Invalid');
  END IF;

  v_lifetime_included := public.sp_is_lifetime_vip(v_caller)
    AND p_feature = ANY(ARRAY[
      'rabbit_hunt',
      'time_bank_seconds',
      'throwable',
      'emoji_pack',
      'tag_pack',
      'show_stack_bb',
      'offline_protection',
      'auto_time_bank'
    ]::text[]);

  IF v_lifetime_included THEN
    SELECT p.diamonds INTO v_balance
      FROM public.profiles p
     WHERE p.id = v_caller;

    v_result := jsonb_build_object(
      'success', true,
      'included', true,
      'unlimited', v_price.usage_type = 'per_use',
      'source', 'lifetime_vip',
      'cost', 0,
      'usage_type', v_price.usage_type,
      'idempotent', false,
      'granted', false,
      'diamonds_remaining', v_balance
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (v_caller, p_request_id, 'feature', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  IF p_feature LIKE 'studio:%' THEN
    v_category := split_part(p_feature, ':', 2);
    v_asset_id := substring(p_feature from length('studio:' || v_category || ':') + 1);
    v_is_customization := v_category IN (
      'theme_id', 'table_id', 'button_id', 'background_id', 'face_deck_id'
    ) AND COALESCE(v_asset_id, '') <> '';
  ELSIF p_feature LIKE 'card_back_%' THEN
    v_category := 'cards_id';
    v_asset_id := substring(p_feature from length('card_back_') + 1);
    v_is_customization := COALESCE(v_asset_id, '') <> '';
  END IF;

  IF v_is_customization AND v_price.usage_type = 'permanent' THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('fn_purchase_feature:customization:' || v_caller::text, 0)
    );
  ELSE
    PERFORM pg_advisory_xact_lock(
      hashtextextended('fn_purchase_feature:' || v_caller::text || ':' || p_feature, 0)
    );
  END IF;

  IF v_price.usage_type IN ('permanent', 'per_session') THEN
    IF EXISTS (
      SELECT 1
        FROM public.feature_purchases
       WHERE user_id = v_caller
         AND feature = p_feature
         AND (expires_at IS NULL OR expires_at > now())
    ) THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'already_owned',
        'already_owned', true,
        'usage_type', v_price.usage_type,
        'ownership_source', 'purchase_receipt'
      );
    END IF;

    IF v_is_customization
       AND public.sp_theme_asset_is_owned(v_caller, v_category, v_asset_id)
    THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'already_owned',
        'already_owned', true,
        'usage_type', v_price.usage_type,
        'ownership_source', 'entitlement'
      );
    END IF;
  END IF;

  IF v_price.diamond_cost > 0 THEN
    v_deduct := public.deduct_diamonds(
      p_user_id          := v_caller,
      p_amount           := v_price.diamond_cost,
      p_description      := 'Feature purchase: ' || p_feature,
      p_transaction_type := 'feature_purchase',
      p_source           := 'feature_purchase',
      p_metadata         := jsonb_build_object('feature', p_feature),
      p_reference_id     := 'feat_' || v_caller::text || '_' || p_request_id::text
    );
    IF COALESCE((v_deduct->>'success')::boolean, false) = false THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', COALESCE(v_deduct->>'error', 'Diamond Charge Failed')
      );
    END IF;

    -- deduct_diamonds deliberately deduplicates a repeated request receipt.
    -- Never turn that one debit into two grants after a response-lost retry.
    IF COALESCE((v_deduct->>'idempotent')::boolean, false) THEN
      v_result := jsonb_build_object(
        'success', true,
        'cost', 0,
        'original_cost', v_price.diamond_cost,
        'usage_type', v_price.usage_type,
        'idempotent', true,
        'granted', false,
        'diamonds_remaining', (v_deduct->>'balance')::integer
      );
      INSERT INTO public.digital_purchase_receipts
        (user_id, request_id, purchase_kind, request_payload, result)
      VALUES
        (v_caller, p_request_id, 'feature', v_request_payload, v_result);
      RETURN v_result;
    END IF;
    v_balance := (v_deduct->>'balance')::integer;
  ELSE
    SELECT p.diamonds INTO v_balance
      FROM public.profiles p
     WHERE p.id = v_caller;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'User Not Found');
    END IF;
  END IF;

  v_uses := CASE v_price.usage_type WHEN 'per_use' THEN 1 ELSE NULL END;
  v_expires := CASE v_price.usage_type
    WHEN 'per_session' THEN now() + interval '8 hours'
    ELSE NULL
  END;

  INSERT INTO public.feature_purchases
    (user_id, feature, cost, usage_type, uses_remaining, expires_at)
  VALUES
    (v_caller, p_feature, v_price.diamond_cost, v_price.usage_type, v_uses, v_expires);

  v_result := jsonb_build_object(
    'success', true,
    'cost', v_price.diamond_cost,
    'usage_type', v_price.usage_type,
    'idempotent', false,
    'granted', true,
    'diamonds_remaining', v_balance
  );
  INSERT INTO public.digital_purchase_receipts
    (user_id, request_id, purchase_kind, request_payload, result)
  VALUES
    (v_caller, p_request_id, 'feature', v_request_payload, v_result);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sp_theme_asset_is_owned(p_user_id uuid, p_category text, p_asset_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tier text;
  v_is_vip boolean;
BEGIN
  SELECT tier INTO v_tier
    FROM public.cosmetic_catalog
   WHERE category = p_category AND asset_id = p_asset_id;

  IF v_tier IS NULL THEN RETURN false; END IF;
  IF v_tier = 'free' THEN RETURN true; END IF;

  SELECT COALESCE(p.is_vip, false)
         AND (p.vip_tier = 'lifetime' OR p.vip_expires_at IS NULL OR p.vip_expires_at > now())
    INTO v_is_vip
    FROM public.profiles p
   WHERE p.id = p_user_id;

  IF COALESCE(v_is_vip, false) THEN RETURN true; END IF;

  IF p_category = 'cards_id' AND EXISTS (
    SELECT 1
      FROM public.feature_purchases fp
     WHERE fp.user_id = p_user_id
       AND fp.feature = 'card_back_' || p_asset_id
  ) THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.theme_asset_unlocks u
     WHERE u.user_id = p_user_id
       AND u.category = p_category
       AND u.asset_id = p_asset_id
  );
END;
$function$;

