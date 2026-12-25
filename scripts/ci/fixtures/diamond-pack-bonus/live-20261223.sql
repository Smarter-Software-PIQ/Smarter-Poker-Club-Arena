-- What the pack bonus proof needs beside the activity cap fixture: the production purchase tables, and
-- the refund, dispute and app store bodies, byte for byte from pg_get_functiondef on 2026-12-23.
SET check_function_bodies=off;
DROP TABLE public.diamond_packages, public.diamond_purchases, public.diamond_purchase_lots;
CREATE TABLE public.diamond_packages(package_key text PRIMARY KEY,display_name text NOT NULL,diamonds integer NOT NULL CHECK (diamonds>0),
 bonus_diamonds integer NOT NULL DEFAULT 0 CHECK (bonus_diamonds>=0),price_usd numeric NOT NULL CHECK (price_usd>0),active boolean NOT NULL DEFAULT true,
 sort integer NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public.diamond_packages(package_key,display_name,diamonds,bonus_diamonds,price_usd,sort) VALUES
 ('micro','Micro',100,0,1,1),('small','Small',500,0,5,2),('medium','Medium',1000,0,10,3),('standard','Standard',2500,0,25,4),
 ('large','Large',5000,0,50,5),('value','Value',10000,500,100,6),('premium','Premium',25000,1250,250,7),('whale','Whale',50000,2500,500,8);
CREATE TABLE public.diamond_purchases(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
 package_name text NOT NULL,diamonds_amount integer NOT NULL DEFAULT 0,bonus_diamonds integer NOT NULL DEFAULT 0,price_usd numeric NOT NULL DEFAULT 0,
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','refunded','failed','expired')),stripe_checkout_session_id text,
 stripe_payment_intent_id text,completed_at timestamptz,refunded_at timestamptz,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),
 refunded_amount_cents integer NOT NULL DEFAULT 0,refunded_diamonds integer NOT NULL DEFAULT 0,metadata jsonb NOT NULL DEFAULT '{}'::jsonb);
CREATE UNIQUE INDEX ux_diamond_purchases_stripe_session ON public.diamond_purchases (stripe_checkout_session_id) WHERE stripe_checkout_session_id IS NOT NULL;
CREATE UNIQUE INDEX ux_diamond_purchases_stripe_payment_intent ON public.diamond_purchases (stripe_payment_intent_id) WHERE stripe_payment_intent_id IS NOT NULL;
CREATE UNIQUE INDEX diamond_purchases_iap_transaction_uidx ON public.diamond_purchases ((metadata ->> 'iap_transaction_id')) WHERE metadata ? 'iap_transaction_id';
CREATE TABLE public.diamond_purchase_lots(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,purchase_id uuid NOT NULL UNIQUE,
 issued integer NOT NULL CHECK (issued>=0),consumed integer NOT NULL DEFAULT 0,refunded integer NOT NULL DEFAULT 0,frozen_at timestamptz,settled_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),arena_reserved bigint NOT NULL DEFAULT 0,CHECK (consumed+refunded<=issued));
CREATE TABLE public.diamond_purchase_disputes(dispute_id text NOT NULL,event text NOT NULL,purchase_id uuid NOT NULL,amount_cents integer,
 occurred_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY (dispute_id,event));
CREATE TABLE public.iap_events(event_id text PRIMARY KEY,provider text NOT NULL DEFAULT 'revenuecat',event_type text NOT NULL,app_user_id uuid,product_id text,
 transaction_id text,original_transaction_id text,store text,environment text,received_at timestamptz NOT NULL DEFAULT now(),processed_at timestamptz,
 result jsonb,raw jsonb NOT NULL,locked_at timestamptz);
