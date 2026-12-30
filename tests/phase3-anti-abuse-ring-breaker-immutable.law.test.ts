import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../supabase/migrations/20261230023000_phase3_anti_abuse_ring_breaker_immutable.sql'
);
const CAMPAIGN_GATE_PATH = path.resolve(
  __dirname,
  '../supabase/migrations/20261230023100_gate_promo_campaign_verdict_eligibility.sql'
);

describe('Phase 3 anti-abuse: immutable claims, 2-hop ring, circuit breaker, campaign gate & chip-dump guard', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  const campaignSql = fs.readFileSync(CAMPAIGN_GATE_PATH, 'utf8');

  it('enforces append-only immutability on ca_signup_promo_identity_claims and supports email + hw_fp kinds', () => {
    expect(sql).toMatch(/ARRAY\['phone'::text, 'device'::text, 'email'::text, 'hw_fp'::text\]/);
    expect(sql).toMatch(/CREATE TRIGGER zz_ca_signup_promo_identity_claims_immutable/);
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON public\.ca_signup_promo_identity_claims/);
    expect(sql).toMatch(/ca_signup_promo_identity_claims is append-only and immutable/);
  });

  it('defines canonical email hashing, 2-hop ring detection, and global/subnet circuit breaker', () => {
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION smarter_private\.fn_ca_canonical_email_hash\(p_email text\)/);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION smarter_private\.fn_ca_find_linked_accounts_2hop\(p_user_id uuid\)/);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION smarter_private\.fn_ca_free_bonus_circuit_breaker\(p_user_id uuid\)/);
    expect(sql).toMatch(/circuit_breaker_global_15m/);
    expect(sql).toMatch(/circuit_breaker_subnet_24h/);
    expect(sql).toMatch(/linked_account_2hop_ring/);
  });

  it('uses non-leaking official DM copy in fn_ca_free_signup_bonus_auto_deny (never leaks internal v_reason)', () => {
    expect(sql).not.toMatch(/\(reason: '\s*\|\|\s*v_reason/);
    expect(sql).toMatch(/Promotional Integrity Policy/);
    expect(sql).toMatch(/1 USD VIP intro offer/);
  });

  it('gates promo_campaign_verdict on fn_ca_account_promo_eligible and provides chip-dump auto-reclaim', () => {
    expect(campaignSql).toMatch(/CREATE OR REPLACE FUNCTION smarter_private\.promo_campaign_verdict/);
    expect(campaignSql).toMatch(/IF NOT smarter_private\.fn_ca_account_promo_eligible\(p_user\) THEN/);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION smarter_private\.fn_ca_check_free_bonus_chip_dump/);
    expect(sql).toMatch(/fn_ca_promo_return_principal/);
  });

  it('never inserts human financial_alerts and locks down SECURITY DEFINER grants to service_role', () => {
    expect(sql).not.toMatch(/INSERT INTO\s+(public\.)?financial_alerts/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION smarter_private\.fn_ca_find_linked_accounts_2hop\(uuid\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION smarter_private\.fn_ca_free_bonus_circuit_breaker\(uuid\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION smarter_private\.fn_ca_check_free_bonus_chip_dump\(uuid, uuid, numeric\) FROM PUBLIC, anon, authenticated/);
  });
});
