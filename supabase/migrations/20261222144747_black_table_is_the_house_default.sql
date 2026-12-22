-- 20261222144747_black_table_is_the_house_default.sql
--
-- WHY: the owner's ruling is that the poker table is black by default and the
-- player can change it. Three places still said green: the column default, the
-- House Classic preset and the free catalogue, which had no plain black table.
-- WHAT: adds the free table `classic_black`, makes it the default for a player's
-- first saved theme and paints it in the House Classic preset. `classic_green`
-- stays free. No saved row changes: a table a player already has is kept.
-- @live-proof: (SELECT column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_theme_settings' AND column_name = 'table_id') = '''classic_black''::text' AND EXISTS (SELECT 1 FROM public.cosmetic_catalog WHERE category = 'table_id' AND asset_id = 'classic_black' AND tier = 'free')
-- LOCKS: user_theme_settings only, for a catalogue-only default change. No hot table.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

INSERT INTO public.cosmetic_catalog (category, asset_id, tier)
VALUES ('table_id', 'classic_black', 'free')
ON CONFLICT (category, asset_id) DO UPDATE SET tier = EXCLUDED.tier;

UPDATE public.theme_preset_catalog
   SET table_id = 'classic_black'
 WHERE theme_id = 'default-dark' AND table_id = 'classic_green';

ALTER TABLE public.user_theme_settings
  ALTER COLUMN table_id SET DEFAULT 'classic_black';

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.cosmetic_catalog
                  WHERE category = 'table_id' AND asset_id = 'classic_black' AND tier = 'free')
     OR EXISTS (SELECT 1 FROM public.theme_preset_catalog
                 WHERE theme_id = 'default-dark' AND table_id = 'classic_green')
     OR (SELECT column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'user_theme_settings'
            AND column_name = 'table_id') IS DISTINCT FROM '''classic_black''::text' THEN
    RAISE EXCEPTION 'the house table did not become black';
  END IF;
END
$verify$;

COMMIT;
