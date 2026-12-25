# tests/color-blind-deck-follows-the-account.law.test.ts

The Color-Blind Safe Deck setting has its own `user_table_settings.color_blind_deck` column (boolean, NOT NULL, default false, matching the client default), so it follows the account to every device like the other table settings. Choices already saved in `profiles.settings.colorBlindDeck` are carried into the column and marked chosen in `settings_touched`. Found by Post-Deploy E2E run 48661334986 (2026-12-10): the setting saved to the account came back OFF on a fresh device.
