import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');

describe('December 2026 free 25 signup chips + 25 VIP stacking law', () => {
  it('grants December 2026 signups 25 free chips on join/phone verify and another 25 chips on 1 USD VIP', () => {
    const sql = readFileSync(
      join(
        ROOT,
        'supabase/migrations/20261223203314_december_free_25_signup_chips_plus_vip_25_chips.sql'
      ),
      'utf8'
    );
    expect(sql).toContain('DECEMBER_FREE_SIGNUP_CHIPS_20261223');
    expect(sql).toContain('DECEMBER_VIP_STACK_20261223');
    expect(sql).toContain('2026-12-23 06:00:00+00');
    expect(sql).toContain('2027-01-01 06:00:00+00');
    expect(sql).toContain("q.offer_type = 'chips25'");
    expect(sql).toContain("md5('vip-signup-challenge-chips:' || p_user_id::text)::uuid");
    expect(sql).toContain('RETURN public.fn_ca_signup_bonus(p_user_id);');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) TO service_role;'
    );
  });
});
