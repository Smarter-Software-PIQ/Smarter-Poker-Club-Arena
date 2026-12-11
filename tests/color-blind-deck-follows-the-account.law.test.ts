/**
 * LAW - THE COLOR-BLIND SAFE DECK FOLLOWS THE ACCOUNT (2026-12-11)
 *
 * Color-Blind Safe Deck (PR #12748) was the one table setting with no column on
 * `user_table_settings`, so it lived in one browser. Post-Deploy E2E run
 * 48661334986 saved it to the account and found the switch OFF on a fresh
 * device, in Chromium and WebKit. Migration
 * `20261211004823_color_blind_deck_follows_the_account.sql` gives it the column
 * every other table setting has. This law pins the column, its default and the
 * carry-over of choices already saved in `profiles.settings`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIG = readFileSync(
  join(
    __dirname,
    '..',
    'supabase/migrations/20261211004823_color_blind_deck_follows_the_account.sql'
  ),
  'utf8'
);
const HOOK = readFileSync(join(__dirname, '..', 'src/hooks/useTableSettings.ts'), 'utf8');

describe('the Color-Blind Safe Deck follows the account (2026-12-11)', () => {
  it('adds a NOT NULL boolean column whose default is OFF, like the client default', () => {
    expect(MIG).toContain(
      'ADD COLUMN IF NOT EXISTS color_blind_deck boolean NOT NULL DEFAULT false;'
    );
    // A default that disagreed with the client would flip the deck for anyone
    // whose row is created by saving some other setting.
    expect(HOOK).toMatch(/colorBlindDeck: false,/);
  });

  it('carries every choice already saved on the account, marked as chosen', () => {
    expect(MIG).toContain("WHERE profile.settings->>'colorBlindDeck' = 'true'");
    expect(MIG).toContain('ON CONFLICT (user_id) DO UPDATE');
    expect(MIG).toContain("settings_touched || ARRAY['color_blind_deck']");
  });

  it('is one bounded transaction with a live proof of the column and the carry-over', () => {
    expect(MIG).toMatch(/^BEGIN;$/m);
    expect(MIG).toMatch(/^COMMIT;$/m);
    expect(MIG).toContain("SET LOCAL lock_timeout = '2s';");
    expect(MIG).toMatch(/^-- @live-proof: .*column_name = 'color_blind_deck'.*settings_touched/m);
  });
});
