/**
 * LAW: A FACEBOOK SIGNUP THAT SKIPPED ITS EMAIL PROVES THE EMAIL AND THE PHONE BEFORE THE
 * FREE 25 CHIPS (Dan, 2026-12-31). The automatic door paid on the phone alone, and nobody
 * was told what was missing. The paid 1 USD VIP signup and every other signup are unchanged.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const sql = readFileSync(
  'supabase/migrations/20261231232759_facebook_signups_prove_their_email_before_free_chips.sql',
  'utf8'
);

it('refuses the free chips until the email is proven, and never the paid ones', () => {
  expect(sql).toMatch(
    /IF smarter_private\.facebook_email_unproven\(p_user_id\)\s+AND NOT smarter_private\.vip_signup_promo_qualified\(p_user_id\) THEN\s+RETURN jsonb_build_object\('success', false, 'status', 'email_not_verified'/
  );
});

it('means a Facebook signup with no confirmed address, and nobody else', () => {
  expect(sql).toContain("u.raw_app_meta_data ->> 'provider' = 'facebook'");
  expect(sql).toContain('p.email_verified IS NOT TRUE');
  expect(sql).toContain('u.email_confirmed_at IS NULL');
});

it('lists who to tell, once each, and never somebody paid or denied', () => {
  const list = sql.slice(
    sql.indexOf('CREATE FUNCTION public.fn_signup_chips_waiting_on_verification')
  );
  for (const rule of [
    "n.stage = 'verify_for_chips'",
    "w.status = 'awarded'",
    "r.decision = 'denied'",
    'fn_caller_is_engine() IS NOT TRUE',
  ])
    expect(list).toContain(rule);
  expect(sql).toContain('AND NOT smarter_private.facebook_email_unproven(p.id)');
});
