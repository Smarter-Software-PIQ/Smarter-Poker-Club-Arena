-- Added to tests/sql/vip-monthly-allowances/fixture.sql: what the purchase functions read, and the
-- table feature prices production holds before this migration (read 2026-12-23). Test fixture only.
\set ON_ERROR_STOP on
CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE FUNCTION public.sp_theme_asset_is_owned(p_user_id uuid, p_category text, p_asset_id text)
 RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.sp_is_lifetime_vip(p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT COALESCE(p.is_vip, false) AND p.vip_tier = 'lifetime'
    FROM public.profiles p WHERE p.id = p_user_id), false) $$;
INSERT INTO public.feature_pricing (feature, diamond_cost, usage_type, vip_tiers_included) VALUES
  ('time_bank_seconds', 5, 'per_use', '{}'), ('auto_time_bank', 5, 'per_use', '{}'),
  ('offline_protection', 10, 'per_session', '{gold}'),
  ('show_stack_bb', 5, 'per_session', '{bronze,silver,gold}'), ('card_back_neon', 75, 'permanent', '{}')
ON CONFLICT (feature) DO UPDATE SET diamond_cost = EXCLUDED.diamond_cost;
