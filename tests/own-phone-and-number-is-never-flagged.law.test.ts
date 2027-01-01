/**
 * LAW (Dan, 2027-01-01 01:34 America/Chicago): a player with their own phone and
 * their own verified number is never flagged, and a signup bonus reclaim takes
 * the signup bonus only, never a prize, and tells the owner.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sql = readFileSync(
  resolve(
    __dirname,
    '../supabase/migrations/20270101074500_own_phone_and_number_is_never_flagged.sql'
  ),
  'utf8'
);
const body = (name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf('$function$;', start));
};

describe('own phone and own number is never flagged', () => {
  it('needs a verified number and a device that no other real account holds', () => {
    const own = body('smarter_private.fn_ca_has_own_phone_and_number');
    expect(own).toContain('p.phone_verified IS TRUE');
    expect(own).toContain('other.user_id <> p_user_id');
  });

  it('exempts that account before the reclaim looks at any shared device', () => {
    const reclaim = body('smarter_private.fn_ca_reclaim_post_award_multi_account');
    expect(reclaim.indexOf('fn_ca_has_own_phone_and_number')).toBeGreaterThan(-1);
    expect(reclaim.indexOf('fn_ca_has_own_phone_and_number')).toBeLessThan(
      reclaim.indexOf('anti_cheat_device_sightings')
    );
  });

  it('reclaims only the signup bonus grant and tells the fund owner', () => {
    const reclaim = body('smarter_private.fn_ca_reclaim_post_award_multi_account');
    expect(reclaim).toContain("l.idempotency_key = 'promo_disburse:' || a.op_id::text");
    expect(reclaim).toContain('post-award-reclaim-owner-notice:');
  });

  it('skips every circumstantial signup check but keeps number, VoIP and email checks', () => {
    const deny = body('smarter_private.fn_ca_free_signup_bonus_auto_deny');
    expect(deny.match(/NOT v_own/g)?.length).toBe(8);
    for (const kept of [
      'same_phone_as_existing_account',
      'phone_line_type_cache_voip',
      'duplicate_canonical_email',
      'disposable_email_domain',
    ]) {
      expect(deny).toContain(kept);
    }
    expect(body('public.fn_ca_signup_bonus_existing_player')).toContain(
      'fn_ca_has_own_phone_and_number'
    );
  });
});
