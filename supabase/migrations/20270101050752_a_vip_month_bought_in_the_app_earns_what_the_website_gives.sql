-- A VIP MONTH BOUGHT IN THE APP EARNS WHAT THE WEBSITE GIVES (2026-12-31).
--
-- WHAT WAS WRONG. Every place that sells VIP promises 500 Diamonds and 25 promo chips with the
-- $1 first month and with each $20 month after it. A card payment settles through
-- fn_sp_vip_signup_promo_award and fn_sp_vip_renewal_promo_award, which give them. A store payment
-- settles through fn_iap_settle_event, which gave the membership and stopped there. Nobody has
-- bought VIP in the app (iap_events is empty, the app does not sell it), so nobody is owed.
--
-- WHY. The two award functions accept only Stripe's ids (sub_, in_) and ask vip_subscriptions for
-- the paid month. A store month is called iap:<transaction>, so no store payment could ever reach
-- them.
--
-- THE CHANGE. The SAME award functions now accept a store month, and ask one reader whether it was
-- paid: smarter_private.iap_vip_paid_month, from the store's own event. So the awards are the same
-- restricted ones, from the same issuers, once per account for the first month and once per
-- transaction for a renewal, whichever door was used. The daily renewal retry, the chips that wait
-- for a club, the member's monthly cosmetic and the refund hold all read the same rows and now
-- cover the app with no second copy of any rule.
--
--   * A month counts only from a production INITIAL_PURCHASE or RENEWAL with money in it. A trial,
--     a sandbox purchase, a plan change and an un-cancel earn nothing. A paid month that matches no
--     rule is filed as IAP:vip_month_not_awarded, never dropped.
--   * The membership is kept if an award cannot be given; the event then stays open and RevenueCat
--     sends it again.
--   * A store refund holds the awards exactly as a refunded card payment does, also when it arrives
--     before its purchase. If the store takes the refund back (REFUND_REVERSED), the hold ends.
--   * An event sent again redoes only its award: the membership is written once and never put back.
--   * A subscription the store moves to another account moves with it, and its months pay once.
--   * A second paid month on one Chicago day waits for the daily retry (the stipend is once a day).
--   * A store payment proves itself only against a store subscription, never a card one.
--   * Google Play names a product <product>:<base plan>. Only the product part is looked up.
--
-- NOT CHANGED. No VIP product is added to iap_products and no sales switch is touched: a store VIP
-- event is still answered unknown_product. No balance, membership or award moves here. No Diamond
-- lot function is read or written.
--
-- @replaces-md5: public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)=56469cca701e5c830d08a5db2889e1b2
-- @replaces-md5: public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)=03f07683a35584dd60a7188562702a14
-- @replaces-md5: public.fn_sp_vip_promo_payment_reversed(text,text,text,text)=208b6c040885a1b6e2d88054d0813af8
-- @replaces-md5: smarter_private.vip_bind_paid_invoice_term()=6f771b5c16ff0e6c4a5dbad11dc9d8c4
-- @replaces-md5: public.fn_iap_settle_event(jsonb)=9cad271a4730cb9924c9e2be31f2e4da
-- @live-proof: (SELECT to_regprocedure('smarter_private.iap_vip_paid_month(uuid,text,text)') IS NOT NULL AND md5(pg_get_functiondef('public.fn_iap_settle_event(jsonb)'::regprocedure)) = 'c319756280247e92ae5bfc42f89c6331' AND NOT EXISTS (SELECT 1 FROM public.iap_products WHERE kind = 'vip'))
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.vip_signup_promo_awards
  DROP CONSTRAINT vip_signup_promo_awards_stripe_invoice_id_check,
  DROP CONSTRAINT vip_signup_promo_awards_stripe_subscription_id_check,
  ADD CONSTRAINT vip_signup_promo_awards_stripe_invoice_id_check
    CHECK (stripe_invoice_id ~ '^(in_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$') NOT VALID,
  ADD CONSTRAINT vip_signup_promo_awards_stripe_subscription_id_check
    CHECK (stripe_subscription_id ~ '^(sub_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$') NOT VALID;