CREATE TABLE public.iap_products(product_id text PRIMARY KEY,kind text NOT NULL,package_key text,vip_tier text,price_usd numeric NOT NULL,active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public.iap_products(product_id,kind,package_key,price_usd) SELECT 'poker.smarter.clubarena.diamonds.'||package_key,'diamonds',package_key,price_usd FROM public.diamond_packages;
CREATE TABLE public.vip_subscriptions(user_id uuid PRIMARY KEY,stripe_subscription_id text,status text);
-- >>> production bodies
CREATE OR REPLACE FUNCTION public.fn_diamond_purchase_refund(p_purchase_id uuid, p_charge_amount_cents integer, p_refunded_amount_cents integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre_user uuid;
  v_purchase public.diamond_purchases%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_total integer;
  v_cumulative integer;
  v_target integer;
  v_delta integer;
  v_full boolean;
  v_intent jsonb;
  v_redemption jsonb;
  v_unwind jsonb;
  v_wallet jsonb;
  v_unwind_state text := 'not_requested';
  v_balance integer;
  v_daily_cost integer := 150;
  v_available integer;
  v_applied integer := 0;
  v_shortfall integer := 0;
  v_state text;
BEGIN
  IF p_charge_amount_cents IS NULL OR p_charge_amount_cents <= 0
     OR p_refunded_amount_cents IS NULL OR p_refunded_amount_cents < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_refund_amount');
  END IF;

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
  v_cumulative := GREATEST(COALESCE(v_purchase.refunded_amount_cents, 0),
    LEAST(p_charge_amount_cents, p_refunded_amount_cents));
  v_full := v_cumulative >= p_charge_amount_cents;

  IF v_purchase.status = 'refunded'
     AND COALESCE((v_purchase.metadata ->> 'refund_before_settlement')::boolean, false) THEN
    UPDATE public.diamond_purchases SET refunded_amount_cents = v_cumulative, updated_at = now()
     WHERE id = v_purchase.id;
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'fully_refunded', true,
      'terminal_refund', true, 'refunded_diamonds', 0,
      'new_balance', (SELECT COALESCE(diamonds, diamond_balance, 0) FROM public.profiles WHERE id = v_purchase.user_id));
  END IF;
  IF v_purchase.status = 'pending' THEN
    IF NOT v_full THEN
      RETURN jsonb_build_object('success', false, 'error', 'settlement_pending');
    END IF;
    UPDATE public.diamond_purchases
       SET status = 'refunded', refunded_amount_cents = v_cumulative, refunded_diamonds = 0,
           refunded_at = COALESCE(refunded_at, now()),
           metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('refund_before_settlement', true),
           updated_at = now()
     WHERE id = v_purchase.id;
    RETURN jsonb_build_object('success', true, 'fully_refunded', true, 'terminal_refund', true,
      'refunded_diamonds', 0,
      'new_balance', (SELECT COALESCE(diamonds, diamond_balance, 0) FROM public.profiles WHERE id = v_purchase.user_id));
  END IF;
  IF v_purchase.status NOT IN ('completed', 'refunded') THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_settled');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_purchase.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;
  v_total := COALESCE(v_purchase.diamonds_amount, 0) + COALESCE(v_purchase.bonus_diamonds, 0);
  v_target := GREATEST(COALESCE(v_purchase.refunded_diamonds, 0),
    LEAST(v_total, round(v_total::numeric * v_cumulative / p_charge_amount_cents)::integer));
  v_delta := GREATEST(0, v_target - COALESCE(v_purchase.refunded_diamonds, 0));
  v_intent := COALESCE(v_purchase.metadata -> 'redemption_intent', '{}'::jsonb);
  v_redemption := COALESCE(v_purchase.metadata -> 'redemption_result', '{}'::jsonb);
  IF v_full AND COALESCE(v_purchase.metadata ->> 'redemption_status', '') = 'completed'
     AND COALESCE(v_purchase.metadata ->> 'redemption_refund_status', '') NOT IN ('revoked', 'debt_recorded') THEN
    IF v_intent ->> 'kind' = 'club_shop' AND v_redemption ? 'purchase_id' THEN
      v_unwind := public.fn_refund_shop_purchase((v_intent ->> 'club_id')::uuid,
        (v_redemption ->> 'purchase_id')::uuid, v_purchase.user_id,
        'Card-funded Club Shop purchase reversed by Stripe refund');
      v_unwind_state := CASE WHEN COALESCE((v_unwind ->> 'success')::boolean, false) THEN 'revoked' ELSE 'debt_recorded' END;
    ELSIF v_intent ->> 'kind' = 'vip_daily' THEN
      IF v_profile.vip_tier = 'daily' AND v_profile.vip_expires_at IS NOT NULL
         AND v_redemption ? 'expires_at'
         AND abs(extract(epoch FROM (v_profile.vip_expires_at - (v_redemption ->> 'expires_at')::timestamptz))) < 2 THEN
        UPDATE public.profiles SET vip_expires_at = GREATEST(now(), vip_expires_at - interval '1 day'),
          is_vip = (vip_expires_at - interval '1 day') > now(), updated_at = now()
         WHERE id = v_purchase.user_id;
        PERFORM public.fn_ca_authorize_funded_return('vip_card',v_purchase.id,'diamonds',v_purchase.user_id,v_daily_cost,'card-redemption-refund:'||v_purchase.id::text);
        v_wallet := public.add_diamonds_to_balance(v_purchase.user_id, v_daily_cost, 'refund',
          'Reversed card-funded VIP Daily Pass', 'card-redemption-refund:' || v_purchase.id::text);
        IF COALESCE((v_wallet ->> 'success')::boolean, false) IS NOT TRUE
           AND COALESCE((v_wallet ->> 'duplicate')::boolean, false) IS NOT TRUE THEN
          RAISE EXCEPTION 'daily_redemption_refund_failed:%', COALESCE(v_wallet ->> 'error', 'unknown');
        END IF;
        v_unwind_state := 'revoked';
      ELSE
        v_unwind_state := 'debt_recorded';
      END IF;
    END IF;
  END IF;

  IF v_delta > 0 THEN
    SELECT COALESCE(diamonds, diamond_balance, 0) INTO v_available FROM public.profiles WHERE id = v_purchase.user_id;
    v_available := GREATEST(COALESCE(v_available, 0), 0);
    v_applied := LEAST(v_delta, v_available);
    v_shortfall := v_delta - v_applied;

    IF v_applied > 0 THEN
      UPDATE public.profiles
         SET diamonds = COALESCE(diamonds, diamond_balance, 0) - v_applied,
             diamond_balance = COALESCE(diamonds, diamond_balance, 0) - v_applied, updated_at = now()
       WHERE id = v_purchase.user_id RETURNING diamonds INTO v_balance;
    ELSE
      v_balance := v_available;
    END IF;

    IF v_shortfall > 0 THEN
      INSERT INTO public.diamond_debts (user_id, purchase_id, amount, reason)
      VALUES (v_purchase.user_id, v_purchase.id, v_shortfall, 'chargeback_exceeds_balance');
      BEGIN
        PERFORM public.fn_ca_diamond_incident('DR1:chargeback_exceeds_balance', 'critical', v_purchase.user_id, v_shortfall,
          'fn_diamond_purchase_refund',
          jsonb_build_object('purchase_id', v_purchase.id, 'reversal_owed', v_delta, 'balance_applied', v_applied,
                             'debt_booked', v_shortfall, 'balance_after', v_balance));
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
    END IF;

    INSERT INTO public.diamond_transactions(user_id,type,amount,balance_after,description,
      reference_id,transaction_type,source,metadata,counterparty,issuance_class)
    VALUES (v_purchase.user_id,'refund',-v_applied,v_balance,'Stripe refund',
      'diamond-refund:' || v_purchase.id::text || ':' || v_target,'refund','stripe',
      jsonb_build_object('purchase_id',v_purchase.id,'chargeback_debt',v_shortfall > 0,
        'reversal_owed',v_delta,'balance_applied',v_applied,'debt_booked',v_shortfall),
      'purchase_clearing','refund');

    -- DR9: propagate transient concurrency/cancellation SQLSTATEs before catching sub-ledger write errors.
    BEGIN
      UPDATE public.diamond_purchase_lots
         SET refunded = LEAST(issued - consumed, GREATEST(refunded, v_target))
       WHERE purchase_id = v_purchase.id;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      BEGIN
        PERFORM public.fn_ca_diamond_incident('DR9:purchase_lot_write_failed', 'critical', v_purchase.user_id, v_target,
          'fn_diamond_purchase_refund',
          jsonb_build_object('purchase_id', v_purchase.id, 'sqlstate', v_state, 'sqlerrm', SQLERRM, 'target', v_target));
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
    END;
  ELSE
    SELECT COALESCE(diamonds, diamond_balance, 0) INTO v_balance FROM public.profiles WHERE id = v_purchase.user_id;
  END IF;
  UPDATE public.diamond_purchases
     SET refunded_amount_cents = v_cumulative, refunded_diamonds = v_target,
         refunded_at = CASE WHEN v_full THEN COALESCE(refunded_at,now()) ELSE refunded_at END,
         status = CASE WHEN v_full THEN 'refunded' ELSE status END,
         metadata = COALESCE(metadata,'{}'::jsonb) || jsonb_build_object(
           'redemption_refund_status',v_unwind_state,'refund_balance_after',v_balance,
           'chargeback_debt',v_shortfall > 0,'chargeback_debt_amount',v_shortfall,
           'refunded_diamonds',v_target), updated_at=now()
   WHERE id=v_purchase.id;
  RETURN jsonb_build_object('success',true,'fully_refunded',v_full,'refunded_diamonds',v_target,
    'new_balance',v_balance,'redemption_refund_status',v_unwind_state,
    'chargeback_debt',v_shortfall > 0,'chargeback_debt_amount',v_shortfall,'balance_applied',v_applied);
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_diamond_purchase_dispute(p_purchase_id uuid, p_dispute_id text, p_event text, p_amount_cents integer, p_evidence_due_by timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_pre_user uuid;
  v_purchase public.diamond_purchases%ROWTYPE;
  v_charge_cents integer;
  v_claimed integer;
  v_reversal jsonb;
  v_frozen integer := 0;
  v_withdrawn jsonb;
  v_state text;
BEGIN
  IF p_purchase_id IS NULL OR COALESCE(p_dispute_id, '') = '' OR COALESCE(p_event, '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_arguments');
  END IF;
  IF p_event NOT IN ('charge.dispute.created', 'charge.dispute.funds_withdrawn',
                     'charge.dispute.closed:won', 'charge.dispute.closed:lost') THEN
    RETURN jsonb_build_object('success', false, 'error', 'unsupported_event', 'event', p_event);
  END IF;

  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before diamond_purchases FOR UPDATE.
  SELECT dp.user_id INTO v_pre_user FROM public.diamond_purchases dp WHERE dp.id = p_purchase_id;
  IF v_pre_user IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_pre_user FOR NO KEY UPDATE;
  END IF;

  SELECT * INTO v_purchase FROM public.diamond_purchases WHERE id = p_purchase_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found');
  END IF;
  IF v_purchase.user_id IS NOT NULL AND v_purchase.user_id IS DISTINCT FROM v_pre_user THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = v_purchase.user_id FOR NO KEY UPDATE;
  END IF;

  INSERT INTO public.diamond_purchase_disputes (dispute_id, event, purchase_id, amount_cents)
  VALUES (p_dispute_id, p_event, p_purchase_id, p_amount_cents)
  ON CONFLICT (dispute_id, event) DO NOTHING;
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN
    RETURN jsonb_build_object('success', true, 'duplicate', true, 'event', p_event,
      'purchase_id', p_purchase_id, 'dispute_id', p_dispute_id);
  END IF;

  IF p_event = 'charge.dispute.created' THEN
    UPDATE public.diamond_purchase_lots SET frozen_at = COALESCE(frozen_at, now()) WHERE purchase_id = p_purchase_id;
    GET DIAGNOSTICS v_frozen = ROW_COUNT;
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR10:dispute_opened', 'critical', v_purchase.user_id,
        COALESCE(v_purchase.diamonds_amount, 0) + COALESCE(v_purchase.bonus_diamonds, 0),
        'fn_diamond_purchase_dispute',
        jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id, 'amount_cents', p_amount_cents,
          'lots_frozen', v_frozen, 'evidence_due_by', p_evidence_due_by,
          'note', CASE WHEN p_evidence_due_by IS NULL
                       THEN 'Stripe sent no evidence deadline with this event; check the dispute in the Stripe dashboard. A dispute lost by silence is a money defect (D10).'
                       ELSE 'Submit evidence before evidence_due_by or the dispute is lost by default (D10).' END));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN jsonb_build_object('success', true, 'event', p_event, 'purchase_id', p_purchase_id,
      'lots_frozen', v_frozen, 'evidence_due_by', p_evidence_due_by);

  ELSIF p_event = 'charge.dispute.funds_withdrawn' THEN
    v_charge_cents := round(COALESCE(v_purchase.price_usd, 0) * 100)::integer;
    IF v_charge_cents <= 0 THEN
      DELETE FROM public.diamond_purchase_disputes
       WHERE dispute_id = p_dispute_id AND event = p_event;
      BEGIN
        PERFORM public.fn_ca_diamond_incident('DR10:dispute_charge_amount_unknown', 'critical', v_purchase.user_id, NULL,
          'fn_diamond_purchase_dispute',
          jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id, 'price_usd', v_purchase.price_usd,
            'note', 'The purchase row carries no usable price, so the pro-rata reversal cannot be computed. Reversed nothing.'));
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
        IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
          RAISE;
        END IF;
      END;
      RETURN jsonb_build_object('success', false, 'error', 'charge_amount_unknown', 'purchase_id', p_purchase_id);
    END IF;
    v_reversal := public.fn_diamond_purchase_refund(
      p_purchase_id, v_charge_cents, LEAST(COALESCE(p_amount_cents, v_charge_cents), v_charge_cents));
    IF COALESCE((v_reversal ->> 'success')::boolean, false) IS NOT TRUE THEN
      DELETE FROM public.diamond_purchase_disputes
       WHERE dispute_id = p_dispute_id AND event = p_event;
      RETURN jsonb_build_object(
        'success', false,
        'error', COALESCE(v_reversal ->> 'error', 'reversal_failed'),
        'purchase_id', p_purchase_id,
        'reversal', v_reversal
      );
    END IF;
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR10:dispute_funds_withdrawn', 'critical', v_purchase.user_id,
        COALESCE((v_reversal ->> 'refunded_diamonds')::integer, 0), 'fn_diamond_purchase_dispute',
        jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id, 'charge_cents', v_charge_cents,
          'withdrawn_cents', p_amount_cents, 'reversal', v_reversal));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN jsonb_build_object('success', true, 'event', p_event, 'purchase_id', p_purchase_id, 'reversal', v_reversal);

  ELSIF p_event = 'charge.dispute.closed:won' THEN
    UPDATE public.diamond_purchase_lots SET frozen_at = NULL WHERE purchase_id = p_purchase_id;
    GET DIAGNOSTICS v_frozen = ROW_COUNT;
    SELECT to_jsonb(d) INTO v_withdrawn FROM public.diamond_purchase_disputes d
     WHERE d.dispute_id = p_dispute_id AND d.event = 'charge.dispute.funds_withdrawn';
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR10:dispute_closed_won',
        CASE WHEN v_withdrawn IS NULL THEN 'info' ELSE 'critical' END, v_purchase.user_id,
        CASE WHEN v_withdrawn IS NULL THEN NULL ELSE COALESCE(v_purchase.refunded_diamonds, 0) END,
        'fn_diamond_purchase_dispute',
        jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id, 'lots_unfrozen', v_frozen,
          'reversal_before_win', v_withdrawn,
          'note', CASE WHEN v_withdrawn IS NULL THEN 'Dispute won; nothing had been reversed. The lot is spendable again.'
                       ELSE 'Dispute won AFTER funds_withdrawn reversed the grant: Stripe returns the funds and the player is owed the reversed diamonds. Re-credit through the Mint (class purchased) under a four-eyes adjustment.' END));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN jsonb_build_object('success', true, 'event', p_event, 'purchase_id', p_purchase_id,
      'lots_unfrozen', v_frozen, 'player_owed', v_withdrawn IS NOT NULL);

  ELSE
    BEGIN
      PERFORM public.fn_ca_diamond_incident('DR10:dispute_closed_lost', 'info', v_purchase.user_id, NULL,
        'fn_diamond_purchase_dispute',
        jsonb_build_object('purchase_id', p_purchase_id, 'dispute_id', p_dispute_id,
          'note', 'Dispute lost. Any reversal booked by funds_withdrawn stands and the lot stays frozen.'));
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
    END;
    RETURN jsonb_build_object('success', true, 'event', p_event, 'purchase_id', p_purchase_id, 'reversal_stands', true);
  END IF;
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
