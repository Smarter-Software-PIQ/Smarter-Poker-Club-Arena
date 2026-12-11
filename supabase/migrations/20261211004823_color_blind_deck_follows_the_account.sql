-- 20261211004823_color_blind_deck_follows_the_account
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-11 00:48:23 UTC.
--
-- WHAT WAS WRONG
--
-- The Color-Blind Safe Deck switch (PR #12748, 2026-12-06) was the one table
-- setting with no column on public.user_table_settings. useTableSettings says
-- so itself ("user_table_settings carries no color_blind_deck column") and keeps
-- the value in one browser's localStorage. PR #13108 let fn_patch_account_settings
-- save it into profiles.settings, but the table store, which the felt reads and
-- which the Settings page overlays on the account record (fromTableSettings),
-- still never received it on another device.
--
-- Post-Deploy E2E run 48661334986 (2026-12-10, client f92efe31) proved it in
-- Chromium and WebKit: "all visible settings and category filters survive UI
-- logout and a fresh device" read colorBlindDeck = true from profiles.settings,
-- then found the Settings page switch unchecked on the fresh device. A
-- color-blind player who signs in on a new phone gets the ordinary deck back.
--
-- WHAT THIS CHANGES
--
-- 1. color_blind_deck boolean NOT NULL DEFAULT false, the same default as
--    DEFAULT_SETTINGS.colorBlindDeck in src/hooks/useTableSettings.ts, so the
--    per-key upsert of any other setting never flips it (see
--    tests/user-table-settings-defaults.test.ts). The table is already in the
--    supabase_realtime publication and fn_mark_table_setting_touched accepts any
--    real column, so a change reaches other devices and records the choice with
--    no further object.
-- 2. Every account whose profiles.settings already holds colorBlindDeck = true
--    gets it in this column, marked chosen in settings_touched. Measured
--    2026-12-11 00:50 UTC: 0 such profiles. The statement stays for saves made
--    between that read and this install, and is idempotent.
--
-- The client that reads and writes the column ships in a separate change, after
-- this one is installed: it selects its columns by name, so a client ahead of
-- this column would fail every settings hydrate with 42703.
--
-- @live-proof: (SELECT data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false' FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_table_settings' AND column_name = 'color_blind_deck') AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.settings->>'colorBlindDeck' = 'true' AND NOT EXISTS (SELECT 1 FROM public.user_table_settings u WHERE u.user_id = p.id AND u.color_blind_deck AND 'color_blind_deck' = ANY (u.settings_touched)))

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.user_table_settings
  ADD COLUMN IF NOT EXISTS color_blind_deck boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.user_table_settings.color_blind_deck IS
  'Color-Blind Safe Deck (PR #12748). Follows the account like every other table setting; '
  'takes visual precedence over four_color_deck. Default matches the client default.';

INSERT INTO public.user_table_settings AS setting (user_id, color_blind_deck, settings_touched)
SELECT profile.id, true, ARRAY['color_blind_deck']
  FROM public.profiles AS profile
 WHERE profile.settings->>'colorBlindDeck' = 'true'
ON CONFLICT (user_id) DO UPDATE
   SET color_blind_deck = true,
       settings_touched = (
         SELECT array_agg(DISTINCT touched)
           FROM unnest(setting.settings_touched || ARRAY['color_blind_deck']) AS touched
       );

COMMIT;
