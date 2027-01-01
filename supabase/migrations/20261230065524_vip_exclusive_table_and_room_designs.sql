-- VIP-only scenery. The existing user_theme_settings entitlement trigger
-- checks cosmetic_catalog and fn_vip_entitlement. No permanent SKU, price
-- or individual unlock is granted. Conflicting identifiers abort the insert.
-- @live-proof: (SELECT count(*) = 10 FROM public.cosmetic_catalog WHERE tier = 'vip' AND ((category = 'table_id' AND asset_id IN ('imperial_velvet', 'verdant_filigree', 'polar_prism', 'sakura_lacquer', 'nautilus')) OR (category = 'background_id' AND asset_id IN ('velvet_opera', 'glasshouse', 'summit', 'lanterns', 'sunken_palace'))))
BEGIN;
SET LOCAL lock_timeout = '3s';

INSERT INTO public.cosmetic_catalog (category, asset_id, tier) VALUES
  ('table_id', 'imperial_velvet', 'vip'),
  ('table_id', 'verdant_filigree', 'vip'),
  ('table_id', 'polar_prism', 'vip'),
  ('table_id', 'sakura_lacquer', 'vip'),
  ('table_id', 'nautilus', 'vip'),
  ('background_id', 'velvet_opera', 'vip'),
  ('background_id', 'glasshouse', 'vip'),
  ('background_id', 'summit', 'vip'),
  ('background_id', 'lanterns', 'vip'),
  ('background_id', 'sunken_palace', 'vip');

COMMIT;
