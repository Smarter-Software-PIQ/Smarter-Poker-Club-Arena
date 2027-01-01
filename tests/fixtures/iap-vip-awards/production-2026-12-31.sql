-- Production's own functions, read December 31 2026. tests/an-app-vip-month-earns-what-the-website-gives.pg.law.test.ts
-- checks each body against production's md5 before the migration runs.
CREATE FUNCTION smarter_private.vip_bind_paid_invoice_term()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $body$
DECLARE
  v_sub public.vip_subscriptions%ROWTYPE;
  v_signup boolean := TG_TABLE_NAME = 'vip_signup_promo_awards';
BEGIN
  SELECT * INTO STRICT v_sub FROM public.vip_subscriptions s
   WHERE s.stripe_subscription_id = NEW.stripe_subscription_id
     AND s.user_id = NEW.user_id AND s.status = 'active' FOR SHARE;
  -- A pre-migration signup has no term row. It still owns its original
  -- invoice and period, including after a refund or a subscription switch.
  IF NOT v_signup AND EXISTS (
    SELECT 1 FROM public.vip_signup_promo_awards a
     WHERE a.stripe_invoice_id = NEW.stripe_invoice_id
        OR (a.stripe_subscription_id = NEW.stripe_subscription_id
            AND a.paid_at >= v_sub.current_period_start AND a.paid_at < v_sub.current_period_end)
  ) THEN
    RAISE EXCEPTION 'VIP renewal conflicts with signup';
  END IF;
  INSERT INTO public.vip_paid_invoice_terms
    (stripe_invoice_id,stripe_subscription_id,user_id,kind,period_start,period_end,paid_at)
  VALUES (NEW.stripe_invoice_id,NEW.stripe_subscription_id,NEW.user_id,
    CASE WHEN v_signup THEN 'signup' ELSE 'renewal' END,
    v_sub.current_period_start,v_sub.current_period_end,NEW.paid_at);
  RETURN NULL;
END;
$body$;

