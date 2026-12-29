/**
 * LAW: centralized promo eligibility, post-award retroactive reclaim,
 * referral-ring blocking, and silent abuse-savings telemetry (2026-12-29).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION = resolve(
  __dirname,
  '../supabase/migrations/20261229211500_central_promo_eligibility_retroactive_reclaim_and_referral_block.sql'
);

describe('central promo eligibility, retroactive reclaim, and referral-ring block law', () => {
  const sql = readFileSync(MIGRATION, 'utf8');

  it('defines centralized smarter_private.fn_ca_account_promo_eligible(uuid)', () => {
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_account_promo_eligible(p_user_id uuid)'
    );
    expect(sql).toContain('CENTRAL_PROMO_ELIGIBILITY_AND_RETROACTIVE_RECLAIM_20261229');
  });

  it('reclaims unspent promo chips automatically on post-award multi-account device links with zero owner alerts', () => {
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_reclaim_post_award_multi_account(p_user_id uuid)'
    );
    expect(sql).toContain('public.fn_ca_promo_return_principal(');
    expect(sql).toContain("'post_award_same_device_link'");
    expect(sql).toContain('public.messenger_send_requests');
    expect(sql).not.toContain('INSERT INTO public.financial_alerts');
  });

  it('wires daily bonus, wheel spins, wheel chip claims, and signup referrals to the centralized eligibility gate', () => {
    expect(sql).toContain('NOT smarter_private.fn_ca_account_promo_eligible(p_user_id)');
    expect(sql).toContain('NOT smarter_private.fn_ca_account_promo_eligible(auth.uid())');
    expect(sql).toContain('NOT smarter_private.fn_ca_account_promo_eligible(p_referee)');
    expect(sql).toContain("'blocked_multi_account'");
  });

  it('probes every SECURITY DEFINER PL/pgSQL function before COMMIT', () => {
    expect(sql).toContain('-- @probe-for: smarter_private.fn_ca_account_promo_eligible');
    expect(sql).toContain('-- @probe-for: smarter_private.fn_ca_reclaim_post_award_multi_account');
    expect(sql).toContain('-- @probe-for: public.fn_ca_daily_bonus_eligibility');
    expect(sql).toContain('-- @probe-for: public.fn_wheel_daily_bonus_spin');
    expect(sql).toContain('-- @probe-for: public.fn_wheel_claim_chip_prize');
    expect(sql).toContain('-- @probe-for: public.fn_settle_signup_referral');
    expect(sql).toContain('-- @probe-for: smarter_private.fn_ca_bonus_abuse_savings_summary');
  });
});
