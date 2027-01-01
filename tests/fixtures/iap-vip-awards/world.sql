-- The tables production's store settlement and VIP awards read, with production's own constraints.
-- The issuers they call (fn_ca_mint, award_diamonds_v2, fn_promo_disburse) are stand-ins that keep
-- production's contract: one payment for one operation id, and the class it was issued under.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role' $$;
CREATE TABLE profiles (id uuid PRIMARY KEY, is_vip boolean DEFAULT false, vip_tier text, vip_expires_at timestamptz,
  diamonds bigint NOT NULL DEFAULT 0, updated_at timestamptz);
CREATE TABLE iap_products (product_id text PRIMARY KEY, kind text NOT NULL, package_key text, vip_tier text,
  price_usd numeric NOT NULL, active boolean DEFAULT true);
CREATE TABLE iap_events (event_id text PRIMARY KEY, provider text NOT NULL DEFAULT 'revenuecat', event_type text NOT NULL,
  app_user_id uuid, product_id text, transaction_id text, original_transaction_id text, store text, environment text,
  received_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz, result jsonb, raw jsonb NOT NULL, locked_at timestamptz);
CREATE TABLE diamond_packages (package_key text PRIMARY KEY, display_name text, diamonds int, bonus_diamonds int, price_usd numeric);
CREATE TABLE diamond_purchases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, package_name text, diamonds_amount int,
  bonus_diamonds int, price_usd numeric, status text, metadata jsonb, updated_at timestamptz);
CREATE TABLE diamond_purchase_lots (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, issued int);
CREATE TABLE vip_subscriptions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid UNIQUE, stripe_subscription_id text UNIQUE,
  stripe_customer_id text, plan text NOT NULL DEFAULT 'vip-monthly', status text NOT NULL DEFAULT 'active',
  current_period_start timestamptz, current_period_end timestamptz, cancel_at_period_end boolean DEFAULT false,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), tier text DEFAULT 'monthly',
  canceled_at timestamptz, price_usd numeric DEFAULT 0, cancel_reason text, cancel_reason_text text);
CREATE TABLE vip_signup_promo_awards (user_id uuid PRIMARY KEY,
  stripe_subscription_id text NOT NULL UNIQUE CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  stripe_invoice_id text NOT NULL UNIQUE CHECK (stripe_invoice_id ~ '^in_[A-Za-z0-9]+$'),
  amount_paid_cents int NOT NULL CHECK (amount_paid_cents > 0), paid_at timestamptz NOT NULL,
  diamonds int NOT NULL DEFAULT 500 CHECK (diamonds = 500), diamonds_status text NOT NULL DEFAULT 'pending', diamonds_detail jsonb,
  chips_status text NOT NULL DEFAULT 'pending', chips_detail jsonb, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), reversed_at timestamptz);
CREATE TABLE vip_renewal_promo_awards (
  stripe_invoice_id text PRIMARY KEY CHECK (stripe_invoice_id ~ '^in_[A-Za-z0-9]+$'), user_id uuid NOT NULL,
  stripe_subscription_id text NOT NULL CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  amount_paid_cents int NOT NULL CHECK (amount_paid_cents > 0), paid_at timestamptz NOT NULL,
  chips numeric NOT NULL DEFAULT 25 CHECK (chips = 25), status text NOT NULL DEFAULT 'pending', op_id uuid NOT NULL UNIQUE,
  club_id uuid, transaction_id uuid, last_error text, awarded_at timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), reversed_at timestamptz, diamonds smallint NOT NULL DEFAULT 0,
  stipend_reference_id text UNIQUE,
  CONSTRAINT vip_renewal_stipend_receipt CHECK ((diamonds = 0 AND stipend_reference_id IS NULL AND status <> 'awarded')
    OR (diamonds = 500 AND stipend_reference_id IS NOT NULL AND stipend_reference_id = 'vip_renewal_' || stripe_invoice_id)));
CREATE TABLE vip_paid_invoice_terms (stripe_invoice_id text PRIMARY KEY, stripe_subscription_id text NOT NULL, user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('signup','renewal')), period_start timestamptz NOT NULL, period_end timestamptz NOT NULL,
  paid_at timestamptz NOT NULL, charge_id text UNIQUE, payment_intent_id text UNIQUE,
  CHECK (period_start <= paid_at AND paid_at < period_end), CHECK ((charge_id IS NULL) = (payment_intent_id IS NULL)),
  UNIQUE (stripe_subscription_id, period_start));
CREATE TABLE financial_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), severity text, source text, message text, context jsonb,
  resolved boolean NOT NULL DEFAULT false, resolved_at timestamptz, resolution text);
CREATE TABLE incidents (rule text, severity text, user_id uuid);
CREATE TABLE diamond_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, amount numeric, transaction_type text,
  reference_id text UNIQUE, metadata jsonb, issuance_class text, day int);