ALTER TABLE public.vip_renewal_promo_awards
  DROP CONSTRAINT vip_renewal_promo_awards_stripe_invoice_id_check,
  DROP CONSTRAINT vip_renewal_promo_awards_stripe_subscription_id_check,
  ADD CONSTRAINT vip_renewal_promo_awards_stripe_invoice_id_check
    CHECK (stripe_invoice_id ~ '^(in_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$') NOT VALID,
  ADD CONSTRAINT vip_renewal_promo_awards_stripe_subscription_id_check
    CHECK (stripe_subscription_id ~ '^(sub_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$') NOT VALID;
ALTER TABLE public.vip_signup_promo_awards VALIDATE CONSTRAINT vip_signup_promo_awards_stripe_invoice_id_check;
ALTER TABLE public.vip_signup_promo_awards VALIDATE CONSTRAINT vip_signup_promo_awards_stripe_subscription_id_check;
ALTER TABLE public.vip_renewal_promo_awards VALIDATE CONSTRAINT vip_renewal_promo_awards_stripe_invoice_id_check;
ALTER TABLE public.vip_renewal_promo_awards VALIDATE CONSTRAINT vip_renewal_promo_awards_stripe_subscription_id_check;

-- A store payment whose money went back. Stores may send the refund before the purchase, so this is
-- asked of the stored events, by transaction, whoever the event named. A later REFUND_REVERSED ends it.
CREATE FUNCTION smarter_private.iap_vip_refunded(p_payment_id text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.iap_events r
     WHERE p_payment_id LIKE 'iap:%' AND r.transaction_id = substr(p_payment_id, 5)
       AND r.environment = 'PRODUCTION' AND r.event_type = 'CANCELLATION'
       AND upper(r.raw ->> 'cancel_reason') = 'CUSTOMER_SUPPORT'
       AND NOT EXISTS (
         SELECT 1 FROM public.iap_events b
          WHERE b.transaction_id = r.transaction_id AND b.environment = 'PRODUCTION'
            AND b.event_type = 'REFUND_REVERSED' AND b.received_at >= r.received_at));
$function$;
REVOKE ALL ON FUNCTION smarter_private.iap_vip_refunded(text) FROM PUBLIC, anon, authenticated, service_role;

