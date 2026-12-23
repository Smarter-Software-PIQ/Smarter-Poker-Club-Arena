-- The smallest database fn_purchase_premium_pass can run in: the roles, the auth
-- helpers and the tables it and deduct_diamonds touch, with production's column
-- names, types and constraints (read 2026-12-23). production.sql loads the real
-- function bodies on top. Test fixture only.
\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE SCHEMA extensions;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $$;
GRANT USAGE ON SCHEMA auth TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO service_role;

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, is_vip boolean, vip_tier text, vip_expires_at timestamptz,
  diamonds bigint, diamond_balance bigint, updated_at timestamptz);
CREATE TABLE public.diamond_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id),
  type text NOT NULL, description text, reference_id text, created_at timestamptz DEFAULT now(),
  transaction_type text, source text, metadata jsonb DEFAULT '{}'::jsonb, counterparty text,
  issuance_class text, amount bigint NOT NULL, balance_after bigint);
CREATE UNIQUE INDEX idx_diamond_transactions_reference_id
  ON public.diamond_transactions (reference_id) WHERE reference_id IS NOT NULL;
CREATE TABLE public.premium_feature_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id),
  feature_key text NOT NULL, expires_at timestamptz NOT NULL,
  diamonds_spent integer NOT NULL DEFAULT 0, created_at timestamptz DEFAULT now());
ALTER TABLE public.premium_feature_access ENABLE ROW LEVEL SECURITY;
GRANT SELECT, UPDATE, DELETE ON public.premium_feature_access TO anon, authenticated;
CREATE TABLE public.digital_purchase_receipts (
  user_id uuid NOT NULL REFERENCES public.profiles(id), request_id uuid NOT NULL,
  purchase_kind text NOT NULL, request_payload jsonb NOT NULL, result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, request_id),
  CONSTRAINT digital_purchase_receipts_purchase_kind_check
    CHECK (purchase_kind = ANY (ARRAY['rabbit_hunt'::text, 'time_bank'::text, 'feature'::text])));

-- Read by deduct_diamonds for one Diamond game only, and never true here.
CREATE TABLE public.diamond_bonus_spin_tickets (id uuid, user_id uuid, funded_at timestamptz);
CREATE TABLE public.ca_mint_ledger (
  op_id text, action text, asset text, holder_type text, holder_id uuid, amount numeric);
-- Counts what the debit asks to be consumed from purchased lots.
CREATE TABLE public.fixture_lot_consumption (user_id uuid, amount bigint);
CREATE FUNCTION public.fn_ca_consume_purchase_lots(p_user_id uuid, p_amount bigint)
 RETURNS bigint LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.fixture_lot_consumption VALUES (p_user_id, p_amount);
  RETURN p_amount;
END $$;
-- Any call means a writer left the ledger class for the classifier to guess.
CREATE TABLE public.fixture_incidents (code text);
CREATE FUNCTION public.fn_ca_diamond_incident(
  p_code text, p_severity text, p_user uuid, p_amount numeric, p_writer text, p_detail jsonb)
 RETURNS void LANGUAGE sql AS $$ INSERT INTO public.fixture_incidents VALUES (p_code) $$;
