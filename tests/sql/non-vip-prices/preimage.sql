-- The time bank purchase as production held it on 2026-12-23. Test fixture only.
\set ON_ERROR_STOP on
CREATE OR REPLACE FUNCTION public.fn_purchase_time_banks_v2(p_quantity integer, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller         uuid := auth.uid();
  v_unit_cost      integer;
  v_total_cost     integer;
  v_deduct         jsonb;
  v_reference      text;
  v_balance        integer;
  v_request_payload jsonb := jsonb_build_object('quantity', p_quantity);
  v_cached_kind    text;
  v_cached_payload jsonb;
  v_cached_result  jsonb;
  v_result         jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;

  IF p_quantity IS NULL OR p_quantity < 1 OR p_quantity > 500 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Quantity Must Be Between 1 And 500');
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
    IF v_cached_kind IS DISTINCT FROM 'time_bank'
       OR v_cached_payload IS DISTINCT FROM v_request_payload
    THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Request Id Already Used For Another Purchase',
        'code', 'REQUEST_ID_REUSED'
      );
    END IF;

    RETURN v_cached_result || jsonb_build_object(
      'total_cost', 0,
      'original_total_cost',
        COALESCE(
          (v_cached_result->>'original_total_cost')::integer,
          (v_cached_result->>'total_cost')::integer,
          0
        ),
      'idempotent', true,
      'granted', false
    );
  END IF;

  IF public.sp_is_lifetime_vip(v_caller) THEN
    SELECT p.diamonds INTO v_balance
      FROM public.profiles p
     WHERE p.id = v_caller;

    v_result := jsonb_build_object(
      'success', true,
      'included', true,
      'unlimited', true,
      'source', 'lifetime_vip',
      'quantity', p_quantity,
      'unit_cost', 0,
      'total_cost', 0,
      'idempotent', false,
      'granted', false,
      'diamonds_remaining', v_balance
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (v_caller, p_request_id, 'time_bank', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  SELECT diamond_cost INTO v_unit_cost
    FROM public.feature_pricing
   WHERE feature = 'time_bank_seconds';

  IF v_unit_cost IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Time Bank Pricing Not Configured');
  END IF;
  IF v_unit_cost < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Time Bank Pricing Is Invalid');
  END IF;

  v_total_cost := v_unit_cost * p_quantity;
  v_reference := 'tbank_' || v_caller::text || '_' || p_request_id::text;

  IF v_total_cost > 0 THEN
    v_deduct := public.deduct_diamonds(
      p_user_id          := v_caller,
      p_amount           := v_total_cost,
      p_description      := 'Time Banks x' || p_quantity,
      p_transaction_type := 'feature_purchase',
      p_source           := 'feature_purchase',
      p_metadata         := jsonb_build_object(
                              'feature', 'time_bank_seconds',
                              'quantity', p_quantity,
                              'unit_cost', v_unit_cost,
                              'sink', 'time_bank',
                              'counterparty', 'revenue:feature_purchase',
                              'issuance_class', 'spend'),
      p_reference_id     := v_reference
    );

    IF COALESCE((v_deduct->>'success')::boolean, false) = false THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', COALESCE(v_deduct->>'error', 'Diamond Charge Failed'),
        'required', v_total_cost
      );
    END IF;

    IF COALESCE((v_deduct->>'idempotent')::boolean, false) THEN
      v_result := jsonb_build_object(
        'success', true,
        'quantity', p_quantity,
        'unit_cost', v_unit_cost,
        'total_cost', 0,
        'original_total_cost', v_total_cost,
        'idempotent', true,
        'granted', false,
        'diamonds_remaining', (v_deduct->>'balance')::integer
      );
      INSERT INTO public.digital_purchase_receipts
        (user_id, request_id, purchase_kind, request_payload, result)
      VALUES
        (v_caller, p_request_id, 'time_bank', v_request_payload, v_result);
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

  INSERT INTO public.feature_purchases
    (user_id, feature, cost, usage_type, uses_remaining, expires_at)
  VALUES
    (v_caller, 'time_bank_seconds', v_total_cost, 'per_use', p_quantity, NULL);

  v_result := jsonb_build_object(
    'success', true,
    'quantity', p_quantity,
    'unit_cost', v_unit_cost,
    'total_cost', v_total_cost,
    'idempotent', false,
    'granted', true,
    'diamonds_remaining', v_balance
  );
  INSERT INTO public.digital_purchase_receipts
    (user_id, request_id, purchase_kind, request_payload, result)
  VALUES
    (v_caller, p_request_id, 'time_bank', v_request_payload, v_result);
  RETURN v_result;
END;
$function$
;