CREATE TABLE promo_payments (op_id uuid PRIMARY KEY, user_id uuid, club_id uuid, amount numeric, description text);
CREATE TABLE stripe_webhook_events (stripe_invoice_id text, processing_status text, completed_at timestamptz, locked_at timestamptz);
CREATE TABLE clubs (id uuid PRIMARY KEY, name text);
CREATE TABLE union_clubs (union_id uuid, club_id uuid);
CREATE TABLE club_members (club_id uuid, user_id uuid, role text DEFAULT 'member', is_active boolean DEFAULT true, status text DEFAULT 'active',
  membership_lifecycle_status text DEFAULT 'active', joined_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now());
-- `day` stands for the Chicago date, so a test can put two payments on one day or on two.
CREATE TABLE switches (frozen boolean NOT NULL, fund_short boolean NOT NULL, mint_refused boolean NOT NULL, day int NOT NULL);
INSERT INTO switches VALUES (false, false, false, 1);
INSERT INTO clubs VALUES ('c1000000-0000-4000-8000-000000000001', 'Kings Club');
INSERT INTO union_clubs VALUES ('fade0000-0000-0000-0000-000000000001', 'c1000000-0000-4000-8000-000000000001');

CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_club_membership_lock(uuid) RETURNS void LANGUAGE sql AS '';
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT frozen FROM public.switches';
CREATE FUNCTION fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT frozen FROM public.switches';
CREATE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION smarter_private.vip_resolve_paid_invoice_alert(text) RETURNS void LANGUAGE sql AS '';
CREATE FUNCTION fn_raise_notification(uuid, text, text, text, text, jsonb) RETURNS void LANGUAGE sql AS '';
CREATE FUNCTION settle_diamond_card_purchase_atomic(uuid, text, text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"success":true}'::jsonb $$;
CREATE FUNCTION fn_ca_diamond_incident(p_rule text, p_severity text, p_user uuid, p_amount numeric, p_writer text, p_detail jsonb)
  RETURNS void LANGUAGE sql AS $$ INSERT INTO public.incidents VALUES (p_rule, p_severity, p_user) $$;
CREATE FUNCTION issue(p_user uuid, p_amount numeric, p_type text, p_ref text, p_class text, p_meta jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.diamond_transactions(user_id, amount, transaction_type, reference_id, metadata, issuance_class, day)
    VALUES (p_user, p_amount, p_type, p_ref, p_meta, p_class, (SELECT day FROM public.switches)) ON CONFLICT (reference_id) DO NOTHING;
  IF FOUND THEN UPDATE public.profiles SET diamonds = diamonds + p_amount WHERE id = p_user; END IF;
END $$;
CREATE FUNCTION fn_ca_mint(p_asset text, p_destination text, p_target_id uuid, p_amount numeric, p_reason text, p_op_id text, p_class text)
  RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
    IF (SELECT mint_refused FROM public.switches) THEN RETURN '{"ok":false,"reason":"refused"}'; END IF;
    PERFORM public.issue(p_target_id, p_amount, 'mint', p_op_id, p_class, '{}'); RETURN '{"ok":true}'; END $$;
CREATE FUNCTION award_diamonds_v2(p_user_id uuid, p_action_key text, p_reference_id text, p_target_id text, p_metadata jsonb)
  RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
    -- diamond_reward_catalog: vip_stipend, max_per_day 1. Production asks this before it asks for a duplicate.
    IF EXISTS (SELECT 1 FROM public.diamond_transactions t, public.switches d
                WHERE t.user_id = p_user_id AND t.transaction_type = p_action_key AND t.day = d.day) THEN
      RETURN '{"success":false,"awarded":0,"reason":"action_limit","capped":true}'; END IF;
    PERFORM public.issue(p_user_id, 500, p_action_key, p_reference_id, 'promotional', p_metadata); RETURN '{"success":true}'; END $$;
CREATE FUNCTION fn_promo_disburse(p_from text, p_from_id uuid, p_to text, p_to_id uuid, p_amount numeric, p_description text, p_club uuid, p_op uuid)
  RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN
    IF (SELECT fund_short FROM public.switches) THEN RETURN '{"success":false,"error":"the promo fund is short"}'; END IF;
    INSERT INTO public.promo_payments VALUES (p_op, p_to_id, p_club, p_amount, p_description) ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('success', true, 'replayed', NOT FOUND, 'transaction_id', p_op); END $$;
-- The website's own chip door, reduced to what it promises: 25 chips once per player, when a club can hold them.
CREATE FUNCTION fn_sp_vip_signup_promo_claim_chips(p_user_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_club uuid := (SELECT club_id FROM public.club_members WHERE user_id = p_user_id LIMIT 1); v_status text := 'granted'; BEGIN
  IF public.fn_platform_frozen() THEN v_status := 'frozen';
  ELSIF v_club IS NULL THEN v_status := 'waiting_for_club_join';
  ELSE PERFORM public.fn_promo_disburse('union', NULL, 'player', p_user_id, 25, 'VIP Signup', v_club,
         md5('vip-signup-challenge-chips:' || p_user_id::text)::uuid); END IF;
  UPDATE public.vip_signup_promo_awards SET chips_status = v_status, chips_detail = '{"amount":25}' WHERE user_id = p_user_id AND chips_status <> 'granted';
  RETURN jsonb_build_object('success', v_status = 'granted', 'status', v_status); END $$;