-- THE ONE READER OF A PAID STORE MONTH. What was paid is decided by the kind of period the store
-- sold, not by the price it reports: a store charges in the buyer's own currency and tier, so the
-- dollar figure is never exactly 1 or 20. The catalog's own amounts are what the awards record.
CREATE FUNCTION smarter_private.iap_vip_paid_month(p_user_id uuid, p_subscription_id text, p_payment_id text)
RETURNS TABLE (kind text, amount_cents integer, period_start timestamptz, period_end timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
  WITH paid AS (
    SELECT e.received_at, upper(e.raw ->> 'period_type') AS period,
           COALESCE(to_timestamp(NULLIF(substring(e.raw ->> 'purchased_at_ms' FROM '^[0-9]+$'), '')::bigint / 1000.0),
                    e.received_at) AS starts,
           to_timestamp(NULLIF(substring(e.raw ->> 'expiration_at_ms' FROM '^[0-9]+$'), '')::bigint / 1000.0) AS ends
      FROM public.iap_events e
     WHERE e.app_user_id = p_user_id
       AND 'iap:' || e.original_transaction_id = p_subscription_id
       AND 'iap:' || e.transaction_id = p_payment_id
       AND e.environment = 'PRODUCTION'
       AND e.event_type IN ('INITIAL_PURCHASE', 'RENEWAL')
       AND e.product_id = 'poker.smarter.clubarena.vip.monthly'
       -- Free is a price of 0 and a refund is a price below it. An unknown price is not free.
       AND COALESCE(e.raw ->> 'price', '1') ~ '^[0-9]*[.]?[0-9]*[1-9]'
       AND NOT smarter_private.iap_vip_refunded(p_payment_id)
  )
  SELECT CASE paid.period WHEN 'INTRO' THEN 'signup' ELSE 'renewal' END,
         CASE paid.period WHEN 'INTRO' THEN 100 ELSE 2000 END,
         paid.starts, COALESCE(paid.ends, paid.starts + interval '1 month')
    FROM paid
   WHERE paid.period IN ('INTRO', 'NORMAL')
   ORDER BY paid.received_at
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION smarter_private.iap_vip_paid_month(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Gives one store month its awards, and says whether the payment is settled. A reason that ends by
-- itself (a break, a fund that is short, no club yet) is recorded by the award functions and asked
-- again by the doors that already ask for a card payment.
CREATE FUNCTION smarter_private.iap_vip_month_award(p_user_id uuid, p_subscription_id text, p_payment_id text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_month record;
  v_award jsonb;
  v_state text;
  v_error text;
BEGIN
  IF smarter_private.iap_vip_refunded(p_payment_id) THEN
    RETURN jsonb_build_object('settled', true, 'status', 'payment_reversed');
  END IF;
  SELECT * INTO v_month FROM smarter_private.iap_vip_paid_month(p_user_id, p_subscription_id, p_payment_id);
  IF NOT FOUND THEN
    RETURN jsonb_build_object('settled', true, 'status', 'not_a_paid_month');
  END IF;
  BEGIN
    IF v_month.kind = 'signup' THEN
      v_award := public.fn_sp_vip_signup_promo_award(
        p_user_id, p_subscription_id, p_payment_id, v_month.amount_cents, v_month.period_start);
    ELSE
      v_award := public.fn_sp_vip_renewal_promo_award(
        p_user_id, p_subscription_id, p_payment_id, v_month.amount_cents, v_month.period_start);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_error = MESSAGE_TEXT;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    v_award := jsonb_build_object('status', 'error', 'sqlstate', v_state, 'error', v_error);
  END;
  RETURN v_award || jsonb_build_object('kind', v_month.kind, 'settled',
    -- Held, already given, given to the account that had this payment first, or owed to the daily retry.
    COALESCE(v_award ->> 'status' IN ('payment_reversed', 'already_qualified', 'invoice_already_used',
      'invoice_owner_mismatch', 'daily_limit'), false)
    OR COALESCE(CASE WHEN v_month.kind = 'signup'
      THEN v_award ->> 'status' = 'qualified' AND v_award ->> 'diamonds_status' = 'granted'
           AND v_award ->> 'chips_status' <> 'frozen'
      -- A renewal on record with its Diamonds paid keeps its own alert and its daily retry.
      ELSE (v_award ->> 'diamonds')::integer = 500 AND v_award ->> 'status' <> 'frozen' END, false));
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.iap_vip_month_award(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

DO $patch$
DECLARE
  edit record;
  v_body text;
BEGIN
  FOR edit IN
    SELECT * FROM (VALUES
      -- 1. The first month.
      (1, 'public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)', 'pre 56469cca701e5c830d08a5db2889e1b2',
       $o$'^sub_[A-Za-z0-9]+$'$o$, $n$'^(sub_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$'$n$),
      (2, 'public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)', NULL,
       $o$'^in_[A-Za-z0-9]+$'$o$, $n$'^(in_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$'
     OR (p_stripe_subscription_id LIKE 'iap:%') <> (p_stripe_invoice_id LIKE 'iap:%')$n$),
      (3, 'public.fn_sp_vip_signup_promo_award(uuid,text,text,integer,timestamptz)', 'post 248f3096a10fa5b719d8b248bd2f3436',
       $o$  IF NOT EXISTS (SELECT 1 FROM public.vip_subscriptions s WHERE s.user_id = p_user_id
     AND s.stripe_subscription_id = p_stripe_subscription_id AND s.tier = 'monthly' AND s.status = 'active') THEN$o$,
       $n$  -- A store month is proved by the store's own event (smarter_private.iap_vip_paid_month).
  IF NOT (CASE WHEN p_stripe_invoice_id LIKE 'iap:%' THEN EXISTS (
       SELECT 1 FROM smarter_private.iap_vip_paid_month(p_user_id, p_stripe_subscription_id, p_stripe_invoice_id) m
        WHERE m.kind = 'signup' AND m.period_start = p_paid_at)
     ELSE EXISTS (SELECT 1 FROM public.vip_subscriptions s WHERE s.user_id = p_user_id
     AND s.stripe_subscription_id = p_stripe_subscription_id AND s.tier = 'monthly' AND s.status = 'active') END) THEN$n$),
      -- 2. Every month after it.
      (4, 'public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)', 'pre 03f07683a35584dd60a7188562702a14',
       $o$'^sub_[A-Za-z0-9]+$'$o$, $n$'^(sub_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$'$n$),
      (5, 'public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)', NULL,
       $o$'^in_[A-Za-z0-9]+$'$o$, $n$'^(in_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$'
     OR (p_stripe_subscription_id LIKE 'iap:%') <> (p_stripe_invoice_id LIKE 'iap:%')$n$),
      (6, 'public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)', NULL,
       $o$  IF NOT EXISTS (
    SELECT 1 FROM public.vip_subscriptions s
     WHERE s.user_id = p_user_id AND s.stripe_subscription_id = p_stripe_subscription_id$o$,
       $n$  -- A store month is proved by the store's own event (smarter_private.iap_vip_paid_month).
  IF NOT EXISTS (
    SELECT 1 FROM smarter_private.iap_vip_paid_month(p_user_id, p_stripe_subscription_id, p_stripe_invoice_id) m
     WHERE m.kind = 'renewal' AND m.period_start = p_paid_at AND m.amount_cents = p_amount_paid_cents)
     AND NOT EXISTS (
    SELECT 1 FROM public.vip_subscriptions s
     WHERE p_stripe_invoice_id NOT LIKE 'iap:%'
       AND s.user_id = p_user_id AND s.stripe_subscription_id = p_stripe_subscription_id$n$),
      -- The VIP stipend is paid once per Chicago day. A second store month on the same day is owed, not
      -- lost: it stays on record as unpaid and the daily retry pays it, so nobody is alarmed.
      (6.1, 'public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)', NULL,
       $o$      IF COALESCE(v_stipend ->> 'reason', '') = 'diamond_issuance_frozen' THEN
        v_err := 'frozen';$o$,
       $n$      IF COALESCE(v_stipend ->> 'reason', '') = 'diamond_issuance_frozen' THEN
        v_err := 'frozen';
      ELSIF p_stripe_invoice_id LIKE 'iap:%' AND v_stipend ->> 'reason' = 'action_limit' THEN
        v_err := 'daily_limit';$n$),
      (6.2, 'public.fn_sp_vip_renewal_promo_award(uuid,text,text,integer,timestamptz)', 'post 2f327b57949b49d79dddf9b76d82b6af',
       $o$    ELSIF v_err <> 'frozen' THEN$o$, $n$    ELSIF v_err NOT IN ('frozen', 'daily_limit') THEN$n$),
      -- 3. The paid month on record, for the retry, the cosmetic and the member's history.
      (7, 'smarter_private.vip_bind_paid_invoice_term()', 'pre 6f771b5c16ff0e6c4a5dbad11dc9d8c4',
       $o$  SELECT * INTO STRICT v_sub FROM public.vip_subscriptions s
   WHERE s.stripe_subscription_id = NEW.stripe_subscription_id
     AND s.user_id = NEW.user_id AND s.status = 'active' FOR SHARE;$o$,
       $n$  IF NEW.stripe_invoice_id LIKE 'iap:%' THEN
    SELECT m.period_start, m.period_end INTO STRICT v_sub.current_period_start, v_sub.current_period_end
      FROM smarter_private.iap_vip_paid_month(NEW.user_id, NEW.stripe_subscription_id, NEW.stripe_invoice_id) m;
  ELSE
  SELECT * INTO STRICT v_sub FROM public.vip_subscriptions s
   WHERE s.stripe_subscription_id = NEW.stripe_subscription_id
     AND s.user_id = NEW.user_id AND s.status = 'active' FOR SHARE;
  END IF;$n$),
      (8, 'smarter_private.vip_bind_paid_invoice_term()', 'post 7c1ed6e1ece9961a8777549631c16928', NULL, NULL),
      -- 4. A refunded store month holds its awards.
      (9, 'public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', 'pre 208b6c040885a1b6e2d88054d0813af8',
       $o$'^in_[A-Za-z0-9]+$'$o$, $n$'^(in_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$'$n$),
      (10, 'public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', NULL,
       $o$'^sub_[A-Za-z0-9]+$'$o$, $n$'^(sub_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$'$n$),
      (11, 'public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', NULL,
       $o$'^(ch|py)_[A-Za-z0-9]+$'$o$, $n$'^((ch|py)_[A-Za-z0-9]+|iap:[A-Za-z0-9._-]+)$'
     OR (p_stripe_invoice_id LIKE 'iap:%') <> (p_stripe_subscription_id LIKE 'iap:%')
     OR (p_stripe_invoice_id LIKE 'iap:%') <> (p_charge_id LIKE 'iap:%')
     OR (p_event = 'store.refund_reversed' AND p_stripe_invoice_id NOT LIKE 'iap:%')$n$),
      -- A card refund never comes back. A store's can (REFUND_REVERSED), and then nothing is held.
      (11.1, 'public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', NULL,
       $o$       'charge.dispute.funds_reinstated'
     ) THEN$o$,
       $n$       'charge.dispute.funds_reinstated',
       'store.refund_reversed'
     ) THEN$n$),
      (11.2, 'public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', NULL,
       $o$  IF p_event IN ('charge.dispute.closed:won', 'charge.dispute.funds_reinstated') THEN$o$,
       $n$  IF p_event IN ('charge.dispute.closed:won', 'charge.dispute.funds_reinstated', 'store.refund_reversed') THEN$n$),
      (11.3, 'public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', NULL,
       $o$    IF NOT v_refunded AND (NOT v_withdrawn OR v_reinstated) THEN$o$,
       $n$    IF p_event = 'store.refund_reversed' OR (NOT v_refunded AND (NOT v_withdrawn OR v_reinstated)) THEN$n$),
      (11.4, 'public.fn_sp_vip_promo_payment_reversed(text,text,text,text)', 'post e350bbb71bbed76bc2be53a4016d0f14',
       $o$             resolution = 'Stripe dispute won and no money is missing: nothing was refunded, and any withdrawn funds were returned.'$o$,
       $n$             resolution = CASE WHEN p_event = 'store.refund_reversed' THEN 'The store took its refund back, so the payment stands.'
               ELSE 'Stripe dispute won and no money is missing: nothing was refunded, and any withdrawn funds were returned.' END$n$),
      -- 5. The store settlement.
      (12, 'public.fn_iap_settle_event(jsonb)', 'pre 9cad271a4730cb9924c9e2be31f2e4da',
       $o$  v_product_id text := p_event ->> 'product_id';$o$,
       $n$  -- Google Play sends <product>:<base plan>; the whole id stays in iap_events.raw.
  v_product_id text := split_part(p_event ->> 'product_id', ':', 1);
  v_award      jsonb;
  v_keep       boolean := false;
  v_moved_from uuid;$n$),
      -- MEMBERSHIP IS WRITTEN ONCE PER EVENT. An event sent again for its award, or one that arrives after
      -- a later event of the same subscription, must not put the membership back to what it was.
      (12.1, 'public.fn_iap_settle_event(jsonb)', NULL,
       $o$      IF v_profile.vip_tier = 'lifetime' THEN
        v_effective_tier := 'lifetime';$o$,
       $n$      v_keep := COALESCE(v_evt.result ->> 'membership_applied' = 'true', false) OR EXISTS (
        SELECT 1 FROM public.vip_subscriptions s
         WHERE s.stripe_subscription_id = 'iap:' || v_orig_txn
           AND (s.current_period_end > v_expires
             OR (s.user_id = v_user_id AND s.current_period_end = v_expires AND s.status = 'canceled')));
      IF v_keep THEN
        v_effective_tier := COALESCE(v_evt.result ->> 'tier', v_profile.vip_tier, v_tier);
      ELSIF v_profile.vip_tier = 'lifetime' THEN
        v_effective_tier := 'lifetime';$n$),
      (12.2, 'public.fn_iap_settle_event(jsonb)', NULL,
       $o$      IF v_has_active_stripe_sub THEN
        BEGIN$o$,
       $n$      IF v_keep THEN
        NULL;
      ELSIF v_has_active_stripe_sub THEN
        BEGIN$n$),
      (12.3, 'public.fn_iap_settle_event(jsonb)', NULL,
       $o$      ELSE
        INSERT INTO public.vip_subscriptions (user_id,$o$,
       $n$      ELSE
        -- The store moved this subscription to another account. One account holds it: the last one the
        -- store named. The account that had it keeps the VIP time it paid for, and is not renewed.
        UPDATE public.vip_subscriptions s
           SET stripe_subscription_id = NULL, status = 'canceled', canceled_at = COALESCE(s.canceled_at, now()),
               cancel_reason = 'store_subscription_moved', updated_at = now()
         WHERE s.stripe_subscription_id = 'iap:' || v_orig_txn AND s.user_id <> v_user_id
        RETURNING s.user_id INTO v_moved_from;
        INSERT INTO public.vip_subscriptions (user_id,$n$),
      (13, 'public.fn_iap_settle_event(jsonb)', NULL,
       $o$      v_result := jsonb_build_object(
        'success', true,
        'kind', 'vip',
        'tier', v_effective_tier,
        'expires_at', v_expires,
        'stripe_subscription_preserved', v_has_active_stripe_sub
      );$o$,
       $n$      -- THE SAME AWARDS AS THE WEBSITE (2026-12-31): 500 Diamonds and 25 promo chips with the
      -- first month and with each month after it, through the website's own award functions.
      v_award := smarter_private.iap_vip_month_award(v_user_id, 'iap:' || v_orig_txn, 'iap:' || v_txn);
      IF v_award ->> 'status' = 'not_a_paid_month' AND v_env = 'PRODUCTION'
         AND v_type IN ('INITIAL_PURCHASE', 'RENEWAL', 'NON_RENEWING_PURCHASE') AND v_price > 0 THEN
        PERFORM public.fn_ca_diamond_incident('IAP:vip_month_not_awarded', 'critical', v_user_id, v_price,
          'fn_iap_settle_event', jsonb_build_object('event_id', v_event_id, 'type', v_type,
            'product_id', v_product_id, 'period_type', p_event ->> 'period_type',
            'note', 'A paid VIP month matches no award rule. The membership was given; its 500 Diamonds and 25 promo chips were not.'));
      END IF;
      v_result := jsonb_build_object(
        'success', true,
        'kind', 'vip',
        'tier', v_effective_tier,
        'expires_at', v_expires,
        'stripe_subscription_preserved', v_has_active_stripe_sub,
        'moved_from_another_account', v_moved_from IS NOT NULL,
        'award', v_award
      );$n$),
      (14, 'public.fn_iap_settle_event(jsonb)', NULL,
       $o$      v_result := jsonb_build_object('success', true, 'kind', 'vip', 'cancel_at_period_end', true);$o$,
       $n$      v_result := jsonb_build_object('success', true, 'kind', 'vip', 'cancel_at_period_end', true);
      -- CUSTOMER_SUPPORT is the store giving the money back, so nothing more is owed for it.
      IF v_env = 'PRODUCTION' AND upper(COALESCE(p_event ->> 'cancel_reason', '')) = 'CUSTOMER_SUPPORT' THEN
        v_result := v_result || jsonb_build_object('refund_held', smarter_private.iap_vip_refunded('iap:' || v_txn)
          AND public.fn_sp_vip_promo_payment_reversed('iap:' || v_txn, 'iap:' || v_orig_txn, 'charge.refunded', 'iap:' || v_txn));
      END IF;
    ELSIF v_type = 'REFUND_REVERSED' AND v_env = 'PRODUCTION' THEN
      -- The money is ours again: the hold ends, and whatever it held back is given now.
      v_result := jsonb_build_object('success', true, 'kind', 'vip', 'refund_lifted',
        public.fn_sp_vip_promo_payment_reversed('iap:' || v_txn, 'iap:' || v_orig_txn, 'store.refund_reversed', 'iap:' || v_txn));
      v_award := smarter_private.iap_vip_month_award(v_user_id, 'iap:' || v_orig_txn, 'iap:' || v_txn);
      v_result := v_result || jsonb_build_object('award', v_award);$n$),
      (15, 'public.fn_iap_settle_event(jsonb)', 'post c319756280247e92ae5bfc42f89c6331',
       $o$  UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;

  IF COALESCE((v_result ->> 'success')::boolean, false)$o$,
       $n$  IF v_award IS NOT NULL AND NOT COALESCE((v_award ->> 'settled')::boolean, false) THEN
    -- The membership stands. The event stays open, so the store's next delivery tries the award again.
    v_result := v_result || jsonb_build_object('success', false, 'membership_applied', true, 'error',
      CASE WHEN 'frozen' IN (v_award ->> 'status', v_award ->> 'chips_status') THEN 'frozen' ELSE 'vip_award_failed' END);
    UPDATE public.iap_events SET processed_at = NULL, locked_at = NULL, result = v_result WHERE event_id = v_event_id;
    RETURN v_result;
  END IF;
  UPDATE public.iap_events SET processed_at = now(), locked_at = NULL, result = v_result WHERE event_id = v_event_id;

  IF COALESCE((v_result ->> 'success')::boolean, false)$n$)
    ) AS e(step, fn, md5, was, becomes) ORDER BY step
  LOOP
    v_body := pg_get_functiondef(edit.fn::regprocedure);
    -- The first step of a function names production's body ('pre'); the last, the body it must leave.
    IF edit.md5 LIKE 'pre %' AND 'pre ' || md5(v_body) <> edit.md5 THEN
      RAISE EXCEPTION 'preimage: % changed (md5 %)', edit.fn, md5(v_body);
    END IF;
    IF edit.was IS NOT NULL THEN
      IF length(v_body) - length(replace(v_body, edit.was, '')) <> length(edit.was) THEN
        RAISE EXCEPTION '% step %: the anchor was expected exactly once', edit.fn, edit.step;
      END IF;
      EXECUTE replace(v_body, edit.was, edit.becomes);
      v_body := pg_get_functiondef(edit.fn::regprocedure);
    END IF;
    IF edit.md5 LIKE 'post %' AND 'post ' || md5(v_body) <> edit.md5 THEN
      RAISE EXCEPTION 'postimage: % is not the body that was tested (md5 %)', edit.fn, md5(v_body);
    END IF;
  END LOOP;
END;
$patch$;

-- @probe-for: smarter_private.iap_vip_refunded
-- @probe-for: smarter_private.iap_vip_paid_month
-- @probe-for: smarter_private.iap_vip_month_award
DO $probe$
DECLARE
  v_award jsonb;
BEGIN
  IF smarter_private.iap_vip_refunded('iap:probe') THEN
    RAISE EXCEPTION 'probe: a payment with no store event reads as refunded';
  END IF;
  -- A month no store event paid for is no month.
  PERFORM FROM smarter_private.iap_vip_paid_month('00000000-0000-0000-0000-000000000000', 'iap:probe', 'iap:probe');
  IF FOUND THEN
    RAISE EXCEPTION 'probe: a VIP month with no store event reads as paid';
  END IF;
  v_award := smarter_private.iap_vip_month_award('00000000-0000-0000-0000-000000000000', 'iap:probe', 'iap:probe');
  IF v_award ->> 'status' IS DISTINCT FROM 'not_a_paid_month' THEN
    RAISE EXCEPTION 'probe: an unpaid VIP month was awarded';
  END IF;
  PERFORM FROM public.iap_products WHERE kind = 'vip';
  IF FOUND THEN
    RAISE EXCEPTION 'probe: a VIP product is on sale in the app';
  END IF;
  IF (SELECT bool_or(has_function_privilege(r, f, 'EXECUTE'))
        FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r,
             unnest(ARRAY['smarter_private.iap_vip_refunded(text)', 'smarter_private.iap_vip_paid_month(uuid,text,text)',
                          'smarter_private.iap_vip_month_award(uuid,text,text)']) f) THEN
    RAISE EXCEPTION 'probe: a caller outside the settlement can ask for an app VIP award';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END;
$probe$;
COMMIT;
