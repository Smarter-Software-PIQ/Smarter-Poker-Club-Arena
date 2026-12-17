/**
 * VIP $1 SIGNUP PROMO IS OPEN TO ALL PLAYERS WITH NO EXPIRATION (Dan, 2026-12-15).
 *
 * Pins the migration 20261215160000_vip_signup_promo_open_to_all_players_no_expiry.sql:
 *   1. Removes the 2026-12-03 .. 2027-01-02 signup window from fn_ca_signup_bonus
 *      so existing players and future players all qualify for the 25 chips once
 *      they verify their phone and pay the $1 VIP signup.
 *   2. Preserves the VIP_SIGNUP_PROMO_GATE_20261214 gate, phone verification,
 *      and every anti-abuse check.
 *   3. Ends on its real COMMIT; with pre-commit probe and live-proof comment.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIGRATION =
  'supabase/migrations/20261215160000_vip_signup_promo_open_to_all_players_no_expiry.sql';

describe('VIP $1 signup promo is open to all players with no expiration', () => {
  const sql = readFileSync(join(ROOT, MIGRATION), 'utf8');

  it('edits fn_ca_signup_bonus in place to remove the date window while keeping the VIP gate', () => {
    expect(sql).toContain('VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215');
    expect(sql).toContain('v_open := v_auth_created IS NOT NULL;');
    expect(sql).toContain('VIP_SIGNUP_PROMO_GATE_20261214');
    expect(sql).toContain('vip_signup_promo_qualified');
    expect(sql).toContain('-- @probe-for: public.fn_ca_signup_bonus');
    expect(sql).toContain('-- @live-proof:');
  });

  it('updates companion triggers and KINGS phone offer check when present', () => {
    expect(sql).toContain('public.fn_ca_kingfish_signup_bonus_on_event()');
    expect(sql).toContain('public.fn_ca_signup_bonus_on_member()');
    expect(sql).toContain('public.fn_bankroll_challenge_my_status()');
    expect(sql).toContain('smarter_private.kings_phone_offer_refusal(uuid)');
  });

  it('ends on its real COMMIT statement with no trailing comments', () => {
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
  });
});
