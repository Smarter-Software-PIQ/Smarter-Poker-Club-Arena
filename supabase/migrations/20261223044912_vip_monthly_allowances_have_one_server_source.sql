-- 20261223044912_vip_monthly_allowances_have_one_server_source.sql
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Owner ruling, December 22, 2026: a monthly VIP gets 500 rabbit hunts a month
-- (it was 100) and 200 time banks a month, counted as 200 uses of 20 seconds,
-- so 4,000 seconds (it was 120 seconds). Throwables stay 500. Lifetime VIP
-- stays unlimited. A player who is not a VIP is charged exactly as before.
--
-- The old figures were not in one place. Seven functions each wrote their own
-- literal: 100 in fn_consume_rabbit_hunt_v2, fn_rabbit_hunt_charge_preview and
-- fn_reveal_rabbit_hunt, 120 in fn_consume_time_bank, fn_time_bank_allowance
-- and fn_time_bank_allowance_v2 (five times between them), 500 in
-- fn_use_throwable_v2, and the client wrote all of them again in VIPService.
-- Changing an allowance meant finding every copy, and a missed copy is a perk
-- the page promises and the server does not give (or the reverse).
--
-- So the figures now live in ONE function, public.fn_vip_monthly_allowances(),
-- keyed by the feature name the usage tables already use. Every function that
-- meters an allowance asks public.fn_vip_monthly_allowance(<feature>), which
-- raises on a name it does not know, so a mistyped feature can never read as
-- an allowance of nothing. emoji_pack and tag_pack are in the list unchanged
-- (1,200 and 1,000) so the client's whole list has one server source.
--
-- Each of the seven bodies is production's own text (pg_get_functiondef,
-- 2026-12-23 UTC) with only the literal replaced by the call. Nothing else in
-- them changes: no price, no credit order, no receipt, no lock, no grant.
-- The usage rows already recorded this month are kept: a VIP who has used 100
-- rabbit hunts or 120 seconds simply has the rest of the new allowance left.
--
-- LOCKS: none on any table. Seven function bodies are replaced, two created.
-- MONEY: no balance, ledger row, price or receipt is read or written here.
-- ROLLBACK: a new migration that changes the numbers in
--   fn_vip_monthly_allowances(); the seven readers need no further change.
--
-- @replaces-md5: public.fn_consume_rabbit_hunt_v2(uuid,uuid)=6c431056460418d437b7961125fc2367
-- @replaces-md5: public.fn_rabbit_hunt_charge_preview()=5cb694f900c525cdd41ab3b79ce1d096
-- @replaces-md5: public.fn_reveal_rabbit_hunt(uuid,bigint)=c7d60162974586e5366cf721d7dd4791
-- @replaces-md5: public.fn_use_throwable_v2(text,uuid)=9ead12fa87325ba3ea40a461a07dba26
-- @replaces-md5: public.fn_consume_time_bank(uuid,integer,uuid)=f7b9218b8ee0413fd042f9c8491d5b07
-- @replaces-md5: public.fn_time_bank_allowance_v2(uuid[])=cc393666a03f1344d99575ecfb98eb84
-- @replaces-md5: public.fn_time_bank_allowance(uuid[])=ae9098b8c0c5c929dc87bb249c0f749f
-- @live-proof: (public.fn_vip_monthly_allowances()->>'rabbit_hunt')::int = 500 AND (public.fn_vip_monthly_allowances()->>'time_bank_seconds')::int = 4000 AND (public.fn_vip_monthly_allowances()->>'throwable')::int = 500 AND md5(pg_get_functiondef('public.fn_consume_rabbit_hunt_v2(uuid,uuid)'::regprocedure)) = '95711a46b1881cd4ec11d70f403d4671' AND md5(pg_get_functiondef('public.fn_rabbit_hunt_charge_preview()'::regprocedure)) = '7dedc6744749dbb4b3d85ec3c8a6cd5b' AND md5(pg_get_functiondef('public.fn_reveal_rabbit_hunt(uuid,bigint)'::regprocedure)) = 'dd9b57d0987fbe794e5f66ff1d4fc991' AND md5(pg_get_functiondef('public.fn_use_throwable_v2(text,uuid)'::regprocedure)) = '2dbcbba5b79cee66a629bbc4659f446e' AND md5(pg_get_functiondef('public.fn_consume_time_bank(uuid,integer,uuid)'::regprocedure)) = '384878b11a056f94ff069480165ee658' AND md5(pg_get_functiondef('public.fn_time_bank_allowance_v2(uuid[])'::regprocedure)) = '21cbe72e5ef445e68970ed6fc48d2d13' AND md5(pg_get_functiondef('public.fn_time_bank_allowance(uuid[])'::regprocedure)) = '8f4610e4b8356ec7f618235b7cfdf5f7'

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $preimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_consume_rabbit_hunt_v2(uuid,uuid)', '6c431056460418d437b7961125fc2367'),
    ('public.fn_rabbit_hunt_charge_preview()', '5cb694f900c525cdd41ab3b79ce1d096'),
    ('public.fn_reveal_rabbit_hunt(uuid,bigint)', 'c7d60162974586e5366cf721d7dd4791'),
    ('public.fn_use_throwable_v2(text,uuid)', '9ead12fa87325ba3ea40a461a07dba26'),
    ('public.fn_consume_time_bank(uuid,integer,uuid)', 'f7b9218b8ee0413fd042f9c8491d5b07'),
    ('public.fn_time_bank_allowance_v2(uuid[])', 'cc393666a03f1344d99575ecfb98eb84'),
    ('public.fn_time_bank_allowance(uuid[])', 'ae9098b8c0c5c929dc87bb249c0f749f')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'vip-monthly-allowances-20261223: pre-image drift on %', r.sig;
    END IF;
  END LOOP;
  IF to_regprocedure('public.fn_vip_monthly_allowances()') IS NOT NULL
     OR to_regprocedure('public.fn_vip_monthly_allowance(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'vip-monthly-allowances-20261223: the allowance source is already installed';
  END IF;
END $preimage$;

-- ---------------------------------------------------------------------------
-- 1. The allowances, written once. Keys are the feature names of
--    vip_feature_usage_monthly ('throwable' is metered in throw_usage).
--    time_bank_seconds is 200 time banks of 20 seconds.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.fn_vip_monthly_allowances()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT jsonb_build_object(
    'rabbit_hunt', 500,
    'time_bank_seconds', 4000,
    'throwable', 500,
    'emoji_pack', 1200,
    'tag_pack', 1000
  )
$function$;

COMMENT ON FUNCTION public.fn_vip_monthly_allowances() IS
  'What an ordinary (not Lifetime) VIP is given each calendar month, by feature: 500 rabbit hunts, 4000 time bank seconds (200 time banks of 20 seconds), 500 throwables, 1200 emojis, 1000 player tags (owner ruling 2026-12-22). The only place these numbers are written; the client copy is src/constants/vipMonthlyAllowances.ts.';

CREATE FUNCTION public.fn_vip_monthly_allowance(p_feature text)
 RETURNS integer
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_allowance integer := (public.fn_vip_monthly_allowances()->>p_feature)::integer;
BEGIN
  IF v_allowance IS NULL OR v_allowance < 0 THEN
    RAISE EXCEPTION 'Unknown VIP Monthly Allowance: %', COALESCE(p_feature, '(null)')
      USING ERRCODE = '22023';
  END IF;
  RETURN v_allowance;
END
$function$;

COMMENT ON FUNCTION public.fn_vip_monthly_allowance(text) IS
  'One monthly VIP allowance from fn_vip_monthly_allowances(), by feature name. Raises on a name that is not listed, so a mistyped feature never reads as an allowance of nothing. Every function that meters a VIP allowance reads it here.';

REVOKE ALL ON FUNCTION public.fn_vip_monthly_allowances(), public.fn_vip_monthly_allowance(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_vip_monthly_allowances(), public.fn_vip_monthly_allowance(text)
  TO authenticated, service_role;

DO $source$
BEGIN
  IF public.fn_vip_monthly_allowance('rabbit_hunt') <> 500
     OR public.fn_vip_monthly_allowance('time_bank_seconds') <> 4000
     OR public.fn_vip_monthly_allowance('time_bank_seconds') % 20 <> 0
     OR public.fn_vip_monthly_allowance('throwable') <> 500
     OR public.fn_vip_monthly_allowance('emoji_pack') <> 1200
     OR public.fn_vip_monthly_allowance('tag_pack') <> 1000 THEN
    RAISE EXCEPTION 'vip-monthly-allowances-20261223: the source does not hold the ruled numbers';
  END IF;
  BEGIN
    PERFORM public.fn_vip_monthly_allowance('no_such_feature');
    RAISE EXCEPTION 'vip-monthly-allowances-20261223: an unknown feature was given an allowance';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
END $source$;

-- ---------------------------------------------------------------------------
-- 2. The seven readers. Production text, the literal replaced by the call.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_consume_rabbit_hunt_v2(p_user_id uuid, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_vip_monthly_cap CONSTANT int := public.fn_vip_monthly_allowance('rabbit_hunt');
  v_default_cost    CONSTANT int := 5;
  v_is_vip          boolean;
  v_is_lifetime     boolean;
  v_month           text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_used            int;
  v_cost            int;
  v_row             record;
  v_deduct          jsonb;
  v_balance         integer;
  v_request_payload jsonb := jsonb_build_object(
    'feature', 'rabbit_hunt',
    'user_id', p_user_id
  );
  v_cached_kind     text;
  v_cached_payload  jsonb;
  v_cached_result   jsonb;
  v_result          jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'fn_consume_rabbit_hunt_v2 is engine-only';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'User Id Required');
  END IF;
  IF p_request_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Secure Request Id Required');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'digital_purchase_request:' || p_user_id::text || ':' || p_request_id::text,
      0
    )
  );

  SELECT r.purchase_kind, r.request_payload, r.result
    INTO v_cached_kind, v_cached_payload, v_cached_result
    FROM public.digital_purchase_receipts r
   WHERE r.user_id = p_user_id
     AND r.request_id = p_request_id;

  IF FOUND THEN
    IF v_cached_kind IS DISTINCT FROM 'rabbit_hunt'
       OR v_cached_payload IS DISTINCT FROM v_request_payload
    THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Request Id Already Used For Another Purchase',
        'code', 'REQUEST_ID_REUSED'
      );
    END IF;

    RETURN v_cached_result || jsonb_build_object(
      'diamonds_spent', 0,
      'original_diamonds_spent',
        COALESCE(
          (v_cached_result->>'original_diamonds_spent')::integer,
          (v_cached_result->>'diamonds_spent')::integer,
          0
        ),
      'idempotent', true,
      'consumed', false
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('rabbit_hunt:' || p_user_id::text, 0));

  SELECT
    COALESCE(p.is_vip, false)
      AND (p.vip_tier = 'lifetime' OR p.vip_expires_at IS NULL OR p.vip_expires_at > now()),
    COALESCE(p.is_vip, false) AND p.vip_tier = 'lifetime'
    INTO v_is_vip, v_is_lifetime
    FROM public.profiles p
   WHERE p.id = p_user_id;

  IF v_is_vip IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'unknown user');
  END IF;

  IF v_is_lifetime THEN
    INSERT INTO public.vip_feature_usage_monthly
      (user_id, feature, month, usage_count, updated_at)
    VALUES
      (p_user_id, 'rabbit_hunt', v_month, 1, now())
    ON CONFLICT (user_id, feature, month) DO UPDATE
       SET usage_count = public.vip_feature_usage_monthly.usage_count + 1,
           updated_at = now();

    v_result := jsonb_build_object(
      'success', true,
      'source', 'lifetime_vip',
      'unlimited', true,
      'vip_remaining', null,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  -- AN EXPIRING CREDIT IS SPENT BEFORE AN ALLOWANCE THAT RENEWS. A daily
  -- bonus credit lives seven days; the VIP allowance comes back on the
  -- first. Soonest to expire first.
  SELECT id, uses_remaining, source INTO v_row
    FROM public.feature_purchases
   WHERE user_id = p_user_id
     AND feature = 'rabbit_hunt'
     AND COALESCE(uses_remaining, 0) > 0
     AND expires_at IS NOT NULL
     AND expires_at > now()
   ORDER BY expires_at ASC, created_at ASC
   FOR UPDATE
   LIMIT 1;

  IF FOUND THEN
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - 1
     WHERE id = v_row.id;

    v_result := jsonb_build_object(
      'success', true,
      'source', 'purchased',
      'expiring', true,
      'credit_source', v_row.source,
      'uses_remaining', v_row.uses_remaining - 1,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  IF v_is_vip THEN
    SELECT COALESCE(SUM(usage_count), 0)::int INTO v_used
      FROM public.vip_feature_usage_monthly
     WHERE user_id = p_user_id
       AND feature = 'rabbit_hunt'
       AND month = v_month;

    IF v_used < v_vip_monthly_cap THEN
      INSERT INTO public.vip_feature_usage_monthly
        (user_id, feature, month, usage_count, updated_at)
      VALUES
        (p_user_id, 'rabbit_hunt', v_month, 1, now())
      ON CONFLICT (user_id, feature, month) DO UPDATE
         SET usage_count = public.vip_feature_usage_monthly.usage_count + 1,
             updated_at = now();

      v_result := jsonb_build_object(
        'success', true,
        'source', 'vip_monthly',
        'vip_used', v_used + 1,
        'vip_remaining', v_vip_monthly_cap - (v_used + 1),
        'diamonds_spent', 0,
        'idempotent', false,
        'consumed', true
      );
      INSERT INTO public.digital_purchase_receipts
        (user_id, request_id, purchase_kind, request_payload, result)
      VALUES
        (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
      RETURN v_result;
    END IF;
  END IF;

  SELECT id, uses_remaining, source INTO v_row
    FROM public.feature_purchases
   WHERE user_id = p_user_id
     AND feature = 'rabbit_hunt'
     AND COALESCE(uses_remaining, 0) > 0
     AND (expires_at IS NULL OR expires_at > now())
   ORDER BY created_at
   FOR UPDATE
   LIMIT 1;

  IF FOUND THEN
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - 1
     WHERE id = v_row.id;

    v_result := jsonb_build_object(
      'success', true,
      'source', 'purchased',
      'credit_source', v_row.source,
      'uses_remaining', v_row.uses_remaining - 1,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.digital_purchase_receipts
      (user_id, request_id, purchase_kind, request_payload, result)
    VALUES
      (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
    RETURN v_result;
  END IF;

  SELECT COALESCE(diamond_cost, v_default_cost) INTO v_cost
    FROM public.feature_pricing
   WHERE feature = 'rabbit_hunt'
   LIMIT 1;
  v_cost := COALESCE(v_cost, v_default_cost);

  IF v_cost < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Rabbit Hunt Pricing Is Invalid');
  END IF;

  IF v_cost > 0 THEN
    v_deduct := public.deduct_diamonds(
      p_user_id          => p_user_id,
      p_amount           => v_cost,
      p_description      => 'Rabbit Hunt',
      p_transaction_type => 'feature_purchase',
      p_source           => 'rabbit_hunt',
      p_reference_id     => 'rabbit_use_' || p_user_id::text || '_' || p_request_id::text
    );

    IF COALESCE((v_deduct->>'success')::boolean, false) IS NOT TRUE THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'insufficient_diamonds',
        'cost', v_cost,
        'diamonds_remaining', (v_deduct->>'balance')::numeric
      );
    END IF;

    IF COALESCE((v_deduct->>'idempotent')::boolean, false) THEN
      v_result := jsonb_build_object(
        'success', true,
        'source', 'diamonds',
        'diamonds_spent', 0,
        'original_diamonds_spent', v_cost,
        'diamonds_remaining', (v_deduct->>'balance')::numeric,
        'idempotent', true,
        'consumed', false
      );
      INSERT INTO public.digital_purchase_receipts
        (user_id, request_id, purchase_kind, request_payload, result)
      VALUES
        (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
      RETURN v_result;
    END IF;
    v_balance := (v_deduct->>'balance')::integer;
  ELSE
    SELECT p.diamonds INTO v_balance
      FROM public.profiles p
     WHERE p.id = p_user_id;
  END IF;

  v_result := jsonb_build_object(
    'success', true,
    'source', 'diamonds',
    'diamonds_spent', v_cost,
    'diamonds_remaining', v_balance,
    'idempotent', false,
    'consumed', true
  );
  INSERT INTO public.digital_purchase_receipts
    (user_id, request_id, purchase_kind, request_payload, result)
  VALUES
    (p_user_id, p_request_id, 'rabbit_hunt', v_request_payload, v_result);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_consume_rabbit_hunt_v2(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_consume_rabbit_hunt_v2(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_rabbit_hunt_charge_preview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid       uuid := auth.uid();
  v_cap       CONSTANT int := public.fn_vip_monthly_allowance('rabbit_hunt');
  v_month     text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_vip       boolean;
  v_lifetime  boolean;
  v_diamonds  integer;
  v_used      integer;
  v_credits   integer;
  v_row       record;
  v_cost      integer;
  v_remaining integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('source', 'signed_out');
  END IF;
  SELECT COALESCE(p.is_vip, false)
           AND (p.vip_tier = 'lifetime' OR p.vip_expires_at IS NULL OR p.vip_expires_at > now()),
         COALESCE(p.is_vip, false) AND p.vip_tier = 'lifetime',
         COALESCE(p.diamonds, 0)
    INTO v_vip, v_lifetime, v_diamonds
    FROM public.profiles p WHERE p.id = v_uid;
  IF v_vip IS NULL THEN
    RETURN jsonb_build_object('source', 'signed_out');
  END IF;
  SELECT COALESCE(SUM(u.usage_count), 0)::int INTO v_used
    FROM public.vip_feature_usage_monthly u
   WHERE u.user_id = v_uid AND u.feature = 'rabbit_hunt' AND u.month = v_month;
  SELECT COALESCE(SUM(f.uses_remaining), 0)::int INTO v_credits
    FROM public.feature_purchases f
   WHERE f.user_id = v_uid AND f.feature = 'rabbit_hunt'
     AND COALESCE(f.uses_remaining, 0) > 0
     AND (f.expires_at IS NULL OR f.expires_at > now());
  v_remaining := CASE WHEN v_vip AND NOT v_lifetime THEN GREATEST(v_cap - v_used, 0) END;

  IF v_lifetime THEN
    RETURN jsonb_build_object('source', 'lifetime_vip', 'cost_diamonds', 0, 'unlimited', true,
      'is_vip', true, 'lifetime', true, 'vip_remaining', NULL, 'credits_left', v_credits);
  END IF;

  SELECT f.source, f.expires_at INTO v_row
    FROM public.feature_purchases f
   WHERE f.user_id = v_uid AND f.feature = 'rabbit_hunt'
     AND COALESCE(f.uses_remaining, 0) > 0
     AND f.expires_at IS NOT NULL AND f.expires_at > now()
   ORDER BY f.expires_at ASC, f.created_at ASC
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('source', 'credit', 'cost_diamonds', 0, 'credit_source', v_row.source,
      'credit_expires_at', v_row.expires_at, 'is_vip', v_vip, 'lifetime', false,
      'vip_remaining', v_remaining, 'credits_left', v_credits);
  END IF;

  IF v_vip AND v_used < v_cap THEN
    RETURN jsonb_build_object('source', 'vip_allowance', 'cost_diamonds', 0, 'is_vip', true,
      'lifetime', false, 'vip_remaining', v_remaining, 'credits_left', v_credits);
  END IF;

  SELECT f.source INTO v_row
    FROM public.feature_purchases f
   WHERE f.user_id = v_uid AND f.feature = 'rabbit_hunt'
     AND COALESCE(f.uses_remaining, 0) > 0
     AND (f.expires_at IS NULL OR f.expires_at > now())
   ORDER BY f.created_at
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('source', 'credit', 'cost_diamonds', 0, 'credit_source', v_row.source,
      'credit_expires_at', NULL, 'is_vip', v_vip, 'lifetime', false,
      'vip_remaining', v_remaining, 'credits_left', v_credits);
  END IF;

  SELECT COALESCE(fp.diamond_cost, 5) INTO v_cost FROM public.feature_pricing fp
   WHERE fp.feature = 'rabbit_hunt' LIMIT 1;
  v_cost := COALESCE(v_cost, 5);
  RETURN jsonb_build_object('source', 'diamonds', 'cost_diamonds', v_cost,
    'diamonds_balance', v_diamonds, 'affordable', v_diamonds >= v_cost, 'is_vip', v_vip,
    'lifetime', false, 'vip_remaining', v_remaining, 'credits_left', v_credits);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_rabbit_hunt_charge_preview() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_rabbit_hunt_charge_preview() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_reveal_rabbit_hunt(p_table_id uuid, p_hand_number bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller   uuid := (SELECT auth.uid());
  v_offer    record;
  v_played   boolean := false;
  v_is_vip   boolean := false;
  v_used     integer := 0;
  v_month    text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_free_cap constant integer := public.fn_vip_monthly_allowance('rabbit_hunt');
  v_price    integer;
  v_deduct   jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication required');
  END IF;

  SELECT * INTO v_offer FROM public.rabbit_hunt_offers
   WHERE table_id = p_table_id AND hand_number = p_hand_number;
  IF v_offer.table_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'no rabbit hunt available for that hand');
  END IF;

  -- Already revealed this exact hand: free, and no second charge.
  IF EXISTS (SELECT 1 FROM public.rabbit_hunt_reveals r
              WHERE r.user_id = v_caller AND r.table_id = p_table_id
                AND r.hand_number = p_hand_number) THEN
    RETURN jsonb_build_object('success', true, 'charged', 0, 'already_revealed', true,
                              'cards', v_offer.cards, 'board_len', v_offer.board_len);
  END IF;

  -- You may only rabbit hunt a hand you were dealt into.
  SELECT EXISTS (
    SELECT 1 FROM public.hand_history h
     WHERE h.table_id = p_table_id AND h.hand_number = p_hand_number
       AND jsonb_typeof(h.players) = 'array'
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(h.players) pl
                    WHERE pl->>'userId' = v_caller::text)
  ) INTO v_played;

  IF NOT v_played THEN
    -- Settlement may not have written hand_history yet; a live seat counts.
    SELECT EXISTS (
      SELECT 1 FROM public.table_seats s
       WHERE s.table_id = p_table_id AND s.user_id = v_caller
         AND (s.left_at IS NULL OR s.left_at > now() - interval '5 minutes')
    ) INTO v_played;
  END IF;

  IF NOT v_played THEN
    RETURN jsonb_build_object('success', false, 'error', 'you did not play that hand');
  END IF;

  -- An expired VIP is not a VIP.
  SELECT COALESCE(is_vip, false) AND (vip_expires_at IS NULL OR vip_expires_at > now())
    INTO v_is_vip FROM public.profiles WHERE id = v_caller;
  v_is_vip := COALESCE(v_is_vip, false);

  SELECT COALESCE(usage_count, 0) INTO v_used
    FROM public.vip_feature_usage_monthly
   WHERE user_id = v_caller AND feature = 'rabbit_hunt' AND month = v_month;
  v_used := COALESCE(v_used, 0);

  IF v_is_vip AND v_used < v_free_cap THEN
    PERFORM public.fn_increment_vip_usage(v_caller, 'rabbit_hunt');
    INSERT INTO public.rabbit_hunt_reveals (user_id, table_id, hand_number, charged)
    VALUES (v_caller, p_table_id, p_hand_number, 0);
    RETURN jsonb_build_object('success', true, 'charged', 0,
                              'free_remaining', v_free_cap - v_used - 1,
                              'cards', v_offer.cards, 'board_len', v_offer.board_len);
  END IF;

  SELECT diamond_cost INTO v_price FROM public.feature_pricing WHERE feature = 'rabbit_hunt';
  v_price := COALESCE(v_price, 1);

  -- Deterministic reference_id makes the charge idempotent per (hand, user).
  -- Cooldown explicitly 0: consecutive hands are legitimate, rapid hunts.
  v_deduct := public.deduct_diamonds(
    p_user_id          := v_caller,
    p_amount           := v_price,
    p_description      := 'Rabbit hunt',
    p_transaction_type := 'feature_purchase',
    p_source           := 'rabbit_hunt',
    p_metadata         := jsonb_build_object('table_id', p_table_id, 'hand_number', p_hand_number),
    p_reference_id     := 'rabbit_' || p_table_id::text || '_' || p_hand_number::text || '_' || v_caller::text,
    p_cooldown_seconds := 0
  );

  IF COALESCE((v_deduct->>'success')::boolean, false) = false THEN
    RETURN jsonb_build_object('success', false,
      'error', COALESCE(v_deduct->>'error', 'not enough diamonds'),
      'diamond_cost', v_price);
  END IF;

  PERFORM public.fn_increment_vip_usage(v_caller, 'rabbit_hunt');
  INSERT INTO public.rabbit_hunt_reveals (user_id, table_id, hand_number, charged)
  VALUES (v_caller, p_table_id, p_hand_number, v_price);

  RETURN jsonb_build_object('success', true, 'charged', v_price,
                            'cards', v_offer.cards, 'board_len', v_offer.board_len);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_reveal_rabbit_hunt(uuid,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_reveal_rabbit_hunt(uuid,bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_use_throwable_v2(p_throwable_id text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid         uuid := auth.uid();
  v_vip         boolean;
  v_lifetime    boolean;
  v_used        integer;
  v_free        constant integer := public.fn_vip_monthly_allowance('throwable');
  v_member_free constant integer := 30;
  v_limit       integer;
  v_credit      uuid;
  v_credit_src  text;
  v_left        integer;
  v_res         jsonb;
  v_result      jsonb;
  v_cached_id   text;
  v_cached      jsonb;
  v_month_start timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication Required');
  END IF;
  IF p_throwable_id IS NULL OR length(p_throwable_id) = 0 OR length(p_throwable_id) > 64 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid Throwable');
  END IF;
  IF p_request_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Secure Request Id Required');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('throwable:request:' || v_uid::text || ':' || p_request_id::text, 0)
  );

  SELECT r.throwable_id, r.result
    INTO v_cached_id, v_cached
    FROM public.throwable_use_receipts r
   WHERE r.user_id = v_uid
     AND r.request_id = p_request_id;

  IF v_cached IS NOT NULL THEN
    IF v_cached_id IS DISTINCT FROM p_throwable_id THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Request Id Already Used For Another Throwable'
      );
    END IF;
    RETURN v_cached || jsonb_build_object(
      'diamonds_spent', 0,
      'original_diamonds_spent',
        COALESCE(
          (v_cached->>'original_diamonds_spent')::integer,
          (v_cached->>'diamonds_spent')::integer,
          0
        ),
      'idempotent', true,
      'consumed', false
    );
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('throwable:' || v_uid::text, 0));

  v_month_start := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

  SELECT
    COALESCE(p.is_vip, false)
      AND (p.vip_tier IS NOT DISTINCT FROM 'lifetime' OR p.vip_expires_at IS NULL OR p.vip_expires_at > clock_timestamp()),
    COALESCE(p.is_vip, false) AND p.vip_tier IS NOT DISTINCT FROM 'lifetime'
    INTO v_vip, v_lifetime
    FROM public.profiles p
   WHERE p.id = v_uid;

  IF v_vip IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unknown User');
  END IF;

  -- Unlimited means no inventory meter, not unlimited write throughput. The
  -- visible selector already has the same 1.5-second animation cooldown; pin it
  -- here under the per-account advisory lock so a crafted browser client cannot
  -- turn the Lifetime audit trail into an unbounded database-write endpoint.
  IF EXISTS (
    SELECT 1
      FROM public.throw_usage tu
     WHERE tu.user_id = v_uid
       AND tu.created_at > clock_timestamp() - interval '1500 milliseconds'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Please Wait Before Sending Another Throwable',
      'code', 'RATE_LIMITED',
      'retry_after_ms', 1500
    );
  END IF;

  IF v_lifetime THEN
    INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
    VALUES (v_uid, p_throwable_id, false, clock_timestamp());

    v_result := jsonb_build_object(
      'success', true,
      'paid', false,
      'source', 'lifetime_vip',
      'unlimited', true,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
    VALUES (v_uid, p_request_id, p_throwable_id, v_result);
    RETURN v_result;
  END IF;

  -- AN EXPIRING CREDIT IS SPENT BEFORE AN ALLOWANCE THAT RENEWS. A daily
  -- bonus credit lives seven days; the monthly allowance comes back on the
  -- first. Soonest to expire first.
  LOOP
    SELECT id, source INTO v_credit, v_credit_src
      FROM public.feature_purchases
     WHERE user_id = v_uid
       AND feature = 'throwable'
       AND COALESCE(uses_remaining, 0) > 0
       AND expires_at IS NOT NULL
       AND expires_at > clock_timestamp()
     ORDER BY expires_at ASC, created_at ASC
     LIMIT 1
     FOR UPDATE;

    EXIT WHEN v_credit IS NULL;
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - 1
     WHERE id = v_credit
       AND user_id = v_uid
       AND COALESCE(uses_remaining, 0) > 0
       AND (expires_at IS NULL OR expires_at > clock_timestamp())
     RETURNING uses_remaining INTO v_left;
    EXIT WHEN FOUND;
  END LOOP;

  IF v_credit IS NOT NULL THEN
    INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
    VALUES (v_uid, p_throwable_id, false, clock_timestamp());

    v_result := jsonb_build_object(
      'success', true,
      'paid', false,
      'source', 'purchased',
      'from_pack', true,
      'expiring', true,
      'credit_source', v_credit_src,
      'pack_remaining', v_left,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
    VALUES (v_uid, p_request_id, p_throwable_id, v_result);
    RETURN v_result;
  END IF;

  v_limit := CASE WHEN v_vip THEN v_free ELSE v_member_free END;
  IF v_limit > 0 THEN
    SELECT count(*) INTO v_used
      FROM public.throw_usage
     WHERE user_id = v_uid
       AND created_at >= v_month_start;

    IF v_used < v_limit THEN
      INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
      VALUES (v_uid, p_throwable_id, false, clock_timestamp());

      v_result := jsonb_build_object(
        'success', true,
        'paid', false,
        'source', CASE WHEN v_vip THEN 'vip_monthly' ELSE 'member_monthly' END,
        'free_remaining', v_limit - v_used - 1,
        'diamonds_spent', 0,
        'idempotent', false,
        'consumed', true
      );
      INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
      VALUES (v_uid, p_request_id, p_throwable_id, v_result);
      RETURN v_result;
    END IF;
  END IF;

  LOOP
    SELECT id, source INTO v_credit, v_credit_src
      FROM public.feature_purchases
     WHERE user_id = v_uid
       AND feature = 'throwable'
       AND COALESCE(uses_remaining, 0) > 0
       AND (expires_at IS NULL OR expires_at > clock_timestamp())
     ORDER BY created_at ASC
     LIMIT 1
     FOR UPDATE;

    EXIT WHEN v_credit IS NULL;
    -- A selected credit may expire while its row lock is awaited. Recheck
    -- at consumption, then select the next valid pack before charging diamonds.
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - 1
     WHERE id = v_credit
       AND user_id = v_uid
       AND COALESCE(uses_remaining, 0) > 0
       AND (expires_at IS NULL OR expires_at > clock_timestamp())
     RETURNING uses_remaining INTO v_left;
    EXIT WHEN FOUND;
  END LOOP;

  IF v_credit IS NOT NULL THEN

    INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
    VALUES (v_uid, p_throwable_id, false, clock_timestamp());

    v_result := jsonb_build_object(
      'success', true,
      'paid', false,
      'source', 'purchased',
      'from_pack', true,
      'credit_source', v_credit_src,
      'pack_remaining', v_left,
      'diamonds_spent', 0,
      'idempotent', false,
      'consumed', true
    );
    INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
    VALUES (v_uid, p_request_id, p_throwable_id, v_result);
    RETURN v_result;
  END IF;

  v_res := public.deduct_diamonds(
    v_uid,
    1,
    'Throwable: ' || p_throwable_id,
    'throwable'
  );

  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', COALESCE(v_res->>'error', 'Diamond Charge Failed')
    );
  END IF;

  INSERT INTO public.throw_usage (user_id, throwable_id, paid_diamonds, created_at)
  VALUES (v_uid, p_throwable_id, true, clock_timestamp());

  v_result := jsonb_build_object(
    'success', true,
    'paid', true,
    'source', 'diamonds',
    'diamonds_spent', 1,
    'balance', (v_res->>'balance')::numeric,
    'idempotent', false,
    'consumed', true
  );
  INSERT INTO public.throwable_use_receipts (user_id, request_id, throwable_id, result)
  VALUES (v_uid, p_request_id, p_throwable_id, v_result);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_use_throwable_v2(text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_use_throwable_v2(text,uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_consume_time_bank(p_user_id uuid, p_seconds integer, p_request_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_vip      boolean;
  v_is_lifetime boolean;
  v_month       text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_used        int;
  v_from_vip    int := 0;
  v_remaining   int;
  v_uses_needed int;
  v_uses_taken  int := 0;
  v_expiring_taken int := 0;
  v_row         record;
  v_take        int;
  v_receipt     jsonb;
  v_result      jsonb;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'fn_consume_time_bank is engine-only';
  END IF;
  IF p_seconds IS NULL OR p_seconds <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'p_seconds must be positive');
  END IF;

  -- A REPLAY NEVER TOUCHES A BALANCE (2026-09-28). Checked before the
  -- advisory lock, before anything is read: an already-receipted request_id
  -- is answered from its own receipt, full stop.
  IF p_request_id IS NOT NULL THEN
    SELECT result INTO v_receipt
      FROM public.time_bank_consume_receipts
     WHERE request_id = p_request_id;
    IF FOUND THEN
      RETURN v_receipt || jsonb_build_object('idempotent_replay', true);
    END IF;
  END IF;

  -- A FENCED GENERATION ONLY READS ITS RECEIPT (2026-10-03). The request hook
  -- admits a fenced manager's re-ask of a lost debit under its own marker so
  -- the answer above can reach it; it never debits. No receipt: fenced.
  IF current_setting('app.smarter_data_actor', true) = 'fenced-manager-time-bank-receipt' THEN
    RAISE EXCEPTION 'TOURNAMENT_MANAGER_FENCED: lease generation is no longer current'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('time_bank:' || p_user_id::text, 0));

  -- Re-check under the lock: a concurrent call with the same request_id for
  -- the same user (the retry this migration exists to make safe) serializes
  -- on the lock above and, once the first commits, is answered here instead
  -- of deducting a second time.
  IF p_request_id IS NOT NULL THEN
    SELECT result INTO v_receipt
      FROM public.time_bank_consume_receipts
     WHERE request_id = p_request_id;
    IF FOUND THEN
      RETURN v_receipt || jsonb_build_object('idempotent_replay', true);
    END IF;
  END IF;

  SELECT
    COALESCE(p.is_vip, false)
      AND (p.vip_tier = 'lifetime' OR p.vip_expires_at IS NULL OR p.vip_expires_at > now()),
    COALESCE(p.is_vip, false) AND p.vip_tier = 'lifetime'
    INTO v_is_vip, v_is_lifetime
    FROM public.profiles p
   WHERE p.id = p_user_id;

  IF v_is_vip IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'unknown user');
  END IF;

  IF v_is_lifetime THEN
    INSERT INTO public.vip_feature_usage_monthly
      (user_id, feature, month, usage_count, updated_at)
    VALUES
      (p_user_id, 'time_bank_seconds', v_month, p_seconds, now())
    ON CONFLICT (user_id, feature, month) DO UPDATE
       SET usage_count = public.vip_feature_usage_monthly.usage_count + EXCLUDED.usage_count,
           updated_at = now();

    v_result := jsonb_build_object(
      'success', true,
      'source', 'lifetime_vip',
      'unlimited', true,
      'consumed_vip_seconds', p_seconds,
      'consumed_purchased_uses', 0,
      'shortfall_seconds', 0
    );
    IF p_request_id IS NOT NULL THEN
      INSERT INTO public.time_bank_consume_receipts (request_id, user_id, seconds, result)
      VALUES (p_request_id, p_user_id, p_seconds, v_result)
      ON CONFLICT (request_id) DO NOTHING;
    END IF;
    RETURN v_result;
  END IF;

  v_remaining := p_seconds;

  -- AN EXPIRING CREDIT IS SPENT BEFORE AN ALLOWANCE THAT RENEWS. A daily
  -- bonus credit lives seven days; the VIP allowance comes back on the
  -- first. One use is twenty seconds; soonest to expire first.
  v_uses_needed := CEIL(v_remaining / 20.0)::int;
  FOR v_row IN
    SELECT id, uses_remaining
      FROM public.feature_purchases
     WHERE user_id = p_user_id
       AND feature = 'time_bank_seconds'
       AND COALESCE(uses_remaining, 0) > 0
       AND expires_at IS NOT NULL
       AND expires_at > now()
     ORDER BY expires_at ASC, created_at ASC
     FOR UPDATE
  LOOP
    EXIT WHEN v_uses_needed <= 0;
    v_take := LEAST(v_row.uses_remaining, v_uses_needed);
    UPDATE public.feature_purchases
       SET uses_remaining = uses_remaining - v_take
     WHERE id = v_row.id;
    v_uses_taken := v_uses_taken + v_take;
    v_expiring_taken := v_expiring_taken + v_take;
    v_uses_needed := v_uses_needed - v_take;
  END LOOP;
  v_remaining := GREATEST(0, v_remaining - v_expiring_taken * 20);

  IF v_remaining > 0 AND v_is_vip THEN
    SELECT COALESCE(SUM(usage_count), 0)::int INTO v_used
      FROM public.vip_feature_usage_monthly
     WHERE user_id = p_user_id
       AND feature = 'time_bank_seconds'
       AND month = v_month;

    v_from_vip := LEAST(v_remaining, GREATEST(0, public.fn_vip_monthly_allowance('time_bank_seconds') - v_used));
    IF v_from_vip > 0 THEN
      INSERT INTO public.vip_feature_usage_monthly
        (user_id, feature, month, usage_count, updated_at)
      VALUES
        (p_user_id, 'time_bank_seconds', v_month, v_from_vip, now())
      ON CONFLICT (user_id, feature, month) DO UPDATE
         SET usage_count = public.vip_feature_usage_monthly.usage_count + EXCLUDED.usage_count,
             updated_at = now();
      v_remaining := v_remaining - v_from_vip;
    END IF;
  END IF;

  IF v_remaining > 0 THEN
    v_uses_needed := CEIL(v_remaining / 20.0)::int;
    FOR v_row IN
      SELECT id, uses_remaining
        FROM public.feature_purchases
       WHERE user_id = p_user_id
         AND feature = 'time_bank_seconds'
         AND COALESCE(uses_remaining, 0) > 0
         AND (expires_at IS NULL OR expires_at > now())
       ORDER BY created_at
       FOR UPDATE
    LOOP
      EXIT WHEN v_uses_needed <= 0;
      v_take := LEAST(v_row.uses_remaining, v_uses_needed);
      UPDATE public.feature_purchases
         SET uses_remaining = uses_remaining - v_take
       WHERE id = v_row.id;
      v_uses_taken := v_uses_taken + v_take;
      v_uses_needed := v_uses_needed - v_take;
    END LOOP;
    v_remaining := GREATEST(0, v_remaining - (v_uses_taken - v_expiring_taken) * 20);
  END IF;

  v_result := jsonb_build_object(
    'success', true,
    'consumed_vip_seconds', v_from_vip,
    'consumed_purchased_uses', v_uses_taken,
    'consumed_expiring_uses', v_expiring_taken,
    'shortfall_seconds', v_remaining
  );
  IF p_request_id IS NOT NULL THEN
    INSERT INTO public.time_bank_consume_receipts (request_id, user_id, seconds, result)
    VALUES (p_request_id, p_user_id, p_seconds, v_result)
    ON CONFLICT (request_id) DO NOTHING;
  END IF;
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_consume_time_bank(uuid,integer,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_consume_time_bank(uuid,integer,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_time_bank_allowance_v2(p_user_ids uuid[])
 RETURNS TABLE(user_id uuid, is_vip boolean, is_lifetime boolean, unlimited_activations boolean, vip_seconds_remaining integer, purchased_seconds integer, extra_seconds integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH vip AS (
    SELECT
      p.id,
      COALESCE(p.is_vip, false)
        AND (p.vip_tier = 'lifetime' OR p.vip_expires_at IS NULL OR p.vip_expires_at > now())
          AS is_vip,
      COALESCE(p.is_vip, false) AND p.vip_tier = 'lifetime' AS is_lifetime
    FROM public.profiles p
    WHERE p.id = ANY(p_user_ids)
      AND (auth.role() = 'service_role' OR p.id = auth.uid())
  ), monthly AS (
    SELECT m.user_id AS uid, COALESCE(SUM(m.usage_count), 0)::int AS used
      FROM public.vip_feature_usage_monthly m
     WHERE m.user_id IN (SELECT vip.id FROM vip)
       AND m.feature = 'time_bank_seconds'
       AND m.month = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')
     GROUP BY 1
  ), bought AS (
    SELECT fp.user_id AS uid, COALESCE(SUM(fp.uses_remaining), 0)::int * 20 AS secs
      FROM public.feature_purchases fp
     WHERE fp.user_id IN (SELECT vip.id FROM vip)
       AND fp.feature = 'time_bank_seconds'
       AND COALESCE(fp.uses_remaining, 0) > 0
       AND (fp.expires_at IS NULL OR fp.expires_at > now())
     GROUP BY 1
  )
  SELECT
    v.id,
    v.is_vip,
    v.is_lifetime,
    v.is_lifetime,
    CASE
      WHEN v.is_lifetime THEN NULL
      WHEN v.is_vip THEN GREATEST(0, public.fn_vip_monthly_allowance('time_bank_seconds') - COALESCE(m.used, 0))
      ELSE 0
    END,
    COALESCE(b.secs, 0),
    CASE
      WHEN v.is_lifetime THEN 0
      WHEN v.is_vip THEN GREATEST(0, public.fn_vip_monthly_allowance('time_bank_seconds') - COALESCE(m.used, 0)) + COALESCE(b.secs, 0)
      ELSE COALESCE(b.secs, 0)
    END
  FROM vip v
  LEFT JOIN monthly m ON m.uid = v.id
  LEFT JOIN bought b ON b.uid = v.id;
$function$;

REVOKE ALL ON FUNCTION public.fn_time_bank_allowance_v2(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_time_bank_allowance_v2(uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_time_bank_allowance(p_user_ids uuid[])
 RETURNS TABLE(user_id uuid, is_vip boolean, vip_seconds_remaining integer, purchased_seconds integer, extra_seconds integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH vip AS (
    SELECT
      p.id,
      (
        COALESCE(p.is_vip, false)
        AND (p.vip_tier = 'lifetime' OR p.vip_expires_at IS NULL OR p.vip_expires_at > now())
      ) AS is_vip
    FROM public.profiles p
    WHERE p.id = ANY(p_user_ids)
      AND (auth.role() = 'service_role' OR p.id = auth.uid())
  ), monthly AS (
    SELECT
      m.user_id AS uid,
      COALESCE(SUM(m.usage_count), 0)::int AS used
    FROM public.vip_feature_usage_monthly m
    WHERE m.user_id IN (SELECT vip.id FROM vip)
      AND m.feature = 'time_bank_seconds'
      AND m.month = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')
    GROUP BY 1
  ), bought AS (
    SELECT
      fp.user_id AS uid,
      COALESCE(SUM(fp.uses_remaining), 0)::int * 20 AS secs
    FROM public.feature_purchases fp
    WHERE fp.user_id IN (SELECT vip.id FROM vip)
      AND fp.feature = 'time_bank_seconds'
      AND COALESCE(fp.uses_remaining, 0) > 0
      AND (fp.expires_at IS NULL OR fp.expires_at > now())
    GROUP BY 1
  )
  SELECT
    v.id,
    v.is_vip,
    CASE
      WHEN v.is_vip THEN GREATEST(0, public.fn_vip_monthly_allowance('time_bank_seconds') - COALESCE(m.used, 0))
      ELSE 0
    END,
    COALESCE(b.secs, 0),
    CASE
      WHEN v.is_vip THEN GREATEST(0, public.fn_vip_monthly_allowance('time_bank_seconds') - COALESCE(m.used, 0))
      ELSE 0
    END + COALESCE(b.secs, 0)
  FROM vip v
  LEFT JOIN monthly m ON m.uid = v.id
  LEFT JOIN bought b ON b.uid = v.id;
$function$;

REVOKE ALL ON FUNCTION public.fn_time_bank_allowance(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_time_bank_allowance(uuid[]) TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_reveal_rabbit_hunt(uuid, bigint) IS
  'Pays for and returns the rabbit-hunt cards for one hand. VIP: the monthly allowance of fn_vip_monthly_allowance(''rabbit_hunt'') is free, then 5 diamonds. Non-VIP: 5 diamonds. Idempotent per (user, table, hand). The only path by which a client may learn rabbit cards.';

-- ---------------------------------------------------------------------------
-- 3. Each PL/pgSQL body is run once before COMMIT and undone. The caller is
--    a person or engine that does not exist, so each answers its own refusal;
--    the declarations (where the allowance is read) run on every call.
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_consume_rabbit_hunt_v2
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF public.fn_consume_rabbit_hunt_v2(gen_random_uuid(), gen_random_uuid())->>'error'
     IS DISTINCT FROM 'unknown user' THEN
    RAISE EXCEPTION 'a rabbit hunt was consumed for nobody';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_consume_time_bank
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  IF public.fn_consume_time_bank(gen_random_uuid(), 20, gen_random_uuid())->>'error'
     IS DISTINCT FROM 'unknown user' THEN
    RAISE EXCEPTION 'a time bank was consumed for nobody';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_rabbit_hunt_charge_preview
DO $probe$
DECLARE v_sub text := gen_random_uuid()::text;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', v_sub)::text, true);
  IF public.fn_rabbit_hunt_charge_preview()->>'source' IS DISTINCT FROM 'signed_out' THEN
    RAISE EXCEPTION 'a preview was priced for nobody';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_reveal_rabbit_hunt
DO $probe$
DECLARE v_sub text := gen_random_uuid()::text;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', v_sub)::text, true);
  IF public.fn_reveal_rabbit_hunt(gen_random_uuid(), -1)->>'success' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'a hand that was never dealt was revealed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_use_throwable_v2
DO $probe$
DECLARE v_sub text := gen_random_uuid()::text;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', v_sub)::text, true);
  IF public.fn_use_throwable_v2('probe', gen_random_uuid())->>'error'
     IS DISTINCT FROM 'Unknown User' THEN
    RAISE EXCEPTION 'a throwable was used by nobody';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The two SQL bodies are planned when they are created; run them once too.
DO $planned$
BEGIN
  PERFORM * FROM public.fn_time_bank_allowance_v2(ARRAY[gen_random_uuid()]);
  PERFORM * FROM public.fn_time_bank_allowance(ARRAY[gen_random_uuid()]);
END $planned$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_consume_rabbit_hunt_v2(uuid,uuid)', '95711a46b1881cd4ec11d70f403d4671'),
    ('public.fn_rabbit_hunt_charge_preview()', '7dedc6744749dbb4b3d85ec3c8a6cd5b'),
    ('public.fn_reveal_rabbit_hunt(uuid,bigint)', 'dd9b57d0987fbe794e5f66ff1d4fc991'),
    ('public.fn_use_throwable_v2(text,uuid)', '2dbcbba5b79cee66a629bbc4659f446e'),
    ('public.fn_consume_time_bank(uuid,integer,uuid)', '384878b11a056f94ff069480165ee658'),
    ('public.fn_time_bank_allowance_v2(uuid[])', '21cbe72e5ef445e68970ed6fc48d2d13'),
    ('public.fn_time_bank_allowance(uuid[])', '8f4610e4b8356ec7f618235b7cfdf5f7')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'vip-monthly-allowances-20261223: post-image drift on %', r.sig;
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
