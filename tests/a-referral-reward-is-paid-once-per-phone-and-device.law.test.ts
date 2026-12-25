/**
 * LAW: A REFERRAL REWARD IS PAID ONCE PER VERIFIED PHONE AND DEVICE (2026-12-10)
 *
 * redeem_referral_code pays 100 diamonds to the new account and 100 to the
 * code's owner. Until 20261211034146 the only limit was one redemption per
 * account, so one phone could open any number of accounts and farm a code it
 * also owned, and max_uses was read from an unlocked row, so two concurrent
 * redemptions of a nearly full code both paid. The fix reuses the signup
 * promo's identity rule (ca_signup_promo_verified_phones and
 * anti_cheat_device_sightings, one claim per phone and per device) and reads
 * the code row FOR UPDATE.
 *
 * THE PINS (on whichever migration defines redeem_referral_code LAST, so a
 * later redefinition must carry the same rule):
 *   1. the code row is read FOR UPDATE before max_uses is compared;
 *   2. a verified phone and a known device are required;
 *   3. the code owner's own phone or device is refused;
 *   4. every identity is claimed in ca_referral_reward_identity_claims inside
 *      a subtransaction before any redemption row or diamond credit;
 *   5. the claims table is not readable or writable by browser roles;
 *   6. no rule reads is_horse.
 * Behaviour is proved against a real PostgreSQL by
 * tests/sql/referral-identity-2026-12-10/run.sh (before: 6 cases pay that
 * should not; after: all refused, and the max_uses race pays once).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(__dirname, '../supabase/migrations');
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const DEFINES = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.redeem_referral_code\s*\(/i;

function lastDefinition(): { file: string; body: string } {
  const file = FILES.filter((f) => DEFINES.test(read(f))).at(-1)!;
  const sql = read(file);
  const start = sql.search(DEFINES);
  const end = sql.indexOf('$function$;', start);
  return { file, body: sql.slice(start, end) };
}

describe('a referral reward is paid once per verified phone and device', () => {
  const { file, body } = lastDefinition();

  it('the last definition is 20261211034146 or a later one carrying the rule', () => {
    expect(file >= '20261211034146').toBe(true);
  });

  it('1. the code row is locked before max_uses is read', () => {
    const lock = body.search(/FROM referral_codes\s+WHERE upper\(code\) = upper\(trim\(p_code\)\)\s+FOR UPDATE;/);
    const cap = body.indexOf('v_code.uses >= v_code.max_uses');
    expect(lock).toBeGreaterThan(-1);
    expect(cap).toBeGreaterThan(lock);
  });

  it('2. a verified phone and a known device are required', () => {
    expect(body).toMatch(/FROM public\.ca_signup_promo_verified_phones b\s+WHERE b\.user_id = p_referee_id/);
    expect(body).toMatch(/'referral_phone_required'/);
    expect(body).toMatch(/FROM public\.anti_cheat_device_sightings s\s+WHERE s\.user_id = p_referee_id/);
    expect(body).toMatch(/'referral_device_required'/);
  });

  it("3. the code owner's own phone or device is refused", () => {
    expect(body).toMatch(/WHERE b\.user_id = v_code\.user_id/);
    expect(body).toMatch(/s\.user_id = v_code\.user_id/);
    expect(body).toMatch(/'referral_same_identity'/);
  });

  it('4. identities are claimed in a subtransaction before anything is paid', () => {
    const claim = body.indexOf('INSERT INTO public.ca_referral_reward_identity_claims');
    const handler = body.indexOf("EXCEPTION WHEN SQLSTATE 'PRF01'");
    const redemption = body.indexOf('INSERT INTO referral_redemptions');
    const credit = body.indexOf('add_diamonds_to_balance');
    expect(claim).toBeGreaterThan(-1);
    expect(handler).toBeGreaterThan(claim);
    expect(redemption).toBeGreaterThan(handler);
    expect(credit).toBeGreaterThan(redemption);
    expect(body).toMatch(/ORDER BY kind, identity_hash/);
  });

  it('5. the claims table is closed to browser roles', () => {
    const sql = read('20261211034146_a_referral_reward_is_paid_once_per_verified_phone_and_device.sql');
    expect(sql).toMatch(/PRIMARY KEY \(identity_kind, identity_hash\)/);
    expect(sql).toMatch(/ALTER TABLE public\.ca_referral_reward_identity_claims ENABLE ROW LEVEL SECURITY;/);
    expect(sql).toMatch(/REVOKE ALL ON public\.ca_referral_reward_identity_claims FROM PUBLIC, anon, authenticated, service_role;/);
    for (const f of FILES.filter((f) => f > '20261211034146')) {
      expect(read(f), f).not.toMatch(/GRANT[^;]*ON[^;]*ca_referral_reward_identity_claims[^;]*TO[^;]*\b(anon|authenticated|PUBLIC)\b/i);
    }
  });

  it('6. horses are players: no rule reads is_horse', () => {
    expect(body).not.toMatch(/is_horse/);
  });
});
