/**
 * OWED SIGNUP CHIPS EXCLUDES TICKET35 & DENIED REVIEWS; AUTO-DENY & OTP LOG RELIABILITY (2026-12-31).
 *
 * 1. A ticket35 player (e.g. SONNY619) or a denied signup-bonus review must never
 *    appear in smarter_private.owed_signup_chips(uuid), which drives the owner
 *    "Still Owed 25 Chips" alert and club growth owed list.
 * 2. public.ca_signup_bonus_reviews.decided_by must be nullable so automated denials
 *    from smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid) commit cleanly.
 * 3. public.sms_otp_send_log_outcome_check must accept every block outcome logged
 *    by /api/sms/send-otp.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';

const MIGRATION_DIR = 'supabase/migrations/';
const FIX_FILE = '20261231183500_owed_signup_chips_excludes_ticket35_and_signup_reliability.sql';

function latestFunctionBody(name: string): string {
  const files = readdirSync(MIGRATION_DIR)
    .filter((f) => f.endsWith('.sql') && f >= '20261224')
    .sort();
  const pattern = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)[\\s\\S]*?\\1;`,
    'g'
  );
  let latest = '';
  for (const file of files) {
    const sql = readFileSync(MIGRATION_DIR + file, 'utf8');
    for (const m of sql.matchAll(pattern)) {
      latest = m[0].replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');
    }
  }
  expect(latest.length, name).toBeGreaterThan(0);
  return latest;
}

describe('owed_signup_chips excludes ticket35 and signup-bonus/OTP reliability', () => {
  it('excludes ticket35 and denied reviews from smarter_private.owed_signup_chips', () => {
    const owed = latestFunctionBody('smarter_private.owed_signup_chips');
    expect(owed).toContain('smarter_private.is_december_free_signup(p.id)');
    expect(owed).toContain("q.offer_type = 'ticket35'");
    expect(owed).toContain("r.decision = 'denied'");
    expect(owed).toContain('smarter_private.december_signup_chips_unclaimed(p.id)');
  });

  it('drops NOT NULL on ca_signup_bonus_reviews.decided_by and expands sms_otp_send_log_outcome_check', () => {
    const sql = readFileSync(MIGRATION_DIR + FIX_FILE, 'utf8');
    expect(sql).toMatch(
      /ALTER TABLE public\.ca_signup_bonus_reviews\s+ALTER COLUMN decided_by DROP NOT NULL;/
    );
    for (const outcome of [
      'sent',
      'failed',
      'rate_limited',
      'voip_blocked',
      'abuse_denied',
      'disposable_email',
      'duplicate_canonical_email',
      'duplicate_email',
      'duplicate_phone',
      'bot_velocity',
      'headless_bot_ua',
      'bot_signup_velocity',
      'datacenter_vpn_asn',
      'geo_blocked',
      'geo_country_mismatch',
      'review_denied',
    ]) {
      expect(sql).toContain(`'${outcome}'::text`);
    }
  });

  it('is classified as a non-engine migration so it never waits for an engine cutover', () => {
    const sql = readFileSync(MIGRATION_DIR + FIX_FILE, 'utf8');
    expect(isNonEngineMigration(sql)).toBe(true);
  });
});