CREATE OR REPLACE FUNCTION public.fn_sp_vip_promo_payment_reversed(p_stripe_invoice_id text, p_stripe_subscription_id text, p_event text, p_charge_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_pre_user uuid;
  v_user uuid;
  v_refunded boolean := false;
  v_withdrawn boolean := false;
  v_reinstated boolean := false;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'VIP reversal requires service_role' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(p_stripe_invoice_id, '') !~ '^in_[A-Za-z0-9]+$'
     OR COALESCE(p_stripe_subscription_id, '') !~ '^sub_[A-Za-z0-9]+$'
     OR COALESCE(p_charge_id, '') !~ '^(ch|py)_[A-Za-z0-9]+$'
     OR COALESCE(p_event, '') NOT IN (
       'charge.refunded',
       'charge.dispute.created',
       'charge.dispute.funds_withdrawn',
       'charge.dispute.closed',
       'charge.dispute.closed:lost',
       'charge.dispute.closed:won',
       'charge.dispute.funds_reinstated'
     ) THEN
    RAISE EXCEPTION 'Invalid VIP reversal';
  END IF;

  SELECT COALESCE(
    (SELECT a.user_id FROM public.vip_signup_promo_awards a
      WHERE a.stripe_invoice_id = p_stripe_invoice_id AND a.stripe_subscription_id = p_stripe_subscription_id LIMIT 1),
    (SELECT a.user_id FROM public.vip_renewal_promo_awards a
      WHERE a.stripe_invoice_id = p_stripe_invoice_id AND a.stripe_subscription_id = p_stripe_subscription_id LIMIT 1),
    (SELECT s.user_id FROM public.vip_subscriptions s
      WHERE s.stripe_subscription_id = p_stripe_subscription_id LIMIT 1)
  ) INTO v_pre_user;

  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR NO KEY UPDATE;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-paid-invoice:' || p_stripe_invoice_id, 0));
  IF EXISTS (
    SELECT 1 FROM public.vip_paid_invoice_terms t
     WHERE t.stripe_invoice_id = p_stripe_invoice_id
       AND (t.stripe_subscription_id <> p_stripe_subscription_id
         OR (t.charge_id IS NOT NULL AND t.charge_id <> p_charge_id))) THEN
    RAISE EXCEPTION 'Reversal conflicts with original VIP payment';
  END IF;

  SELECT a.user_id INTO v_user FROM public.vip_signup_promo_awards a
   WHERE a.stripe_invoice_id = p_stripe_invoice_id AND a.stripe_subscription_id = p_stripe_subscription_id;
  IF NOT FOUND THEN
    SELECT a.user_id INTO v_user FROM public.vip_renewal_promo_awards a
     WHERE a.stripe_invoice_id = p_stripe_invoice_id AND a.stripe_subscription_id = p_stripe_subscription_id;
  END IF;
  IF NOT FOUND THEN
    SELECT s.user_id INTO v_user FROM public.vip_subscriptions s
     WHERE s.stripe_subscription_id = p_stripe_subscription_id;
  END IF;
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  IF v_user IS DISTINCT FROM v_pre_user THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_user FOR NO KEY UPDATE;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || v_user::text, 0));

  IF p_event IN ('charge.dispute.closed:won', 'charge.dispute.funds_reinstated') THEN
    -- A dispute hold ends when the money is ours again. An ordinary chargeback
    -- withdraws the funds when it opens and returns them in a separate event
    -- after a win, in either order, so both facts are kept on the hold and the
    -- second one to arrive ends it. A refund never comes back.
    IF p_event = 'charge.dispute.funds_reinstated' THEN
      UPDATE public.financial_alerts f
         SET context = COALESCE(f.context, '{}'::jsonb) || jsonb_build_object('funds_reinstated', true)
       WHERE f.source = 'vip_promo_reversal'
         AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;
    END IF;
    SELECT COALESCE(bool_or(
             COALESCE((f.context ->> 'refunded')::boolean, false)
             OR COALESCE(f.context ->> 'event', '') = 'charge.refunded'
             OR COALESCE(f.context ->> 'latest_event', '') = 'charge.refunded'), false),
           COALESCE(bool_or(
             COALESCE((f.context ->> 'funds_withdrawn')::boolean, false)
             OR COALESCE(f.context ->> 'event', '') = 'charge.dispute.funds_withdrawn'
             OR COALESCE(f.context ->> 'latest_event', '') = 'charge.dispute.funds_withdrawn'), false),
           COALESCE(bool_or(COALESCE((f.context ->> 'funds_reinstated')::boolean, false)), false)
      INTO v_refunded, v_withdrawn, v_reinstated
      FROM public.financial_alerts f
     WHERE f.source = 'vip_promo_reversal'
       AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;

    IF NOT v_refunded AND (NOT v_withdrawn OR v_reinstated) THEN
      UPDATE public.vip_signup_promo_awards
         SET reversed_at = NULL,
             updated_at = clock_timestamp()
       WHERE stripe_invoice_id = p_stripe_invoice_id
         AND reversed_at IS NOT NULL;

      UPDATE public.vip_renewal_promo_awards
         SET reversed_at = NULL,
             updated_at = clock_timestamp()
       WHERE stripe_invoice_id = p_stripe_invoice_id
         AND reversed_at IS NOT NULL;

      UPDATE public.financial_alerts f
         SET resolved = true,
             resolved_at = clock_timestamp(),
             resolution = 'Stripe dispute won and no money is missing: nothing was refunded, and any withdrawn funds were returned.'
       WHERE f.source = 'vip_promo_reversal'
         AND NOT f.resolved
         AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;
    END IF;
    RETURN true;
  END IF;

  UPDATE public.vip_signup_promo_awards
     SET reversed_at = COALESCE(reversed_at, clock_timestamp()),
         updated_at = clock_timestamp()
   WHERE stripe_invoice_id = p_stripe_invoice_id
     AND reversed_at IS NULL;

  UPDATE public.vip_renewal_promo_awards
     SET reversed_at = COALESCE(reversed_at, clock_timestamp()),
         updated_at = clock_timestamp()
   WHERE stripe_invoice_id = p_stripe_invoice_id
     AND reversed_at IS NULL;

  -- Money that went back earns nothing more, so nothing is still owed for it.
  -- A dispute can be won, so it leaves the owed chips on the board.
  IF p_event = 'charge.refunded' THEN
    UPDATE public.financial_alerts f
       SET resolved = true, resolved_at = clock_timestamp(),
           resolution = 'The payment was refunded, so its 25 promo chips are not owed.'
     WHERE f.source = 'vip_renewal_promo_chips' AND NOT f.resolved
       AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.financial_alerts f
     WHERE f.source = 'vip_promo_reversal'
       AND NOT f.resolved
       AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id
  ) THEN
    UPDATE public.financial_alerts f
       SET context = COALESCE(f.context, '{}'::jsonb) || jsonb_build_object(
             'latest_event', p_event,
             'funds_withdrawn',
             COALESCE((f.context ->> 'funds_withdrawn')::boolean, false)
             OR p_event IN ('charge.refunded', 'charge.dispute.funds_withdrawn'),
             'refunded',
             COALESCE((f.context ->> 'refunded')::boolean, false)
             OR COALESCE(f.context ->> 'event', '') = 'charge.refunded'
             OR COALESCE(f.context ->> 'latest_event', '') = 'charge.refunded'
             OR p_event = 'charge.refunded'
           )
     WHERE f.source = 'vip_promo_reversal'
       AND NOT f.resolved
       AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;
  ELSE
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES (
      'critical',
      'vip_promo_reversal',
      'A paid VIP invoice was refunded or disputed. Review already delivered benefits.',
      jsonb_build_object(
        'user_id', v_user,
        'stripe_invoice_id', p_stripe_invoice_id,
        'stripe_subscription_id', p_stripe_subscription_id,
        'event', p_event,
        'latest_event', p_event,
        'funds_withdrawn', p_event IN ('charge.refunded', 'charge.dispute.funds_withdrawn'),
        'refunded', p_event = 'charge.refunded',
        'charge_id', p_charge_id
      )
    );
  END IF;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_iap_settle_event(p_event jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_event_id   text := p_event ->> 'id';
  v_type       text := upper(COALESCE(p_event ->> 'type', ''));
  v_user_id    uuid;
  v_product_id text := p_event ->> 'product_id';
  v_txn        text := COALESCE(NULLIF(p_event ->> 'transaction_id', ''), p_event ->> 'id');
  v_orig_txn   text := COALESCE(NULLIF(p_event ->> 'original_transaction_id', ''), NULLIF(p_event ->> 'transaction_id', ''), p_event ->> 'id');
  v_store      text := p_event ->> 'store';
  v_env        text := upper(COALESCE(p_event ->> 'environment', 'PRODUCTION'));
  v_price      numeric;
  v_expires    timestamptz;
  v_period_start timestamptz;
  v_evt        public.iap_events%ROWTYPE;
  v_product    public.iap_products%ROWTYPE;
  v_pkg        public.diamond_packages%ROWTYPE;
  v_purchase_id uuid;
  v_settle     jsonb;
  v_result     jsonb;
  v_profile    record;
  v_tier       text;
  v_effective_tier text;
  v_existing_ms bigint;
  v_new_ms     bigint;
  v_rank_existing int;
  v_rank_new   int;
  v_inserted   integer := 0;
  v_has_active_stripe_sub boolean := false;
  v_state      text;
  v_raw_app_user text := btrim(COALESCE(p_event ->> 'app_user_id', ''));
  v_raw_orig_user text := btrim(COALESCE(p_event ->> 'original_app_user_id', ''));
  v_firing_ids bigint[];
  v_alert_key  text;
BEGIN
  IF COALESCE(auth.role(), current_user) NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'fn_iap_settle_event: service role only (caller %)', COALESCE(auth.role(), current_user)
      USING ERRCODE = '42501';
  END IF;
  IF v_event_id IS NULL OR v_event_id = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'missing_event_id');
  END IF;

  -- Resolve member UUID case-insensitively across app_user_id, original_app_user_id,
  -- and aliases (preferring an existing profile row when aliases include old IDs).
  WITH raw_candidates AS (
    SELECT 1 AS ord, v_raw_app_user AS val
    UNION ALL
    SELECT 2 AS ord, v_raw_orig_user AS val
    UNION ALL
    SELECT 3 + a.ord::int AS ord, btrim(a.val) AS val
      FROM jsonb_array_elements_text(
             CASE WHEN jsonb_typeof(p_event -> 'aliases') = 'array' THEN p_event -> 'aliases' ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS a(val, ord)
  ),
  uuid_candidates AS (
    SELECT rc.ord, lower(rc.val)::uuid AS uid
      FROM raw_candidates rc
     WHERE rc.val ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  )
  SELECT uc.uid
    INTO v_user_id
    FROM uuid_candidates uc
    LEFT JOIN public.profiles pr ON pr.id = uc.uid
   ORDER BY (pr.id IS NOT NULL) DESC, uc.ord ASC
   LIMIT 1;

  INSERT INTO public.iap_events (
    event_id, event_type, app_user_id, product_id, transaction_id,
    original_transaction_id, store, environment, raw, locked_at
  )
  VALUES (
    v_event_id,
    v_type,
    v_user_id,
    v_product_id,
    v_txn,
    v_orig_txn,
    v_store,
    v_env,
    p_event,
    now()
  )
  ON CONFLICT (event_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT * INTO v_evt
    FROM public.iap_events
   WHERE event_id = v_event_id
   FOR UPDATE;

  IF v_inserted = 0 THEN
    IF v_evt.processed_at IS NOT NULL THEN
      RETURN COALESCE(v_evt.result, jsonb_build_object('success', true)) || jsonb_build_object('duplicate', true);
    END IF;
    IF v_evt.locked_at IS NOT NULL AND v_evt.locked_at >= now() - interval '300 seconds' THEN
      RETURN jsonb_build_object('success', false, 'error', 'lease_active', 'pending', true);
    END IF;
    UPDATE public.iap_events
       SET locked_at = now(),
           app_user_id = COALESCE(v_evt.app_user_id, v_user_id)
     WHERE event_id = v_event_id;
  END IF;

  v_user_id := COALESCE(v_evt.app_user_id, v_user_id);

  IF v_type IN ('TEST', 'TRANSFER', 'SUBSCRIBER_ALIAS', 'SUBSCRIPTION_PAUSED', 'SUBSCRIPTION_EXTENDED', 'TEMPORARY_ENTITLEMENT_GRANT') THEN
    v_result := jsonb_build_object('success', true, 'ignored', true, 'reason', 'no_settlement_for_type', 'type', v_type);
    UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
    RETURN v_result;
  END IF;

  IF v_user_id IS NULL THEN
    IF (v_raw_app_user <> '' AND v_raw_app_user NOT LIKE '$RCAnonymousID:%')
       OR (v_raw_orig_user <> '' AND v_raw_orig_user NOT LIKE '$RCAnonymousID:%') THEN
      BEGIN
        PERFORM public.fn_ca_diamond_incident(
          'IAP:unknown_user',
          'warning',
          NULL,
          0,
          'fn_iap_settle_event',
          jsonb_build_object(
            'event_id', v_event_id,
            'type', v_type,
            'product_id', v_product_id,
            'app_user_id', p_event ->> 'app_user_id',
            'original_app_user_id', p_event ->> 'original_app_user_id'
          )
        );
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
    END IF;
    v_result := jsonb_build_object('success', false, 'error', 'unknown_user', 'app_user_id', p_event ->> 'app_user_id');
    UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
    RETURN v_result;
  END IF;

  SELECT * INTO v_product FROM public.iap_products WHERE product_id = v_product_id;
  IF NOT FOUND THEN
    v_result := jsonb_build_object('success', false, 'error', 'unknown_product', 'product_id', v_product_id);
    UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
    BEGIN
      PERFORM public.fn_ca_diamond_incident('IAP:unknown_product', 'critical', v_user_id, 0,
        'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'product_id', v_product_id, 'type', v_type));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN v_result;
  END IF;

  -- Canonical per-user lock order: lock public.profiles FOR UPDATE first across
  -- both consumable Diamond and auto-renewing VIP settlements.
  SELECT id, vip_tier, vip_expires_at, is_vip
    INTO v_profile
    FROM public.profiles
   WHERE id = v_user_id
   FOR UPDATE;

  v_price := COALESCE(
    CASE WHEN btrim(COALESCE(p_event ->> 'price', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
         THEN btrim(p_event ->> 'price')::numeric END,
    v_product.price_usd,
    0
  );

  IF v_env <> 'PRODUCTION' THEN
    BEGIN
      PERFORM public.fn_ca_diamond_incident('IAP:sandbox_event_settled', 'warning', v_user_id, v_price::bigint,
        'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'environment', v_env,
          'product_id', v_product_id, 'type', v_type, 'store', v_store,
          'note', 'Store sandbox event settled into live balances. Log-only, as DR7 is for Stripe test mode.'));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END IF;

  -- ═══════════════════════ DIAMONDS (consumable) ═══════════════════════
  IF v_product.kind = 'diamonds' THEN
    IF v_profile.id IS NULL THEN
      -- Leave processed_at NULL so RevenueCat's HTTP 500 retry re-executes once profile replication completes.
      v_result := jsonb_build_object('success', false, 'error', 'profile_not_found');
      UPDATE public.iap_events SET processed_at = NULL, locked_at = NULL, result = v_result WHERE event_id = v_event_id;
      RETURN v_result;
    END IF;
    IF v_type IN ('NON_RENEWING_PURCHASE', 'INITIAL_PURCHASE') THEN
      SELECT * INTO v_pkg FROM public.diamond_packages WHERE package_key = v_product.package_key;
      IF NOT FOUND THEN
        v_result := jsonb_build_object('success', false, 'error', 'unknown_product', 'package_key', v_product.package_key);
        UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;
        BEGIN
          PERFORM public.fn_ca_diamond_incident('IAP:unknown_product', 'critical', v_user_id, 0,
            'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'product_id', v_product_id, 'package_key', v_product.package_key));
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
          IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
            RAISE;
          END IF;
        END;
        RETURN v_result;
      END IF;
      SELECT id INTO v_purchase_id FROM public.diamond_purchases
       WHERE metadata ->> 'iap_transaction_id' = v_txn;
      IF v_purchase_id IS NULL THEN
        INSERT INTO public.diamond_purchases (user_id, package_name, diamonds_amount, bonus_diamonds,
                                              price_usd, status, metadata)
        VALUES (v_user_id, v_pkg.display_name, v_pkg.diamonds, v_pkg.bonus_diamonds, v_pkg.price_usd, 'pending',
                jsonb_build_object('provider', 'iap', 'iap_transaction_id', v_txn,
                  'iap_original_transaction_id', v_orig_txn, 'iap_store', v_store,
                  'iap_environment', v_env, 'iap_product_id', v_product_id, 'iap_event_id', v_event_id,
                  'store_price', v_price))
        RETURNING id INTO v_purchase_id;
      END IF;
      v_settle := public.settle_diamond_card_purchase_atomic(v_purchase_id, 'iap:' || v_txn, 'iap:' || v_orig_txn);
      IF COALESCE((v_settle ->> 'success')::boolean, false) IS NOT TRUE THEN
        -- Retryable settlement refusal (e.g. diamond_issuance_frozen): release lease without stamping processed_at!
        v_result := jsonb_build_object(
          'success', false,
          'error', COALESCE(v_settle ->> 'error', 'diamond_settlement_failed'),
          'kind', 'diamonds',
          'purchase_id', v_purchase_id,
          'settlement', v_settle
        );
        UPDATE public.iap_events SET processed_at = NULL, locked_at = NULL, result = v_result WHERE event_id = v_event_id;
        RETURN v_result;
      END IF;
      v_result := jsonb_build_object('success', true, 'kind', 'diamonds', 'purchase_id', v_purchase_id, 'settlement', v_settle);
    ELSIF v_type IN ('CANCELLATION', 'REFUND', 'REFUND_REVERSED') THEN
      SELECT id INTO v_purchase_id FROM public.diamond_purchases WHERE metadata ->> 'iap_transaction_id' = v_txn;
      BEGIN
        PERFORM public.fn_ca_diamond_incident('IAP:diamond_refund_received', 'warning', v_user_id, v_price::bigint,
          'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'type', v_type,
            'purchase_id', v_purchase_id, 'transaction_id', v_txn, 'store', v_store,
            'note', 'Store refunded a diamond purchase. Diamonds are not clawed back (10.9 rule 3). Review by hand.'));
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
      IF v_purchase_id IS NOT NULL THEN
        UPDATE public.diamond_purchases
           SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('iap_refund_event_id', v_event_id,
                 'iap_refund_type', v_type, 'iap_refund_at', now()),
               updated_at = now()
         WHERE id = v_purchase_id;
      END IF;
      v_result := jsonb_build_object('success', true, 'kind', 'diamonds', 'refund_noted', true, 'purchase_id', v_purchase_id);
    ELSE
      v_result := jsonb_build_object('success', true, 'ignored', true, 'kind', 'diamonds', 'reason', 'no_settlement_for_type', 'type', v_type);
    END IF;
  -- ═══════════════════════ VIP (auto-renewing) ═══════════════════════
  ELSE
    IF v_profile.id IS NULL THEN
      v_result := jsonb_build_object('success', false, 'error', 'profile_not_found');
      UPDATE public.iap_events SET processed_at = NULL, locked_at = NULL, result = v_result WHERE event_id = v_event_id;
      RETURN v_result;
    END IF;

    v_tier := v_product.vip_tier;
    v_expires := CASE WHEN (p_event ->> 'expiration_at_ms') ~ '^[0-9]+$'
                      THEN to_timestamp((p_event ->> 'expiration_at_ms')::bigint / 1000.0) END;
    v_period_start := CASE WHEN (p_event ->> 'purchased_at_ms') ~ '^[0-9]+$'
                           THEN to_timestamp((p_event ->> 'purchased_at_ms')::bigint / 1000.0) ELSE now() END;

    -- Active Stripe card subscription fence: never overwrite a live sub_... row in vip_subscriptions.
    v_has_active_stripe_sub := EXISTS (
      SELECT 1
        FROM public.vip_subscriptions s
       WHERE s.user_id = v_user_id
         AND s.status IN ('active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused')
         AND s.stripe_subscription_id IS NOT NULL
         AND left(s.stripe_subscription_id, 8) <> 'diamond_'
         AND left(s.stripe_subscription_id, 4) <> 'iap:'
    );

    IF v_type IN ('INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION', 'PRODUCT_CHANGE', 'NON_RENEWING_PURCHASE') THEN
      IF v_expires IS NULL THEN
        v_expires := v_period_start + CASE WHEN v_tier = 'yearly' THEN interval '1 year' ELSE interval '1 month' END;
      END IF;
      v_existing_ms := CASE WHEN v_profile.vip_expires_at IS NULL THEN 0
                            ELSE (extract(epoch FROM v_profile.vip_expires_at) * 1000)::bigint END;
      v_new_ms := (extract(epoch FROM v_expires) * 1000)::bigint;
      v_rank_existing := CASE v_profile.vip_tier WHEN 'daily' THEN 1 WHEN 'monthly' THEN 2
                              WHEN 'annual' THEN 3 WHEN 'yearly' THEN 3 WHEN 'lifetime' THEN 4 ELSE 0 END;
      v_rank_new := CASE v_tier WHEN 'monthly' THEN 2 WHEN 'yearly' THEN 3 ELSE 0 END;
      IF v_profile.vip_tier = 'lifetime' THEN
        v_effective_tier := 'lifetime';
        UPDATE public.profiles SET is_vip = true, updated_at = now() WHERE id = v_user_id;
      ELSIF v_existing_ms > v_new_ms AND v_rank_existing > v_rank_new THEN
        v_effective_tier := v_profile.vip_tier;
        UPDATE public.profiles SET is_vip = true, updated_at = now() WHERE id = v_user_id;
      ELSIF v_existing_ms > v_new_ms AND v_has_active_stripe_sub THEN
        v_effective_tier := COALESCE(v_profile.vip_tier, v_tier);
        UPDATE public.profiles SET is_vip = true, updated_at = now() WHERE id = v_user_id;
      ELSE
        v_effective_tier := v_tier;
        UPDATE public.profiles
           SET is_vip = true,
               vip_tier = v_tier,
               vip_expires_at = GREATEST(COALESCE(v_profile.vip_expires_at, v_expires), v_expires),
               updated_at = now()
         WHERE id = v_user_id;
      END IF;

      IF v_has_active_stripe_sub THEN
        BEGIN
          PERFORM public.fn_ca_diamond_incident('IAP:active_stripe_subscription_preserved', 'warning', v_user_id, v_price::bigint,
            'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'transaction_id', v_txn,
              'original_transaction_id', v_orig_txn, 'store', v_store, 'tier', v_tier, 'expires_at', v_expires,
              'note', 'Member has an active Stripe card subscription in vip_subscriptions; preserved sub_... row and applied IAP coverage on profiles.'));
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
          IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
            RAISE;
          END IF;
        END;
      ELSE
        INSERT INTO public.vip_subscriptions (user_id, stripe_subscription_id, plan, tier, status, price_usd,
                                              current_period_start, current_period_end, cancel_at_period_end, updated_at)
        VALUES (v_user_id, 'iap:' || v_orig_txn, v_tier, v_tier, 'active', v_price,
                v_period_start, v_expires, false, now())
        ON CONFLICT (user_id) DO UPDATE
          SET stripe_subscription_id = EXCLUDED.stripe_subscription_id, plan = EXCLUDED.plan, tier = EXCLUDED.tier,
              status = 'active', price_usd = EXCLUDED.price_usd,
              current_period_start = EXCLUDED.current_period_start, current_period_end = EXCLUDED.current_period_end,
              cancel_at_period_end = false, canceled_at = NULL, updated_at = now()
          WHERE public.vip_subscriptions.stripe_subscription_id IS NULL
             OR left(public.vip_subscriptions.stripe_subscription_id, 4) = 'iap:'
             OR left(public.vip_subscriptions.stripe_subscription_id, 8) = 'diamond_'
             OR public.vip_subscriptions.status NOT IN ('active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused');
      END IF;

      v_result := jsonb_build_object(
        'success', true,
        'kind', 'vip',
        'tier', v_effective_tier,
        'expires_at', v_expires,
        'stripe_subscription_preserved', v_has_active_stripe_sub
      );
    ELSIF v_type = 'CANCELLATION' THEN
      UPDATE public.vip_subscriptions
         SET cancel_at_period_end = true, canceled_at = now(),
             cancel_reason = COALESCE(p_event ->> 'cancel_reason', cancel_reason), updated_at = now()
       WHERE user_id = v_user_id AND stripe_subscription_id = 'iap:' || v_orig_txn;
      v_result := jsonb_build_object('success', true, 'kind', 'vip', 'cancel_at_period_end', true);
    ELSIF v_type IN ('EXPIRATION') THEN
      UPDATE public.vip_subscriptions
         SET status = 'canceled', canceled_at = COALESCE(canceled_at, now()), updated_at = now()
       WHERE user_id = v_user_id AND stripe_subscription_id = 'iap:' || v_orig_txn;
      IF v_profile.vip_tier IS DISTINCT FROM 'lifetime'
         AND NOT v_has_active_stripe_sub
         AND (v_profile.vip_expires_at IS NULL OR v_profile.vip_expires_at <= now()) THEN
        UPDATE public.profiles SET is_vip = false, updated_at = now() WHERE id = v_user_id;
        v_result := jsonb_build_object('success', true, 'kind', 'vip', 'expired', true, 'is_vip', false);
      ELSE
        v_result := jsonb_build_object('success', true, 'kind', 'vip', 'expired', true, 'is_vip', true,
                                       'reason', 'other_coverage_still_active');
      END IF;
    ELSIF v_type = 'BILLING_ISSUE' THEN
      UPDATE public.vip_subscriptions SET status = 'past_due', updated_at = now()
       WHERE user_id = v_user_id AND stripe_subscription_id = 'iap:' || v_orig_txn;
      v_result := jsonb_build_object('success', true, 'kind', 'vip', 'past_due', true);
    ELSE
      v_result := jsonb_build_object('success', true, 'ignored', true, 'kind', 'vip', 'reason', 'no_settlement_for_type', 'type', v_type);
    END IF;
  END IF;

  UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;

  IF COALESCE((v_result ->> 'success')::boolean, false)
     AND NOT COALESCE((v_result ->> 'ignored')::boolean, false)
     AND to_regclass('public.operational_alert_events') IS NOT NULL
     AND to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NOT NULL THEN
    v_alert_key := 'revenuecat_iap:' || regexp_replace(COALESCE(NULLIF(v_txn, ''), v_event_id), '[^A-Za-z0-9:_-]', '_', 'g');
    SELECT array_agg(e.id ORDER BY e.id)
      INTO v_firing_ids
      FROM public.operational_alert_events e
     WHERE e.source = 'worldhub.revenuecat-webhook'
       AND e.alertname = 'RevenueCatIapSettlementUnconfirmed'
       AND e.status = 'firing'
       AND (
         e.event_key = v_alert_key
         OR e.event_key = 'revenuecat_iap:evt_' || regexp_replace(v_event_id, '[^A-Za-z0-9:_-]', '_', 'g')
         OR e.payload ->> 'event_id' = v_event_id
         OR (NULLIF(v_txn, '') IS NOT NULL AND e.payload ->> 'transaction_id' = v_txn)
       );
    IF COALESCE(array_length(v_firing_ids, 1), 0) > 0 THEN
      PERFORM public.fn_record_operational_alert(
        'worldhub.revenuecat-webhook',
        v_alert_key || ':resolved',
        'RevenueCatIapSettlementUnconfirmed',
        'resolved',
        'info',
        jsonb_build_object(
          'resolves', v_alert_key,
          'resolves_event_ids', to_jsonb(v_firing_ids),
          'event_id', v_event_id,
          'transaction_id', v_txn,
          'resolved_at', clock_timestamp()
        )
      );
    END IF;
  END IF;

  RETURN v_result;
END;
$function$;
