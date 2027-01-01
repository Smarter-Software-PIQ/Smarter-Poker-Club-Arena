import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../supabase/migrations/20261230043000_phase4_hwfp_earnout_and_qa_hygiene.sql'
);

describe('Phase 4 anti-abuse: hw_fp end-to-end claim, earn-out status, and synthetic QA hygiene', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

  it('wires hw_fp check and atomic immutable claim reservation into fn_ca_free_signup_bonus_auto_deny', () => {
    expect(sql).toMatch(/raw_app_meta_data ->> 'hw_fp'/);
    expect(sql).toMatch(/duplicate_hardware_fingerprint/);
    expect(sql).toMatch(/SELECT 'hw_fp'::text AS kind, v_hw_fp AS identity_hash/);
    expect(sql).toMatch(/1 USD VIP intro offer/);
  });

  it('defines earn-out milestone progress RPC and synthetic QA hygiene summary', () => {
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION smarter_private\.fn_ca_free_bonus_earnout_status\(p_user_id uuid\)/);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION smarter_private\.fn_ca_classify_profile_synthetic\(p_user_id uuid\)/);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION smarter_private\.fn_ca_synthetic_qa_hygiene_summary/);
    expect(sql).toMatch(/smarter_private\.sp_real_humans/);
  });

  it('preserves zero human financial_alerts and strict service_role grants', () => {
    expect(sql).not.toMatch(/INSERT INTO\s+(public\.)?financial_alerts/i);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION smarter_private\.fn_ca_free_bonus_earnout_status\(uuid\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION smarter_private\.fn_ca_classify_profile_synthetic\(uuid\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION smarter_private\.fn_ca_synthetic_qa_hygiene_summary\(timestamptz\) FROM PUBLIC, anon, authenticated/);
  });
});
