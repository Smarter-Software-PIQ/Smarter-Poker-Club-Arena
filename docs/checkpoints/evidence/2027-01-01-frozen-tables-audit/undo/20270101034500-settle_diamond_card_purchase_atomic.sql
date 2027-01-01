CREATE OR REPLACE FUNCTION public.settle_diamond_card_purchase_atomic(p_purchase_id uuid, p_session_id text, p_payment_intent_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre_user uuid;
  v_purchase public.diamond_purchases%ROWTYPE;
  v_credit jsonb;
  v_redemption jsonb;
  v_intent jsonb;
  v_total integer;
  v_new_balance integer;
  v_kind text;
  v_pack jsonb;
  v_refuse text;
  v_state text;
BEGIN
  SELECT dp.user_id INTO v_pre_user
    FROM public.diamond_purchases dp
   WHERE dp.id = p_purchase_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;

  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR NO KEY UPDATE;
  END IF;

  SELECT * INTO v_purchase FROM public.diamond_purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;

  IF v_purchase.status = 'completed' THEN
    IF v_purchase.stripe_checkout_session_id IS DISTINCT FROM p_session_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('diamond:' || v_purchase.id::text);
    IF p_session_id IS NOT NULL THEN
      PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
    END IF;
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'purchase_id', v_purchase.id,
      'redemption_status', v_purchase.metadata ->> 'redemption_status');
  END IF;

  IF v_purchase.status = 'refunded'
     AND COALESCE((v_purchase.metadata ->> 'refund_before_settlement')::boolean, false) THEN
    IF v_purchase.stripe_checkout_session_id IS NOT NULL
       AND v_purchase.stripe_checkout_session_id IS DISTINCT FROM p_session_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    IF v_purchase.stripe_payment_intent_id IS NOT NULL
       AND v_purchase.stripe_payment_intent_id IS DISTINCT FROM p_payment_intent_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_conflict');
    END IF;
    UPDATE public.diamond_purchases
       SET stripe_checkout_session_id = COALESCE(stripe_checkout_session_id, p_session_id),
           stripe_payment_intent_id = COALESCE(stripe_payment_intent_id, p_payment_intent_id),
           metadata = COALESCE(metadata, '{}'::jsonb)
             || jsonb_build_object('terminal_settlement_acknowledged_at', now()),
           updated_at = now()
     WHERE id = v_purchase.id;
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('diamond:' || v_purchase.id::text);
    IF p_session_id IS NOT NULL THEN
      PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
    END IF;
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'terminal_refund', true,
      'purchase_id', v_purchase.id, 'redemption_status', 'not_requested');
  END IF;
  IF v_purchase.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_pending');
  END IF;

  v_total := COALESCE(v_purchase.diamonds_amount, 0) + COALESCE(v_purchase.bonus_diamonds, 0);

  BEGIN
    IF p_session_id IS NOT NULL AND left(p_session_id, 8) = 'cs_test_' THEN
      PERFORM public.fn_ca_diamond_incident(
        'DR7:test_mode_session_settled', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'session_id', p_session_id,
          'package_name', v_purchase.package_name, 'price_usd', v_purchase.price_usd,
          'note', 'Stripe test-mode session credited real diamonds. Log-only by Dan risk rule 12.'));
      IF public.fn_ca_diamond_rule_mode('DR7:test_mode_session_settled') = 'refuse' THEN
        v_refuse := 'DR20:test_mode_session';
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
  END;

  -- PACK BONUS (2026-12-23). One place prices a purchase: smarter_private.diamond_pack_decide. The
  -- profile lock taken above makes "first purchase" true for one settlement only.
  v_pack := smarter_private.diamond_pack_decide(v_purchase.id, false);
  IF v_pack ->> 'mismatch' IS NULL THEN
    v_purchase.bonus_diamonds := (v_pack ->> 'bonus')::integer;
    v_total := COALESCE(v_purchase.diamonds_amount, 0) + v_purchase.bonus_diamonds;
  ELSE
    BEGIN
      IF public.fn_ca_diamond_rule_mode('DR8:purchase_price_disagrees_with_package') = 'refuse' THEN
        v_refuse := COALESCE(v_refuse, 'DR8:purchase_price_disagrees_with_package');
      END IF;
      PERFORM public.fn_ca_diamond_incident(
        'DR8:purchase_price_disagrees_with_package', 'warning', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'reason', v_pack ->> 'mismatch',
          'package_name', v_purchase.package_name,
          'row', jsonb_build_object('diamonds', v_purchase.diamonds_amount,
            'bonus', v_purchase.bonus_diamonds, 'price_usd', v_purchase.price_usd),
          'package', v_pack -> 'package'));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END IF;

  IF v_refuse IS NOT NULL THEN
    UPDATE public.diamond_purchases
       SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
             'settlement_refused_at', now(), 'settlement_refused_by', v_refuse,
             'settlement_refused_session', p_session_id,
             'settlement_refused_payment_intent', p_payment_intent_id),
           updated_at = now()
     WHERE id = v_purchase.id;
    RETURN jsonb_build_object('success', false, 'error', 'settlement_refused', 'refused_by', v_refuse,
      'purchase_id', v_purchase.id, 'diamonds', v_total);
  END IF;

  IF v_pack ->> 'kind' = 'first_purchase' THEN
    INSERT INTO smarter_private.diamond_first_pack_doubles (user_id, purchase_id, bonus)
    VALUES (v_purchase.user_id, v_purchase.id, v_purchase.bonus_diamonds);
  END IF;

  v_credit := public.add_diamonds_to_balance(v_purchase.user_id, v_total, 'purchase',
    'Purchased ' || COALESCE(v_purchase.package_name, 'Diamond package') || ' (' || v_total || ' diamonds)',
    v_purchase.id::text);
  IF COALESCE((v_credit ->> 'success')::boolean, false) IS NOT TRUE
     AND COALESCE((v_credit ->> 'duplicate')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'diamond_credit_failed:%', COALESCE(v_credit ->> 'error', 'unknown');
  END IF;

  -- DR9: propagate transient concurrency/cancellation SQLSTATEs so the outer
  -- transaction retries atomically instead of committing without a sub-ledger lot row.
  BEGIN
    INSERT INTO public.diamond_purchase_lots (user_id, purchase_id, issued, settled_at)
    VALUES (v_purchase.user_id, v_purchase.id, v_total, now())
    ON CONFLICT (purchase_id) DO NOTHING;

    UPDATE public.diamond_transactions
       SET counterparty = 'purchase_clearing', issuance_class = 'purchased'
     WHERE reference_id = v_purchase.id::text
       AND user_id = v_purchase.user_id
       AND counterparty IS NULL;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    BEGIN
      PERFORM public.fn_ca_diamond_incident(
        'DR9:purchase_lot_write_failed', 'critical', v_purchase.user_id, v_total,
        'settle_diamond_card_purchase_atomic',
        jsonb_build_object('purchase_id', v_purchase.id, 'sqlstate', v_state, 'message', SQLERRM));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
  END;

  v_intent := COALESCE(v_purchase.metadata -> 'redemption_intent', '{}'::jsonb);
  v_kind := v_intent ->> 'kind';
  IF v_kind = 'club_shop' THEN
    v_redemption := public.fn_purchase_club_shop_item_diamonds(
      (v_intent ->> 'club_id')::uuid, v_purchase.user_id, (v_intent ->> 'item_id')::uuid,
      'card-redemption:' || v_purchase.id::text);
  ELSIF v_kind = 'vip_daily' THEN
    v_redemption := public.purchase_vip_with_diamonds_atomic_v2(
      v_purchase.user_id, 150, 1, 'daily', 'card-redemption:' || v_purchase.id::text,
      'VIP Daily Pass (Card Funded)');
  ELSE
    v_redemption := jsonb_build_object('success', true, 'skipped', true);
  END IF;

  -- FIRST PURCHASE REWARD (2026-12-23). A lifetime catalog grant, so a second purchase is answered
  -- already_claimed. A purchase always settles: only a retryable error is passed on.
  BEGIN
    PERFORM public.award_diamonds_v2(v_purchase.user_id, 'first_purchase',
      'first_purchase:' || v_purchase.user_id::text, v_purchase.id::text,
      jsonb_build_object('_source', 'settle_diamond_card_purchase_atomic'));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    RAISE WARNING 'first purchase reward not paid for purchase %: %', v_purchase.id, SQLERRM;
  END;

  SELECT COALESCE(diamonds, 0) INTO v_new_balance FROM public.profiles WHERE id = v_purchase.user_id;
  UPDATE public.diamond_purchases
     SET status = 'completed', stripe_checkout_session_id = p_session_id,
         bonus_diamonds = v_purchase.bonus_diamonds,
         stripe_payment_intent_id = p_payment_intent_id, completed_at = now(),
         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'pack_bonus', v_pack,
           'redemption_status', CASE WHEN v_kind IS NULL THEN 'not_requested'
             WHEN COALESCE((v_redemption ->> 'success')::boolean, false) THEN 'completed'
             ELSE 'needs_review' END,
           'redemption_error', CASE WHEN COALESCE((v_redemption ->> 'success')::boolean, false)
             THEN NULL ELSE v_redemption ->> 'error' END,
           'redemption_result', v_redemption, 'settled_at', now())
   WHERE id = v_purchase.id;

  PERFORM smarter_private.resolve_paid_stripe_checkout_alert('diamond:' || v_purchase.id::text);
  IF p_session_id IS NOT NULL THEN
    PERFORM smarter_private.resolve_paid_stripe_checkout_alert('session:' || p_session_id);
  END IF;

  RETURN jsonb_build_object('success', true, 'duplicate', false, 'purchase_id', v_purchase.id,
    'new_balance', v_new_balance,
    'redemption_status', CASE WHEN v_kind IS NULL THEN 'not_requested'
      WHEN COALESCE((v_redemption ->> 'success')::boolean, false) THEN 'completed'
      ELSE 'needs_review' END,
    'redemption', v_redemption);
END;
$function$;
