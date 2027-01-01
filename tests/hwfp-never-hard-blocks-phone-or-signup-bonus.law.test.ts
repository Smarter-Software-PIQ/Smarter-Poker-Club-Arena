import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const MIGRATION = join(
  process.cwd(),
  'supabase/migrations/20261231164500_remove_hwfp_standalone_hard_block.sql'
);

describe('hw_fp never hard-blocks or uniquely claims free signup bonuses', () => {
  const sql = readFileSync(MIGRATION, 'utf8');

  it('removes duplicate_hardware_fingerprint hard-deny from fn_ca_free_signup_bonus_auto_deny', () => {
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION smarter_private\.fn_ca_free_signup_bonus_auto_deny/
    );
    expect(sql).not.toMatch(/v_reason\s*:=\s*'duplicate_hardware_fingerprint'/);
    expect(sql).not.toMatch(/SELECT\s+'hw_fp'::text\s+AS\s+kind/);
  });

  it('keeps unique-identifier abuse checks intact (phone, email, device, IP, /24 subnet, 2-hop ring)', () => {
    expect(sql).toMatch(/same_phone_as_existing_account/);
    expect(sql).toMatch(/duplicate_canonical_email/);
    expect(sql).toMatch(/same_device_as_existing_account/);
    expect(sql).toMatch(/same_ip_as_existing_account/);
    expect(sql).toMatch(/subnet_24_bonus_farm/);
    expect(sql).toMatch(/linked_account_2hop_ring/);
  });
});
