-- What the member cosmetics touch, with production's column names, constraints and the three
-- ownership bodies (read 2026-12-24). Test fixture only.
\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY, is_vip boolean, vip_tier text, vip_expires_at timestamptz,
  equipped_frame text, equipped_aura text);
CREATE TABLE public.avatar_style_catalog (unlock_token text PRIMARY KEY);
INSERT INTO public.avatar_style_catalog VALUES
  ('frame_gold'), ('frame_diamond'), ('frame_cyber'), ('frame_hellfire'), ('aura_fire'), ('aura_glitch'),
  ('frame_obsidian'), ('frame_emerald'), ('frame_royal'), ('aura_frost'), ('aura_neon'), ('aura_royal'),
  ('aura_ember'), ('aura_aurora');
CREATE TABLE public.avatar_unlocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  avatar_id text NOT NULL, unlocked_at timestamp DEFAULT now(), unlock_method text DEFAULT 'default',
  UNIQUE (user_id, avatar_id));
CREATE TABLE public.vip_paid_invoice_terms (
  stripe_invoice_id text PRIMARY KEY, stripe_subscription_id text NOT NULL, user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('signup', 'renewal')), period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL, paid_at timestamptz NOT NULL, charge_id text UNIQUE, payment_intent_id text UNIQUE,
  UNIQUE (stripe_subscription_id, period_start));
CREATE TABLE public.vip_signup_promo_awards (
  user_id uuid PRIMARY KEY, stripe_invoice_id text, paid_at timestamptz NOT NULL, reversed_at timestamptz);
CREATE TABLE public.financial_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  severity text NOT NULL CHECK (severity IN ('critical', 'warning', 'info')), source text NOT NULL,
  message text NOT NULL, context jsonb DEFAULT '{}'::jsonb, resolved boolean NOT NULL DEFAULT false);

CREATE FUNCTION public.sp_normalize_cosmetic_token(p_raw text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT regexp_replace(lower(btrim(coalesce(p_raw, ''))), '[[:space:]-]+', '_', 'g');
$function$;
CREATE FUNCTION public.sp_avatar_cosmetic_vip_is_active(p_is_vip boolean, p_vip_tier text, p_expires_at timestamptz, p_now timestamptz DEFAULT now())
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(p_is_vip, false)
     AND (
       lower(coalesce(p_vip_tier, '')) = 'lifetime'
       OR p_expires_at IS NULL
       OR p_expires_at > p_now
     );
$function$;
CREATE OR REPLACE FUNCTION public.sp_cosmetic_is_owned(
  p_user uuid,
  p_token text,
  p_kind text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_token text := public.sp_normalize_cosmetic_token(p_token);
  v_is_vip boolean;
  v_free constant text[] := ARRAY[
    'frame_slate', 'frame_ivory', 'frame_copper',
    'aura_mist', 'aura_dusk', 'aura_moss'
  ];
BEGIN
  -- Clearing either cosmetic is always allowed.
  IF v_token = '' THEN
    RETURN true;
  END IF;

  -- A frame cannot be written into the aura column (or vice versa), and an
  -- invented kind must never turn LIKE into an accidental wildcard grant.
  IF p_kind IS NOT NULL AND p_kind NOT IN ('frame', 'aura') THEN
    RETURN false;
  END IF;
  IF p_kind IS NOT NULL AND split_part(v_token, '_', 1) <> p_kind THEN
    RETURN false;
  END IF;

  -- Every account owns the three free styles in each category.
  IF v_token = ANY (v_free) THEN
    RETURN true;
  END IF;

  -- The locked catalog is the fail-closed premium authority. This removes the
  -- second hand-maintained paid array that caused the original wiring gap.
  IF NOT EXISTS (
    SELECT 1
      FROM public.avatar_style_catalog c
     WHERE c.unlock_token = v_token
  ) THEN
    RETURN false;
  END IF;

  IF p_user IS NULL THEN
    RETURN false;
  END IF;

  SELECT public.sp_avatar_cosmetic_vip_is_active(
           p.is_vip,
           p.vip_tier,
           p.vip_expires_at
         )
    INTO v_is_vip
    FROM public.profiles p
   WHERE p.id = p_user;
  IF coalesce(v_is_vip, false) THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.avatar_unlocks au
     WHERE au.user_id = p_user
       AND public.sp_normalize_cosmetic_token(au.avatar_id) = v_token
  );
END;
$function$;
-- One member who paid before the migration.
INSERT INTO public.profiles (id, is_vip) VALUES ('00000000-0000-4000-8000-000000000001', true);
INSERT INTO public.vip_paid_invoice_terms VALUES
  ('in_before', 'sub_before', '00000000-0000-4000-8000-000000000001', 'signup',
   now() - interval '10 days', now() + interval '21 days', now() - interval '10 days');
-- One who never paid: the migration's own probe pays for this player and undoes it.
INSERT INTO public.profiles (id, is_vip) VALUES ('00000000-0000-4000-8000-000000000002', false);
-- One who paid before vip_paid_invoice_terms existed, and one whose payment was taken back.
INSERT INTO public.profiles (id, is_vip) VALUES
  ('00000000-0000-4000-8000-000000000003', true), ('00000000-0000-4000-8000-000000000004', false);
INSERT INTO public.vip_signup_promo_awards VALUES
  ('00000000-0000-4000-8000-000000000001', 'in_before', now() - interval '10 days', NULL),
  ('00000000-0000-4000-8000-000000000003', 'in_older', now() - interval '12 days', NULL),
  ('00000000-0000-4000-8000-000000000004', 'in_reversed', now() - interval '12 days', now());
