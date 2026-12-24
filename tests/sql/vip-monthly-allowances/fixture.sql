-- The smallest database the seven allowance readers can run in: the roles, the
-- auth helpers and the tables they touch, with production's column names and
-- types (read 2026-12-23 UTC). Test fixture only.
\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, is_vip boolean, vip_tier text, vip_expires_at timestamptz,
  diamonds bigint NOT NULL DEFAULT 0);
CREATE TABLE public.vip_feature_usage_monthly (
  user_id uuid NOT NULL, feature text NOT NULL, month text NOT NULL,
  usage_count integer NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, feature, month));
CREATE TABLE public.vip_feature_usage (
  user_id uuid NOT NULL, feature text NOT NULL, usage_count integer NOT NULL DEFAULT 0,
  daily_usage integer NOT NULL DEFAULT 0, last_used_at timestamptz, last_reset_at date,
  UNIQUE (user_id, feature));
CREATE TABLE public.feature_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, feature text NOT NULL,
  cost integer NOT NULL DEFAULT 0, usage_type text, uses_remaining integer,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'purchase');
CREATE TABLE public.feature_pricing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), feature text NOT NULL UNIQUE,
  diamond_cost integer NOT NULL, usage_type text NOT NULL, description text,
  vip_tiers_included text[] DEFAULT '{}', created_at timestamptz DEFAULT now());
CREATE TABLE public.digital_purchase_receipts (
  user_id uuid NOT NULL, request_id uuid NOT NULL, purchase_kind text NOT NULL,
  request_payload jsonb NOT NULL, result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, request_id));
CREATE TABLE public.time_bank_consume_receipts (
  request_id uuid PRIMARY KEY, user_id uuid NOT NULL, seconds integer NOT NULL,
  result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.throw_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
  throwable_id text NOT NULL, paid_diamonds boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.throwable_use_receipts (
  user_id uuid NOT NULL, request_id uuid NOT NULL, throwable_id text NOT NULL,
  result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, request_id));
CREATE TABLE public.rabbit_hunt_offers (
  table_id uuid NOT NULL, hand_number bigint NOT NULL, cards jsonb NOT NULL,
  board_len integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(),
  eligible_user_ids uuid[] NOT NULL DEFAULT '{}', PRIMARY KEY (table_id, hand_number));
CREATE TABLE public.rabbit_hunt_reveals (
  user_id uuid NOT NULL, table_id uuid NOT NULL, hand_number bigint NOT NULL,
  charged integer NOT NULL DEFAULT 0, revealed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, table_id, hand_number));
CREATE TABLE public.hand_history (table_id uuid, hand_number bigint, players jsonb);
CREATE TABLE public.table_seats (table_id uuid, user_id uuid, left_at timestamptz);

-- A diamond charge in this fixture is only counted. Any charge the tests do
-- not expect shows up in this table.
CREATE TABLE public.fixture_diamond_charges (user_id uuid, amount integer, source text);
CREATE FUNCTION public.deduct_diamonds(
  p_user_id uuid, p_amount integer, p_description text DEFAULT NULL,
  p_transaction_type text DEFAULT NULL, p_source text DEFAULT NULL,
  p_reference_id text DEFAULT NULL, p_metadata jsonb DEFAULT NULL,
  p_cooldown_seconds integer DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.fixture_diamond_charges VALUES (p_user_id, p_amount, p_source);
  RETURN jsonb_build_object('success', true, 'balance', 0, 'idempotent', false);
END $$;
CREATE FUNCTION public.fn_increment_vip_usage(p_user_id uuid, p_feature text)
 RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.vip_feature_usage_monthly (user_id, feature, month, usage_count, updated_at)
  VALUES (p_user_id, p_feature, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 1, now())
  ON CONFLICT (user_id, feature, month) DO UPDATE
     SET usage_count = vip_feature_usage_monthly.usage_count + 1, updated_at = now();
END $$;
INSERT INTO public.feature_pricing (feature, diamond_cost, usage_type) VALUES
  ('rabbit_hunt', 5, 'per_use'), ('throwable', 1, 'per_use'), ('time_bank_seconds', 1, 'per_use');
