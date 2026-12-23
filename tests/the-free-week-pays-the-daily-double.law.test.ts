/**
 * LAW - THE FREE WEEK PAYS THE DAILY DOUBLE, AND WHAT IS SHOWN IS WHAT IS PAID (2026-12-23).
 *
 * The free first week includes the VIP double on daily rewards; a pass does not. Two bodies decide it:
 * smarter_private.daily_v1_is_vip (what a member is shown, and the activity cap) and
 * public.award_diamonds_v2 (what is paid). Each had a profiles.is_vip test of its own, so changing one
 * would have shown 10 and paid 5.
 *
 * THIS LAW FAILS WHEN a later migration
 *   1. makes daily_v1_is_vip decide VIP for itself instead of asking fn_vip_entitlement, or
 *   2. hands the issuer's own VIP test to daily_v1_owed again.
 * scripts/ci/test-free-week-daily-double-postgres.mjs pays through both on PostgreSQL.
 */
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261223120116_the_free_week_pays_the_daily_double.sql';
const flat = (s: string) => s.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');
const since = () => migrationNames().filter((name) => name >= NAME);

describe('LAW: the free week pays the daily double', () => {
  it('the daily rate asks the one entitlement answer, in every definition since', () => {
    const bodies = since().flatMap((name) =>
      [
        ...migrationText(name).matchAll(
          /FUNCTION smarter_private\.daily_v1_is_vip\([^)]*\)\s*RETURNS[\s\S]*?AS (\$\w*\$)([\s\S]*?)\1/gi
        ),
      ].map((m) => ({ name, body: flat(m[2]!) }))
    );
    expect(bodies.length).toBeGreaterThan(0);
    for (const { name, body } of bodies) {
      expect(body, name).toContain("features->>'double_daily_diamonds'");
      expect(body, name).toContain('public.fn_vip_entitlement(u)');
      expect(body, name).not.toMatch(/is_vip|vip_tier|vip_expires_at/);
    }
  });

  it('the issuer pays the amount that was shown', () => {
    const sql = flat(migrationText(NAME));
    expect(sql).toContain("before_text constant text := 'v_today, v_is_vip), 0);'");
    expect(sql).toContain(
      "after_text constant text := 'v_today, smarter_private.daily_v1_is_vip(p_user_id)), 0);'"
    );
    for (const name of since().filter((n) => n !== NAME)) {
      expect(flat(migrationText(name)), name).not.toMatch(
        /daily_v1_owed\( ?p_user_id, CASE [^;]*v_is_vip\)/
      );
    }
  });
});
