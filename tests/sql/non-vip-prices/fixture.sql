-- Added after the VIP entitlement fixtures and migration: the table feature prices production holds
-- before this migration (read 2026-12-23). Test fixture only.
\set ON_ERROR_STOP on
INSERT INTO public.feature_pricing (feature, diamond_cost, usage_type) VALUES
  ('time_bank_seconds', 5, 'per_use'), ('auto_time_bank', 5, 'per_use'),
  ('offline_protection', 10, 'per_session'), ('show_stack_bb', 5, 'per_session'),
  ('card_back_neon', 75, 'permanent')
ON CONFLICT (feature) DO UPDATE SET diamond_cost = EXCLUDED.diamond_cost;
