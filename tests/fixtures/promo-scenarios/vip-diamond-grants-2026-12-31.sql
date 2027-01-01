-- Production's own VIP Diamond grants, read December 31 2026. The World Hub repository installs them.
-- tests/purchased-diamond-spins-pay-unrestricted-chips.law.test.ts checks each body against its md5.
CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_award(
  p_user_id uuid,
  p_stripe_subscription_id text,
  p_stripe_invoice_id text,
  p_amount_paid_cents integer,
  p_paid_at timestamp with time zone
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.vip_signup_promo_awards%ROWTYPE;
  v_mint jsonb;
  v_chips jsonb;
  v_status text;
  v_err text;
  v_state text;
  v_has_profile boolean := false;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_signup_promo_award is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL
     OR COALESCE(p_stripe_subscription_id, '') !~ '^sub_[A-Za-z0-9]+$'
     OR COALESCE(p_stripe_invoice_id, '') !~ '^in_[A-Za-z0-9]+$'
     OR p_amount_paid_cents IS DISTINCT FROM 100
     OR p_paid_at IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_request');
  END IF;

  PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
  v_has_profile := FOUND;
  PERFORM public.fn_club_membership_lock(p_user_id);

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-paid-invoice:' || p_stripe_invoice_id, 0));
  IF EXISTS (SELECT 1 FROM public.financial_alerts f
              WHERE f.source = 'vip_promo_reversal'
                AND NOT f.resolved
                AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'payment_reversed');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.vip_subscriptions s WHERE s.user_id = p_user_id
     AND s.stripe_subscription_id = p_stripe_subscription_id AND s.tier = 'monthly' AND s.status = 'active') THEN
    RETURN jsonb_build_object('success', false, 'status', 'subscription_mismatch');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));
  IF NOT v_has_profile THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-signup-promo:' || p_user_id::text, 0));

  INSERT INTO public.vip_signup_promo_awards
    (user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at)
  VALUES (p_user_id, p_stripe_subscription_id, p_stripe_invoice_id, p_amount_paid_cents, p_paid_at)
  ON CONFLICT DO NOTHING;

  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_already_used');
  END IF;
  IF v_row.stripe_invoice_id <> p_stripe_invoice_id THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_qualified',
      'diamonds_status', v_row.diamonds_status, 'chips_status', v_row.chips_status);
  END IF;

  IF v_row.stripe_subscription_id IS DISTINCT FROM p_stripe_subscription_id
     OR v_row.amount_paid_cents IS DISTINCT FROM p_amount_paid_cents
     OR v_row.paid_at IS DISTINCT FROM p_paid_at OR v_row.reversed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_mismatch');
  END IF;

  IF v_row.diamonds_status <> 'granted' THEN
    BEGIN
      v_mint := public.fn_ca_mint('diamonds', 'player', p_user_id, 500,
        'VIP 1 USD first month signup: 500 Diamonds', 'vip-signup:' || p_user_id::text, 'promotional');
      v_status := CASE WHEN COALESCE((v_mint ->> 'ok')::boolean, false) THEN 'granted'
                       ELSE 'refused' END;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      v_mint := jsonb_build_object('ok', false, 'error', v_err, 'sqlstate', v_state);
      v_status := 'error';
    END;
    UPDATE public.vip_signup_promo_awards
       SET diamonds_status = v_status, diamonds_detail = v_mint, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END IF;

  IF v_status = 'granted' THEN
    UPDATE public.financial_alerts f
       SET resolved = true, resolved_at = clock_timestamp(), resolution = 'The 500 Diamonds were granted.'
     WHERE f.source = 'vip_signup_promo_diamonds' AND NOT f.resolved
       AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;
  ELSIF v_status IS NOT NULL
        AND COALESCE(v_mint ->> 'reason', '') <> 'diamond_issuance_frozen'
        AND NOT public.fn_platform_frozen()
        AND NOT EXISTS (
          SELECT 1 FROM public.financial_alerts f
           WHERE f.source = 'vip_signup_promo_diamonds'
             AND NOT f.resolved
             AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id
        ) THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('critical','vip_signup_promo_diamonds','A paid VIP signup did not receive 500 Diamonds.',
      jsonb_build_object('user_id',p_user_id,'stripe_invoice_id',p_stripe_invoice_id,'status',v_status));
  END IF;

  v_chips := public.fn_sp_vip_signup_promo_claim_chips(p_user_id);

  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id;
  IF v_row.diamonds_status <> 'granted'
     AND (COALESCE(v_row.diamonds_detail ->> 'reason', '') = 'diamond_issuance_frozen' OR public.fn_platform_frozen()) THEN
    RETURN jsonb_build_object(
      'success', false,
      'status', 'frozen',
      'diamonds_status', v_row.diamonds_status,
      'chips_status', v_row.chips_status,
      'diamonds', 0,
      'chips', 0
    );
  END IF;
  RETURN jsonb_build_object(
    'success', true,
    'status', 'qualified',
    'diamonds_status', v_row.diamonds_status,
    'chips_status', v_row.chips_status,
    'diamonds', CASE WHEN v_row.diamonds_status = 'granted' THEN 500 ELSE 0 END,
    'chips', CASE WHEN v_row.chips_status = 'granted'
                  THEN COALESCE(NULLIF(v_row.chips_detail ->> 'amount', '')::numeric, 25) ELSE 0 END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_sp_vip_renewal_promo_award(p_user_id uuid, p_stripe_subscription_id text, p_stripe_invoice_id text, p_amount_paid_cents integer, p_paid_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_amount constant numeric := 25;
  v_row public.vip_renewal_promo_awards%ROWTYPE;
  v_club uuid;
  v_club_name text;
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_month text;
  v_ref text;
  v_stipend jsonb;
  v_missing text;
  v_confirmed boolean := false;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_renewal_promo_award is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL
     OR COALESCE(p_stripe_subscription_id, '') !~ '^sub_[A-Za-z0-9]+$'
     OR COALESCE(p_stripe_invoice_id, '') !~ '^in_[A-Za-z0-9]+$'
     OR COALESCE(p_amount_paid_cents, 0) <= 0
     OR p_paid_at IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_request');
  END IF;

  PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;

  PERFORM pg_advisory_xact_lock(hashtextextended('vip-paid-invoice:' || p_stripe_invoice_id, 0));
  IF EXISTS (SELECT 1 FROM public.financial_alerts f
              WHERE f.source = 'vip_promo_reversal'
                AND NOT f.resolved
                AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'payment_reversed');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.vip_subscriptions s
     WHERE s.user_id = p_user_id AND s.stripe_subscription_id = p_stripe_subscription_id
       AND s.status = 'active' AND s.price_usd * 100 = p_amount_paid_cents
       AND ((s.tier = 'monthly' AND p_amount_paid_cents IN (1999, 2000))
         OR (s.tier = 'yearly' AND p_amount_paid_cents IN (19999, 20000))))
     -- A renewal already on record, with the Stripe charge that paid it, is owed
     -- whatever became of the subscription since: cancelled, lapsed or replaced.
     AND NOT EXISTS (
    SELECT 1 FROM public.vip_renewal_promo_awards a
      JOIN public.vip_paid_invoice_terms t ON t.stripe_invoice_id = a.stripe_invoice_id
       AND t.user_id = a.user_id AND t.stripe_subscription_id = a.stripe_subscription_id
       AND t.paid_at = a.paid_at AND t.kind = 'renewal' AND t.charge_id IS NOT NULL
     WHERE a.stripe_invoice_id = p_stripe_invoice_id AND a.user_id = p_user_id
       AND a.stripe_subscription_id = p_stripe_subscription_id
       AND a.amount_paid_cents = p_amount_paid_cents AND a.paid_at = p_paid_at
       AND a.reversed_at IS NULL) THEN
    RETURN jsonb_build_object('success', false, 'status', 'subscription_mismatch');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('vip-renewal-chips:' || p_stripe_invoice_id, 0));

  INSERT INTO public.vip_renewal_promo_awards
    (stripe_invoice_id, user_id, stripe_subscription_id, amount_paid_cents, paid_at, op_id)
  VALUES (p_stripe_invoice_id, p_user_id, p_stripe_subscription_id, p_amount_paid_cents, p_paid_at,
          md5('vip-renewal-chips:' || p_stripe_invoice_id)::uuid)
  ON CONFLICT (stripe_invoice_id) DO NOTHING;

  SELECT * INTO v_row FROM public.vip_renewal_promo_awards a
   WHERE a.stripe_invoice_id = p_stripe_invoice_id FOR UPDATE;
  IF v_row.user_id <> p_user_id OR v_row.stripe_subscription_id <> p_stripe_subscription_id THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_owner_mismatch');
  END IF;
  IF v_row.paid_at IS DISTINCT FROM p_paid_at OR v_row.amount_paid_cents IS DISTINCT FROM p_amount_paid_cents
     OR v_row.reversed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invoice_mismatch');
  END IF;
  IF v_row.status = 'awarded' AND v_row.diamonds = 500 THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_awarded', 'amount', v_row.chips,
                              'diamonds', v_row.diamonds, 'transaction_id', v_row.transaction_id);
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    v_err := 'frozen';
  ELSIF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    v_err := 'chip_dumping_disqualified';
  END IF;

  IF v_err IS DISTINCT FROM 'frozen' AND v_row.diamonds = 0 THEN
    v_month := to_char(p_paid_at AT TIME ZONE 'America/Chicago', 'YYYY-MM');
    v_ref := CASE WHEN p_amount_paid_cents IN (1999,2000)
      THEN 'vip_renewal_' || p_stripe_invoice_id
      ELSE 'vip_stipend_' || p_user_id::text || '_' || v_month END;
    BEGIN
      v_stipend := public.award_diamonds_v2(p_user_id, 'vip_stipend', v_ref, NULL,
        jsonb_build_object('source','vip_renewal','stripe_invoice_id',p_stripe_invoice_id,'month',v_month));
      IF COALESCE(v_stipend ->> 'reason', '') = 'diamond_issuance_frozen' THEN
        v_err := 'frozen';
      ELSIF NOT (SELECT count(*) = 1 AND count(*) FILTER (
           WHERE t.transaction_type = 'vip_stipend' AND t.amount = 500
             AND (p_amount_paid_cents IN (19999,20000)
                  OR t.metadata ->> 'stripe_invoice_id' = p_stripe_invoice_id)) = 1
         FROM public.diamond_transactions t
         WHERE t.user_id = p_user_id AND t.reference_id = v_ref) THEN
        RAISE EXCEPTION 'VIP stipend not verified: %', COALESCE(v_stipend ->> 'reason','unknown');
      ELSE
        UPDATE public.vip_renewal_promo_awards SET diamonds = 500, stipend_reference_id = v_ref
         WHERE stripe_invoice_id = p_stripe_invoice_id;
        v_row.diamonds := 500;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      v_err := 'stipend_error: ' || v_err;
    END;
  END IF;

  IF v_err IS NULL THEN
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY cm.joined_at DESC NULLS LAST, cm.created_at DESC NULLS LAST
     LIMIT 1;
    IF v_club IS NULL THEN
      v_err := 'no_union_club';
    END IF;
  END IF;

  IF v_err IS NULL THEN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
    LOOP
      v_try := v_try + 1;
      BEGIN
        v_payment := public.fn_promo_disburse(
          'union', v_union, 'player', p_user_id, v_amount,
          format('VIP Renewal - 25 promo chips from the Midway Union in %s', COALESCE(v_club_name, 'your club')),
          v_club, v_row.op_id);
        IF NOT COALESCE((v_payment ->> 'success')::boolean, false) THEN
          v_err := 'disburse_refused: ' || COALESCE(v_payment ->> 'error', 'unknown');
        END IF;
        EXIT;
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
        IF v_state = '55P03' AND v_try < 8 THEN
          PERFORM pg_sleep(0.15);
          v_err := NULL;
          CONTINUE;
        END IF;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
        v_err := 'disburse_error: ' || v_err;
        EXIT;
      END;
    END LOOP;
  END IF;

  IF v_err IS NOT NULL THEN
    UPDATE public.vip_renewal_promo_awards
       SET status = CASE WHEN v_err IN ('frozen', 'chip_dumping_disqualified', 'no_union_club')
                         THEN v_err ELSE 'failed' END,
           club_id = v_club, last_error = v_err, updated_at = clock_timestamp()
     WHERE stripe_invoice_id = p_stripe_invoice_id;
    -- The alert says what is still owed, and it ends: when the chips are paid
    -- (below), or when a person confirmed the dump that refused them. A refusal
    -- whose case is released is paid by the next daily retry.
    v_missing := CASE WHEN v_row.diamonds = 500 THEN 'its 25 promo chips (the 500 Diamonds were paid)'
                      ELSE 'its 500 Diamonds and 25 promo chips' END;
    IF v_err = 'chip_dumping_disqualified' THEN
      v_confirmed := EXISTS (
        SELECT 1 FROM public.ca_chip_dump_confirmations k
          JOIN public.ca_promo_integrity_cases c ON c.id = k.case_id
         WHERE c.source_user_id = p_user_id OR c.recipient_id = p_user_id);
    END IF;
    IF v_confirmed THEN
      UPDATE public.financial_alerts f
         SET resolved = true, resolved_at = clock_timestamp(),
             resolution = 'The chip dumping case was confirmed. The 25 promo chips stay refused.'
       WHERE f.source = 'vip_renewal_promo_chips' AND NOT f.resolved
         AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;
    ELSIF v_err <> 'frozen' THEN
      UPDATE public.financial_alerts f
         SET message = 'A paid VIP month did not receive ' || v_missing || '.',
             context = f.context || jsonb_build_object('status', v_err, 'diamonds', v_row.diamonds)
       WHERE f.source = 'vip_renewal_promo_chips' AND NOT f.resolved
         AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id
         AND f.context ->> 'status' IS DISTINCT FROM v_err;
      INSERT INTO public.financial_alerts (severity, source, message, context)
      SELECT 'critical', 'vip_renewal_promo_chips',
             'A paid VIP month did not receive ' || v_missing || '.',
             jsonb_build_object('user_id', p_user_id, 'stripe_invoice_id', p_stripe_invoice_id,
                                'status', v_err, 'diamonds', v_row.diamonds)
       WHERE NOT EXISTS (
         SELECT 1 FROM public.financial_alerts f
          WHERE f.source = 'vip_renewal_promo_chips' AND NOT f.resolved
            AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id);
    END IF;
    RETURN jsonb_build_object('success', false, 'status', v_err, 'amount', 0, 'diamonds', v_row.diamonds);
  END IF;

  UPDATE public.vip_renewal_promo_awards
     SET status = 'awarded', club_id = v_club,
         transaction_id = NULLIF(v_payment ->> 'transaction_id', '')::uuid,
         awarded_at = clock_timestamp(), last_error = NULL, updated_at = clock_timestamp()
   WHERE stripe_invoice_id = p_stripe_invoice_id;
  UPDATE public.financial_alerts f
     SET resolved = true, resolved_at = clock_timestamp(), resolution = 'The 25 promo chips were paid.'
   WHERE f.source = 'vip_renewal_promo_chips' AND NOT f.resolved
     AND f.context ->> 'stripe_invoice_id' = p_stripe_invoice_id;

  -- The daily job can pay after Stripe has stopped sending the event. With the
  -- charge on record this month is settled, so what its failure opened ends too.
  BEGIN
    IF EXISTS (SELECT 1 FROM public.vip_paid_invoice_terms t
                WHERE t.stripe_invoice_id = p_stripe_invoice_id AND t.user_id = p_user_id AND t.charge_id IS NOT NULL) THEN
      PERFORM smarter_private.vip_resolve_paid_invoice_alert(p_stripe_invoice_id);
      UPDATE public.stripe_webhook_events e
         SET processing_status = 'done', completed_at = clock_timestamp(), locked_at = NULL
       WHERE e.stripe_invoice_id = p_stripe_invoice_id
         AND e.processing_status IN ('failed', 'retrying', 'deferred');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
  END;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'vip_renewal_chips',
      format('25 VIP Promo Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      format('Thanks For Your VIP Payment. 25 Promo Chips From The Midway Union Are Ready In %s.', COALESCE(v_club_name, 'Your Club')),
      '/hub/club-arena',
      jsonb_build_object('amount', v_amount, 'club_id', v_club, 'club', v_club_name,
                         'op_id', v_row.op_id, 'stripe_invoice_id', p_stripe_invoice_id));
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
  END;

  RETURN jsonb_build_object(
    'success', true, 'diamonds', v_row.diamonds,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_awarded' ELSE 'awarded' END,
    'amount', v_amount, 'club_id', v_club, 'club', v_club_name,
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid, 'op_id', v_row.op_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.grant_lifetime_vip_monthly_diamonds(
  p_user_id uuid,
  p_grant_month date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_lot public.lifetime_vip_diamond_lots%ROWTYPE;
  v_now timestamptz := now();
  v_current_month date := date_trunc(
    'month', v_now AT TIME ZONE 'America/Chicago'
  )::date;
  v_op_id text;
  v_mint jsonb;
  v_tx uuid;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RETURN jsonb_build_object('success', false, 'error', 'service_role_required');
  END IF;
  IF p_user_id IS NULL
     OR p_grant_month IS NULL
     OR p_grant_month <> date_trunc('month', p_grant_month::timestamp)::date
     OR p_grant_month <> v_current_month THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_grant_month');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('lifetime-vip-monthly:' || p_user_id::text || ':' || p_grant_month::text, 0)
  );
  SELECT * INTO v_lot
    FROM public.lifetime_vip_diamond_lots
   WHERE user_id = p_user_id
     AND grant_month = p_grant_month;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'duplicate', true,
      'lot_id', v_lot.id,
      'amount', v_lot.granted_amount,
      'remaining', v_lot.remaining_amount,
      'expires_at', v_lot.expires_at
    );
  END IF;

  SELECT * INTO v_profile
    FROM public.profiles
   WHERE id = p_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;
  -- OWNER RULING 2026-12-22, a listed exception to CLAUDE.md 10.5: the monthly lifetime grant stops
  -- for horses and continues unchanged for every other lifetime member. Lots already granted stay.
  IF COALESCE(v_profile.is_horse, false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_eligible', 'reason', 'lifetime_grant_stopped_for_horses');
  END IF;
  IF COALESCE(v_profile.is_vip, false) IS NOT TRUE
     OR v_profile.vip_tier IS DISTINCT FROM 'lifetime'
     OR v_profile.lifetime_vip_since IS NULL
     OR v_profile.lifetime_vip_since >
       (p_grant_month::timestamp AT TIME ZONE 'America/Chicago') THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_eligible');
  END IF;

  v_op_id := 'lifetime-vip-monthly:' || p_user_id::text || ':' || to_char(p_grant_month, 'YYYY-MM');
  INSERT INTO public.lifetime_vip_diamond_lots(user_id, grant_month, mint_op_id)
  VALUES (p_user_id, p_grant_month, v_op_id)
  RETURNING * INTO v_lot;

  v_mint := public.fn_ca_mint(
    'diamonds', 'player', p_user_id, 2000,
    'Lifetime VIP Monthly Diamond Benefit', v_op_id, 'promotional'
  );
  IF COALESCE((v_mint ->> 'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Lifetime VIP monthly Diamond mint refused: %',
      COALESCE(v_mint ->> 'reason', 'unknown_error');
  END IF;

  SELECT id INTO v_tx
    FROM public.diamond_transactions
   WHERE user_id = p_user_id
     AND reference_id = v_op_id
   LIMIT 1;
  IF v_tx IS NULL THEN
    RAISE EXCEPTION 'Lifetime VIP monthly Diamond mint has no journal receipt';
  END IF;

  UPDATE public.lifetime_vip_diamond_lots
     SET status = 'active',
         issued_at = v_now,
         expires_at = ((v_now AT TIME ZONE 'UTC') + interval '90 days') AT TIME ZONE 'UTC',
         mint_transaction_id = v_tx,
         updated_at = v_now
   WHERE id = v_lot.id
   RETURNING * INTO v_lot;

  RETURN jsonb_build_object(
    'success', true,
    'duplicate', false,
    'lot_id', v_lot.id,
    'amount', 2000,
    'remaining', 2000,
    'expires_at', v_lot.expires_at,
    'balance_after', v_mint -> 'balance_after'
  );
END;
$function$;
