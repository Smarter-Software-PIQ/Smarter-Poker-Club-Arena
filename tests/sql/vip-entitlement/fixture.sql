-- Added to tests/sql/vip-monthly-allowances/fixture.sql: what the one
-- entitlement answer reads, with production's column names and types (read
-- 2026-12-23 UTC). Test fixture only.
\set ON_ERROR_STOP on
CREATE SCHEMA IF NOT EXISTS smarter_private;
ALTER TABLE public.profiles
  ADD COLUMN is_horse boolean, ADD COLUMN phone text, ADD COLUMN phone_verified boolean,
  ADD COLUMN lifetime_vip_since timestamptz, ADD COLUMN vip_gift_id uuid;
ALTER TABLE public.table_seats
  ADD COLUMN seat_number integer, ADD COLUMN joined_at timestamptz DEFAULT now();
CREATE INDEX idx_table_seats_user ON public.table_seats (user_id);
CREATE TABLE public.cash_player_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_id uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz);
CREATE TABLE public.anti_cheat_device_sightings (
  user_id uuid NOT NULL, device_id text NOT NULL, ip text NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, device_id, ip));
CREATE TABLE public.ca_signup_promo_verified_phones (
  user_id uuid PRIMARY KEY, phone_hash text NOT NULL, verified_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.arena_phone_bindings (user_id uuid PRIMARY KEY, phone_hash text NOT NULL);
CREATE TABLE public.vip_subscriptions (user_id uuid UNIQUE, status text NOT NULL, plan text);
CREATE TABLE public.vip_signup_promo_awards (user_id uuid PRIMARY KEY);
CREATE TABLE public.vip_paid_invoice_terms (stripe_invoice_id text PRIMARY KEY, user_id uuid NOT NULL);
CREATE TABLE public.vip_lifetime_purchases (user_id uuid, entitlement_acquired_at timestamptz);
CREATE TABLE public.vip_gifts (recipient_id uuid, redeemed_at timestamptz);
CREATE TABLE public.premium_feature_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, feature_key text NOT NULL,
  expires_at timestamptz NOT NULL, diamonds_spent integer NOT NULL, created_at timestamptz DEFAULT now());
CREATE TABLE public.cosmetic_catalog (category text, asset_id text, tier text);
CREATE TABLE public.theme_asset_unlocks (user_id uuid, category text, asset_id text);
INSERT INTO public.cosmetic_catalog VALUES
  ('table_id', 'free_felt', 'free'), ('table_id', 'vip_felt', 'vip');
INSERT INTO public.feature_pricing (feature, diamond_cost, usage_type) VALUES
  ('show_stack_bb', 5, 'per_session'), ('offline_protection', 10, 'per_session'),
  ('auto_time_bank', 5, 'per_session'), ('studio:table_id:vip_felt', 75, 'permanent');
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION public.sp_is_lifetime_vip(p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT COALESCE(p.is_vip, false) AND p.vip_tier = 'lifetime'
    FROM public.profiles p WHERE p.id = p_user_id), false) $$;
