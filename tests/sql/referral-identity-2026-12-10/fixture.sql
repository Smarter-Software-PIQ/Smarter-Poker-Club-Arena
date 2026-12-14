-- Minimal tables redeem_referral_code touches, for run.sh. Production's own
-- function body is installed on top from supabase/bootstrap/pokeriq-20261203.sql.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA auth;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA auth, extensions, public TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT current_setting('request.jwt.claims', true)::jsonb ->> 'role' $$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO PUBLIC;

CREATE TABLE public.referral_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE,
  code text NOT NULL UNIQUE, uses integer NOT NULL DEFAULT 0, max_uses integer,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.referral_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code_id uuid, referrer_id uuid NOT NULL,
  referee_id uuid NOT NULL UNIQUE, diamonds_awarded_referrer numeric NOT NULL,
  diamonds_awarded_referee numeric NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.ca_signup_promo_verified_phones (
  user_id uuid PRIMARY KEY, phone_hash text NOT NULL CHECK (length(phone_hash) = 64),
  verified_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.anti_cheat_device_sightings (user_id uuid NOT NULL, device_id text NOT NULL);
CREATE TABLE public.diamond_credits (reference_id text PRIMARY KEY, user_id uuid NOT NULL, amount integer NOT NULL);
-- The ledger stub: idempotent on reference_id, like add_diamonds_to_balance.
CREATE FUNCTION public.add_diamonds_to_balance(p_user uuid, p_amount integer, p_kind text, p_note text, p_ref text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.diamond_credits VALUES (p_ref, p_user, p_amount) ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('success', true);
END $$;

-- People. O owns code OWNER (phone ho, device do) and CAP (max_uses 1, via O2).
CREATE FUNCTION pg_temp.h(t text) RETURNS text LANGUAGE sql AS $$ SELECT encode(extensions.digest(t, 'sha256'), 'hex') $$;
INSERT INTO public.referral_codes (user_id, code) VALUES ('00000000-0000-0000-0000-0000000000a0', 'OWNER');
INSERT INTO public.referral_codes (user_id, code, max_uses) VALUES ('00000000-0000-0000-0000-0000000000a2', 'CAP', 1);
INSERT INTO public.ca_signup_promo_verified_phones (user_id, phone_hash) VALUES
  ('00000000-0000-0000-0000-0000000000a0', pg_temp.h('phone-owner')),
  ('00000000-0000-0000-0000-0000000000a2', pg_temp.h('phone-owner2')),
  ('00000000-0000-0000-0000-000000000001', pg_temp.h('phone-1')),
  ('00000000-0000-0000-0000-000000000002', pg_temp.h('phone-1')),   -- R2: R1's phone
  ('00000000-0000-0000-0000-000000000003', pg_temp.h('phone-3')),
  ('00000000-0000-0000-0000-000000000004', pg_temp.h('phone-owner')), -- R4: the owner's phone
  ('00000000-0000-0000-0000-000000000006', pg_temp.h('phone-6')),
  ('00000000-0000-0000-0000-000000000007', pg_temp.h('phone-7'));
  -- R5 (..05) has no verified phone.
INSERT INTO public.anti_cheat_device_sightings VALUES
  ('00000000-0000-0000-0000-0000000000a0', 'aaaaaaaa-0000-4000-8000-0000000000a0'),
  ('00000000-0000-0000-0000-0000000000a2', 'aaaaaaaa-0000-4000-8000-0000000000a2'),
  ('00000000-0000-0000-0000-000000000001', 'dddddddd-0000-4000-8000-000000000001'),
  ('00000000-0000-0000-0000-000000000002', 'dddddddd-0000-4000-8000-000000000002'),
  ('00000000-0000-0000-0000-000000000003', 'DDDDDDDD-0000-4000-8000-000000000001'), -- R3: R1's device
  ('00000000-0000-0000-0000-000000000004', 'dddddddd-0000-4000-8000-000000000004'),
  ('00000000-0000-0000-0000-000000000005', 'dddddddd-0000-4000-8000-000000000005'),
  ('00000000-0000-0000-0000-000000000006', 'dddddddd-0000-4000-8000-000000000006'),
  ('00000000-0000-0000-0000-000000000007', 'dddddddd-0000-4000-8000-000000000007');
